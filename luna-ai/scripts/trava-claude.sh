#!/usr/bin/env bash
# Trava do fim da resposta do Claude Code (hook Stop, ligado em .claude/settings.json).
# Se nesta sessão o código da Luna mudou, o Claude só pode entregar quando:
#   1. a ficha do pedido (luna-ai/docs/produto/pedidos/) e o luna-ai/CHANGELOG.md foram atualizados;
#   2. o portão de qualidade (scripts/qualidade.sh --rapido) passou para este estado do código.
# Só lê o repositório e roda testes; não instala nada nem mexe em serviço ou dados.
# Uso: hook Stop (lê o JSON do Claude Code na entrada). Com o argumento "inicio": hook SessionStart.
set -uo pipefail

entrada="$(cat 2>/dev/null || true)"
sessao="$(printf '%s' "$entrada" | sed -nE 's/.*"session_id"[[:space:]]*:[[:space:]]*"([^"]*)".*/\1/p' | head -n1)"
sessao="${sessao//[^A-Za-z0-9_-]/}"; [ -n "$sessao" ] || sessao="sem-id"

raiz="${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}"
cd "$raiz" 2>/dev/null || exit 0
git rev-parse --git-dir >/dev/null 2>&1 || exit 0
[ -d luna-ai ] || exit 0
estado="$(git rev-parse --git-path claude-trava)"; mkdir -p "$estado" 2>/dev/null || exit 0

json() { node -e 'const [k,v]=process.argv.slice(1);process.stdout.write(JSON.stringify(k==="block"?{decision:"block",reason:v}:{systemMessage:v}))' "$1" "$2"; }

# SessionStart: guarda onde o código estava quando a sessão começou (só na primeira vez).
if [ "${1:-}" = "inicio" ]; then
  [ -f "$estado/inicio-$sessao" ] || git rev-parse HEAD >"$estado/inicio-$sessao" 2>/dev/null
  find "$estado" -type f -name 'inicio-*' -mtime +30 -delete 2>/dev/null
  exit 0
fi

bloquear() {  # o Claude recebe o motivo e volta para completar antes de entregar
  local n; n=$(( $(cat "$estado/bloqueios-$sessao" 2>/dev/null || echo 0) + 1 ))
  if [ "$n" -gt 3 ]; then  # evita laço sem fim: depois de 3 tentativas avisa o Daniel e deixa sair
    rm -f "$estado/bloqueios-$sessao"
    json aviso "Trava da Luna: não completou depois de 3 tentativas. $1"; exit 0
  fi
  echo "$n" >"$estado/bloqueios-$sessao"
  json block "$1"; exit 0
}

base="$(cat "$estado/inicio-$sessao" 2>/dev/null || true)"
git cat-file -e "${base:-x}^{commit}" 2>/dev/null || base="$(git rev-parse -q --verify '@{u}' 2>/dev/null || git rev-parse HEAD)"

mudou="$( { git diff --name-only "$base" -- luna-ai; git ls-files -o --exclude-standard -- luna-ai; } 2>/dev/null | sort -u)"
codigo="$(printf '%s\n' "$mudou" | grep -E '^luna-ai/(apps|packages|scripts)/' || true)"
if [ -z "$codigo" ]; then rm -f "$estado/bloqueios-$sessao"; exit 0; fi

falta=""
printf '%s\n' "$mudou" | grep -qE '^luna-ai/docs/produto/pedidos/.+\.md$' || falta+="- a ficha do pedido em luna-ai/docs/produto/pedidos/ (e a linha no PEDIDOS.md)"$'\n'
printf '%s\n' "$mudou" | grep -qx 'luna-ai/CHANGELOG.md' || falta+="- uma linha no luna-ai/CHANGELOG.md"$'\n'
if [ -n "$falta" ]; then
  bloquear "Trava da Luna: o código mudou nesta sessão, mas falta documentar:
${falta}Código alterado:
$(printf '%s\n' "$codigo" | head -n 15)
Use o agente product-manager (status, o que foi feito, como testar, testado no simulador × falta no aparelho) e termine a resposta de novo."
fi

# Portão de qualidade: só roda de novo se o código mudou desde a última vez que passou.
chave="$( { git rev-parse HEAD; git diff HEAD -- luna-ai; git ls-files -o -z --exclude-standard -- luna-ai | xargs -0 -r sha1sum; } 2>/dev/null | sha1sum | cut -c1-40)"
if [ "$(cat "$estado/passou" 2>/dev/null)" != "$chave" ]; then
  if [ ! -d luna-ai/node_modules ]; then
    json aviso "Trava da Luna: sem node_modules, o portão de qualidade não rodou. Rode npm ci em luna-ai e depois bash luna-ai/scripts/qualidade.sh."; exit 0
  fi
  saida="$(bash luna-ai/scripts/qualidade.sh --rapido --audit-aviso 2>&1)"; cod=$?
  if [ $cod -ne 0 ]; then
    bloquear "Trava da Luna: o portão de qualidade (bash luna-ai/scripts/qualidade.sh --rapido) FALHOU. Corrija sem desligar nem pular testes e termine de novo.
Final da saída:
$(printf '%s\n' "$saida" | sed -E 's/\x1b\[[0-9;]*m//g' | tail -n 40)"
  fi
  echo "$chave" >"$estado/passou"
fi
rm -f "$estado/bloqueios-$sessao"
exit 0

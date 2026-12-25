#!/usr/bin/env bash
# Portão de qualidade da Luna: roda antes de entregar qualquer mudança.
# Tipos, testes, build, dependências com vulnerabilidade, segredos no código e rotas sem login.
# Só lê e compila (não instala nada, não reinicia o serviço, não mexe em dados).
# Uso: bash scripts/qualidade.sh [--rapido] [--audit-aviso]
#   --rapido pula o build; --audit-aviso só avisa das dependências vulneráveis (usado pela trava do Claude,
#   porque as que já existem têm ficha própria e não devem travar toda entrega)
set -uo pipefail

cd "$(dirname "$0")/.."
. scripts/lib.sh
set +e
RAPIDO=0; AUDIT_AVISO=0
for a in "$@"; do case "$a" in --rapido) RAPIDO=1 ;; --audit-aviso) AUDIT_AVISO=1 ;; esac; done
[ -x ./runtime/node/bin/node ] && export PATH="$PWD/runtime/node/bin:$PATH"

falhas=0
passo() {
  local nome="$1"; shift
  local log; log="$(mktemp)"
  if "$@" >"$log" 2>&1; then ok "$nome"
  else warn "$nome — FALHOU (últimas linhas abaixo)"; tail -n 25 "$log" >&2; falhas=$((falhas + 1)); fi
  rm -f "$log"
}

info "Tipos (TypeScript)"
passo "tipos" npm run -s typecheck

info "Testes"
passo "testes do servidor" npm run -s test -w @luna/api
passo "testes da tela" npm run -s test -w @luna/web

if [ "$RAPIDO" = 0 ]; then
  info "Build"
  passo "build da tela" npm run -s build -w @luna/web
fi

info "Dependências com vulnerabilidade (alta ou crítica, só as que vão para produção)"
code=0; audit="$(npm audit --omit=dev --audit-level=high 2>&1)" || code=$?
if [ $code -eq 0 ]; then ok "nenhuma vulnerabilidade alta ou crítica"
elif printf '%s' "$audit" | grep -qiE 'ENOTFOUND|ECONNREFUSED|EAI_AGAIN|network|audit endpoint'; then warn "não consegui consultar o npm audit (sem internet?) — rode de novo depois"
elif [ "$AUDIT_AVISO" = 1 ]; then warn "há dependências com vulnerabilidade (só aviso; ver docs/produto/pedidos)"
else printf '%s\n' "$audit" | tail -n 30 >&2; warn "dependências com vulnerabilidade — FALHOU"; falhas=$((falhas + 1)); fi

info "Segredos no código"
padroes='sk-[A-Za-z0-9_-]{20,}|gsk_[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[abpr]-[A-Za-z0-9-]{10,}|-----BEGIN ([A-Z]+ )?PRIVATE KEY-----|eyJhbGciOi[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}'
achados="$(git grep -nIE "$padroes" -- . ':!**/node_modules/**' ':!**/dist/**' ':!**/*.lock' ':!package-lock.json' ':!scripts/qualidade.sh' 2>/dev/null || true)"
envs="$(git ls-files | grep -E '(^|/)\.env(\.[a-z]+)?$' | grep -vE '\.env\.example$' || true)"
if [ -z "$achados" ] && [ -z "$envs" ]; then ok "nenhum segredo nem .env no repositório"
else
  [ -n "$achados" ] && printf '%s\n' "$achados" | sed -E 's/(:[0-9]+:).*/\1 (trecho escondido)/' >&2
  [ -n "$envs" ] && printf 'arquivo .env no git: %s\n' "$envs" >&2
  warn "possível segredo no código — FALHOU (confira e tire do git)"; falhas=$((falhas + 1))
fi

info "Rotas da API sem login (conferir se são públicas de propósito)"
abertas="$(grep -nE "app\.(get|post|put|patch|delete)\(" apps/api/src/modules/*/*.routes.ts 2>/dev/null | grep -v preHandler || true)"
if [ -z "$abertas" ]; then ok "todas as rotas pedem login"
else printf '%s\n' "$abertas" | sed -E 's/\{.*//' | head -n 40; info "acima: rotas sem login (sem preHandler) — confira se cada uma é pública de propósito (ex.: login, token do tablet)"; fi

echo
if [ $falhas -eq 0 ]; then ok "Portão de qualidade: tudo certo"; exit 0
else warn "Portão de qualidade: $falhas item(ns) falharam"; exit 1; fi

#!/usr/bin/env bash
# Conecta no adaptador OBD2 do carro e mostra o que ele informa (bateria, luz de defeito, códigos, km).
# Só LEITURA: não apaga códigos, não pareia e não muda configuração do servidor nem do carro.
# Use com o adaptador plugado e a ignição ligada (painel aceso) — ou o motor ligado.
# Uso: sudo bash scripts/teste-obd.sh [MAC do adaptador]
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
[ "$(id -u)" = 0 ] || { echo "Rode com sudo: sudo bash scripts/teste-obd.sh"; exit 1; }
NODE=""
for n in runtime/node/bin/node "$(command -v node 2>/dev/null)"; do [ -n "$n" ] && [ -x "$n" ] && NODE="$n" && break; done
[ -n "$NODE" ] || { echo "Não achei o node da Luna."; exit 1; }
[ -d node_modules/dbus-next ] || { echo "Falta atualizar a Luna antes: sudo bash scripts/update.sh"; exit 1; }
NODE_NO_WARNINGS=1 exec "$NODE" scripts/obd.mjs --teste "$@"

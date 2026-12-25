#!/usr/bin/env bash
# Vigia do túnel da Cloudflare: roda sozinho a cada 2 min (timer luna-tunnel-watch) e religa o túnel
# se ele caiu — por exemplo depois de faltar energia, quando a internet volta depois do servidor.
# Só inicia/reinicia o conector; não mexe no token, no Home Assistant nem em outros apps.
set -u
STATE=/run/luna-tunnel-watch
mkdir -p "$STATE"
log() { echo "[túnel] $*"; }

# 1) Conector nativo (scripts/cloudflared-setup.sh)
if systemctl list-unit-files cloudflared-luna.service 2>/dev/null | grep -q cloudflared-luna; then
  if ! systemctl is-active --quiet cloudflared-luna; then
    log "conector parado ($(systemctl is-active cloudflared-luna 2>/dev/null)): iniciando"
    systemctl reset-failed cloudflared-luna 2>/dev/null || true
    systemctl start cloudflared-luna || log "não consegui iniciar"
    echo 0 > "$STATE/fails"
  elif systemctl cat cloudflared-luna 2>/dev/null | grep -q -- '--metrics'; then
    # Rodando mas sem conexão com a Cloudflare (ex.: subiu antes da internet): 3 vezes seguidas = reinicia
    if curl -fsS -m 5 -o /dev/null "http://127.0.0.1:20241/ready" 2>/dev/null; then
      echo 0 > "$STATE/fails"
    else
      n=$(( $(cat "$STATE/fails" 2>/dev/null || echo 0) + 1 ))
      echo "$n" > "$STATE/fails"
      log "conector sem conexão com a Cloudflare ($n/3)"
      if [ "$n" -ge 3 ]; then
        log "reiniciando o conector"
        systemctl restart cloudflared-luna || true
        echo 0 > "$STATE/fails"
      fi
    fi
  fi
fi

# 2) Túnel como app do ZimaOS (contêiner do cloudflared): se estiver parado, inicia
if command -v docker >/dev/null 2>&1; then
  docker ps -a --format '{{.Names}} {{.Image}}' 2>/dev/null | grep -i cloudflare | while read -r name _; do
    st="$(docker inspect -f '{{.State.Status}}' "$name" 2>/dev/null || echo '?')"
    if [ "$st" != "running" ]; then
      log "app do túnel ($name) estava $st: iniciando"
      docker start "$name" >/dev/null 2>&1 || log "não consegui iniciar $name"
    fi
  done
fi
exit 0

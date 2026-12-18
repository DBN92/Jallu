#!/usr/bin/env bash
# Instala o vigia do túnel (timer luna-tunnel-watch): 90 s depois de ligar o servidor e a cada 2 min,
# confere o túnel da Cloudflare e religa se caiu. Também atualiza o serviço do conector nativo para
# esperar o disco e a rede e nunca desistir de tentar. Uso: sudo bash scripts/tunnel-watch-setup.sh
source "$(dirname "$0")/lib.sh"
[ "$(id -u)" -eq 0 ] || fail "Rode com sudo: sudo bash scripts/tunnel-watch-setup.sh"
command -v systemctl >/dev/null 2>&1 || fail "systemd não encontrado."

DIR="${CLOUDFLARED_DIR:-/DATA/AppData/cloudflared}"
# Conector nativo já instalado: regrava o serviço no formato novo (o token continua o mesmo arquivo)
if [ -f "$CLOUDFLARED_UNIT" ] && [ -x "$DIR/cloudflared" ] && [ -s "$DIR/tunnel-token" ]; then
  if ! grep -q 'StartLimitIntervalSec=0' "$CLOUDFLARED_UNIT" || ! grep -q -- '--metrics' "$CLOUDFLARED_UNIT"; then
    write_cloudflared_unit "$DIR"
    systemctl daemon-reload
    systemctl enable cloudflared-luna >/dev/null 2>&1 || true
    systemctl restart cloudflared-luna
    ok "Conector da Cloudflare atualizado (espera a rede e não desiste de reconectar)"
  fi
  systemctl enable cloudflared-luna >/dev/null 2>&1 || true
fi

cat > /etc/systemd/system/luna-tunnel-watch.service <<UNITEOF
[Unit]
Description=Vigia do túnel da Cloudflare (religa se caiu)

[Service]
Type=oneshot
ExecStart=/bin/bash $LUNA_ROOT/scripts/tunnel-watch.sh
UNITEOF
cat > /etc/systemd/system/luna-tunnel-watch.timer <<UNITEOF
[Unit]
Description=Confere o túnel da Cloudflare a cada 2 minutos

[Timer]
OnBootSec=90s
OnUnitActiveSec=2min
AccuracySec=15s

[Install]
WantedBy=timers.target
UNITEOF
systemctl daemon-reload
systemctl enable --now luna-tunnel-watch.timer >/dev/null
systemctl start luna-tunnel-watch.service || true
ok "Vigia do túnel ativo: confere a Cloudflare a cada 2 min e religa se cair"

#!/usr/bin/env bash
# Instala o ajudante que liga e desliga os serviços do servidor pela tela Sistemas (só administrador).
# Desfazer: systemctl disable --now luna-controle && rm /etc/systemd/system/luna-controle.service
source "$(dirname "$0")/lib.sh"
cd "$LUNA_ROOT"
D=/DATA/AppData/luna-controle
as_root install -d -o root -g root -m 0700 "$D"
as_root install -o root -g root -m 0700 infra/controle/luna-controle.py "$D/luna-controle.py"
as_root install -o root -g root -m 0644 infra/controle/luna-controle.service /etc/systemd/system/luna-controle.service
as_root systemctl daemon-reload
as_root systemctl enable luna-controle
as_root systemctl restart luna-controle
ok "Ajudante luna-controle instalado"

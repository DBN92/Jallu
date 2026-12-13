#!/usr/bin/env bash
# Liga a cópia de segurança diária da Luna em OUTRO HD (timer luna-backup, todo dia às 03:17).
# Uso:
#   sudo bash scripts/backup-setup.sh              mostra os HDs e pergunta qual usar
#   sudo bash scripts/backup-setup.sh /media/HD2   usa esta pasta (precisa ser outro disco)
#   sudo bash scripts/backup-setup.sh --refresh    só regrava o timer (o update.sh chama)
#   sudo bash scripts/backup-setup.sh --agora      faz uma cópia agora e mostra o resultado
source "$(dirname "$0")/lib.sh"
[ "$(id -u)" -eq 0 ] || fail "Rode com sudo: sudo bash scripts/backup-setup.sh"
command -v systemctl >/dev/null 2>&1 || fail "systemd não encontrado."
use_node || fail "Node.js não encontrado."
cd "$LUNA_ROOT"
DATA="$(data_dir)"
[ -d "$DATA" ] || fail "Pasta dos dados não encontrada: $DATA"

dev_of() { stat -c %d "$1" 2>/dev/null; }
human() { awk -v b="$1" 'BEGIN{ split("B KB MB GB TB",u," "); i=1; while (b>=1024 && i<5) { b/=1024; i++ } printf (i>3 ? "%.1f %s" : "%.0f %s"), b, u[i] }'; }

write_units() {
  local dest="$1"
  cat > /etc/systemd/system/luna-backup.service <<UNITEOF
[Unit]
Description=Cópia de segurança dos dados da Luna para outro HD

[Service]
Type=oneshot
Nice=10
IOSchedulingClass=idle
Environment=NODE_NO_WARNINGS=1
ExecStart="$NODE_BIN" "$LUNA_ROOT/scripts/backup.mjs" "$DATA" "$dest" "$LUNA_ROOT/.env"
UNITEOF
  cat > /etc/systemd/system/luna-backup.timer <<UNITEOF
[Unit]
Description=Cópia de segurança da Luna todo dia de madrugada

[Timer]
OnCalendar=*-*-* 03:17
RandomizedDelaySec=10min
Persistent=true

[Install]
WantedBy=timers.target
UNITEOF
  systemctl daemon-reload
  systemctl enable --now luna-backup.timer >/dev/null
}

run_now() {
  info "Fazendo uma cópia agora (pode levar alguns minutos na primeira vez, por causa das fotos)…"
  if systemctl start luna-backup.service; then
    journalctl -u luna-backup.service -n 3 --no-pager -o cat 2>/dev/null | grep -E '✓|✗' | tail -n 1 || true
    ok "Cópia feita. Próximas: todo dia por volta das 03:17 (se o servidor estiver desligado, faz quando ligar)."
  else
    journalctl -u luna-backup.service -n 5 --no-pager -o cat 2>/dev/null || true
    fail "A cópia falhou (veja a mensagem acima)."
  fi
}

case "${1:-}" in
  --refresh)
    DEST="$(env_get BACKUP_DIR)"
    [ -n "$DEST" ] || exit 0
    write_units "$DEST"
    exit 0 ;;
  --agora)
    [ -n "$(env_get BACKUP_DIR)" ] || fail "A cópia ainda não foi configurada. Rode: sudo bash scripts/backup-setup.sh"
    run_now
    exit 0 ;;
esac

DEST="${1:-}"
DATA_DEV="$(dev_of "$DATA")"
if [ -z "$DEST" ]; then
  # HDs montados que não são o disco dos dados nem o do sistema
  info "Dados da Luna em: $DATA ($(df -P "$DATA" | awk 'NR==2{print $1}'))"
  declare -a C=()
  declare -A SEEN=()
  while read -r src mnt fs _; do
    mnt="$(printf '%b' "$mnt")"
    case "$fs" in ext2|ext3|ext4|xfs|btrfs|ntfs|ntfs3|fuseblk|exfat|vfat|f2fs) ;; *) continue ;; esac
    case "$mnt" in /|/boot*|/efi*|/usr*|/var*|/etc*|/opt*|/snap*|/run*|/sys*|/proc*) continue ;; esac
    case "$src" in /dev/loop*|overlay*) continue ;; esac
    d="$(dev_of "$mnt")" || continue
    [ "$d" = "$DATA_DEV" ] && continue
    [ "$d" = "$(dev_of /)" ] && continue
    [ -n "${SEEN[$src]:-}" ] && continue
    SEEN[$src]=1
    C+=("$mnt")
  done < /proc/mounts
  if [ "${#C[@]}" -eq 0 ]; then
    warn "Não achei outro HD montado além do disco dos dados."
    echo "HDs que o sistema vê:"
    df -hP 2>/dev/null | awk 'NR==1 || $1 ~ /^\/dev\//'
    fail "Monte o outro HD (no ZimaOS: Armazenamento) e rode de novo, ou passe a pasta: sudo bash scripts/backup-setup.sh /media/NOME"
  fi
  echo
  echo "Outros HDs encontrados:"
  i=1
  for m in "${C[@]}"; do
    read -r total free <<<"$(df -Pk "$m" 2>/dev/null | awk 'NR==2{print $2*1024, $4*1024}')"
    printf '  %d) %s   (%s livres de %s, %s)\n' "$i" "$m" "$(human "${free:-0}")" "$(human "${total:-0}")" "$(df -P "$m" | awk 'NR==2{print $1}')"
    i=$((i + 1))
  done
  printf 'Qual usar para a cópia? [1-%d] ' "${#C[@]}"
  read -r pick </dev/tty
  [[ "$pick" =~ ^[0-9]+$ ]] && [ "$pick" -ge 1 ] && [ "$pick" -le "${#C[@]}" ] || fail "Opção inválida."
  DEST="${C[$((pick - 1))]}"
fi

[ -d "$DEST" ] || fail "Pasta não encontrada: $DEST"
[ "$(dev_of "$DEST")" != "$DATA_DEV" ] || fail "$DEST está no mesmo disco dos dados. Escolha o outro HD."
mkdir -p "$DEST/LunaBackup" && chmod 700 "$DEST/LunaBackup"
need=$(du -sk "$DATA" 2>/dev/null | awk '{print $1*1024}')
have=$(df -Pk "$DEST" | awk 'NR==2{printf "%.0f", $4*1024}')
info "Pasta de dados da Luna: $(human "${need:-0}") (aprox.) · livre no HD: $(human "${have:-0}")"
[ "${have:-0}" -gt "${need:-0}" ] || warn "Pouco espaço no HD da cópia: pode faltar com o tempo."

env_set BACKUP_DIR "$DEST"
write_units "$DEST"
ok "Cópia diária configurada em $DEST/LunaBackup"
run_now

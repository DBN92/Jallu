#!/usr/bin/env bash
# Descobre se o servidor consegue falar com o adaptador OBD2 Bluetooth do carro (na garagem).
# Só olha: não instala nada, não pareia e não muda configuração. A busca dura uns 20 segundos.
# Use com o carro ligado (ou com a chave na posição de ignição) e o adaptador plugado.
# Uso: sudo bash scripts/diagnostico-obd.sh
set -uo pipefail

have() { command -v "$1" >/dev/null 2>&1; }
t() { if have timeout; then timeout "$@"; else shift; "$@"; fi; }
sec() { printf '\n== %s ==\n' "$*"; }
OBD_RE='obd|elm|v-?link|vgate|konnwei|icar|veepeak|carista|obdlink|scan|ble'

sec "Sistema"
uname -srm 2>/dev/null
[ -f /etc/os-release ] && grep -E '^(PRETTY_NAME|VERSION_ID)=' /etc/os-release

sec "Placa Bluetooth"
if [ -d /sys/class/bluetooth ] && ls /sys/class/bluetooth 2>/dev/null | grep -q .; then
  for h in /sys/class/bluetooth/hci*; do
    [ -e "$h" ] || continue
    printf '%s' "$(basename "$h")"
    [ -f "$h/address" ] && printf '  endereço %s' "$(cat "$h/address")"
    [ -e "$h/device/driver" ] && printf '  driver %s' "$(basename "$(readlink -f "$h/device/driver")")"
    printf '\n'
  done
else
  echo "NENHUMA placa Bluetooth encontrada pelo sistema."
fi
if have rfkill; then rfkill list bluetooth 2>/dev/null; else for r in /sys/class/rfkill/rfkill*; do [ -e "$r" ] || continue; [ "$(cat "$r/type" 2>/dev/null)" = bluetooth ] && echo "$(cat "$r/name") bloqueado=$(cat "$r/soft")/$(cat "$r/hard")"; done; fi
if have lsusb; then lsusb 2>/dev/null | grep -i -E 'bluetooth|bt|8087|0bda|0a12|intel|realtek' || echo "(nenhum dispositivo USB com cara de Bluetooth)"; fi
if have dmesg; then dmesg 2>/dev/null | grep -i bluetooth | tail -n 8; fi

sec "Programas disponíveis"
for p in bluetoothctl btmgmt hciconfig hcitool rfcomm sdptool busctl python3; do
  if have "$p"; then echo "sim  $p"; else echo "não  $p"; fi
done
if have python3; then
  python3 -I -c 'import socket; print("python3 com RFCOMM:", "sim" if hasattr(socket, "AF_BLUETOOTH") and hasattr(socket, "BTPROTO_RFCOMM") else "não")' 2>/dev/null
fi
NODE=""
for n in "$(dirname "$0")/../runtime/node/bin/node" "$(command -v node 2>/dev/null)"; do [ -n "$n" ] && [ -x "$n" ] && NODE="$n" && break; done
[ -n "$NODE" ] && echo "node da Luna: $("$NODE" -v 2>/dev/null)"

sec "Serviço Bluetooth (bluetoothd)"
if have systemctl; then systemctl is-active bluetooth 2>/dev/null || true; systemctl is-enabled bluetooth 2>/dev/null || true; fi
pgrep -a bluetoothd 2>/dev/null || echo "bluetoothd não está rodando"

sec "Procurando o adaptador (20 s)"
if have bluetoothctl && pgrep bluetoothd >/dev/null 2>&1; then
  bluetoothctl show 2>/dev/null | grep -E 'Controller|Powered|Discoverable' || true
  if bluetoothctl show 2>/dev/null | grep -q 'Powered: no'; then
    echo "A placa está DESLIGADA (Powered: no). Não liguei nada: o diagnóstico só observa."
  else
    t 22 bluetoothctl --timeout 20 scan on >/dev/null 2>&1 || true
    bluetoothctl devices 2>/dev/null | while read -r _ mac name; do
      info="$(bluetoothctl info "$mac" 2>/dev/null)"
      kind="clássico"
      echo "$info" | grep -q 'AddressType: random' && kind="BLE"
      echo "$info" | grep -qi 'UUID: .*\(fff0\|ffe0\|18f0\)' && kind="BLE"
      mark=""; echo "$name" | grep -qiE "$OBD_RE" && mark="  <-- parece OBD2"
      rssi="$(echo "$info" | grep -o 'RSSI: [-0-9]*' | head -n1)"
      echo "$mac  $name  ($kind${rssi:+, $rssi})$mark"
    done
  fi
elif have hcitool; then
  echo "Bluetooth clássico:"; t 20 hcitool scan 2>/dev/null || true
  echo "BLE:"; t 12 hcitool lescan --duplicates 2>/dev/null | sort -u | head -n 40 || true
else
  echo "Sem bluetoothctl nem hcitool: não dá para procurar daqui."
fi

sec "Resumo"
if ! ls /sys/class/bluetooth 2>/dev/null | grep -q .; then
  echo "O servidor não tem Bluetooth. Caminho: adaptador USB Bluetooth (uns R\$ 30) ou plaquinha ESP32 na garagem."
elif ! have bluetoothctl && ! have hcitool; then
  echo "Tem placa Bluetooth, mas o ZimaOS não trouxe as ferramentas. A Luna pode falar direto pelo node; mande este resultado."
else
  echo "Tem Bluetooth. Mande este resultado: preciso do nome do adaptador e se é clássico ou BLE."
fi
echo "Lembrete: o adaptador só responde com ele plugado; o carro ligado ajuda (alguns desligam com o carro parado)."

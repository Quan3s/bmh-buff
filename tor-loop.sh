#!/usr/bin/env bash
# Buff liên tục qua Tor, đổi exit mỗi lần (restart tor). Dùng khi IP trực tiếp bị 429.
# Dùng: ./tor-loop.sh [số_acc_cần_thêm] [file_out]
set -u
COUNT="${1:-95}"
OUT="${2:-accounts_100.txt}"
REF="${REF:-LMEAKK665B}"
LOG=/tmp/tor_buff.log
cd "$(dirname "$0")"

rotate_tor() {
  pkill -x tor 2>/dev/null
  sleep 1
  setsid -f tor --SocksPort 9050 --ControlPort 0 >/tmp/tor.log 2>&1
  for _ in $(seq 1 40); do
    grep -q "Bootstrapped 100" /tmp/tor.log 2>/dev/null && return 0
    sleep 1
  done
  return 1
}

touch "$OUT"
START=$(wc -l < "$OUT")
TARGET=$((START + COUNT))
MAX_ATTEMPTS=$((COUNT * 4))
attempt=0

echo "[tor-loop] $(date) start: $START -> $TARGET" >>"$LOG"
while [ "$(wc -l < "$OUT")" -lt "$TARGET" ] && [ "$attempt" -lt "$MAX_ATTEMPTS" ]; do
  attempt=$((attempt + 1))
  if ! rotate_tor; then echo "[tor-loop] tor không bootstrap, thử lại" >>"$LOG"; continue; fi
  echo "[tor-loop] attempt $attempt, acc=$(wc -l < "$OUT")" >>"$LOG"
  HEADLESS=0 xvfb-run -a node buff.mjs --count 1 --ref "$REF" --out "$OUT" \
    --proxy socks5://127.0.0.1:9050 --form-timeout 60000 --delay 200 >>"$LOG" 2>&1
  sleep 2
done
echo "[tor-loop] $(date) done: $(wc -l < "$OUT") acc" >>"$LOG"

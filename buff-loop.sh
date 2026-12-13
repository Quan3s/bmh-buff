#!/usr/bin/env bash
# Chạy buff liên tục tới khi đủ N account trong file OUT.
# Mỗi batch tự retry từng account; loop chỉ lo phần còn thiếu.
# Dùng: ./buff-loop.sh [N] [OUT]
set -u
cd "$(dirname "$0")"
N="${1:-100}"
OUT="${2:-accounts_100.txt}"
REF="${REF:-LMEAKK665B}"
LOG="${LOG:-/tmp/buff-loop.log}"
HOOK_HEALTH="${HOOK_HEALTH:-http://127.0.0.1:8080/health}"

touch "$OUT"
exec 9>/tmp/buff-loop.lock
flock -n 9 || { echo "đang có run khác giữ lock"; exit 1; }

last=0
stall=0
echo "[loop] $(date '+%F %H:%M:%S') start -> $N acc trong $OUT" | tee -a "$LOG"
while [ "$(wc -l < "$OUT")" -lt "$N" ]; do
  if ! curl -sf -m 10 "$HOOK_HEALTH" >/dev/null; then
    echo "[loop] mail hook không trả lời, chờ 30s" | tee -a "$LOG"
    sleep 30
    continue
  fi
  need=$((N - $(wc -l < "$OUT")))
  echo "[loop] $(date '+%H:%M:%S') cần thêm $need acc" | tee -a "$LOG"
  HEADLESS=0 xvfb-run -a node buff.mjs --count "$need" --ref "$REF" --provider hook \
    --mail-file "$PWD/mails.jsonl" --tor-rotate --tries 4 --otp-timeout 180000 \
    --delay 2000 --out "$OUT" >>"$LOG" 2>&1

  now=$(wc -l < "$OUT")
  if [ "$now" -le "$last" ]; then
    stall=$((stall + 1))
  else
    stall=0
  fi
  last=$now
  echo "[loop] $(date '+%H:%M:%S') tiến độ $now/$N (stall=$stall)" | tee -a "$LOG"
  if [ "$stall" -ge 5 ]; then
    echo "[loop] 5 batch không thêm acc, nghỉ 120s" | tee -a "$LOG"
    sleep 120
  fi
  if [ "$stall" -ge 10 ]; then
    echo "[loop] dừng: kẹt quá lâu, cần kiểm tra hook/worker/tor" | tee -a "$LOG"
    exit 2
  fi
  sleep 3
done
echo "[loop] $(date '+%F %H:%M:%S') DONE $(wc -l < "$OUT")/$N" | tee -a "$LOG"

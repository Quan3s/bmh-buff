#!/usr/bin/env bash
# Chạy buff đa luồng trong Xvfb (Turnstile cần browser headful).
# Ví dụ:
#   ./buff-multi.sh --count 100 --threads 4 --ref LMEAKK665B --out accounts_100.txt
# Log mặc định in ra stdout; đẩy vào file nếu muốn: ./buff-multi.sh ... >> /tmp/multi.log 2>&1
set -u
cd "$(dirname "$0")"
exec 9>/tmp/buff-multi.lock
flock -n 9 || { echo "đang có run đa luồng khác giữ lock"; exit 1; }
exec env HEADLESS=0 xvfb-run -a node buff-multi.mjs "$@"

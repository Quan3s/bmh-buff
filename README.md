# bmh-buff

Tool buff invite cho **BMH Cloud** (`cloud.bmhien.xyz`): mỗi lượt tự đăng ký 1 account mới với referral code, giải Turnstile, đọc OTP rồi xác minh email, lưu account.

## Kiến trúc nhận mail

Mặc định (`--provider ws`): không cần tunnel, không cần server trung gian.

```
BMH Cloud --OTP--> hquaml.de5.net (MX Cloudflare Email Routing)
                --> Cloudflare Worker snowy-cloud-f577 (src/index.js)
                --> Durable Object MailHub (/push)
                --> WebSocket wss://snowy-cloud-f577.qu4n5s.workers.dev/ws?key=...
                --> buff.mjs đọc OTP từ kết nối WS
```

- Worker xác thực client bằng `key` (API key), không cần `HOOK_URL`.
- Không có client WS online thì mail bị bỏ — buff.mjs mở WS trước khi submit form.
- Kiểu cũ (`--provider hook`) vẫn dùng được: Worker đẩy về `$HOOK_URL` → `mail-server.mjs` → `mails.jsonl`.

## Cài đặt

```bash
npm install
# Chrome: tool tự tìm Chromium của Playwright (~/.cache/ms-playwright),
# hoặc truyền --browser /đường/dẫn/chrome
# Turnstile cần browser headful:
sudo apt-get install -y xvfb
# Xoay IP bằng Tor (khuyến nghị vì BMH rate-limit theo IP):
sudo apt-get install -y tor
```

## Chạy

```bash
# buff (mặc định dùng WebSocket hub, không cần tunnel)
HEADLESS=0 xvfb-run -a node buff.mjs --count 5 --ref LMEAKK665B --tor-rotate
```

Kiểu mail hook cũ (cần tunnel + mail-server):

```bash
HOOK_SECRET=ctvmhook2026 node mail-server.mjs
./cloudflared tunnel --url http://127.0.0.1:8080   # rồi set HOOK_URL của Worker = https://<tunnel>/hook
HEADLESS=0 xvfb-run -a node buff.mjs --count 5 --ref LMEAKK665B --provider hook --tor-rotate
```

`HEADLESS=0` + Xvfb là bắt buộc để qua Cloudflare Turnstile ổn định. Tool dùng `rebrowser-puppeteer-core` (vá leak CDP) và tự click checkbox Turnstile khi widget hiện ra.

### Chạy N account liên tục

```bash
./buff-loop.sh 100 accounts_100.txt
# loop tự chạy từng batch cho tới khi đủ 100, dừng nếu kẹt 10 batch liền
# log: /tmp/buff-loop.log
```

### Chạy đa luồng

```bash
./buff-multi.sh --count 100 --threads 4 --ref LMEAKK665B --out accounts_100.txt
```

- Mỗi lane là 1 process `buff.mjs` riêng: Tor SOCKS port riêng (mặc định 9051..9051+N-1), DataDirectory riêng, Chrome riêng, tự xoay exit mỗi account.
- `--count` là **tổng** số account muốn có trong file OUT; orchestrator đếm file rồi chạy bù từng vòng.
- Các lane cùng append vào 1 file (an toàn với `O_APPEND`), log gộp có prefix `[L1] [L2] ...`.
- Tự kiểm tra mail hook trước mỗi vòng; hook chết thì dừng chờ.
- Tuỳ chọn thêm: `--port-base 9061`, `--max-rounds 60`, `--stall-limit 5`, `--health http://127.0.0.1:8080/health`.


## Options

| Flag | Mặc định | Ý nghĩa |
|---|---|---|
| `--count` | 1 | số account cần tạo |
| `--ref` | `LMEAKK665B` | referral code |
| `--provider` | `ws` | `ws` (WebSocket hub), `hook` (đọc mails.jsonl) hoặc `tempmail` |
| `--ws-url` | `wss://snowy-cloud-f577.qu4n5s.workers.dev/ws` | WebSocket của Worker |
| `--ws-key` | `asynctas` (hoặc env `WS_KEY`) | API key kết nối WS |
| `--domain` | `hquaml.de5.net` | domain nhận mail |
| `--mail-file` | `mails.jsonl` | file mail hook ghi ra |
| `--out` | `accounts.txt` | file lưu `email|password` |
| `--proxy` | | proxy cho browser (vd `socks5://ip:1080`) |
| `--proxy-file` | | danh sách proxy, mỗi lượt dùng 1 con tiếp theo |
| `--tor-rotate` | off | đổi Tor exit + mở lại browser mỗi lượt (`socks5://127.0.0.1:9050`) |
| `--tor-port` | `9050` | port SOCKS của Tor |
| `--tries` | 4 | số lần thử lại mỗi account (Turnstile / register / OTP lỗi) |
| `--otp-timeout` | 240000 | thời gian chờ OTP (ms) |
| `--reg-timeout` | 60000 | thời gian chờ response `/api/register` (ms) |
| `--delay` | 3000 | nghỉ giữa các account (ms) |
| `--restart-every` | 1 | mở lại browser sau mỗi N account |
| `--browser` | auto | đường dẫn Chrome/Chromium |

## Ghi chú

- Account tạo ra được 3 welcome credits + referral cho chủ code.
- Code xác minh hết hạn sau 10 phút; tool đọc mail ngay khi tới (OTP thường về trong ~5–10 giây).
- `--tor-rotate` restart Tor mỗi lượt; exit mới + browser mới để tránh rate-limit/Turnstile kẹt.
- Nếu tunnel đổi URL, phải update secret `HOOK_URL` của Worker. Với run dài nên dùng tunnel có domain cố định (ngrok static domain / cloudflared named tunnel).
- `--provider tempmail` cần `--tempmail-domain <domain có MX>` và domain đó không bị BMH chặn; mặc định để trống.

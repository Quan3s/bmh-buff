# bmh-buff

Tool buff invite cho **BMH Cloud** (`cloud.bmhien.xyz`): mỗi lượt tự đăng ký 1 account mới với referral code, đọc OTP qua mail hook, xác minh email, lưu account.

## Kiến trúc nhận mail

```
BMH Cloud --OTP--> hquaml.de5.net (MX Cloudflare Email Routing)
                --> Cloudflare Email Worker (forward)
                --> POST /hook  (mail-server.mjs trên VM)
                --> buff.mjs đọc file mails.jsonl
```

- `mail-server.mjs`: HTTP + WebSocket server, nhận `{from,to,raw}` từ worker, lưu `mails.jsonl` và broadcast WS.
- Worker Cloudflare cần 2 secret: `HOOK_URL=https://<public-domain>/hook`, `HOOK_SECRET=<chuỗi bí mật>`.

## Chạy

```bash
npm install
# 1) mail hook server (cần port public, ví dụ 8080)
HOOK_SECRET=ctvmhook2026 node mail-server.mjs

# 2) buff
HEADLESS=0 xvfb-run -a node buff.mjs --count 5 --ref LMEAKK665B
```

`HEADLESS=0` + Xvfb là bắt buộc để qua Cloudflare Turnstile ổn định.

## Options

| Flag | Mặc định | Ý nghĩa |
|---|---|---|
| `--count` | 1 | số account cần tạo |
| `--ref` | `LMEAKK665B` | referral code |
| `--domain` | `hquaml.de5.net` | domain nhận mail (phải có MX tới worker) |
| `--mail-file` | `/app/vmos/mails.jsonl` | file mail hook ghi ra |
| `--out` | `accounts.txt` | file lưu `email|password` |
| `--proxy` | | proxy cho browser (vd `socks5://ip:1080`) |
| `--proxy-file` | | danh sách proxy, mỗi lượt dùng 1 con tiếp theo |
| `--delay` | 3000 | nghỉ giữa các lượt (ms) |

## Đổi IP mỗi lần buff

Truyền `--proxy-file proxies.txt` (mỗi dòng 1 proxy). Tool sẽ mở lại browser với proxy tiếp theo cho mỗi lượt.

> Proxy free chết liên tục và Cloudflare Turnstile có thể chặn proxy xấu. Nếu proxy fail, tool log lỗi và tiếp tục lượt sau.

## Ghi chú

- Account tạo ra được 3 welcome credits + referral cho chủ code.
- Code xác minh hết hạn sau 10 phút; tool đọc mail ngay khi tới.

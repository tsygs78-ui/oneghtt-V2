# ONNIGHTT V2

## Chạy local
- Node.js 20.x (đã ghim Node 20 để tương thích better-sqlite3)
- `npm install`
- Thiết lập `SESSION_SECRET`, `BANK_ENCRYPTION_KEY` (64 ký tự hex), `ADMIN_USERNAME`, `ADMIN_PASSWORD`
- `npm start`

## Trang riêng
- `/login.html`, `/register.html`, `/forgot.html`
- `/home.html`, `/vote.html`, `/vote-group.html?group=1|2|3`
- `/cities.html`, `/cinema.html`, `/cinema-item.html?id=...`, `/account.html`
- `/admin.html` và các trang `admin-*.html`

Mỗi URL chỉ hiển thị nội dung của trang đó; menu thành viên cố định ở cạnh dưới. API dùng Express + SQLite. Không đưa khóa bí mật vào GitHub.

## Lưu ý triển khai
Cấu hình biến môi trường trên Render. SQLite cần persistent disk được gắn vào `DATA_DIR`; nếu không, dữ liệu có thể mất khi deploy/restart. `BANK_ENCRYPTION_KEY` phải giữ ổn định để giải mã dữ liệu ngân hàng đã lưu.

# Bonglaicat

## Chạy local
- Node.js 20.x (đã ghim Node 20 để tương thích better-sqlite3)
- `npm install`
- Bắt buộc thiết lập `SESSION_SECRET` (chuỗi ngẫu nhiên dài, ổn định qua các lần deploy; server production sẽ không khởi động nếu thiếu), `BANK_ENCRYPTION_KEY` (64 ký tự hex, phải giữ nguyên), `ADMIN_USERNAME`, `ADMIN_PASSWORD`
- `npm start`

## Trang riêng
- `/login.html`, `/register.html`, `/forgot.html`
- `/home.html`, `/vote.html`, `/vote-group.html?group=1|2|3`
- `/cities.html`, `/cinema.html`, `/cinema-item.html?id=...`, `/account.html`
- `/admin.html` và các trang `admin-*.html`

Mỗi URL chỉ hiển thị nội dung của trang đó; menu thành viên cố định ở cạnh dưới. API dùng Express + SQLite. Không đưa khóa bí mật vào GitHub.

## Lưu ý triển khai
Cấu hình biến môi trường trên Render. SQLite và session cần persistent disk được gắn vào `DATA_DIR`; nếu không, dữ liệu có thể mất khi deploy/restart. Trên Render, giữ nguyên `DATA_DIR`, `SESSION_SECRET` và `BANK_ENCRYPTION_KEY` qua các lần cập nhật. `BANK_ENCRYPTION_KEY` phải giữ ổn định để giải mã dữ liệu ngân hàng đã lưu.


## Cấu hình Render (bổ sung)

- `SESSION_SECRET`: phải có ít nhất 32 ký tự trong môi trường production. Nếu Render đã có biến này, hãy sửa giá trị của biến hiện có, không tạo biến trùng tên.
- `BANK_ENCRYPTION_KEY`: giữ nguyên khóa 64 ký tự hex đang dùng để mã hóa dữ liệu ngân hàng; không tự ý thay khóa trên hệ thống đang có dữ liệu.
- `render.yaml` khai báo `SESSION_SECRET` bằng `generateValue: true` cho dịch vụ mới. Với dịch vụ đã tồn tại, kiểm tra mục Environment trong Render và bảo đảm chỉ có một biến `SESSION_SECRET`.

## Điều hướng Admin

Các trang `/admin*.html` dùng thanh điều hướng Admin riêng. Menu thành viên không được hiển thị trong khu vực Admin; liên kết “Về trang thành viên” đưa Admin về trang thành viên. API quản trị tiếp tục được bảo vệ ở máy chủ bằng middleware `requireAdmin`.


## Phân quyền Admin

Tài khoản Admin chủ sở hữu được xác định bằng `ADMIN_USERNAME` trên máy chủ (hoặc Admin đầu tiên trong cơ sở dữ liệu nếu biến này chưa khớp tài khoản nào). Chỉ chủ sở hữu mới có thể cấp, chỉnh sửa và thu hồi vai trò Admin. Các quyền quản trị được kiểm tra ở máy chủ theo từng nhóm chức năng.

## Sao lưu Google Drive

Xem `GOOGLE-DRIVE-BACKUP.md`. Cấu hình `BACKUP_TOKEN` riêng trên Render và trong Apps Script Script Properties. Sao lưu tự động mỗi ngày tạo tệp ZIP mới trong thư mục Drive; giữ riêng `SESSION_SECRET` và `BANK_ENCRYPTION_KEY`.

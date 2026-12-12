# ONNIGHTT v2

Bộ mã nguồn khởi đầu cho website ONNIGHTT: giao diện đen/xanh neon, tài khoản có mã mời, ví tiền và ví điểm riêng, Vote trừ điểm, yêu cầu nạp/rút, lịch sử, báo lỗi và trang quản trị.

## Chạy thử trên máy tính

1. Cài Node.js 20 trở lên.
2. Giải nén ZIP, mở Terminal tại thư mục có `package.json`.
3. Chạy `npm install`.
4. Tạo các biến môi trường như phần dưới.
5. Chạy `npm start`, sau đó mở `http://localhost:3000`.

## Biến môi trường cần đặt trên Render

- `NODE_ENV=production`
- `PORT=10000` (Render thường tự cấp PORT; có thể bỏ)
- `SESSION_SECRET`: chuỗi ngẫu nhiên dài, không dùng mật khẩu nơi khác.
- `ADMIN_USERNAME`: tên đăng nhập Admin.
- `ADMIN_PASSWORD`: mật khẩu Admin mạnh, tối thiểu 14 ký tự.
- `ADMIN_EMAIL`: email quản trị.
- `BANK_ENCRYPTION_KEY`: đúng 64 ký tự hex (32 byte), dùng mã hóa thông tin ngân hàng.
- `DATA_DIR=/var/data`

Không gửi các giá trị bí mật này qua chat. Hãy tự tạo và nhập trực tiếp trong Render.

## Deploy Render

- Tạo Web Service từ repository GitHub mới.
- Root Directory: để trống nếu `package.json` ở thư mục gốc repository.
- Build Command: `npm install`
- Start Command: `npm start`
- Thêm Persistent Disk, mount path `/var/data`, tối thiểu 1 GB.
- Thêm các biến môi trường ở trên.
- Deploy, sau đó mở URL Render.

Nếu không gắn Persistent Disk, dữ liệu SQLite có thể mất khi dịch vụ được triển khai lại. Hãy sao lưu dữ liệu định kỳ.

## Quy tắc số dư

- Ví tiền và ví điểm là hai số dư độc lập.
- Tỷ lệ quy đổi nạp điểm: 1.000 VNĐ = 1.000 điểm.
- Khi Vote: nhập số tiền VNĐ, hệ thống yêu cầu số điểm bằng đúng số tiền đó và trừ điểm khi xác nhận.
- Vote không tự tạo tiền thưởng hoặc cam kết lợi nhuận.
- Nạp điểm chỉ được cộng sau khi Admin xác minh tiền đã nhận.
- Rút tiền chỉ trừ ví tiền khi Admin xác nhận đã chuyển tiền thực tế.
- Không có kết nối ngân hàng tự động.

## Mã mời

Admin đăng nhập, vào phần Mã mời để tạo mã. Người đăng ký phải nhập mã còn hiệu lực. Mỗi mã mặc định dùng một lần.

## Lưu ý trước khi vận hành thật

Đây là bộ mã nguồn khởi đầu cần được kiểm thử, rà soát bảo mật và cấu hình pháp lý trước khi công khai. Không có hệ thống nào bảo đảm "bảo mật tuyệt đối". Không đăng tải nội dung xâm phạm bản quyền; chỉ sử dụng ảnh/video mà bạn có quyền sử dụng. Admin phải xác minh thủ công các khoản tiền.

# ONNIGHTT V2 — responsive và rà soát các điểm chưa đạt

## Đã chỉnh trong lượt này
- Bổ sung breakpoint riêng cho điện thoại nhỏ (320–360 px), điện thoại phổ thông (tới 650 px), tablet/iPad (651–1024 px) và desktop (từ 1025 px).
- Điều chỉnh khung đăng nhập/đăng ký theo từng kích thước; trên iPhone và Android, trường nhập dùng cỡ chữ 16 px để tránh Safari tự phóng to khi focus.
- Tăng vùng chạm tab, nút và thanh điều hướng; thêm safe-area cho thiết bị có tai thỏ/thanh home.
- Giữ bố cục đăng nhập/đăng ký hai tab trong một thẻ; bỏ dòng tagline giới thiệu phụ khỏi thẻ xác thực.
- Bổ sung quy tắc chống tràn ngang, ảnh/video co theo chiều rộng, và focus-visible cho bàn phím.
- Xóa nhánh duyệt nạp tiền còn sót trong endpoint Admin; API yêu cầu mới chỉ chấp nhận rút tiền. Không xóa bảng, số dư, ledger hay bản ghi yêu cầu cũ. Admin overview chỉ lấy yêu cầu rút tiền.
- Bắt buộc có `SESSION_SECRET` ở production; cấu hình Render hiện đã sinh giá trị này tự động.
- Cập nhật README về biến môi trường và lưu trữ persistent disk.

## Kiểm tra đã chạy
- `node --check server.js`: đạt.
- `node --check public/app.js`: đạt.
- Phân tích cú pháp 22 trang HTML: đạt.
- 22/22 trang có viewport meta.
- Dấu ngoặc CSS cân bằng.
- Xác nhận nhánh Admin approve deposit đã được gỡ; API rút tiền vẫn còn.
- ZIP được kiểm tra bằng `unzip -t`.

## Chưa thể xác nhận trong môi trường này
- Chưa cài được dependencies / chưa khởi động server; chưa chạy test end-to-end với SQLite.
- Chưa mở trình duyệt thật để chụp và so sánh trực quan ở từng viewport iPhone, Android, iPad và desktop. CSS responsive đã được bổ sung nhưng hiển thị cuối cùng còn phụ thuộc trình duyệt, nội dung Admin và dữ liệu thật.
- Chưa thử đăng nhập bằng tài khoản production, rút tiền, Vote, upload media hoặc kiểm tra dữ liệu sau restart.

## Lưu ý triển khai an toàn
- Sao lưu SQLite trước khi thay ZIP. Không xóa hoặc tạo database mới.
- Giữ nguyên `DATA_DIR`, `SESSION_SECRET` và `BANK_ENCRYPTION_KEY` đang dùng trên Render. Không tạo khóa ngân hàng mới nếu đã có dữ liệu ngân hàng mã hóa.
- Render YAML có `SESSION_SECRET` generateValue và persistent disk mount tại `DATA_DIR`.

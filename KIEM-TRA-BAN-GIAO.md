# ONNIGHTT V2 — trạng thái kiểm tra bản bàn giao

## Đã kiểm tra tĩnh
- `node --check server.js`: đạt.
- `node --check public/app.js`: đạt.
- Kiểm tra cú pháp cấu trúc 22 trang HTML: đạt.
- Kiểm tra ZIP sau đóng gói (`unzip -t`): đạt.

## Hạng mục giao diện vừa cập nhật
- Trang Vote: ba thẻ Vote 1/2/3 nằm phía trên; khối thống kê được chuyển xuống dưới ba thẻ. Tăng hiệu ứng chiều sâu, ánh sáng và biểu tượng cho ba thẻ cùng bốn lựa chọn Sexy/Lady/Great/Cool.
- Trang đăng nhập/đăng ký: tinh chỉnh thẻ chung hai tab, viền, nền kính, nút và trường nhập theo phong cách xanh đen-cyan sang trọng, ưu tiên màn hình điện thoại.
- Trang Tỉnh thành: thêm bản đồ Việt Nam minh họa có hiệu ứng nổi, 34 điểm chọn tỉnh/thành, liên kết mỗi điểm tới chi tiết và giữ bộ lọc/danh sách 34 tỉnh.

## Chưa xác nhận hoạt động thực tế
- Chưa chạy được `npm install` trong môi trường kiểm tra do quá thời gian chờ; vì vậy chưa khởi động được server để kiểm thử API và SQLite end-to-end.
- Chưa kiểm thử thực tế đăng nhập/đăng ký, phiên đăng nhập, rút tiền, đổi mật khẩu, Admin và Vote trên trình duyệt.
- Bản cập nhật giao diện đã có bản đồ Việt Nam minh họa dạng nổi 3D với 34 điểm chọn tỉnh/thành và liên kết sang trang chi tiết; hình bản đồ hiện chưa thể hiện ranh giới hành chính chính xác từng tỉnh.
- Chức năng nạp mới đã được ngừng ở luồng duyệt yêu cầu; cần rà soát thêm toàn bộ endpoint và dữ liệu cũ trước khi xác nhận đã loại bỏ triệt để. Không xóa bảng/dữ liệu lịch sử.

## Lưu ý bảo toàn dữ liệu
- Không chạy lệnh xóa database hoặc reset dữ liệu khi triển khai.
- Sao lưu file SQLite và biến môi trường trước khi cập nhật production.

**Kết luận:** Đây là gói mã nguồn đầy đủ của phiên bản đang có để tiếp tục triển khai/kiểm thử, chưa phải bản đã được nghiệm thu hoàn chỉnh hoặc bảo đảm chạy ổn định production.

## Bổ sung tối ưu responsive và bảo mật (2026-12-14)
- Thêm lớp CSS responsive cuối cùng cho điện thoại nhỏ/lớn, tablet, laptop, desktop và màn hình ngang; hỗ trợ safe-area trên iPhone.
- Ô nhập đăng nhập/đăng ký dùng cỡ chữ 16px để tránh Safari iPhone tự phóng to khi focus.
- Điều chỉnh khung đăng nhập linh hoạt, tab và nút có vùng chạm lớn hơn.
- Chuẩn hóa kích thước thẻ tài khoản, lưới Admin và thanh điều hướng theo viewport.
- Bỏ thanh điều hướng thành viên khỏi các trang Admin để tách riêng khu vực quản trị.
- Bắt buộc SESSION_SECRET tối thiểu 32 ký tự khi chạy production; render.yaml đã có generateValue=true.
- Xác nhận frontend không còn chuỗi/biểu mẫu nạp tiền; backend vẫn giữ chốt từ chối duyệt yêu cầu nạp cũ để không thể ghi tăng số dư từ giao dịch lịch sử.
- Kiểm tra cú pháp Node.js và phân tích cấu trúc 22 trang HTML. Chưa kiểm thử E2E với DB thật hoặc trình duyệt iOS/Android vật lý.


## Bản hoàn thiện điều hướng Admin (2026-12-14)
- Tạo thanh điều hướng Admin dùng chung trên trang tổng quan và toàn bộ trang `admin-*`: Tổng quan, Thành viên, Quản lý điểm, Yêu cầu rút, Vote, Hình ảnh & nội dung, Tỉnh thành, Rạp phim, Báo lỗi, Thông báo & hỗ trợ, Mã giới thiệu.
- Máy tính: thanh điều hướng dạng sidebar cố định; iPad/tablet và điện thoại: menu cuộn ngang gọn, có nút Trang thành viên và Đăng xuất.
- Các trang Admin không hiển thị menu thành viên; logo trong khu vực Admin dẫn về bảng điều khiển Admin.
- Đăng nhập tài khoản Admin chuyển thẳng vào `/admin.html`; tài khoản thành viên chuyển đến `/home.html`.
- API quản trị vẫn được bảo vệ bằng `requireAdmin`; không thay thế kiểm tra máy chủ bằng ẩn giao diện.
- Loại bỏ nhánh xử lý duyệt nạp tiền ở endpoint Admin. Endpoint chỉ xử lý yêu cầu rút tiền. Không xóa bảng `requests`, `ledger`, số dư, hoặc bản ghi cũ trong SQLite.
- Gỡ các quy tắc CSS nạp tiền cũ không còn được sử dụng.

## Kiểm thử của gói này
- `node --check server.js`: đạt.
- `node --check public/app.js`: đạt.
- Phân tích cấu trúc HTML: 22/22 trang đạt.
- Kiểm tra tất cả trang Admin đều có `data-protected="1"`: đạt.
- Kiểm tra menu thành viên không xuất hiện trong HTML Admin: đạt.
- Kiểm tra không còn xử lý nạp tiền trong `server.js` hoặc giao diện: đạt (các bản ghi lịch sử trong SQLite vẫn được giữ nguyên khi chạy trên dữ liệu hiện có).
- Chưa chạy kiểm thử trình duyệt thực tế trên iPhone/Android/iPad/PC và chưa chạy kiểm thử API/SQLite end-to-end trong môi trường này. Vì vậy đây là kết quả kiểm tra mã tĩnh, không phải xác nhận nghiệm thu production.

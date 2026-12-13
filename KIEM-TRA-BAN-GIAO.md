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

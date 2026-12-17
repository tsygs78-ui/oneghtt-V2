# Sao lưu Bonglaicat-V2 lên Google Drive

## Phạm vi sao lưu

Endpoint `GET /api/backup/export` tạo một tệp ZIP gồm:
- `database/onnightt.sqlite`: bản sao nhất quán của SQLite chính, dùng API backup trực tuyến của better-sqlite3.
- `database/sessions.sqlite`: bản sao cơ sở dữ liệu phiên đăng nhập (nếu tồn tại).
- `uploads/`: ảnh và video người dùng đã tải lên (nếu thư mục tồn tại).
- `manifest.json`: thời điểm và danh sách thành phần được đưa vào bản sao.

Tệp môi trường, mật khẩu, `SESSION_SECRET` và `BANK_ENCRYPTION_KEY` **không được đưa vào ZIP**.

## 1. Cấu hình Render

Trong đúng Web Service đang chạy website, mở **Environment** và thêm:

- Key: `BACKUP_TOKEN`
- Value: một chuỗi ngẫu nhiên mạnh, tối thiểu 64 ký tự hex.

Tạo token bằng trình quản lý mật khẩu hoặc công cụ tạo mật khẩu an toàn. Không đưa token vào GitHub, không gửi token trong tin nhắn và không dùng lại mật khẩu đăng nhập. Lưu token để nhập vào Apps Script ở bước 2.

Chỉ sau khi nhánh thay đổi được triển khai, endpoint mới hoạt động. Không thay đổi `DATA_DIR`, `SESSION_SECRET`, `BANK_ENCRYPTION_KEY` hoặc cấu hình Disk để thiết lập backup.

## 2. Google Apps Script

Mở dự án Apps Script có quyền ghi vào thư mục Drive đích. Đặt múi giờ dự án là **Asia/Ho_Chi_Minh** để tên file dùng giờ Việt Nam. Trong **Project Settings → Script Properties**, thêm:

- Property: `BACKUP_TOKEN`
- Value: token đã cấu hình trong Render.

Dán mã sau vào Apps Script (thay `FOLDER_ID` bằng ID thư mục Drive của bạn):

\`\`\`javascript
const FOLDER_ID = "16uec8-AKByFpRbUe6HRYOwapus60lgOr";
const BACKUP_URL = "https://oneghtt-v2.onrender.com/api/backup/export";
const BACKUP_PREFIX = "Bonglaicat_BACKUP_";

function backupWebsiteToDrive() {
  const token = PropertiesService.getScriptProperties().getProperty("BACKUP_TOKEN");
  if (!token) throw new Error("Chưa cấu hình BACKUP_TOKEN trong Script Properties.");

  const response = UrlFetchApp.fetch(BACKUP_URL, {
    method: "get",
    headers: { Authorization: "Bearer " + token },
    muteHttpExceptions: true
  });

  if (response.getResponseCode() !== 200) {
    throw new Error("Sao lưu thất bại. HTTP " + response.getResponseCode()
      + ": " + response.getContentText().slice(0, 300));
  }

  const stamp = Utilities.formatDate(new Date(), "Asia/Ho_Chi_Minh", "yyyy-MM-dd_HH-mm-ss");
  const blob = response.getBlob().setName(BACKUP_PREFIX + stamp + ".zip");
  const folder = DriveApp.getFolderById(FOLDER_ID);

  // Tạo và xác nhận file mới trước; chỉ xóa các bản backup cũ do script này tạo.
  const newFile = folder.createFile(blob);
  if (!newFile || newFile.getSize() <= 0) {
    throw new Error("File backup mới không hợp lệ; giữ nguyên các bản cũ.");
  }

  const oldFiles = folder.getFiles();
  while (oldFiles.hasNext()) {
    const file = oldFiles.next();
    if (file.getId() !== newFile.getId()
        && file.getName().startsWith(BACKUP_PREFIX)
        && file.getName().endsWith(".zip")) {
      file.setTrashed(true);
    }
  }

  Logger.log("Đã sao lưu: " + newFile.getName() + " (" + newFile.getSize() + " bytes)");
}
\`\`\`

Chạy `backupWebsiteToDrive` thủ công mỗi khi muốn sao lưu và cấp quyền Google khi được hỏi. Script sẽ tạo ZIP mới trước, sau đó chuyển các ZIP cũ có tiền tố `Bonglaicat_BACKUP_` vào thùng rác; các tệp khác trong thư mục Drive được giữ nguyên. Kiểm tra **Executions** trong Apps Script nếu có lỗi, rồi mở thư mục Drive xác nhận chỉ còn bản ZIP mới nhất, dung lượng lớn hơn 0 và mở được. Không chia sẻ thư mục này công khai vì ZIP chứa dữ liệu thành viên và phiên đăng nhập.

## 3. Bảng điều khiển Admin

Trong website, mở **Admin → Sao lưu dữ liệu** để xem dung lượng database, số lượng ảnh/video, trạng thái cấu hình `BACKUP_TOKEN` và tải bản ZIP thủ công. Trang này không tự kết nối Google Drive; Apps Script là phần tạo lịch và ghi tệp vào Drive.

## 4. Lưu ý quan trọng

- Endpoint chỉ cho phép truy cập khi có Bearer token hợp lệ; không mở công khai dữ liệu.
- ZIP có chứa cơ sở dữ liệu phiên đăng nhập (`sessions.sqlite`); chỉ lưu trong thư mục Drive riêng tư, không bật chia sẻ công khai và chỉ cấp quyền cho tài khoản tin cậy.
- Nếu token chưa được cấu hình hoặc sai, endpoint trả về HTTP 401.
- Script chỉ xóa các ZIP cũ do chính nó tạo (tên bắt đầu bằng `Bonglaicat_BACKUP_`); không xóa file khác trong thư mục.
- Sao lưu chỉ chụp dữ liệu mà tiến trình Render hiện tại đang nhìn thấy. Nếu dữ liệu đã mất trước lần sao lưu đầu tiên thì bản sao không thể khôi phục phần đã mất.
- Ảnh/video lớn có thể vượt giới hạn thời gian hoặc bộ nhớ của Apps Script. Hãy thử sao lưu thủ công trước; nếu ZIP lớn, cần chuyển sang phương án truyền trực tiếp/đồng bộ khác.
- Giữ an toàn `BANK_ENCRYPTION_KEY` riêng biệt. Không có khóa này, thông tin ngân hàng đã mã hóa trong SQLite không thể giải mã.
- Không xóa bản dữ liệu gốc và không thử khôi phục đè lên website đang chạy trong quá trình kiểm tra.

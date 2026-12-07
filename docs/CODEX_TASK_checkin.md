# Codex task · Bật Check-in ảnh (Google Drive) cho Apps Script

Trang cưới đã có giao diện **Check-in chụp ảnh** (mục Sổ lưu bút, link thẳng `/#checkin`).
Ảnh gửi tới **cùng web app** với sổ lời chúc (`PUBLIC_WISHES_ENDPOINT`), nên **không đổi URL, không đổi biến môi trường**.
Chỉ cần cập nhật code Apps Script và cấp thêm quyền Google Drive.

## Đã có trong repo
- `apps-script/Code.js`: thêm `setupCheckin()`, `doGet?type=checkins`, `doPost {type:'checkin'}`, cache 10 giây cho GET.
- `apps-script/appsscript.json`: thêm scope `https://www.googleapis.com/auth/drive`.

## Các bước
1. `cd apps-script && clasp push -f`
2. Mở trình sửa: `clasp open` → chọn hàm **`setupCheckin`** → **Run** → **[CẦN NGƯỜI]** đồng ý cấp quyền Google Drive.
   Kết quả: trang tính **Check-in** trong Google Sheet sổ lời chúc + thư mục Drive **"Thiệp cưới Đông & Châu · Check-in"**.
3. Cập nhật bản triển khai **đang dùng** (giữ nguyên URL `/exec`):
   `clasp deployments` → lấy `DEPLOYMENT_ID` của web app hiện tại →
   `clasp deploy -i <DEPLOYMENT_ID> -d "check-in anh"`
   (KHÔNG tạo deployment mới, nếu không URL sẽ đổi.)
4. Kiểm tra:
   - `curl -sL "<URL>/exec?type=checkins"` → `{"ok":true,"checkins":[]}`
   - `curl -sL "<URL>/exec"` → vẫn trả `{"ok":true,"wishes":[...]}` như cũ.
   - Trên trang thật: Sổ lưu bút → **Check-in chụp ảnh** → chụp → viết vài dòng → **Đăng ảnh** → ảnh hiện ở **Góc check-in**,
     file nằm trong thư mục Drive, có 1 hàng trong trang tính Check-in. Bỏ tick cột **Hiện** → ảnh biến mất khỏi trang (sau ≤ 30 giây).
   - Xoá ảnh/hàng thử sau khi kiểm tra.

## Ghi chú
- Ảnh được trang web nén sẵn (≤ 1280px, JPEG, thường 150–400KB); máy chủ từ chối ảnh > 2MB.
- File ảnh được đặt "Bất kỳ ai có đường liên kết đều xem được" để trang cưới hiển thị được.
- Tài khoản Google Workspace có thể chặn chia sẻ công khai → dùng tài khoản Gmail cá nhân để triển khai.

# Kịch bản kiểm thử dự án Xe Chuyên Dụng

## 1. Mục tiêu và phạm vi

Tài liệu này là checklist kiểm thử cho client Next.js, server NestJS và
PostgreSQL. Tập trung vào luồng người dùng, quyền truy cập, dữ liệu và các
đường tích hợp; không thay thế test tự động, kiểm thử tải hay đánh giá bảo mật.

Client `client/` (nhánh `main`) là ứng viên production hiện tại và có bộ
Playwright gồm luồng 2FA. `client-redesign/` là worktree riêng của nhánh
`feature/admin-dashboard-v2`; chạy test tại worktree đó nếu cần nghiệm thu nhánh
dashboard, không suy luận kết quả của nhánh này từ `client/`.

## 2. Điều kiện an toàn trước khi test

- Chỉ dùng database riêng cho test, đã chạy migrations. **Không dùng database
  production, bản sao có dữ liệu khách hàng hoặc URL Render đang phục vụ thật.**
- Với integration test, `TEST_DATABASE_URL` phải khác `DATABASE_URL`; tên
  database phải chứa `test`. Guard trong test sẽ từ chối các cấu hình không đạt.
- Playwright tạo, sửa và xóa dữ liệu qua API thật. Trỏ `CONTENT_API_URL` tới
  API local dùng database test. Không đặt `E2E_BASE_URL` trỏ đến production.
- Dùng tài khoản test riêng; không dùng tài khoản nhân viên hoặc tài khoản
  admin production. Test 2FA tạo secret/mã khôi phục; không đưa chúng vào log,
  ticket hoặc kho mã nguồn.
- Nhiều kịch bản tự dọn bản ghi sau khi chạy thành công. Nếu test bị ngắt giữa
  chừng, tìm các bản ghi có hậu tố `runId`/`E2E` trong database test rồi dọn thủ
  công theo quy trình của nhóm.
- Chạy test trên đúng worktree/branch. Hai client có dependency graph khác
  nhau; cài dependency bằng `npm ci` trong chính thư mục cần kiểm thử.

## 3. Mức ưu tiên

- **P1 — bắt buộc trước release:** smoke, nội dung public, gửi liên hệ, đăng
  nhập/2FA, phân quyền và migrations.
- **P2 — nên chạy trước release:** CRUD, hộp thư liên hệ, quản lý phiên/tài
  khoản, dashboard, audit và cleanup.
- **P3 — kiểm thử theo thay đổi:** lọc/sắp xếp, bulk action, CORS, truy vấn
  thống kê và khả năng truy cập biểu đồ.

## 4. Kịch bản chức năng

| ID | Ưu tiên | Kịch bản và bước chính | Kết quả mong đợi |
| --- | --- | --- | --- |
| ST-01 | P1 | Mở trang chủ, danh sách xe, bài viết, chính sách và trang pháp lý; mở một chi tiết đã xuất bản. | Trang tải được; dữ liệu public chỉ gồm nội dung đã xuất bản; không lộ lỗi nội bộ khi API unavailable. |
| ST-02 | P1 | Truy cập URL `/admin` khi chưa đăng nhập; thử mở trang admin khác. | Chuyển tới trang đăng nhập; nội dung quản trị không được render cho khách chưa xác thực. |
| ST-03 | P1 | Đăng nhập bằng mật khẩu hợp lệ rồi nhập TOTP hiện tại; thử mã sai và mã TOTP đã dùng. | Mã đúng tạo phiên; mã sai hoặc replay bị từ chối; challenge không tạo phiên admin trước khi xác minh. |
| ST-04 | P1 | Tạo tài khoản mới, đăng nhập, thử vào trang quản trị trước khi bật 2FA; hoàn tất đăng ký TOTP. | Tài khoản mới bị giới hạn ở luồng setup 2FA; sau khi xác minh có thể dùng đúng các quyền của role. |
| ST-05 | P1 | Gửi form liên hệ hợp lệ; gửi lại với thiếu trường bắt buộc, consent không đồng ý hoặc honeypot có dữ liệu. | Yêu cầu hợp lệ được tiếp nhận; input không hợp lệ bị báo lỗi; honeypot không tạo liên hệ thật. |
| ST-06 | P2 | Admin tạo xe nháp, tìm/lọc, sửa, xuất bản rồi xóa; thử URL ảnh không an toàn và đóng form khi còn thay đổi chưa lưu. | Validation chặn URL không an toàn; bộ lọc giữ trạng thái; cảnh báo thay đổi chưa lưu; trạng thái public phản ánh đúng; xóa cần xác nhận. |
| ST-07 | P2 | Tạo bài viết có nhiều mục, thử lưu mục thiếu tiêu đề, đổi thứ tự, mở chi tiết rồi xóa. | Validation chỉ rõ mục lỗi; thứ tự/nội dung lưu đúng; chi tiết hiển thị đúng; xóa cần xác nhận. |
| ST-08 | P2 | Từ hộp thư, tìm liên hệ theo mã test, đổi trạng thái, lọc trạng thái mới và đã liên hệ, sau đó xóa. | Trạng thái chỉ lưu sau khi xác nhận; badge và bộ lọc cập nhật; PII không bị ghi vào URL tìm kiếm; xóa có xác nhận. |
| ST-09 | P1 | Tạo editor, đăng nhập ở browser context mới, thử mở trang quản lý tài khoản; admin khóa editor đang có phiên. | Editor không được quản lý tài khoản; khóa tài khoản thu hồi phiên ngay; admin không thể tự khóa hoặc khóa admin cuối cùng. |
| ST-10 | P2 | Đăng nhập vào tài khoản test bằng recovery code; thử dùng lại code; admin reset 2FA cho tài khoản đó. | Recovery code chỉ dùng một lần; số mã còn lại giảm; reset thu hồi phiên và bắt buộc đăng ký 2FA lại. |
| ST-11 | P2 | Tạo một số liên hệ test; mở dashboard, đổi khoảng thời gian, dùng tooltip bằng bàn phím và chuyển biểu đồ sang bảng. | Số liệu/nhãn thời gian tải; thao tác bàn phím hoạt động; bảng thay thế hiển thị dữ liệu tương ứng. |
| ST-12 | P2 | Xem phiên hiện tại, thu hồi một phiên khác; kiểm tra audit sau thao tác CRUD/quản lý tài khoản. | Phiên bị thu hồi không thể dùng lại; log ghi đúng actor/action/entity nhưng không chứa message hoặc số điện thoại liên hệ. |
| ST-13 | P3 | Tạo hai nội dung có tên khác nhau; sắp xếp, lọc, xuất bản hàng loạt và xóa hàng loạt. | Thứ tự và query URL nhất quán; bulk action chỉ thay đổi bản ghi cần thiết, báo số lượng và yêu cầu xác nhận khi phù hợp. |
| ST-14 | P3 | Gửi request API với origin Vercel allowlist, origin khác và preflight có `Authorization`. | Origin được phép nhận CORS header; origin không trong allowlist không được cấp quyền; preflight cho phép headers cần thiết. |
| ST-15 | P2 | Chạy integration test với database test trống; kiểm tra migration, contact CRUD/retention, session, rate limit và index tìm kiếm. | Migrations chạy tuần tự; dữ liệu/audit nhất quán; cleanup chỉ xóa dữ liệu quá hạn; test từ chối database không an toàn. |

## 5. Liên kết với test tự động hiện có

| Phạm vi | Test hiện có |
| --- | --- |
| Server HTTP, auth-required, validation, headers, request ID, CORS | `server/test/app.e2e-spec.ts` |
| PostgreSQL migrations, contact, retention, session, user, rate limit, search/index | `server/test/postgres.integration-spec.ts` và các integration specs cùng thư mục |
| Đăng nhập admin và 2FA | `client/e2e/auth.setup.ts`, `client/e2e/two-factor.spec.ts` |
| Xe, bài viết, liên hệ, dashboard, users, 2FA | `client/e2e/*.spec.ts` |
| Redirect/CSRF/allowlist và helper dashboard | `client/tests/*.test.ts` |

Các kịch bản CORS API được kiểm tra ở server E2E; browser E2E chủ yếu đi qua
Next.js BFF. Thay đổi trực tiếp luồng browser-to-API cần kiểm thử CORS riêng.

## 6. Lệnh chạy kiểm thử

Chạy ở thư mục repository tương ứng. Lệnh unit/e2e server:

```powershell
npm run lint
npm run build
npm test
npm run test:e2e
```

Integration test PostgreSQL chỉ chạy sau khi cấu hình hai database khác nhau,
riêng cho ứng dụng dev và test. Ví dụ biến dưới đây là placeholder, không phải
connection string dùng được:

```powershell
$env:DATABASE_URL = 'postgresql://USER:PASSWORD@HOST:5432/xe_dev'
$env:TEST_DATABASE_URL = 'postgresql://USER:PASSWORD@HOST:5432/xe_test'
$env:RUN_POSTGRES_INTEGRATION = 'true'
npm run test:integration
```

Client unit/build checks:

```powershell
npm run lint
npm run typecheck
npm test
npm run build
```

Để chạy Playwright, trước tiên khởi động server với `DATABASE_URL` trỏ tới
database test đã migrate và tài khoản admin test. Sau đó trong client:

```powershell
npm run build
$env:CONTENT_API_URL = 'http://127.0.0.1:4000/api/v1'
$env:E2E_ADMIN_USERNAME = 'e2e-admin'
$env:E2E_ADMIN_PASSWORD = '<mat-khau-test-rieng>'
npm run test:e2e
```

Playwright chạy Next production server ở cổng 3100 theo mặc định. Lần đầu trên
database mới, test setup đăng ký 2FA qua UI và lưu trạng thái xác thực dưới
`e2e/.auth/` (đã gitignore). Không commit các file này. Chi tiết vận hành theo
README của từng client.

## 7. Tiêu chí hoàn tất đợt kiểm thử

- Các test tự động thuộc phạm vi thay đổi đều pass; nếu có test skip, ghi rõ lý
  do và cách xác minh thay thế.
- P1 không còn lỗi mở; P2/P3 được ghi nhận với mức ảnh hưởng, cách tái hiện và
  nhánh/build bị ảnh hưởng.
- Xác nhận dữ liệu test không ghi vào production; dọn dữ liệu còn sót nếu test
  dừng giữa chừng.
- Ghi lại commit/branch, môi trường, lệnh chạy và kết quả. Không đưa secret,
  cookie, token hay thông tin liên hệ thật vào báo cáo.

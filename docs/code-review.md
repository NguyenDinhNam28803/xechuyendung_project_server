# Báo cáo code review dự án

> Snapshot: 2026-12-01. Đây là review tĩnh từ source, test/config và tài liệu
> trong workspace; không phải penetration test, load test hay xác nhận cấu hình
> production trên dashboard của Vercel/Render.

## 1. Phạm vi

- Client `main` và worktree `feature/admin-dashboard-v2`, đặc biệt luồng
  `CONTENT_API_URL`, BFF, cookie, proxy và dashboard.
- Server NestJS: bootstrap/HTTP, auth, 2FA, guards, rate limit, PostgreSQL,
  maintenance, nội dung, form liên hệ và các query helper.
- SQL migrations, README/deployment docs, CI workflows.

## 2. Tóm tắt

Kiến trúc có phân lớp rõ: Next.js BFF giữ token admin trong cookie HttpOnly;
NestJS thực thi auth/RBAC và giao dịch PostgreSQL. SQL dùng parameter binding,
sort/search có allowlist và hoạt động ghi chính thường gộp audit trong cùng
transaction. Không tìm thấy lỗi SQL injection rõ ràng trong các luồng đã xem.

Ưu tiên cao nhất là làm cho cấu hình/deployment docs thống nhất với topology
Vercel + Render và bảo đảm TOTP key có mặt trên đúng server. Chưa xác minh được
giá trị environment thực tế trên Vercel/Render hoặc database production.

## 3. Findings và tồn đọng

### CR-01 — Deploy docs không khớp topology Vercel/Render

**Mức độ: P1 về vận hành; cần xác nhận.**

Workspace cho biết frontend là `https://xechuyendung-project.vercel.app` và API
được cung cấp tại `https://xechuyendung-project-server.onrender.com`. Trong khi
đó, [`client/deploy/DEPLOY.md`](../../client/deploy/DEPLOY.md) vẫn mô tả VPS,
Nginx, PM2, Supabase và API bind `127.0.0.1`; đây không phải hướng dẫn deploy
Render/Vercel. Không có `render.yaml` hoặc `vercel.json` trong các thư mục đã
kiểm tra.

**Ảnh hưởng:** người mới có thể cấu hình sai host/port, TLS, trust proxy hoặc
API base URL; thao tác vận hành không tái lập được chỉ từ repo.

**Đề xuất:** viết quy trình deploy Render/Vercel riêng, ghi rõ project root,
branch, build/start commands, health check, DB migration và env vars. Giữ tài
liệu VPS như phương án riêng có nhãn legacy/alternative.

### CR-02 — TOTP bắt buộc nhưng secret môi trường phải được xác nhận trên Render

**Mức độ: P1 nếu thiếu key trên production.**

Server mặc định bắt buộc 2FA cho `admin` và `editor`. Khi key thiếu,
[`TwoFactorService`](../src/auth/two-factor.service.ts) chỉ ghi lỗi bootstrap;
session chưa bật 2FA bị giới hạn và không thể mã hóa secret lúc setup. README
giải thích key này nhưng mẫu cấu hình deploy trong
[`client/deploy/DEPLOY.md`](../../client/deploy/DEPLOY.md) không có
`TOTP_ENCRYPTION_KEY`. Health readiness hiện chỉ kiểm tra database.

**Ảnh hưởng:** API có thể chạy và DB khỏe nhưng admin không dùng được. Mất hoặc
đổi key cũng khiến secret đã mã hóa không giải mã được.

**Đề xuất:** lưu 32 byte base64 trong secret store của Render, dùng cùng key
trên mọi instance, sao lưu tách biệt DB; readiness/startup nên báo trạng thái
cấu hình 2FA. Không commit key. Workspace `.env` hiện có key đúng định dạng,
nhưng điều đó không chứng minh Render đã cấu hình.

### CR-03 — `CONTENT_API_URL` trên Vercel cần được cấu hình độc lập

**Mức độ: P1 nếu chưa có biến Production.**

Client đọc `CONTENT_API_URL` ở server Next.js; `.env.local` không được đưa lên
Vercel. Hai file `.env.local` trong workspace hiện trỏ tới Render API, nhưng
không thể suy ra từ đó rằng project Vercel đã có biến Production tương ứng.

**Giá trị cần có:**

```env
CONTENT_API_URL=https://xechuyendung-project-server.onrender.com/api/v1
```

**Đề xuất:** xác nhận biến trong Vercel Settings và redeploy sau khi thay đổi.
Không dùng `NEXT_PUBLIC_` cho luồng BFF hiện tại. Cần tránh để local CRUD/E2E
ghi nhầm vào database production.

### CR-04 — Rate limit có fallback process-local

**Mức độ: P2, đánh đổi kiến trúc đã biết.**

[`RateLimitService`](../src/security/rate-limit.service.ts) dùng PostgreSQL để
chia sẻ bộ đếm giữa instances nhưng chuyển sang RAM từng process khi truy vấn
lỗi. Bảng `rate_limits` là UNLOGGED và mất dữ liệu khi PostgreSQL crash/failover.

**Ảnh hưởng:** giới hạn có thể không đồng nhất giữa nhiều instances hoặc sau
failover; là lớp bảo vệ mềm chứ không thay thế WAF.

**Đề xuất:** giữ fallback cho form nếu ưu tiên availability; cân nhắc
fail-closed riêng cho đăng nhập, hoặc dùng shared limiter bền vững hơn. Bổ sung
rate limit lớp proxy.

### CR-05 — Danh sách public legacy không phân trang có thể trả toàn bộ bản ghi

**Mức độ: P2 khi lượng nội dung tăng.**

API giữ tương thích: không gửi `page`/`limit` thì trả toàn bộ danh sách. Cách
này làm tăng query/memory/bandwidth theo kích thước dữ liệu.

**Đề xuất:** client mới luôn dùng phân trang; theo dõi kích thước payload và
cân nhắc giới hạn/deprecate dạng mảng cũ.

### CR-06 — Xóa thủ công contact làm mất số liệu lịch sử

**Mức độ: P2 về độ chính xác báo cáo.**

Job retention ghi aggregate vào `contact_daily_stats` trước khi xóa contact
cũ, nhưng xóa thủ công không lưu aggregate tương tự. Điều này được ghi trong
[`README server`](../README.md).

**Đề xuất:** nếu cần dashboard lịch sử đáng tin cậy, cập nhật aggregate trong
cùng transaction với thao tác xóa; xác định riêng chính sách xóa PII.

### CR-07 — Chống bot và bảo vệ tải public còn phụ thuộc hạ tầng

**Mức độ: P2, tùy threat/load.**

Contact form có honeypot và rate limit; API public GET không có rate limit ở
Nest guard. README khuyến nghị WAF/rate limit lớp proxy, nhưng cấu hình hạ tầng
và cảnh báo chưa được chứng minh trong repo.

**Đề xuất:** đặt request/body limits, rate limits và alert tại Render/WAF; cân
nhắc CAPTCHA khi có dấu hiệu spam.

### CR-08 — Media và một số nội dung vẫn phụ thuộc client build

**Mức độ: P2/P3 về vận hành nội dung.**

Server chưa có API upload; một số ảnh được tham chiếu bằng đường dẫn asset build
có hash. Thay đổi file/build có thể làm đường dẫn cũ mất hiệu lực. Hotline/địa
chỉ vẫn hardcode ở client.

**Đề xuất:** chuyển ảnh sang storage với URL ổn định; chuyển thông tin tổ chức
thành cấu hình quản trị nếu cần cập nhật không qua release.

### CR-09 — Tìm kiếm và form chưa đồng bộ danh mục

**Mức độ: P3 về UX/dữ liệu.**

- Tìm kiếm chưa bỏ dấu tiếng Việt.
- Danh mục form liên hệ còn hardcode, chưa lấy từ `vehicle_categories`.
- 2FA chỉ hỗ trợ TOTP và mã khôi phục, chưa có passkey/WebAuthn.

Đây là giới hạn tính năng đã ghi trong README server, không phải lỗi blocker.

### CR-10 — Các worktree client có dependency graph khác nhau

**Mức độ: P3.**

- `client` main có dependency `recharts`; `client-redesign` không có và dùng
  biểu đồ SVG thuần. Lỗi `Can't resolve 'recharts'` đã báo trước đó là do
  package chưa có trong `node_modules` của `client`; dependency đã được khai
  báo trong manifest/lockfile. Khôi phục bằng `npm ci` trong đúng worktree,
  không thêm package vào nhầm nhánh.
- Tài liệu Vercel cần xác nhận root directory/branch; workspace có cả main và
  nhánh dashboard riêng. README của hai client đã được chỉnh cho khớp cổng
  local 3002.

## 4. Các kiểm soát tốt

- Mật khẩu scrypt; token session ngẫu nhiên, database chỉ giữ SHA-256; session
  có thể thu hồi.
- 2FA TOTP có chống replay và recovery codes dùng một lần.
- SQL values parameterized; sort columns được whitelist; body/query được
  validate.
- CRUD và audit log thường ghi trong cùng transaction; audit contact không
  đưa PII vào entity label.
- Có migrations tuần tự, advisory lock, readiness/liveness, request ID, error
  filter và CI với PostgreSQL test riêng.
- CORS cho phép đúng origin production Vercel, không bật credential cookies;
  kiểm thử preflight và origin không được phép trong
  [`app.e2e-spec.ts`](../test/app.e2e-spec.ts).

## 5. Kiểm chứng và giới hạn review

Trong lần review trước cho thay đổi CORS: server lint/build đạt; unit
93/93 và e2e 15/15 đạt. Chưa chạy PostgreSQL integration test trên database
production; không có quyền truy cập Vercel/Render settings, log production,
backup hoặc network policy. Client CI workflow có lint, typecheck, unit, build
và Playwright; chưa chạy lại toàn bộ client suites trong lần tổng hợp tài liệu
này.

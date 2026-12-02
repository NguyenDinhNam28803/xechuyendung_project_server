# Xe Chuyên Dụng — Server API

REST API viết bằng NestJS/TypeScript, cung cấp nội dung công khai, API quản trị
nhiều tài khoản và tiếp nhận yêu cầu liên hệ. Dữ liệu được lưu trong PostgreSQL
bằng thư viện `pg` và các migration SQL trong `migrations/`. Hợp đồng OpenAPI
được duy trì tại [`openapi.yaml`](./openapi.yaml).

Client Next.js nằm ở repository
[`xechuyendung_project`](https://github.com/NguyenDinhNam28803/xechuyendung_project).
Sơ đồ hệ thống, người dùng, luồng dữ liệu và quy trình nghiệp vụ:
[`docs/architecture.md`](./docs/architecture.md).

## Bộ tài liệu dự án

| Tài liệu | Nội dung |
| --- | --- |
| [Tổng quan và onboarding](./docs/project-overview-onboarding.md) | Repository, kiến trúc, setup local/Vercel/Render, lệnh thường dùng |
| [Code review](./docs/code-review.md) | Findings client + server, ưu tiên và giới hạn review |
| [Luồng nghiệp vụ và dữ liệu](./docs/architecture.md) | Sơ đồ hệ thống, luồng public/admin/contact/maintenance |
| [Thiết kế database](./docs/database-design.md) | ERD, bảng, constraints, indexes, migrations, retention |
| [Kịch bản kiểm thử](./docs/test-scenarios.md) | Checklist test chức năng, an toàn dữ liệu, lệnh chạy và test hiện có |

## Kiến trúc

```text
Next.js client (local dev port 3002; production on Vercel)
  ├─ public content ───────────────> NestJS (port 4000) ──> PostgreSQL
  ├─ contact proxy ────────────────> POST /contact-submissions
  └─ admin proxy + bearer token ───> /auth/*, /admin/*

NestJS modules: auth, admin-users, vehicles, articles, legal-resources,
contact-submissions, content-import, activity, maintenance, security, health,
database
```

Client thường chuyển tiếp request qua Next.js. API cũng cho phép trình duyệt
gọi trực tiếp từ origin `https://xechuyendung-project.vercel.app` qua CORS;
API phải được công khai qua HTTPS thì trình duyệt mới kết nối được. CORS không
mở cổng mạng và không thay thế xác thực Bearer cho endpoint quản trị.

### Xác thực và phân quyền

- Tài khoản quản trị lưu trong bảng `admin_users`; mật khẩu băm bằng **scrypt**
  (N=2^15, r=8, p=1, salt 16 byte), tối thiểu 12 ký tự.
- Đăng nhập trả về **token ngẫu nhiên 256 bit**; database chỉ lưu SHA-256 của
  token trong `admin_sessions`. Phiên sống 8 giờ và **thu hồi được ngay**:
  đăng xuất, khóa tài khoản, đổi vai trò hoặc đặt lại mật khẩu đều vô hiệu
  hóa phiên tương ứng.
- Vai trò:
  - `admin`: toàn quyền, gồm quản lý tài khoản (`/admin/users`).
  - `editor`: quản lý nội dung, hộp thư liên hệ, xem lịch sử.
- Không thể tự khóa hoặc tự đổi vai trò; hệ thống luôn giữ ít nhất một
  `admin` đang hoạt động.
- Audit log ghi `actor` (tên đăng nhập) và `actor_id` của người thực hiện.

**Đánh đổi:** so với token HMAC stateless trước đây, mỗi request quản trị tốn
thêm một truy vấn PostgreSQL theo khóa UNIQUE. Đổi lại có thể thu hồi phiên
tức thì và biết chính xác ai thao tác.

**Tài khoản đầu tiên:** khi bảng `admin_users` trống, server tạo một tài
khoản `admin` từ `ADMIN_USERNAME`/`ADMIN_PASSWORD` lúc khởi động. Sau đó hai
biến này không còn tác dụng — đổi mật khẩu trong trang quản trị.

### Xác thực hai lớp (2FA)

- **TOTP** (RFC 6238, mã 6 số mỗi 30 giây) qua Google Authenticator, Authy,
  1Password…, dùng thư viện `otplib`. Chấp nhận lệch ±30 giây; máy chủ phải
  **đồng bộ giờ NTP** (`timedatectl status` → `System clock synchronized: yes`).
- **Bắt buộc cho mọi vai trò** (`admin`, `editor`) theo mặc định. Tài khoản
  chưa đăng ký vẫn đăng nhập được bằng mật khẩu nhưng nhận **phiên bị hạn
  chế**: mọi API quản trị trả `403` với `code: "TWO_FACTOR_SETUP_REQUIRED"`, trừ
  `/auth/me`, `/auth/logout` và `/admin/account/2fa*` (để đăng ký).
- **Đăng nhập hai bước:** mật khẩu đúng → `{ mfaRequired, challengeToken }`
  (5 phút, tối đa 5 lần nhập) → `POST /auth/login/verify` với `code` hoặc
  `recoveryCode`. Mã sai được tính vào cùng giới hạn đăng nhập sai theo
  (IP, tài khoản), nên biết mật khẩu cũng không dò được mã. Mã TOTP đã dùng
  không dùng lại được (lưu `totp_last_step`, cập nhật có điều kiện).
- **Mã khôi phục:** 10 mã dùng một lần, chỉ hiển thị khi bật 2FA hoặc tạo lại;
  database chỉ lưu SHA-256.
- **Secret TOTP mã hóa AES-256-GCM** bằng `TOTP_ENCRYPTION_KEY` trước khi lưu.
  Lộ bản backup database không đủ để sinh mã. **Mất khóa = mọi người phải
  đăng ký lại**, nên sao lưu khóa tách biệt với database.
- Bật 2FA thu hồi mọi phiên khác của tài khoản (giữ phiên hiện tại). Admin đã
  bật 2FA có thể **đặt lại 2FA** cho tài khoản khác (mất điện thoại); mọi phiên
  của tài khoản đó bị thu hồi.
- **Đường thoát khẩn cấp** khi không còn admin nào đăng nhập được, chạy trên
  máy có quyền truy cập database:

  ```bash
  npm run admin:reset-2fa -- <tên đăng nhập>
  ```

- Audit: bật/tắt/đặt lại 2FA, tạo lại mã khôi phục ghi dưới hành động
  `UPDATE` kèm nhãn mô tả; đăng nhập ghi `LOGIN` với nhãn "(2FA)" hoặc
  "(mã khôi phục 2FA)".

**Thứ tự triển khai:** API này bắt buộc 2FA ngay khi chạy. Nếu trang quản trị
(client) chưa có giao diện đăng ký 2FA, đặt tạm `TWO_FACTOR_REQUIRED_ROLES=none`
để không ai bị kẹt ở phiên hạn chế; bỏ biến này (hoặc đặt `admin,editor`) sau
khi client có giao diện 2FA.

## Yêu cầu và cấu hình

Yêu cầu Node.js 22/npm và PostgreSQL (đã kiểm thử với 16). Tạo `.env` (không
commit file này) theo `.env.example`:

```dotenv
DATABASE_URL=postgresql://USER:PASSWORD@HOST:5432/DATABASE
DATABASE_SSL=true
ADMIN_USERNAME=admin
ADMIN_PASSWORD=replace-with-a-strong-unique-password
TOTP_ENCRYPTION_KEY=
TWO_FACTOR_REQUIRED_ROLES=admin,editor
PORT=4000
TRUST_PROXY=0
ACTIVITY_RETENTION_DAYS=
```

- `DATABASE_URL`: connection string PostgreSQL; giữ bí mật.
- `DATABASE_SSL=true`: bật TLS và xác thực chứng chỉ database.
- `ADMIN_USERNAME`, `ADMIN_PASSWORD`: chỉ dùng để tạo quản trị viên đầu tiên.
- `TOTP_ENCRYPTION_KEY`: 32 byte base64, bắt buộc để dùng 2FA. Tạo bằng
  `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.
- `TWO_FACTOR_REQUIRED_ROLES`: vai trò bắt buộc 2FA; không đặt = `admin,editor`;
  `none` = tắt bắt buộc (chỉ dùng tạm khi chuyển đổi).
- `PORT`: mặc định `4000`.
- `TRUST_PROXY`: mặc định tắt. Khi chạy sau reverse proxy, đặt đúng số hop
  hoặc subnet tin cậy để rate limit nhận IP client thật.
- `ACTIVITY_RETENTION_DAYS`: tùy chọn, số nguyên ≥ 30; bỏ trống để giữ lịch
  sử vĩnh viễn.
- `ADMIN_AUTH_SECRET` của phiên bản cũ **không còn cần thiết**.

## Chạy local

```bash
npm install
npm run db:migrate
npm run start:dev
```

API mặc định tại `http://localhost:4000`. `GET /health/live` kiểm tra process,
`GET /health/ready` kiểm tra thêm kết nối PostgreSQL. Khởi chạy client trong
terminal khác với `CONTENT_API_URL=http://localhost:4000/api/v1`.

## API

### Công khai

| Method | Đường dẫn                          | Mô tả                                        |
| ------ | ---------------------------------- | -------------------------------------------- |
| `GET`  | `/api/v1/vehicles`                 | Xe đã công khai; phân trang khi có `page`    |
| `GET`  | `/api/v1/vehicles/:slug`           | Chi tiết xe đã công khai                     |
| `GET`  | `/api/v1/articles`                 | Bài viết đã công khai; phân trang khi có `page` |
| `GET`  | `/api/v1/articles/:slug`           | Chi tiết bài viết đã công khai               |
| `GET`  | `/api/v1/legal-resources?type=...` | Tài liệu đã công khai; type tùy chọn         |
| `POST` | `/api/v1/contact-submissions`      | Lưu yêu cầu liên hệ hợp lệ                   |
| `POST` | `/api/v1/auth/login`               | Đăng nhập quản trị                           |
| `GET`  | `/api/v1/vehicle-categories`       | Danh mục xe theo thứ tự hiển thị             |
| `GET`  | `/api/v1/redirects/{vehicle\|article}/:slug` | Slug cũ → `{ slug }` hiện tại (404 nếu không có hoặc là bản nháp) |

Danh sách công khai giữ tương thích ngược: không truyền `page`/`limit` thì trả
mảng như cũ; có `page` hoặc `limit` thì trả `{ items, pagination }` (mặc định
12 mục, hỗ trợ `q`).

### Cần `Authorization: Bearer <token>`

| Method            | Đường dẫn                                      | Vai trò | Mô tả                           |
| ----------------- | ---------------------------------------------- | ------- | ------------------------------- |
| `POST`            | `/api/v1/auth/logout`                          | mọi     | Thu hồi phiên hiện tại          |
| `GET`             | `/api/v1/auth/me`                              | mọi     | Thông tin tài khoản đang đăng nhập |
| `POST`            | `/api/v1/admin/account/password`               | mọi     | Đổi mật khẩu, đăng xuất thiết bị khác |
| `GET`, `POST`     | `/api/v1/admin/users`                          | admin   | Liệt kê/tạo tài khoản           |
| `PATCH`           | `/api/v1/admin/users/:id`                      | admin   | Sửa, khóa/mở, đặt lại mật khẩu  |
| `GET`, `POST`     | `/api/v1/admin/vehicles`                       | mọi     | Liệt kê/tạo xe                  |
| `PATCH`, `DELETE` | `/api/v1/admin/vehicles/:id`                   | mọi     | Sửa/xóa xe                      |
| `GET`, `POST`     | `/api/v1/admin/articles`                       | mọi     | Liệt kê/tạo bài viết            |
| `PATCH`, `DELETE` | `/api/v1/admin/articles/:id`                   | mọi     | Sửa/xóa bài viết                |
| `POST`            | `/api/v1/admin/import-defaults`                | mọi     | Thêm nội dung mẫu còn thiếu (bản nháp) |
| `GET`, `POST`     | `/api/v1/admin/legal-resources`                | mọi     | Liệt kê/tạo tài liệu pháp lý    |
| `PATCH`, `DELETE` | `/api/v1/admin/legal-resources/:id`            | mọi     | Sửa/xóa tài liệu                |
| `GET`             | `/api/v1/admin/activity`                       | mọi     | Lịch sử hoạt động               |
| `GET`             | `/api/v1/admin/contact-submissions`            | mọi     | Danh sách phân trang            |
| `POST`            | `/api/v1/admin/contact-submissions/search`     | mọi     | Tìm contact, từ khóa trong body |
| `PATCH`           | `/api/v1/admin/contact-submissions/:id/status` | mọi     | Cập nhật trạng thái             |
| `DELETE`          | `/api/v1/admin/contact-submissions/:id`        | mọi     | Xóa yêu cầu và dữ liệu liên hệ  |
| `GET`             | `/api/v1/admin/stats/overview`                 | mọi     | Mọi chỉ số dashboard trong 1 request |
| `GET`             | `/api/v1/admin/stats/contacts?days=7..365`     | mọi     | Xu hướng liên hệ theo ngày, so với kỳ trước |
| `GET`             | `/api/v1/admin/stats/activity?days=7..365`     | mọi     | Thao tác quản trị theo ngày     |
| `POST`            | `/api/v1/admin/{vehicles,articles,legal-resources}/bulk` | mọi | `{ ids, action: publish\|unpublish\|delete }`, tối đa 100 |
| `GET`, `POST`     | `/api/v1/admin/vehicle-categories`             | mọi     | Liệt kê (kèm số xe)/tạo danh mục |
| `PATCH`, `DELETE` | `/api/v1/admin/vehicle-categories/:id`         | mọi     | Đổi tên/slug (trigger cập nhật tên trên xe)/xóa (409 nếu còn xe) |
| `GET`             | `/api/v1/admin/account/sessions`               | mọi     | Thiết bị đang đăng nhập của mình |
| `DELETE`          | `/api/v1/admin/account/sessions/:id`           | mọi     | Đăng xuất một thiết bị khác     |
| `GET`             | `/api/v1/admin/users/:id/sessions`             | admin   | Thiết bị đang đăng nhập của tài khoản |
| `POST`            | `/api/v1/admin/users/:id/sessions/revoke`      | admin   | Đăng xuất tài khoản khỏi mọi thiết bị |
| `POST`            | `/api/v1/admin/media` (multipart `file`)       | mọi     | Tải một ảnh lên (JPEG/PNG/WebP ≤ 4 MB), trả URL WebP đã xử lý |

Danh sách admin hỗ trợ `page` (từ 1), `limit` (mặc định 25, tối đa 100) và `q`
(tối đa 100 ký tự). Danh sách xe, bài viết và tài liệu pháp lý nhận thêm
`published=true|false` để chỉ lấy nội dung công khai hoặc bản nháp. Kết quả
dạng `{ items, pagination: { page, limit, total, totalPages } }`. Contact
search nhận `{ "search": "...", "status": "new" }` trong body (cả hai tùy
chọn) để dữ liệu cá nhân không xuất hiện trên URL/log truy cập.

Sắp xếp: `sort=field:asc|desc` theo whitelist cột của từng danh sách (ví dụ
`updatedAt:desc`; trong contact search là trường `sort` của body). Trường lạ →
400. Lịch sử hoạt động lọc thêm `action`, `entityType`, `from`, `to`
(YYYY-MM-DD, tính theo giờ Việt Nam, bao gồm hai đầu).

Thống kê chia ngày theo `Asia/Ho_Chi_Minh`. Xu hướng liên hệ cộng bảng chi
tiết với `contact_daily_stats` (số đếm theo ngày/danh mục/trạng thái, không có
dữ liệu cá nhân, được lưu ngay trước khi job retention xóa yêu cầu), nên biểu
đồ 12 tháng vẫn đúng dù yêu cầu chi tiết chỉ giữ 90 ngày. Thời gian phản hồi
tính từ `created_at` tới `first_handled_at` (lần đầu rời trạng thái `new`).

Mọi lỗi trả về `{ statusCode, error, message, requestId }`; lỗi không lường
trước trả 500 với thông điệp chung và được log kèm stack + `requestId` (trùng
header `X-Request-ID`). API gửi header bảo mật (CSP `default-src 'none'`,
`nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`) và
`Cache-Control: no-store` cho `/api/v1/admin/*`, `/api/v1/auth/*`.

### Rate limit

| Endpoint                             | Giới hạn                                   |
| ------------------------------------ | ------------------------------------------ |
| `POST /api/v1/auth/login`            | 20 request/IP/15 phút (chống spam lưu lượng) |
| Đăng nhập **sai**                    | 5 lần/(IP, tài khoản)/15 phút và 50 lần/tài khoản/giờ (mọi IP) |
| `POST /api/v1/contact-submissions`   | 10 request/IP/giờ                          |
| `POST /api/v1/admin/media`           | 120 ảnh/IP/giờ                             |

Giới hạn đăng nhập chỉ đếm **lần sai** (`src/auth/login-throttle.ts`). Kẻ tấn
công thử sai từ IP của họ chỉ khóa chính cặp (IP, tài khoản) đó; chủ tài khoản
đăng nhập từ IP khác không bị ảnh hưởng. Đăng nhập đúng xóa bộ đếm của cặp.
Giới hạn tổng theo tài khoản chặn dò mật khẩu phân tán qua nhiều IP; đánh đổi
là kẻ tấn công có trên 50 IP vẫn khóa được một tài khoản tối đa 1 giờ (2FA là
lớp bảo vệ tiếp theo). Bị chặn trả 429 kèm header `Retry-After`.

Bộ đếm lưu trong bảng UNLOGGED `rate_limits` bằng **một câu upsert nguyên tử**,
nên dùng chung giữa mọi instance. Khóa được băm SHA-256 (không lưu IP thô).
Khi chưa cấu hình hoặc PostgreSQL tạm lỗi, server dùng bộ đếm trong RAM của
từng process (ưu tiên tính sẵn sàng). Đánh đổi so với Redis: thêm một lệnh
ghi PostgreSQL cho mỗi request được giới hạn, nhưng không cần thêm hạ tầng.
Vẫn nên đặt WAF/rate limit ở reverse proxy để chặn tấn công lưu lượng lớn.

### Ảnh xe

`POST /api/v1/admin/media` giải mã thật file (không tin đuôi file hay
Content-Type), chỉ nhận JPEG/PNG/WebP ≤ 4 MB, xoay theo EXIF, thu nhỏ về tối đa
2000 px và mã hóa lại sang WebP. Mã hóa lại xóa toàn bộ metadata (kể cả vị trí
GPS trong ảnh chụp bằng điện thoại) và giảm dung lượng khoảng 2/3. File lưu với
tên UUID nên cache được vĩnh viễn. Giới hạn 4 MB thấp hơn mức 4,5 MB của
serverless function trên Vercel, nơi BFF chuyển tiếp request.

Nơi lưu chọn bằng `MEDIA_STORAGE` (xem `.env.example`):

- `supabase`: tạo bucket **công khai** (mặc định `vehicle-images`) trong
  Supabase Storage; server ghi bằng `SUPABASE_SERVICE_ROLE_KEY`. Key này có
  toàn quyền project: chỉ đặt ở server, không bao giờ đưa cho client.
- `local`: lưu vào `MEDIA_LOCAL_DIR`, API phục vụ tại `/media` (phát triển, CI).

Chuyển ảnh cũ (đường dẫn build `/_next/static/media/...` do import nội dung
mẫu) sang kho lưu ảnh, sau `npm run build`:

```bash
npm run media:migrate-images -- --assets ../xechuyendung_project/app/assets          # xem kế hoạch
npm run media:migrate-images -- --assets ../xechuyendung_project/app/assets --apply  # thực hiện
```

Script chạy lại an toàn, ảnh dùng chung cho nhiều xe chỉ tải một lần, ảnh không
tìm thấy file gốc được giữ nguyên đường dẫn cũ và liệt kê ở cuối.

### Tìm kiếm

Tìm kiếm không phân biệt hoa thường; `%` và `_` được so khớp theo nghĩa đen.
Migration 006 tạo index GIN `pg_trgm` trên biểu thức gộp các cột cần tìm
(khai báo trong `src/common/search.ts`), giúp `ILIKE '%từ khóa%'` không phải
quét toàn bảng. Nếu tài khoản migration không có quyền `CREATE EXTENSION`,
migration bỏ qua phần index — tìm kiếm vẫn đúng nhưng chậm hơn.

### Validation và dữ liệu

- Xe, bài viết và tài liệu pháp lý được kiểm tra kiểu/trường và giới hạn độ
  dài; trường không hỗ trợ bị từ chối. Slug có unique constraint.
- Ảnh xe lưu dưới dạng danh sách đường dẫn/URL; server chưa nhận upload file.
- `isPublished=false` giữ nội dung ở chế độ nháp; endpoint công khai chỉ trả
  nội dung đã xuất bản.
- Import mẫu chạy trong transaction, tối đa 200 mục, bỏ qua slug đã tồn tại,
  không ghi đè và **luôn lưu ở trạng thái nháp** để người quản trị duyệt.
- Yêu cầu liên hệ cần tên, số điện thoại hợp lệ, danh mục xe hợp lệ và
  consent. Nội dung consent do server quy định. Trạng thái gồm `new`,
  `in_progress`, `contacted`, `closed`, `spam`.
- Mọi thay đổi dữ liệu và audit tương ứng được ghi trong cùng transaction.
  Audit của yêu cầu liên hệ không chứa thông tin nhận dạng.
- `updated_at` được trigger `set_updated_at` cập nhật tự động.

### Tác vụ bảo trì định kỳ

`MaintenanceService` chạy khi khởi động và mỗi 24 giờ. Mỗi tác vụ chạy dưới
`pg_try_advisory_xact_lock` riêng, nên khi có nhiều instance chỉ một instance
thực hiện:

1. Lưu số đếm tổng hợp vào `contact_daily_stats`, rồi xóa yêu cầu liên hệ quá
   **90 ngày** (thời hạn doanh nghiệp đã duyệt) và ghi một activity tổng hợp do
   `system` tạo.
2. Xóa phiên hết hạn/thu hồi quá 30 ngày và bộ đếm rate limit đã hết hạn.
3. Nếu đặt `ACTIVITY_RETENTION_DAYS`, xóa lịch sử cũ hơn số ngày đó.

Xóa khỏi database đang chạy không xóa dữ liệu trong backup; cần cấu hình
retention backup tương ứng.

## PostgreSQL và migrations

Migration chạy theo thứ tự tên file, ghi nhận trong `schema_migrations`, mỗi
file trong một transaction và được bảo vệ bằng advisory lock.

| Migration                                  | Nội dung                                              |
| ------------------------------------------ | ----------------------------------------------------- |
| `001_content_tables.sql`                   | Bảng xe và bài viết                                   |
| `002_legal_resources_and_activity.sql`     | Tài liệu pháp lý và audit log                         |
| `003_initial_policy_placeholders.sql`      | Một số nội dung chính sách mẫu                        |
| `004_contact_submissions.sql`              | Hộp thư liên hệ                                       |
| `005_admin_users_sessions_rate_limits.sql` | Tài khoản, phiên, rate limit, `actor_id`, trigger `updated_at` |
| `006_search_trigram_indexes.sql`           | Index `pg_trgm` cho tìm kiếm                          |
| `007_dashboard_stats_sessions_categories.sql` | Index thống kê, `first_handled_at`, `contact_daily_stats`, bảng `vehicle_categories` |
| `008_two_factor_auth.sql`                  | Cột TOTP trên `admin_users`, `admin_recovery_codes`, `admin_login_challenges` |
| `009_vehicle_category_fk.sql`              | `vehicles.category_id` (khóa ngoại), `vehicle_categories.slug`, trigger đồng bộ tên danh mục |
| `010_media_assets.sql`                     | Bảng `media_assets` cho ảnh tải lên                   |
| `011_seo_fields_slug_redirects.sql`        | `seo_title`/`seo_description` cho xe và bài viết, bảng `slug_redirects` + trigger ghi slug cũ |

Nâng cấp từ phiên bản cũ: chạy `npm run db:migrate`, đảm bảo
`ADMIN_USERNAME`/`ADMIN_PASSWORD` (mật khẩu ≥ 12 ký tự) có trong môi trường
lần khởi động đầu tiên để tạo quản trị viên, rồi tạo thêm tài khoản cho từng
người trong trang quản trị. Token cũ (HMAC) không còn hợp lệ; người dùng cần
đăng nhập lại. Luôn backup database trước khi đổi schema trên production.

## Phát triển và kiểm thử

```bash
npm run start:dev        # Chạy API ở chế độ watch
npm run build            # Biên dịch NestJS
npm run lint             # Oxlint
npm test                 # Unit tests (Vitest)
npm run test:e2e         # HTTP/auth/validation e2e tests
npm run test:cov         # Coverage
npm run db:migrate       # Áp dụng migration
npm run test:integration # PostgreSQL integration; cần opt-in bên dưới
```

Integration test chỉ chạy khi có `TEST_DATABASE_URL` và
`RUN_POSTGRES_INTEGRATION=true`; database đích phải khác database ứng dụng và
có tên chứa `test`. Suite chạy migrations rồi kiểm tra: CRUD và retention của
contact, trigger `updated_at`, đăng nhập/thu hồi phiên, khóa tài khoản, bảo vệ
quản trị viên cuối, audit theo người thực hiện, escape tìm kiếm, rate limit
dùng chung và sự tồn tại của index trigram. Không dùng production hoặc
database có dữ liệu khách hàng.

### CI

`.github/workflows/ci.yml` chạy trên mỗi push vào `main` và mỗi pull request:
lint, build, unit, e2e, lint OpenAPI (Redocly) và integration test trên service
container PostgreSQL 16.

## Chạy production

```bash
npm ci
npm run db:migrate
npm run build
npm run start:prod
```

### Checklist triển khai và khôi phục

1. Cấu hình secrets trong secret store của môi trường deploy; xác minh
   `DATABASE_SSL` và `TRUST_PROXY` theo đúng nhà cung cấp.
2. Backup PostgreSQL trước migration. Chạy `npm run db:migrate`, sau đó
   build/start server và Next.js với `CONTENT_API_URL` trỏ đến API.
3. Kiểm tra `GET /health/live`, `GET /health/ready`, đăng nhập admin, gửi form
   thử trên staging, kiểm tra log bằng request ID.
4. Theo dõi lỗi 5xx, độ trễ API và PostgreSQL; cấu hình alert/WAF.
5. Nếu phát hành lỗi, khôi phục phiên bản ứng dụng trước. Migration phải tương
   thích ngược; chỉ restore backup sau khi đánh giá ảnh hưởng dữ liệu.

## Giới hạn còn lại

- Chống bot ở form chỉ có honeypot và rate limit; cân nhắc CAPTCHA nếu bị spam.
- Ảnh tải lên nhưng không còn xe nào dùng (bị gỡ khỏi xe hoặc xe bị xóa) chưa
  được dọn tự động; bảng `media_assets` đã có đủ dữ liệu để thêm job dọn sau.
- Thông tin website (hotline, địa chỉ…) vẫn nằm trong mã client, chưa quản lý
  trong trang quản trị.
- Xóa thủ công một yêu cầu liên hệ cũng làm nó biến khỏi số liệu thống kê
  (chỉ job retention mới lưu số đếm trước khi xóa).
- 2FA chỉ hỗ trợ TOTP và mã khôi phục; chưa có passkey/WebAuthn.
- Tìm kiếm chưa bỏ dấu tiếng Việt (cần extension `unaccent` và hàm wrapper
  IMMUTABLE nếu muốn tìm "xe cuu ho" ra "xe cứu hộ").
- Metrics/alerting và diễn tập restore cần cấu hình ở hạ tầng.

README này mô tả hiện trạng mã nguồn; không thay thế đánh giá pháp lý, threat
model, kiểm thử tải hoặc rà soát bảo mật trước khi phục vụ người dùng thật.

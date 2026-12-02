# Thiết kế database và sơ đồ schema

## 1. Tổng quan

Ứng dụng dùng PostgreSQL qua `pg` Pool, SQL migrations trong
[`migrations/`](../migrations/). Migration runner tạo `schema_migrations`,
chạy file theo thứ tự tên, giữ advisory lock và chạy từng file trong
transaction. Schema là nguồn sự thật; không có ORM tự đồng bộ schema.

```mermaid
flowchart LR
  API["NestJS modules/services"] --> DB["DatabaseService / pg Pool"]
  DB --> PG[("PostgreSQL")]
  MIG["scripts/migrate.js"] -->|advisory lock + SQL migration| PG
  JOB["MaintenanceService"] -->|transaction + advisory locks| PG
```

Mỗi API process có pool tối đa 10 kết nối; tổng kết nối tăng theo số instance.
TLS được cấu hình bằng `DATABASE_SSL`/`DATABASE_SSL_CA`. Không đưa connection
string, mật khẩu, TOTP key hoặc dữ liệu cá nhân vào tài liệu này.

## 2. ERD

```mermaid
erDiagram
  ADMIN_USERS ||--o{ ADMIN_SESSIONS : owns
  ADMIN_USERS ||--o{ ADMIN_RECOVERY_CODES : has
  ADMIN_USERS ||--o{ ADMIN_LOGIN_CHALLENGES : creates
  VEHICLE_CATEGORIES ||--o{ VEHICLES : groups
  ADMIN_USERS o|--o{ ACTIVITY_LOGS : actor_id

  VEHICLES {
    uuid id PK
    varchar slug UK
    varchar name
    varchar make
    uuid category_id FK
    varchar category "tên, trigger đồng bộ"
    jsonb images
    jsonb highlights
    jsonb known_details
    boolean is_published
  }
  ARTICLES {
    uuid id PK
    varchar slug UK
    varchar category
    varchar title
    jsonb sections
    boolean is_published
  }
  LEGAL_RESOURCES {
    uuid id PK
    varchar slug UK
    varchar resource_type
    varchar title
    text content
    boolean is_published
  }
  VEHICLE_CATEGORIES {
    uuid id PK
    varchar name "unique lower(name)"
    varchar slug UK
    varchar description
    integer sort_order
  }
  CONTACT_SUBMISSIONS {
    uuid id PK
    varchar name "PII"
    varchar phone "PII"
    varchar category
    varchar vehicle_slug "no FK"
    varchar status
    text consent_text
    timestamptz consent_at
    timestamptz first_handled_at
  }
  CONTACT_DAILY_STATS {
    date day PK
    varchar category PK
    varchar status PK
    integer total
  }
  ADMIN_USERS {
    uuid id PK
    varchar username "unique lower(username)"
    text password_hash
    varchar role
    boolean is_active
    text totp_secret_enc
    text totp_pending_secret_enc
    bigint totp_last_step
  }
  ADMIN_SESSIONS {
    uuid id PK
    uuid user_id FK
    bytea token_hash UK
    timestamptz expires_at
    timestamptz revoked_at
    timestamptz last_seen_at
  }
  ADMIN_RECOVERY_CODES {
    uuid id PK
    uuid user_id FK
    bytea code_hash
    timestamptz used_at
  }
  ADMIN_LOGIN_CHALLENGES {
    uuid id PK
    uuid user_id FK
    bytea token_hash UK
    integer attempts
    timestamptz expires_at
    timestamptz consumed_at
  }
  ACTIVITY_LOGS {
    uuid id PK
    varchar actor
    uuid actor_id FK
    varchar action
    varchar entity_type
    uuid entity_id "polymorphic, no FK"
    varchar entity_label
  }
  RATE_LIMITS {
    bytea key_hash PK
    integer hits
    timestamptz reset_at
  }
```

Từ migration 009, `vehicles.category_id` là khóa ngoại tới `vehicle_categories`
(`ON DELETE RESTRICT`). Cột `vehicles.category` được giữ làm bản sao tên vì index
tìm kiếm trigram và API công khai đang dùng nó; trigger `vehicles_sync_category`
điền tên theo id (hoặc tra id theo tên, không phân biệt hoa thường, với client
chỉ gửi tên) và trigger `vehicle_categories_propagate_name` cập nhật tên trên
xe khi đổi tên danh mục. Tên không tồn tại → lỗi 23503, API trả 400.

Các quan hệ **không** được biểu diễn bằng FK:

- `contact_submissions.category` là text có chủ đích: yêu cầu liên hệ là bản
  ghi lịch sử, giữ tên dòng xe tại thời điểm gửi. Khi lưu, service chỉ nhận tên
  danh mục đang có hoặc "Khác / cần tư vấn".

- `contact_submissions.vehicle_slug` là text; xóa xe không cascade/xóa contact.
- `activity_logs.entity_id` là polymorphic; `entity_type` xác định bảng nghiệp
  vụ. `actor_id` là FK riêng, `ON DELETE SET NULL`; `actor` giữ username để
  lịch sử vẫn đọc được.
- `contact_daily_stats` là aggregate độc lập, không giữ tên/số điện thoại.

## 3. Bảng nghiệp vụ

### Nội dung công khai

- **`vehicles`**: thông tin xe, `slug` unique, JSONB cho `images`,
  `highlights`, `known_details`; `artwork` có CHECK giới hạn giá trị. Index
  `(is_published, created_at DESC)`.
- **`articles`**: bài viết và `sections` JSONB; `slug` unique; index
  publication/date.
- **`legal_resources`**: policy/regulation/legal guide, có `summary`,
  `content`, `source_url`, `is_published`, `slug` unique.
- **`vehicle_categories`**: tên không phân biệt hoa thường unique; `slug` unique cho URL `/xe?loai=`; sort order; không xóa được khi còn xe (FK `RESTRICT`).
  Đây là bảng quản lý danh mục, không phải FK từ `vehicles.category`.

Public endpoints chỉ trả tài liệu đã xuất bản. Tạo mới mặc định là draft theo
validation/service.

### Liên hệ và thống kê

- **`contact_submissions`** chứa tên, số điện thoại, khu vực, nhu cầu, trạng
  thái, nội dung và thời điểm consent; đây là dữ liệu cá nhân cần chính sách
  retention/backup rõ ràng.
- Trạng thái được CHECK: `new`, `in_progress`, `contacted`, `closed`, `spam`.
- `first_handled_at` ghi thời điểm lần đầu rời `new`.
- **`contact_daily_stats`** có composite primary key `(day, category, status)`;
  job retention cộng dồn số liệu trước khi xóa contact quá 90 ngày.
- Xóa thủ công contact hiện không tạo aggregate trước khi xóa; dashboard có thể
  mất số liệu đó.

### Tài khoản, phiên và bảo mật

- **`admin_users`**: username unique theo `lower(username)`; role CHECK chỉ
  nhận `admin`/`editor`; `password_hash` chứa scrypt parameters và salt.
- **`admin_sessions`**: token 256-bit không lưu thô; unique SHA-256 hash,
  expiration/revocation, user agent và last-seen. FK user cascade delete.
- **`admin_recovery_codes`**: hash SHA-256 của code dùng một lần; cascade theo
  user.
- **`admin_login_challenges`**: hash token challenge, số lần thử, hết hạn và
  consumed time; cascade theo user.
- Các cột TOTP trên `admin_users` giữ secret đang dùng/mới tạo đã mã hóa
  AES-256-GCM, thời điểm bật và bước thời gian chống replay. Mất khóa mã hóa
  khiến secret cũ không giải mã được.
- **`rate_limits`** là UNLOGGED; giữ hash key, hit count và reset time. Không
  phải dữ liệu bền vững; mất sau crash/failover được chấp nhận bởi thiết kế.

### Audit

**`activity_logs`** lưu actor, actor_id, action, entity type/id/label và thời
gian. Thay đổi nội dung/tài khoản và audit thường được ghi cùng transaction.
Entity ID không FK do log dùng chung cho nhiều loại entity. Không đưa tên, số
điện thoại hoặc message contact vào audit label.

## 4. Index, constraints và trigger

- Unique slug trên xe/bài viết/tài liệu.
- Username, vehicle category unique không phân biệt hoa thường qua unique
  index trên `lower(...)`.
- Các CHECK constraint bảo vệ role, status, resource type, artwork và kiểu
  JSONB array.
- Publication/date indexes hỗ trợ danh sách công khai; time/entity/action
  indexes hỗ trợ dashboard.
- Migration 006 tạo GIN `pg_trgm` indexes cho `ILIKE '%term%'` nếu extension
  và quyền database cho phép. Nếu không tạo được, search vẫn đúng nhưng chậm.
- Trigger `set_updated_at` cập nhật `updated_at` trên các bảng có trigger.

## 5. Thứ tự migrations

| File | Nội dung |
| --- | --- |
| `001_content_tables.sql` | `vehicles`, `articles` |
| `002_legal_resources_and_activity.sql` | `legal_resources`, `activity_logs` |
| `003_initial_policy_placeholders.sql` | Nội dung policy ban đầu |
| `004_contact_submissions.sql` | Contact inbox, trạng thái và entity types |
| `005_admin_users_sessions_rate_limits.sql` | Users, sessions, rate limits, actor FK, audit constraints, timestamp triggers |
| `006_search_trigram_indexes.sql` | `pg_trgm` và GIN search indexes (có thể bỏ qua nếu extension không khả dụng) |
| `007_dashboard_stats_sessions_categories.sql` | Stats, `first_handled_at`, `contact_daily_stats`, `vehicle_categories` |
| `008_two_factor_auth.sql` | TOTP fields, recovery codes và login challenges |
| `009_vehicle_category_fk.sql` | `vehicles.category_id` FK, `vehicle_categories.slug`, trigger đồng bộ tên |
| `010_media_assets.sql` | Ảnh tải lên (`media_assets`) |
| `011_seo_fields_slug_redirects.sql` | Trường SEO, `slug_redirects` (trigger ghi slug cũ khi đổi slug) |

Chạy migration bằng `npm run db:migrate` từ thư mục server sau khi xác nhận
`DATABASE_URL` trỏ đúng database. Nếu `schema_migrations` ghi migration đã
chạy nhưng object thiếu, kiểm tra database/schema/search_path trước; không xóa
bản ghi migration tùy tiện.

## 6. Dữ liệu, retention và backup

- Contact chi tiết được dọn sau 90 ngày; aggregate không chứa PII được giữ cho
  báo cáo dài hạn.
- Session/revoked-session và rate-limit entries hết hạn được dọn định kỳ;
  activity retention tùy `ACTIVITY_RETENTION_DAYS` (tối thiểu 30 ngày).
- Xóa dữ liệu trong database không tự xóa nội dung khỏi backup. Cần thiết lập
  retention backup phù hợp và kiểm thử khôi phục.
- Không có upload media server-side; ảnh đang là URL/path trong bản ghi nội
  dung.

## 7. Luồng ghi và nhất quán

```mermaid
sequenceDiagram
  participant API as NestJS Service
  participant PG as PostgreSQL
  API->>PG: BEGIN
  API->>PG: INSERT/UPDATE/DELETE nghiệp vụ
  API->>PG: INSERT activity_logs (nếu là thao tác quản trị)
  PG-->>API: COMMIT hoặc ROLLBACK cả hai
```

Không phải mọi bảng đều có quan hệ FK: audit polymorphic, category dạng text,
contact `vehicle_slug` và daily aggregates là lựa chọn thiết kế có chủ đích.
Khi sửa schema, cập nhật migration, service/types, OpenAPI và tài liệu liên
quan cùng nhau.

# Tổng quan dự án và hướng dẫn onboarding

> Snapshot workspace: 2026-12-01. Nội dung mô tả mã nguồn đã kiểm tra và các
> endpoint do chủ dự án cung cấp; không khẳng định trạng thái cấu hình trên
> Vercel, Render hoặc PostgreSQL production.

## 1. Mục đích sản phẩm

Xe Chuyên Dụng là website giới thiệu xe chuyên dụng và nội dung tư vấn. Khách
truy cập xem xe, bài viết, tài liệu pháp lý và gửi yêu cầu tư vấn. Nhân viên
quản trị nội dung, phân loại/xử lý yêu cầu; admin quản lý thêm tài khoản.

## 2. Repository và workspace

| Thư mục | Repository / nhánh tại thời điểm ghi | Vai trò |
| --- | --- | --- |
| [`client/`](../../client/) | `xechuyendung_project`, `main` | Next.js production candidate: website công khai, trang admin và BFF |
| [`client-redesign/`](../../client-redesign/) | Cùng repository client, `feature/admin-dashboard-v2` | Git worktree của nhánh tính năng; không mặc định là bản Vercel đang chạy |
| [`server/`](../) | `xechuyendung_project_server`, `main` | NestJS REST API, migrations PostgreSQL |

`client` và `client-redesign` dùng cùng remote Git nhưng là hai worktree/nhánh
khác nhau. Chúng không có cùng dependency graph: nhánh `client` dùng Recharts
cho dashboard; `client-redesign` tự vẽ biểu đồ SVG. Trước khi sửa hoặc deploy,
xác nhận Vercel đang dùng đúng repository, branch và Root Directory.

## 3. Kiến trúc hiện tại

```mermaid
flowchart LR
  Browser["Trình duyệt"]
  Vercel["Next.js trên Vercel<br/>public pages + BFF"]
  Render["NestJS trên Render<br/>REST API"]
  PG[("PostgreSQL<br/>địa chỉ từ DATABASE_URL")]

  Browser -->|"HTTPS"| Vercel
  Vercel -->|"CONTENT_API_URL<br/>server-side fetch/proxy"| Render
  Browser -. "CORS allowlist nếu gọi API trực tiếp" .-> Render
  Render --> PG
```

Server API do chủ dự án cung cấp:

```text
Origin:    https://xechuyendung-project-server.onrender.com
API base:  https://xechuyendung-project-server.onrender.com/api/v1
Frontend:  https://xechuyendung-project.vercel.app
```

Client đọc `CONTENT_API_URL` phía server Next.js, không phải
`NEXT_PUBLIC_CONTENT_API_URL`. Trang công khai fetch API từ Server Components;
form liên hệ và admin dùng route handlers Next.js làm BFF. API đã cho phép CORS
đúng origin Vercel nêu trên, nhưng CORS không công khai một server đang bind
loopback và cũng không thay thế Bearer auth. Đa số request hiện tại đi qua BFF,
nên CORS không tham gia vào request server-to-server.

## 4. Công nghệ và yêu cầu

- Node.js 22 và npm.
- Client: Next.js 16, React 19, TypeScript. `client` và `client-redesign` hiện
  ghim các patch version Next khác nhau; chạy lệnh trong đúng thư mục client.
- Server: NestJS 12, TypeScript, PostgreSQL qua `pg`; migrations là SQL thuần.
- Test: Vitest ở server; Node test và Playwright ở client.

## 5. Chạy local an toàn

### 5.1 Server

1. Tạo `server/.env` từ `.env.example` nếu chưa có; không ghi đè file hiện hữu.
2. Dùng database dev/test riêng. Kiểm tra `DATABASE_URL` trước khi migrate;
   không chạy migrations hoặc E2E lên database production.
3. Cấu hình `DATABASE_SSL`/CA nếu nhà cung cấp yêu cầu TLS, tài khoản admin
   khởi tạo và `TOTP_ENCRYPTION_KEY` (32 byte base64).
4. Chạy:

   ```powershell
   Set-Location 'C:\path\to\xechuyendung\server'
   npm ci
   npm run db:migrate
   npm run start:dev
   ```

API mặc định dùng cổng 4000. `/health/live` kiểm tra process;
`/health/ready` kiểm tra thêm kết nối database. Migrations tạo/đổi schema và
phải chạy trên đúng database đích.

### 5.2 Client

1. Tạo `.env.local` từ `.env.example` nếu chưa có.
2. Với phát triển cô lập, trỏ `CONTENT_API_URL` đến API local:

   ```env
   CONTENT_API_URL=http://localhost:4000/api/v1
   ```

3. Chạy:

   ```powershell
   Set-Location 'C:\path\to\xechuyendung\client'
   npm ci
   npm run dev
   ```

Client chạy ở `http://localhost:3002` theo scripts trong `package.json`.

**Cảnh báo workspace:** tại thời điểm ghi, cả hai `.env.local` trong
`client` và `client-redesign` đang trỏ tới Render API đã nêu ở trên. Điều đó
có thể khiến thao tác admin local ghi vào dữ liệu trên server dùng chung. Đổi
sang local/test API trước khi chạy E2E, thử CRUD hoặc thao tác xóa.

### 5.3 Vercel và Render

- Trong Vercel, đặt `CONTENT_API_URL` cho đúng project/root/branch:

  ```env
  CONTENT_API_URL=https://xechuyendung-project-server.onrender.com/api/v1
  ```

- Thêm biến vào môi trường cần dùng (Production; Preview nếu được phép gọi
  server đó), rồi redeploy. `.env.local` không tự cập nhật cấu hình Vercel.
- Render phải cung cấp `DATABASE_URL`, cổng `PORT` theo môi trường, cấu hình
  TLS phù hợp và `TOTP_ENCRYPTION_KEY`. Không dùng cấu hình VPS
  `HOST=127.0.0.1` cho service cần nhận request từ Internet.
- Không có quyền đọc cấu hình Vercel/Render từ workspace; các biến trên là
  cấu hình cần xác nhận trong dashboard của nhà cung cấp.

## 6. Lệnh làm việc thường dùng

Server:

```bash
npm run build
npm run lint
npm test
npm run test:e2e
npm run test:integration
npm run db:migrate
```

Client:

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run test:e2e
npm run gen:api
```

E2E/integration test tạo hoặc sửa dữ liệu; chỉ chạy với database dành riêng cho
test. Server integration suite yêu cầu `TEST_DATABASE_URL` và
`RUN_POSTGRES_INTEGRATION=true`.

CI client chạy lint, typecheck, unit test, build và Playwright với NestJS cùng
PostgreSQL tạm. CI server chạy lint, build, unit/e2e, lint OpenAPI và
PostgreSQL integration tests. Workflow nằm trong
[`client/.github/workflows/ci.yml`](../../client/.github/workflows/ci.yml) và
[`server/.github/workflows/ci.yml`](../.github/workflows/ci.yml).

## 7. Các điểm vào source

- Server module registry: [`src/app.module.ts`](../src/app.module.ts).
- Khởi động/HTTP: [`src/main.ts`](../src/main.ts),
  [`src/http-setup.ts`](../src/http-setup.ts).
- Database connection: [`src/database/database.service.ts`](../src/database/database.service.ts).
- Client public content: [`app/lib/content.ts`](../../client/app/lib/content.ts).
- Client admin BFF: [`app/lib/admin-backend.ts`](../../client/app/lib/admin-backend.ts),
  [`app/api/admin/`](../../client/app/api/admin/), [`proxy.ts`](../../client/proxy.ts).
- API contract: [`openapi.yaml`](../openapi.yaml).
- Business flows: [`architecture.md`](architecture.md).
- Database design: [`database-design.md`](database-design.md).

## 8. Troubleshooting nhanh

| Triệu chứng | Kiểm tra |
| --- | --- |
| API trả `relation ... does not exist` | Chạy `npm run db:migrate` với đúng `DATABASE_URL`; kiểm tra schema/search_path |
| Admin bị giới hạn, không đăng ký 2FA được | Kiểm tra `TOTP_ENCRYPTION_KEY` trên đúng môi trường server |
| Client báo API unavailable | Kiểm tra URL có hậu tố `/api/v1`, Vercel env và trạng thái `/health/ready` |
| Browser báo CORS | Origin phải đúng scheme/host; CORS hiện chỉ allow domain production, không gồm preview domains |
| `Can't resolve 'recharts'` ở nhánh `client` | Chạy `npm ci` trong đúng thư mục `client`; package được khai báo trong manifest/lockfile |
| Ảnh không còn tải sau deploy | Kiểm tra asset path/build hash; hiện chưa có API upload/object storage riêng |

-- 010: Ảnh tải lên từ trang quản trị (Supabase Storage hoặc thư mục cục bộ khi
-- phát triển). Bảng chỉ ghi lại ảnh đã lưu để truy vết ai tải gì, dung lượng,
-- và sau này dọn ảnh không còn được xe nào dùng. vehicles.images vẫn lưu URL.
CREATE TABLE media_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  storage_key VARCHAR(300) NOT NULL UNIQUE,
  url VARCHAR(500) NOT NULL UNIQUE,
  content_type VARCHAR(50) NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0),
  original_name VARCHAR(255),
  uploaded_by UUID REFERENCES admin_users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX media_assets_created_at_idx ON media_assets (created_at DESC);

ALTER TABLE activity_logs DROP CONSTRAINT activity_logs_entity_type_check;
ALTER TABLE activity_logs
  ADD CONSTRAINT activity_logs_entity_type_check
  CHECK (
    entity_type IN (
      'vehicle',
      'vehicle_category',
      'article',
      'policy',
      'regulation',
      'legal_guide',
      'contact_submission',
      'admin_user',
      'media_asset',
      'system'
    )
  );

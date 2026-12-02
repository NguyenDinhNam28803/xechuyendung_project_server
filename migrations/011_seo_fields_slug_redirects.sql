-- 011: Trường SEO riêng cho xe và bài viết; tự ghi lại slug cũ khi đổi slug để
-- website trả 301 về địa chỉ mới (link cũ trên Google và mạng xã hội không 404).

ALTER TABLE vehicles
  ADD COLUMN IF NOT EXISTS seo_title VARCHAR(70),
  ADD COLUMN IF NOT EXISTS seo_description VARCHAR(160);
ALTER TABLE articles
  ADD COLUMN IF NOT EXISTS seo_title VARCHAR(70),
  ADD COLUMN IF NOT EXISTS seo_description VARCHAR(160);

-- Slug cũ → nội dung hiện tại (theo id, nên đổi slug nhiều lần A → B → C thì
-- link A vẫn tới C). Xóa nội dung thì xóa luôn chuyển hướng của nó.
CREATE TABLE slug_redirects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type VARCHAR(20) NOT NULL CHECK (entity_type IN ('vehicle', 'article')),
  old_slug VARCHAR(120) NOT NULL,
  vehicle_id UUID REFERENCES vehicles (id) ON DELETE CASCADE,
  article_id UUID REFERENCES articles (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT slug_redirects_target_check CHECK (
    (entity_type = 'vehicle') = (vehicle_id IS NOT NULL)
    AND (entity_type = 'article') = (article_id IS NOT NULL)
  ),
  CONSTRAINT slug_redirects_old_slug_key UNIQUE (entity_type, old_slug)
);

-- TG_ARGV[0] = 'vehicle' | 'article'.
--  - Đổi slug: ghi slug cũ trỏ tới nội dung này.
--  - Slug (mới hoặc khi tạo) trùng một slug cũ đang chuyển hướng: nội dung
--    thật thắng, xóa chuyển hướng đó.
CREATE OR REPLACE FUNCTION track_slug_redirect() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM slug_redirects
  WHERE entity_type = TG_ARGV[0] AND old_slug = NEW.slug;

  IF TG_OP = 'UPDATE' AND OLD.slug IS DISTINCT FROM NEW.slug THEN
    IF TG_ARGV[0] = 'vehicle' THEN
      INSERT INTO slug_redirects (entity_type, old_slug, vehicle_id)
      VALUES ('vehicle', OLD.slug, NEW.id)
      ON CONFLICT (entity_type, old_slug)
      DO UPDATE SET vehicle_id = EXCLUDED.vehicle_id, created_at = NOW();
    ELSE
      INSERT INTO slug_redirects (entity_type, old_slug, article_id)
      VALUES ('article', OLD.slug, NEW.id)
      ON CONFLICT (entity_type, old_slug)
      DO UPDATE SET article_id = EXCLUDED.article_id, created_at = NOW();
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER vehicles_track_slug_redirect
  AFTER INSERT OR UPDATE OF slug ON vehicles
  FOR EACH ROW EXECUTE FUNCTION track_slug_redirect('vehicle');
CREATE TRIGGER articles_track_slug_redirect
  AFTER INSERT OR UPDATE OF slug ON articles
  FOR EACH ROW EXECUTE FUNCTION track_slug_redirect('article');

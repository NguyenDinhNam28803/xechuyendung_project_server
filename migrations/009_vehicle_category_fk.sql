-- 009: Xe gắn với danh mục bằng khóa ngoại; danh mục có slug ổn định cho URL.
--
-- vehicles.category_id là NGUỒN DỮ LIỆU CHUẨN (khóa ngoại, NOT NULL).
-- vehicles.category (tên danh mục) được GIỮ LẠI làm bản sao do trigger đồng bộ:
--   - index tìm kiếm trigram (migration 006) và API công khai đang dùng cột này;
--   - client cũ chỉ gửi tên danh mục vẫn hoạt động: trigger tra id theo tên.
-- Nhờ trigger, mọi đường ghi (API, import, SQL tay) đều không thể gán xe vào
-- danh mục không tồn tại, và đổi tên danh mục tự cập nhật tên trên xe.

-- 1. Slug cho danh mục (dùng trong ?loai= của trang /xe).
CREATE FUNCTION pg_temp.vi_slug(value TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE AS $$
  SELECT left(
    btrim(
      regexp_replace(
        lower(translate(value, 'àáạảãâầấậẩẫăằắặẳẵÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴèéẹẻẽêềếệểễÈÉẸẺẼÊỀẾỆỂỄìíịỉĩÌÍỊỈĨòóọỏõôồốộổỗơờớợởỡÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠùúụủũưừứựửữÙÚỤỦŨƯỪỨỰỬỮỳýỵỷỹỲÝỴỶỸđĐ', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaeeeeeeeeeeeeeeeeeeeeeeiiiiiiiiiioooooooooooooooooooooooooooooooooouuuuuuuuuuuuuuuuuuuuuuyyyyyyyyyydd')),
        '[^a-z0-9]+', '-', 'g'
      ),
      '-'
    ),
    100
  )
$$;

ALTER TABLE vehicle_categories ADD COLUMN IF NOT EXISTS slug VARCHAR(100);

-- Danh mục đang được xe dùng mà chưa có trong bảng (so khớp không phân biệt
-- hoa thường); tạo trước khi sinh slug để mọi danh mục được xử lý như nhau.
INSERT INTO vehicle_categories (name, sort_order)
SELECT DISTINCT ON (lower(btrim(v.category))) btrim(v.category), 100
FROM vehicles v
WHERE NOT EXISTS (
  SELECT 1 FROM vehicle_categories c WHERE lower(c.name) = lower(btrim(v.category))
)
ORDER BY lower(btrim(v.category)), v.created_at, v.id;

-- Giữ nguyên slug của bốn danh mục gốc mà website đã dùng trong link ?loai=.
UPDATE vehicle_categories c SET slug = known.slug
FROM (VALUES
  ('xe tải', 'xe-tai'),
  ('xe chữa cháy', 'xe-chua-chay'),
  ('xe cứu hộ', 'xe-cuu-ho'),
  ('xe bồn / xe môi trường', 'xe-bon-moi-truong')
) AS known(name, slug)
WHERE lower(c.name) = known.name AND c.slug IS NULL;

UPDATE vehicle_categories SET slug = pg_temp.vi_slug(name) WHERE slug IS NULL;
UPDATE vehicle_categories SET slug = 'danh-muc' WHERE slug = '';

-- Hai tên khác nhau có thể ra cùng slug: thêm hậu tố cho các bản sau.
WITH ranked AS (
  SELECT id, slug,
         row_number() OVER (PARTITION BY slug ORDER BY sort_order, created_at, id) AS n
  FROM vehicle_categories
)
UPDATE vehicle_categories c
SET slug = left(ranked.slug, 94) || '-' || left(c.id::text, 5)
FROM ranked
WHERE c.id = ranked.id AND ranked.n > 1;

ALTER TABLE vehicle_categories
  ALTER COLUMN slug SET NOT NULL,
  ADD CONSTRAINT vehicle_categories_slug_format
    CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
CREATE UNIQUE INDEX vehicle_categories_slug_key ON vehicle_categories (slug);

-- 2. Khóa ngoại từ xe tới danh mục.
ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS category_id UUID;

UPDATE vehicles v
SET category_id = c.id, category = c.name
FROM vehicle_categories c
WHERE lower(c.name) = lower(btrim(v.category));

ALTER TABLE vehicles
  ALTER COLUMN category_id SET NOT NULL,
  ADD CONSTRAINT vehicles_category_id_fkey
    FOREIGN KEY (category_id) REFERENCES vehicle_categories (id) ON DELETE RESTRICT;
CREATE INDEX vehicles_category_id_idx ON vehicles (category_id);

-- 3. Đồng bộ tên danh mục trên xe.
-- Ghi category_id → lấy tên theo id. Chỉ ghi tên (client cũ, import) → tra id
-- theo tên. Không tìm thấy → lỗi 23503 (foreign_key_violation), API trả 400.
CREATE OR REPLACE FUNCTION vehicles_sync_category() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  found_id UUID;
  found_name TEXT;
BEGIN
  IF NEW.category_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.category_id IS DISTINCT FROM OLD.category_id) THEN
    SELECT name INTO found_name FROM vehicle_categories WHERE id = NEW.category_id;
    IF found_name IS NULL THEN
      RAISE EXCEPTION 'Danh mục xe không tồn tại.'
        USING ERRCODE = 'foreign_key_violation';
    END IF;
    NEW.category := found_name;
  ELSIF TG_OP = 'INSERT' OR NEW.category IS DISTINCT FROM OLD.category THEN
    SELECT id, name INTO found_id, found_name
    FROM vehicle_categories WHERE lower(name) = lower(btrim(NEW.category));
    IF found_id IS NULL THEN
      RAISE EXCEPTION 'Danh mục xe không tồn tại.'
        USING ERRCODE = 'foreign_key_violation';
    END IF;
    NEW.category_id := found_id;
    NEW.category := found_name;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER vehicles_sync_category
  BEFORE INSERT OR UPDATE OF category, category_id ON vehicles
  FOR EACH ROW EXECUTE FUNCTION vehicles_sync_category();

-- Đổi tên danh mục → cập nhật bản sao tên trên mọi xe thuộc danh mục đó.
CREATE OR REPLACE FUNCTION vehicle_categories_propagate_name() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.name IS DISTINCT FROM OLD.name THEN
    UPDATE vehicles SET category = NEW.name WHERE category_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER vehicle_categories_propagate_name
  AFTER UPDATE OF name ON vehicle_categories
  FOR EACH ROW EXECUTE FUNCTION vehicle_categories_propagate_name();

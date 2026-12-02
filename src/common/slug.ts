/**
 * Slug từ tên tiếng Việt: bỏ dấu, "đ" → "d", chỉ giữ chữ thường, số và dấu
 * gạch ngang. Cùng quy tắc với `slugify` phía client và hàm tạm `vi_slug`
 * trong migration 009.
 */
export function slugify(value: string, maxLength = 100) {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/, '');
}

export const slugPattern = /^[a-z0-9]+(-[a-z0-9]+)*$/;

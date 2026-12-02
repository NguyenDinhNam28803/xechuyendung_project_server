import { slugify, slugPattern } from './slug.js';

describe('slugify', () => {
  it('bỏ dấu tiếng Việt, đổi đ thành d và nối bằng gạch ngang', () => {
    expect(slugify('Xe chữa cháy')).toBe('xe-chua-chay');
    expect(slugify('Đầu kéo  Mỹ')).toBe('dau-keo-my');
    expect(slugify('Xe bồn / xe môi trường')).toBe('xe-bon-xe-moi-truong');
  });

  it('cắt theo độ dài tối đa mà không để gạch ngang ở cuối', () => {
    expect(slugify('ab cd', 3)).toBe('ab');
  });

  it('kết quả luôn khớp định dạng slug được chấp nhận', () => {
    for (const name of ['Xe tải', '  --Xe  ben--  ', 'Xe 4x4 (cứu hộ)']) {
      expect(slugPattern.test(slugify(name))).toBe(true);
    }
  });
});

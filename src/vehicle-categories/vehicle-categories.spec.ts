import { BadRequestException } from '@nestjs/common';
import { parseVehicleCategoryInput } from './vehicle-categories.service.js';

describe('parseVehicleCategoryInput', () => {
  it('sinh slug từ tên khi tạo mới mà không gửi slug', () => {
    expect(parseVehicleCategoryInput({ name: 'Xe cứu hộ giao thông' })).toEqual(
      {
        name: 'Xe cứu hộ giao thông',
        slug: 'xe-cuu-ho-giao-thong',
        description: '',
        sortOrder: 0,
      },
    );
  });

  it('giữ slug người dùng nhập nếu đúng định dạng', () => {
    expect(
      parseVehicleCategoryInput({ name: 'Xe bồn', slug: 'xe-bon-moi-truong' }),
    ).toMatchObject({ slug: 'xe-bon-moi-truong' });
  });

  it('từ chối slug có dấu, chữ hoa hoặc khoảng trắng', () => {
    for (const slug of ['Xe-tai', 'xe tai', 'xe-tải', '-xe-']) {
      expect(() => parseVehicleCategoryInput({ name: 'Xe', slug })).toThrow(
        BadRequestException,
      );
    }
  });

  it('khi cập nhật, không đổi slug nếu không gửi', () => {
    expect(parseVehicleCategoryInput({ name: 'Tên mới' }, true)).toEqual({
      name: 'Tên mới',
    });
  });
});

import { BadRequestException } from '@nestjs/common';
import sharp, { type Metadata } from 'sharp';

/** Giới hạn dung lượng file nhận vào (byte). Dưới mức 4,5 MB của serverless Vercel. */
export const maximumUploadBytes = 4 * 1024 * 1024;
/** Cạnh dài nhất sau khi xử lý (px): đủ cho ảnh toàn màn hình, nhẹ cho di động. */
export const maximumImageEdge = 2000;
/** Chống "bom giải nén": ảnh nhỏ về byte nhưng rất lớn về số điểm ảnh. */
const maximumInputPixels = 40_000_000;
const acceptedFormats = new Set(['jpeg', 'png', 'webp']);

export type ProcessedImage = {
  data: Buffer;
  contentType: 'image/webp';
  extension: 'webp';
  width: number;
  height: number;
};

/**
 * Giải mã thật ảnh tải lên (không tin phần mở rộng hay Content-Type do trình
 * duyệt gửi), chỉ nhận JPEG/PNG/WebP, xoay theo EXIF, thu nhỏ về tối đa
 * 2000 px và mã hóa lại sang WebP. Mã hóa lại loại bỏ toàn bộ metadata (EXIF,
 * GPS chụp từ điện thoại) và mọi dữ liệu lạ cài kèm trong file.
 */
export async function processUploadedImage(
  input: Buffer,
): Promise<ProcessedImage> {
  if (input.length === 0) {
    throw new BadRequestException('File ảnh trống.');
  }
  if (input.length > maximumUploadBytes) {
    throw new BadRequestException('Ảnh vượt quá 4 MB.');
  }

  let metadata: Metadata;
  try {
    metadata = await sharp(input, {
      limitInputPixels: maximumInputPixels,
    }).metadata();
  } catch {
    throw new BadRequestException('File không phải ảnh hợp lệ.');
  }
  if (!metadata.format || !acceptedFormats.has(metadata.format)) {
    throw new BadRequestException('Chỉ nhận ảnh JPEG, PNG hoặc WebP.');
  }
  if ((metadata.pages ?? 1) > 1) {
    throw new BadRequestException('Không nhận ảnh động.');
  }

  try {
    const { data, info } = await sharp(input, {
      limitInputPixels: maximumInputPixels,
      failOn: 'error',
    })
      .rotate()
      .resize({
        width: maximumImageEdge,
        height: maximumImageEdge,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    return {
      data,
      contentType: 'image/webp',
      extension: 'webp',
      width: info.width,
      height: info.height,
    };
  } catch {
    throw new BadRequestException('Không đọc được nội dung ảnh.');
  }
}

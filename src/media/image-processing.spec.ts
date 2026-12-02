import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';
import {
  maximumUploadBytes,
  processUploadedImage,
} from './image-processing.js';

function solid(width: number, height: number) {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 200, g: 30, b: 30 },
    },
  });
}

describe('processUploadedImage', () => {
  it('re-encodes JPEG/PNG to WebP and keeps small images at their size', async () => {
    const png = await solid(640, 480).png().toBuffer();
    const result = await processUploadedImage(png);
    expect(result).toMatchObject({
      contentType: 'image/webp',
      extension: 'webp',
      width: 640,
      height: 480,
    });
    expect((await sharp(result.data).metadata()).format).toBe('webp');
  });

  it('shrinks the long edge to 2000 px keeping the aspect ratio', async () => {
    const jpeg = await solid(3000, 1500).jpeg().toBuffer();
    const result = await processUploadedImage(jpeg);
    expect([result.width, result.height]).toEqual([2000, 1000]);
  });

  it('applies the EXIF orientation and drops all metadata (GPS from phones)', async () => {
    const rotated = await solid(400, 200)
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    expect((await sharp(rotated).metadata()).exif).toBeDefined();

    const result = await processUploadedImage(rotated);
    // Orientation 6 = xoay 90°: ảnh dọc sau khi xử lý.
    expect([result.width, result.height]).toEqual([200, 400]);
    const metadata = await sharp(result.data).metadata();
    expect(metadata.exif).toBeUndefined();
    expect(metadata.orientation).toBeUndefined();
  });

  it.each([
    ['empty file', Buffer.alloc(0)],
    ['text disguised as an image', Buffer.from('<script>alert(1)</script>')],
    ['file over 4 MB', Buffer.alloc(maximumUploadBytes + 1, 1)],
  ])('rejects %s with 400', async (_label, input) => {
    await expect(processUploadedImage(input)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('rejects formats other than JPEG, PNG and WebP', async () => {
    const gif = await solid(10, 10).gif().toBuffer();
    await expect(processUploadedImage(gif)).rejects.toThrow(
      'Chỉ nhận ảnh JPEG, PNG hoặc WebP.',
    );
  });
});

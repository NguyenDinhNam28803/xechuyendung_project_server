import {
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type Actor, insertActivity } from '../activity/activity.service.js';
import { DatabaseService } from '../database/database.service.js';
import { processUploadedImage } from './image-processing.js';
import { type MediaStorage, mediaStorageToken } from './media-storage.js';

export type UploadedMedia = {
  id: string;
  url: string;
  contentType: string;
  byteSize: number;
  width: number;
  height: number;
};

/** Tên file gốc chỉ để hiển thị/tra cứu: bỏ đường dẫn và ký tự điều khiển. */
export function cleanOriginalName(name: string | undefined) {
  if (!name) return null;
  const base = name.split(/[\\/]/).pop() ?? '';
  // \p{Cc}: ký tự điều khiển (xuống dòng, NUL...) không được vào log/nhật ký.
  const cleaned = base
    .replace(/\p{Cc}/gu, '')
    .trim()
    .slice(0, 255);
  return cleaned || null;
}

@Injectable()
export class MediaService {
  private readonly logger = new Logger(MediaService.name);

  constructor(
    private readonly database: DatabaseService,
    @Inject(mediaStorageToken) private readonly storage: MediaStorage | null,
  ) {}

  /**
   * Xử lý ảnh (giải mã, thu nhỏ, mã hóa lại WebP), lưu vào storage với tên
   * ngẫu nhiên, rồi ghi bảng media_assets + nhật ký trong một transaction.
   * Ghi database lỗi thì xóa file vừa lưu để không để lại file mồ côi.
   */
  async upload(
    file: { buffer: Buffer; originalname?: string },
    actor: Actor,
  ): Promise<UploadedMedia> {
    if (!this.storage) {
      throw new ServiceUnavailableException(
        'Máy chủ chưa cấu hình nơi lưu ảnh (MEDIA_STORAGE).',
      );
    }
    const image = await processUploadedImage(file.buffer);
    const now = new Date();
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    const key = `vehicles/${now.getUTCFullYear()}/${month}/${randomUUID()}.${image.extension}`;
    const url = await this.storage.put(key, image.data, image.contentType);
    const originalName = cleanOriginalName(file.originalname);

    try {
      return await this.database.withTransaction(async (client) => {
        const result = await client.query<{ id: string }>(
          `INSERT INTO media_assets
             (storage_key, url, content_type, byte_size, width, height,
              original_name, uploaded_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [
            key,
            url,
            image.contentType,
            image.data.length,
            image.width,
            image.height,
            originalName,
            actor.id,
          ],
        );
        const id = result.rows[0].id;
        await insertActivity(client, {
          actor,
          action: 'CREATE',
          entityType: 'media_asset',
          entityId: id,
          entityLabel: `Tải ảnh lên: ${originalName ?? key}`,
        });
        return {
          id,
          url,
          contentType: image.contentType,
          byteSize: image.data.length,
          width: image.width,
          height: image.height,
        };
      });
    } catch (error) {
      await this.storage
        .remove(key)
        .catch((removeError: unknown) =>
          this.logger.warn(
            `Could not remove orphaned media ${key}: ${String(removeError)}`,
          ),
        );
      throw error;
    }
  }
}

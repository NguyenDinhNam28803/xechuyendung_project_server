import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

/**
 * Nơi lưu file ảnh. Production dùng Supabase Storage (bucket công khai, chỉ
 * server ghi bằng service role key). Phát triển và CI dùng thư mục cục bộ do
 * chính API phục vụ tại /media, để không cần tài khoản Supabase khi chạy test.
 */
export interface MediaStorage {
  readonly kind: 'supabase' | 'local';
  /** Lưu file và trả URL công khai. */
  put(key: string, data: Buffer, contentType: string): Promise<string>;
  remove(key: string): Promise<void>;
}

export const mediaStorageToken = Symbol('MediaStorage');

/** Khóa lưu trữ hợp lệ: thư mục/tên chỉ gồm chữ thường, số, gạch ngang, gạch chéo. */
const keyPattern = /^[a-z0-9][a-z0-9/-]{0,250}\.[a-z0-9]{2,5}$/;

function assertKey(key: string) {
  if (!keyPattern.test(key) || key.includes('..') || key.includes('//')) {
    throw new Error(`Invalid media storage key: ${key}`);
  }
}

export class SupabaseMediaStorage implements MediaStorage {
  readonly kind = 'supabase';
  private readonly logger = new Logger(SupabaseMediaStorage.name);

  constructor(
    private readonly projectUrl: string,
    private readonly serviceKey: string,
    private readonly bucket: string,
  ) {}

  publicUrl(key: string) {
    return `${this.projectUrl}/storage/v1/object/public/${this.bucket}/${key}`;
  }

  async put(key: string, data: Buffer, contentType: string) {
    assertKey(key);
    const response = await fetch(
      `${this.projectUrl}/storage/v1/object/${this.bucket}/${key}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.serviceKey}`,
          apikey: this.serviceKey,
          'Content-Type': contentType,
          // Tên file là UUID, nội dung không bao giờ đổi: cache dài hạn.
          'Cache-Control': 'max-age=31536000',
          'x-upsert': 'false',
        },
        body: new Uint8Array(data),
        signal: AbortSignal.timeout(20_000),
      },
    ).catch((error: unknown) => {
      this.logger.error(`Supabase Storage unreachable: ${String(error)}`);
      return null;
    });
    if (!response?.ok) {
      if (response) {
        this.logger.error(
          `Supabase Storage upload failed: ${response.status} ${await response.text().catch(() => '')}`,
        );
      }
      throw new ServiceUnavailableException(
        'Không lưu được ảnh. Vui lòng thử lại.',
      );
    }
    return this.publicUrl(key);
  }

  async remove(key: string) {
    assertKey(key);
    await fetch(`${this.projectUrl}/storage/v1/object/${this.bucket}/${key}`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${this.serviceKey}`,
        apikey: this.serviceKey,
      },
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
  }
}

export class LocalMediaStorage implements MediaStorage {
  readonly kind = 'local';

  constructor(
    readonly directory: string,
    private readonly publicBaseUrl: string,
  ) {}

  private pathOf(key: string) {
    assertKey(key);
    const root = resolve(this.directory);
    const path = resolve(join(root, key));
    if (!path.startsWith(root + sep)) {
      throw new Error(`Media key escapes the storage directory: ${key}`);
    }
    return path;
  }

  async put(key: string, data: Buffer) {
    const path = this.pathOf(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data, { flag: 'wx' });
    return `${this.publicBaseUrl}/media/${key}`;
  }

  async remove(key: string) {
    await rm(this.pathOf(key), { force: true });
  }
}

/**
 * Chọn nơi lưu theo biến môi trường:
 *  - MEDIA_STORAGE=supabase: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
 *    SUPABASE_STORAGE_BUCKET (mặc định "vehicle-images");
 *  - MEDIA_STORAGE=local: MEDIA_LOCAL_DIR (mặc định ./uploads) và
 *    MEDIA_PUBLIC_BASE_URL (gốc URL của API, ví dụ http://127.0.0.1:4000).
 * Không cấu hình: tải ảnh lên trả 503, phần còn lại của API vẫn chạy.
 */
export function createMediaStorage(
  env: NodeJS.ProcessEnv = process.env,
): MediaStorage | null {
  const kind = env.MEDIA_STORAGE?.trim();
  if (kind === 'supabase') {
    const projectUrl = env.SUPABASE_URL?.trim().replace(/\/+$/, '');
    const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    if (!projectUrl || !projectUrl.startsWith('https://') || !serviceKey) {
      throw new Error(
        'MEDIA_STORAGE=supabase requires SUPABASE_URL (https) and SUPABASE_SERVICE_ROLE_KEY.',
      );
    }
    return new SupabaseMediaStorage(
      projectUrl,
      serviceKey,
      env.SUPABASE_STORAGE_BUCKET?.trim() || 'vehicle-images',
    );
  }
  if (kind === 'local') {
    const base = env.MEDIA_PUBLIC_BASE_URL?.trim().replace(/\/+$/, '');
    if (!base || !/^https?:\/\//.test(base)) {
      throw new Error('MEDIA_STORAGE=local requires MEDIA_PUBLIC_BASE_URL.');
    }
    return new LocalMediaStorage(
      env.MEDIA_LOCAL_DIR?.trim() || 'uploads',
      base,
    );
  }
  if (kind) throw new Error(`Unknown MEDIA_STORAGE value: ${kind}`);
  return null;
}

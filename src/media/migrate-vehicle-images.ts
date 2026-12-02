/**
 * Chuyển ảnh xe cũ (đường dẫn build của Next.js `/_next/static/media/<tên>.<hash>.<đuôi>`)
 * sang kho lưu ảnh (Supabase Storage hoặc thư mục cục bộ), rồi cập nhật
 * `vehicles.images`. Đường dẫn build đổi mỗi khi ảnh hoặc cách build thay đổi,
 * nên ảnh trong database có thể hỏng; URL trong kho lưu ảnh thì cố định.
 *
 * Cách dùng (sau `npm run build`, với DATABASE_URL và MEDIA_STORAGE đã đặt):
 *   npm run media:migrate-images -- --assets ../xechuyendung_project/app/assets
 *   npm run media:migrate-images -- --assets ../xechuyendung_project/app/assets --apply
 *
 * Mặc định chỉ in kế hoạch (dry run); `--apply` mới tải ảnh lên và ghi database.
 * Chạy lại an toàn: ảnh đã chuyển (URL không còn là /_next/static/media) được bỏ qua.
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { insertActivity } from '../activity/activity.service.js';
import { DatabaseService } from '../database/database.service.js';
import { processUploadedImage } from './image-processing.js';
import { createMediaStorage, type MediaStorage } from './media-storage.js';

const builtAssetPattern =
  /^\/_next\/static\/media\/(.+)\.[A-Za-z0-9_-]{6,}\.(jpe?g|png|webp)$/i;

export type ImagePlan =
  | { kind: 'keep'; url: string }
  | { kind: 'migrate'; url: string; source: string }
  | { kind: 'missing'; url: string; wanted: string };

/** Tên file gốc của một đường dẫn build, ví dụ `faw-j6l-01.png`; null nếu không phải. */
export function originalAssetName(url: string) {
  const match = builtAssetPattern.exec(url);
  return match ? `${match[1]}.${match[2]}`.toLowerCase() : null;
}

/** Lập kế hoạch cho một danh sách ảnh dựa trên chỉ mục tên file → đường dẫn. */
export function planImages(
  urls: string[],
  assets: Map<string, string>,
): ImagePlan[] {
  return urls.map((url) => {
    const wanted = originalAssetName(url);
    if (!wanted) return { kind: 'keep', url };
    const source = assets.get(wanted);
    return source
      ? { kind: 'migrate', url, source }
      : { kind: 'missing', url, wanted };
  });
}

/** Chỉ mục tên file (chữ thường) → đường dẫn; tên trùng bị loại vì không biết chọn file nào. */
export async function indexAssets(directory: string) {
  const found = new Map<string, string[]>();
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const name = entry.name.toLowerCase();
    const path = join(entry.parentPath, entry.name);
    found.set(name, [...(found.get(name) ?? []), path]);
  }
  const assets = new Map<string, string>();
  const ambiguous: string[] = [];
  for (const [name, paths] of found) {
    if (paths.length === 1) assets.set(name, paths[0]);
    else ambiguous.push(name);
  }
  return { assets, ambiguous };
}

type Options = { assetsDirectory: string; apply: boolean };

function parseArguments(argv: string[]): Options {
  const index = argv.indexOf('--assets');
  const assetsDirectory = index >= 0 ? argv[index + 1] : undefined;
  if (!assetsDirectory) {
    throw new Error('Thiếu --assets <thư mục app/assets của repo client>.');
  }
  return { assetsDirectory, apply: argv.includes('--apply') };
}

async function migrate(
  database: DatabaseService,
  storage: MediaStorage,
  options: Options,
) {
  const { assets, ambiguous } = await indexAssets(options.assetsDirectory);
  const vehicles = await database.query<{
    id: string;
    slug: string;
    name: string;
    images: string[];
  }>('SELECT id, slug, name, images FROM vehicles ORDER BY slug');
  // Một file nguồn dùng cho nhiều xe chỉ tải lên một lần.
  const uploaded = new Map<string, string>();
  const summary = {
    vehicles: 0,
    migrated: 0,
    kept: 0,
    missing: [] as string[],
  };

  for (const vehicle of vehicles.rows) {
    const plan = planImages(vehicle.images, assets);
    if (!plan.some((item) => item.kind === 'migrate')) {
      summary.kept += plan.length;
      for (const item of plan) {
        if (item.kind === 'missing')
          summary.missing.push(`${vehicle.slug}: ${item.wanted}`);
      }
      continue;
    }
    summary.vehicles += 1;
    const next: string[] = [];
    for (const item of plan) {
      if (item.kind === 'keep') {
        summary.kept += 1;
        next.push(item.url);
      } else if (item.kind === 'missing') {
        // Giữ nguyên đường dẫn cũ để không làm mất ảnh; báo lại cuối cùng.
        summary.missing.push(`${vehicle.slug}: ${item.wanted}`);
        next.push(item.url);
      } else {
        summary.migrated += 1;
        console.log(`  ${vehicle.slug}: ${basename(item.source)}`);
        if (!options.apply) {
          next.push(item.url);
          continue;
        }
        let url = uploaded.get(item.source);
        if (!url) {
          const image = await processUploadedImage(await readFile(item.source));
          const key = `vehicles/migrated/${vehicle.slug.slice(0, 80)}-${randomUUID()}.${image.extension}`;
          url = await storage.put(key, image.data, image.contentType);
          await database.query(
            `INSERT INTO media_assets
               (storage_key, url, content_type, byte_size, width, height, original_name)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
              key,
              url,
              image.contentType,
              image.data.length,
              image.width,
              image.height,
              basename(item.source),
            ],
          );
          uploaded.set(item.source, url);
        }
        next.push(url);
      }
    }
    if (options.apply) {
      await database.withTransaction(async (client) => {
        await client.query(
          'UPDATE vehicles SET images = $1::jsonb WHERE id = $2',
          [JSON.stringify(next), vehicle.id],
        );
        await insertActivity(client, {
          actor: { id: null, username: 'system' },
          action: 'UPDATE',
          entityType: 'vehicle',
          entityId: vehicle.id,
          entityLabel: `${vehicle.name}: chuyển ảnh sang kho lưu ảnh`,
        });
      });
    }
  }

  console.log(
    `\n${options.apply ? 'Đã chuyển' : 'Sẽ chuyển (dry run)'}: ${summary.migrated} ảnh của ${summary.vehicles} xe; giữ nguyên ${summary.kept} ảnh.`,
  );
  if (summary.missing.length) {
    console.log(
      `Không tìm thấy file gốc (giữ đường dẫn cũ): ${summary.missing.length}`,
    );
    for (const line of summary.missing) console.log(`  - ${line}`);
  }
  if (ambiguous.length) {
    console.log(
      `Tên file trùng trong thư mục assets (bỏ qua): ${ambiguous.join(', ')}`,
    );
  }
  if (!options.apply) console.log('\nChạy lại với --apply để thực hiện.');
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const storage = createMediaStorage();
  if (!storage) throw new Error('Cần đặt MEDIA_STORAGE (supabase hoặc local).');
  const database = new DatabaseService();
  try {
    await migrate(database, storage, options);
  } finally {
    await database.onModuleDestroy();
  }
}

// Chỉ chạy khi gọi trực tiếp (test chỉ import các hàm thuần ở trên).
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}

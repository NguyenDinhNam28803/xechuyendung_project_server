import 'dotenv/config';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import sharp from 'sharp';
import type { Actor } from '../src/activity/activity.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { LocalMediaStorage } from '../src/media/media-storage.js';
import { MediaService } from '../src/media/media.service.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const integrationEnabled = process.env.RUN_POSTGRES_INTEGRATION === 'true';
const describeIntegration =
  integrationEnabled && testDatabaseUrl ? describe : describe.skip;

const actor: Actor = { id: null, username: 'integration' };

/** Tải ảnh lên: xử lý ảnh + lưu file + ghi media_assets và nhật ký (migration 010). */
describeIntegration('PostgreSQL integration: media uploads', () => {
  let database: DatabaseService;
  let pool: Pool;
  let directory: string;
  let media: MediaService;

  beforeAll(async () => {
    const name = decodeURIComponent(
      new URL(testDatabaseUrl!).pathname.slice(1),
    );
    if (!/(^|[_-])test([_-]|$)/i.test(name)) {
      throw new Error('Integration tests require a database named *test*.');
    }
    process.env.DATABASE_URL = testDatabaseUrl;
    await import('../scripts/migrate.js');
    database = new DatabaseService();
    pool = new Pool({ connectionString: testDatabaseUrl });
    directory = await mkdtemp(join(tmpdir(), 'media-int-'));
    media = new MediaService(
      database,
      new LocalMediaStorage(directory, 'http://127.0.0.1:4000'),
    );
  }, 30_000);

  afterAll(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
    await database?.onModuleDestroy();
    await pool?.end();
  });

  it('stores a processed WebP, records the asset and audits the upload', async () => {
    const jpeg = await sharp({
      create: { width: 2400, height: 1200, channels: 3, background: '#336699' },
    })
      .jpeg()
      .toBuffer();

    const uploaded = await media.upload(
      { buffer: jpeg, originalname: 'xe-tai-hino.jpg' },
      actor,
    );
    expect(uploaded).toMatchObject({
      contentType: 'image/webp',
      width: 2000,
      height: 1000,
    });
    expect(uploaded.url).toMatch(
      /^http:\/\/127\.0\.0\.1:4000\/media\/vehicles\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.webp$/,
    );

    const key = uploaded.url.split('/media/')[1];
    const stored = await readFile(join(directory, key));
    expect(stored.length).toBe(uploaded.byteSize);
    expect((await sharp(stored).metadata()).format).toBe('webp');

    const row = await pool.query<{ originalName: string; byteSize: number }>(
      `SELECT original_name AS "originalName", byte_size AS "byteSize"
       FROM media_assets WHERE id = $1`,
      [uploaded.id],
    );
    expect(row.rows[0]).toEqual({
      originalName: 'xe-tai-hino.jpg',
      byteSize: uploaded.byteSize,
    });
    const audit = await pool.query(
      `SELECT 1 FROM activity_logs
       WHERE entity_type = 'media_asset' AND entity_id = $1 AND action = 'CREATE'`,
      [uploaded.id],
    );
    expect(audit.rowCount).toBe(1);

    await pool.query('DELETE FROM media_assets WHERE id = $1', [uploaded.id]);
  });

  it('rejects a non-image without writing a file or a row', async () => {
    const before = await pool.query<{ total: number }>(
      'SELECT COUNT(*)::int AS total FROM media_assets',
    );
    await expect(
      media.upload({ buffer: Buffer.from('%PDF-1.7 not an image') }, actor),
    ).rejects.toMatchObject({ status: 400 });
    const after = await pool.query<{ total: number }>(
      'SELECT COUNT(*)::int AS total FROM media_assets',
    );
    expect(after.rows[0].total).toBe(before.rows[0].total);
  });

  it('answers 503 when no storage is configured', async () => {
    const disabled = new MediaService(database, null);
    await expect(
      disabled.upload({ buffer: Buffer.from('x') }, actor),
    ).rejects.toMatchObject({ status: 503 });
  });
});

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createMediaStorage,
  LocalMediaStorage,
  SupabaseMediaStorage,
} from './media-storage.js';
import { cleanOriginalName } from './media.service.js';

describe('createMediaStorage', () => {
  it('is disabled when MEDIA_STORAGE is not set', () => {
    expect(createMediaStorage({})).toBeNull();
  });

  it('builds the Supabase driver and its public URL', () => {
    const storage = createMediaStorage({
      MEDIA_STORAGE: 'supabase',
      SUPABASE_URL: 'https://abc.supabase.co/',
      SUPABASE_SERVICE_ROLE_KEY: 'service-key',
    });
    expect(storage).toBeInstanceOf(SupabaseMediaStorage);
    expect((storage as SupabaseMediaStorage).publicUrl('vehicles/a.webp')).toBe(
      'https://abc.supabase.co/storage/v1/object/public/vehicle-images/vehicles/a.webp',
    );
  });

  it.each([
    {
      MEDIA_STORAGE: 'supabase',
      SUPABASE_URL: 'http://abc.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'k',
    },
    { MEDIA_STORAGE: 'supabase', SUPABASE_URL: 'https://abc.supabase.co' },
    { MEDIA_STORAGE: 'local' },
    { MEDIA_STORAGE: 's3' },
  ])('fails fast on an incomplete configuration %#', (env) => {
    expect(() => createMediaStorage(env)).toThrow();
  });
});

describe('LocalMediaStorage', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'media-'));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('writes the file and returns its URL under /media', async () => {
    const storage = new LocalMediaStorage(directory, 'http://127.0.0.1:4000');
    const url = await storage.put('vehicles/2026/12/a.webp', Buffer.from('x'));
    expect(url).toBe('http://127.0.0.1:4000/media/vehicles/2026/12/a.webp');
    expect(
      await readFile(join(directory, 'vehicles/2026/12/a.webp'), 'utf8'),
    ).toBe('x');
    // Tên file là UUID: không bao giờ ghi đè file đã có.
    await expect(
      storage.put('vehicles/2026/12/a.webp', Buffer.from('y')),
    ).rejects.toThrow();
  });

  it.each([
    '../escape.webp',
    'vehicles/../../x.webp',
    '/abs.webp',
    'Upper.webp',
    'no-extension',
  ])('refuses unsafe key %s', async (key) => {
    const storage = new LocalMediaStorage(directory, 'http://localhost');
    await expect(storage.put(key, Buffer.from('x'))).rejects.toThrow();
  });
});

describe('cleanOriginalName', () => {
  it('keeps only the base name without control characters', () => {
    expect(cleanOriginalName('C:\\Users\\a\\ảnh xe\n.jpg')).toBe('ảnh xe.jpg');
    expect(cleanOriginalName('../../etc/passwd')).toBe('passwd');
    expect(cleanOriginalName('')).toBeNull();
    expect(cleanOriginalName(undefined)).toBeNull();
  });
});

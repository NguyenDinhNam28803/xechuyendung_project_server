import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  indexAssets,
  originalAssetName,
  planImages,
} from './migrate-vehicle-images.js';

describe('originalAssetName', () => {
  it('recovers the source file name from a Next.js build path', () => {
    expect(
      originalAssetName('/_next/static/media/faw-j6l-01.2769b6vo_awiz.png'),
    ).toBe('faw-j6l-01.png');
    expect(originalAssetName('/_next/static/media/Xe.Tai.ab12cd34.JPG')).toBe(
      'xe.tai.jpg',
    );
  });

  it('leaves storage URLs and other paths alone', () => {
    expect(
      originalAssetName(
        'https://x.supabase.co/storage/v1/object/public/a.webp',
      ),
    ).toBeNull();
    expect(originalAssetName('/images/a.png')).toBeNull();
  });
});

describe('planImages and indexAssets', () => {
  let directory: string;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'assets-'));
    await mkdir(join(directory, 'faw'), { recursive: true });
    await mkdir(join(directory, 'a'), { recursive: true });
    await mkdir(join(directory, 'b'), { recursive: true });
    await writeFile(join(directory, 'faw', 'faw-01.png'), 'x');
    await writeFile(join(directory, 'a', 'same.jpg'), 'x');
    await writeFile(join(directory, 'b', 'same.jpg'), 'x');
  });
  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('migrates known files, keeps remote URLs and reports missing or ambiguous ones', async () => {
    const { assets, ambiguous } = await indexAssets(directory);
    expect(ambiguous).toEqual(['same.jpg']);

    const remote = 'https://cdn.example/a.webp';
    const plan = planImages(
      [
        '/_next/static/media/faw-01.abcdef12.png',
        remote,
        '/_next/static/media/gone.abcdef12.png',
        '/_next/static/media/same.abcdef12.jpg',
      ],
      assets,
    );
    expect(plan.map((item) => item.kind)).toEqual([
      'migrate',
      'keep',
      'missing',
      'missing',
    ]);
    expect(plan[0]).toMatchObject({
      source: join(directory, 'faw', 'faw-01.png'),
    });
  });
});

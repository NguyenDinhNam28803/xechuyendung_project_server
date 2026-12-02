import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import type { Actor } from '../src/activity/activity.service.js';
import { ArticlesService } from '../src/articles/articles.service.js';
import type { VehicleInput } from '../src/content/content-validation.js';
import { DatabaseService } from '../src/database/database.service.js';
import { RedirectsService } from '../src/redirects/redirects.service.js';
import { VehiclesService } from '../src/vehicles/vehicles.service.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const integrationEnabled = process.env.RUN_POSTGRES_INTEGRATION === 'true';
const describeIntegration =
  integrationEnabled && testDatabaseUrl ? describe : describe.skip;

const actor: Actor = { id: null, username: 'integration' };

/** Migration 011: trường SEO, updatedAt công khai, chuyển hướng slug cũ. */
describeIntegration(
  'PostgreSQL integration: SEO fields and slug redirects',
  () => {
    let database: DatabaseService;
    let pool: Pool;
    let vehicles: VehiclesService;
    let redirects: RedirectsService;
    const suffix = randomUUID().slice(0, 8);
    const created: string[] = [];

    function input(
      slug: string,
      overrides: Partial<VehicleInput> = {},
    ): VehicleInput {
      return {
        slug,
        name: `SEO ${suffix}`,
        make: 'Test',
        category: 'Xe tải',
        description: 'Mô tả dài dùng làm mô tả mặc định.',
        artwork: 'cargo',
        images: [],
        badge: 'b',
        useCase: 'u',
        highlights: [],
        knownDetails: [],
        sourceUrl: null,
        isPublished: true,
        seoTitle: null,
        seoDescription: null,
        ...overrides,
      };
    }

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
      vehicles = new VehiclesService(database);
      redirects = new RedirectsService(database);
    }, 30_000);

    afterAll(async () => {
      if (created.length) {
        await pool.query('DELETE FROM vehicles WHERE id = ANY($1::uuid[])', [
          created,
        ]);
      }
      await database?.onModuleDestroy();
      await pool?.end();
    });

    it('saves SEO fields and exposes them with updatedAt on the public API', async () => {
      const vehicle = await vehicles.create(
        input(`seo-a-${suffix}`, {
          seoTitle: 'Xe tải 5 tấn giá tốt',
          seoDescription: 'Tư vấn cấu hình xe tải 5 tấn.',
        }),
        actor,
      );
      created.push(vehicle!.id);
      const publicVehicle = await vehicles.findPublicBySlug(`seo-a-${suffix}`);
      expect(publicVehicle).toMatchObject({
        seoTitle: 'Xe tải 5 tấn giá tốt',
        seoDescription: 'Tư vấn cấu hình xe tải 5 tấn.',
      });
      expect(publicVehicle.updatedAt).toBeInstanceOf(Date);
      expect(publicVehicle).not.toHaveProperty('id');
      expect(publicVehicle).not.toHaveProperty('isPublished');
    });

    it('follows a chain of slug changes to the current slug', async () => {
      const vehicle = await vehicles.create(input(`old-${suffix}`), actor);
      created.push(vehicle!.id);
      await vehicles.update(vehicle!.id, { slug: `mid-${suffix}` }, actor);
      await vehicles.update(vehicle!.id, { slug: `new-${suffix}` }, actor);

      await expect(
        redirects.resolve('vehicle', `old-${suffix}`),
      ).resolves.toEqual({
        slug: `new-${suffix}`,
      });
      await expect(
        redirects.resolve('vehicle', `mid-${suffix}`),
      ).resolves.toEqual({
        slug: `new-${suffix}`,
      });
      // Không chuyển hướng sang bài viết dù cùng slug cũ.
      await expect(
        redirects.resolve('article', `old-${suffix}`),
      ).rejects.toMatchObject({
        status: 404,
      });
    });

    it('lets real content reuse an old slug and hides drafts', async () => {
      const first = await vehicles.create(input(`reuse-${suffix}`), actor);
      created.push(first!.id);
      await vehicles.update(first!.id, { slug: `moved-${suffix}` }, actor);
      await expect(
        redirects.resolve('vehicle', `reuse-${suffix}`),
      ).resolves.toEqual({
        slug: `moved-${suffix}`,
      });

      // Một xe khác lấy lại slug cũ: nội dung thật thắng, chuyển hướng bị xóa.
      const second = await vehicles.create(input(`reuse-${suffix}`), actor);
      created.push(second!.id);
      await expect(
        redirects.resolve('vehicle', `reuse-${suffix}`),
      ).rejects.toMatchObject({
        status: 404,
      });

      // Nội dung đích về bản nháp: không lộ slug mới qua link cũ.
      await vehicles.update(
        first!.id,
        { slug: `draft-${suffix}`, isPublished: false },
        actor,
      );
      await expect(
        redirects.resolve('vehicle', `moved-${suffix}`),
      ).rejects.toMatchObject({
        status: 404,
      });
    });

    it('removes redirects when the content is deleted', async () => {
      const vehicle = await vehicles.create(input(`gone-${suffix}`), actor);
      await vehicles.update(vehicle!.id, { slug: `gone-new-${suffix}` }, actor);
      await vehicles.remove(vehicle!.id, actor);
      const rows = await pool.query(
        'SELECT 1 FROM slug_redirects WHERE old_slug = $1',
        [`gone-${suffix}`],
      );
      expect(rows.rowCount).toBe(0);
    });

    it('records article slug changes too', async () => {
      const articles = new ArticlesService(database);
      const article = await articles.create(
        {
          slug: `art-old-${suffix}`,
          category: 'Kiến thức',
          title: 'Bài thử',
          summary: 's',
          sections: [{ heading: 'h', paragraphs: ['p'] }],
          isPublished: true,
          seoTitle: null,
          seoDescription: null,
        },
        actor,
      );
      await articles.update(article!.id, { slug: `art-new-${suffix}` }, actor);
      await expect(
        redirects.resolve('article', `art-old-${suffix}`),
      ).resolves.toEqual({
        slug: `art-new-${suffix}`,
      });
      await articles.remove(article!.id, actor);
    });
  },
);

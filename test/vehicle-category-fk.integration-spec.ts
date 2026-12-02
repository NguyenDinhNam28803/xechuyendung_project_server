import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import type { Actor } from '../src/activity/activity.service.js';
import type { VehicleInput } from '../src/content/content-validation.js';
import { ContactSubmissionsService } from '../src/contact-submissions/contact-submissions.service.js';
import { parseContactSubmission } from '../src/contact-submissions/contact-submissions.validation.js';
import { DatabaseService } from '../src/database/database.service.js';
import {
  ensureVehicleCategories,
  VehicleCategoriesService,
} from '../src/vehicle-categories/vehicle-categories.service.js';
import {
  insertVehicleIfMissing,
  VehiclesService,
} from '../src/vehicles/vehicles.service.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const integrationEnabled = process.env.RUN_POSTGRES_INTEGRATION === 'true';
const describeIntegration =
  integrationEnabled && testDatabaseUrl ? describe : describe.skip;

const actor: Actor = { id: null, username: 'integration' };

/**
 * Migration 009: xe gắn với danh mục bằng khóa ngoại, tên danh mục trên xe do
 * trigger đồng bộ, danh mục có slug ổn định. Chạy trên PostgreSQL thật vì toàn
 * bộ quy tắc nằm trong database (khóa ngoại + trigger), không nằm trong code.
 */
describeIntegration(
  'PostgreSQL integration: vehicle category foreign key',
  () => {
    let database: DatabaseService;
    let pool: Pool;
    let vehicles: VehiclesService;
    let categories: VehicleCategoriesService;
    const suffix = randomUUID().slice(0, 8);
    const createdVehicles: string[] = [];
    const createdCategories: string[] = [];

    function vehicleInput(overrides: Partial<VehicleInput>): VehicleInput {
      return {
        slug: `fk-${suffix}-${createdVehicles.length}`,
        name: `FK ${suffix}`,
        make: 'Test',
        category: 'Xe tải',
        description: 'd',
        artwork: 'cargo',
        images: [],
        badge: 'b',
        useCase: 'u',
        highlights: [],
        knownDetails: [],
        sourceUrl: null,
        isPublished: false,
        ...overrides,
      };
    }

    async function createVehicle(overrides: Partial<VehicleInput>) {
      const vehicle = await vehicles.create(vehicleInput(overrides), actor);
      createdVehicles.push(vehicle!.id);
      return vehicle!;
    }

    async function categoryId(slug: string) {
      const result = await pool.query<{ id: string }>(
        'SELECT id FROM vehicle_categories WHERE slug = $1',
        [slug],
      );
      return result.rows[0].id;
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
      categories = new VehicleCategoriesService(database);
    }, 30_000);

    afterAll(async () => {
      if (createdVehicles.length) {
        await pool.query('DELETE FROM vehicles WHERE id = ANY($1::uuid[])', [
          createdVehicles,
        ]);
      }
      if (createdCategories.length) {
        await pool.query(
          'DELETE FROM vehicle_categories WHERE id = ANY($1::uuid[])',
          [createdCategories],
        );
      }
      await database?.onModuleDestroy();
      await pool?.end();
    });

    it('keeps the slugs the public site already links to', async () => {
      const result = await categories.findPublic();
      expect(result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'Xe tải', slug: 'xe-tai' }),
          expect.objectContaining({
            name: 'Xe bồn / xe môi trường',
            slug: 'xe-bon-moi-truong',
          }),
        ]),
      );
    });

    it('resolves the category from its id or from its name, case-insensitively', async () => {
      const rescueId = await categoryId('xe-cuu-ho');

      const byId = await createVehicle({
        category: undefined as unknown as string,
        categoryId: rescueId,
      });
      expect(byId).toMatchObject({
        category: 'Xe cứu hộ',
        categoryId: rescueId,
      });

      const byName = await createVehicle({ category: 'XE CỨU HỘ' });
      expect(byName).toMatchObject({
        category: 'Xe cứu hộ',
        categoryId: rescueId,
      });

      // Gửi cả hai mà lệch nhau: id thắng.
      const truckId = await categoryId('xe-tai');
      const moved = await vehicles.update(
        byName.id,
        { category: 'Xe chữa cháy', categoryId: truckId },
        actor,
      );
      expect(moved).toMatchObject({ category: 'Xe tải', categoryId: truckId });
    });

    it('rejects a vehicle whose category does not exist with a 400', async () => {
      await expect(
        createVehicle({ category: `Không tồn tại ${suffix}` }),
      ).rejects.toMatchObject({
        status: 400,
        message: 'Danh mục xe không tồn tại.',
      });
      await expect(
        createVehicle({ categoryId: randomUUID() }),
      ).rejects.toMatchObject({ status: 400 });
    });

    it('renames vehicles with their category and blocks deleting a used category', async () => {
      const category = await categories.create(
        {
          name: `Xe đầu kéo ${suffix}`,
          slug: `xe-dau-keo-${suffix}`,
          description: '',
          sortOrder: 50,
        },
        actor,
      );
      createdCategories.push(category!.id);
      const vehicle = await createVehicle({ categoryId: category!.id });

      await categories.update(
        category!.id,
        { name: `Xe đầu kéo Mỹ ${suffix}` },
        actor,
      );
      const row = await pool.query<{ category: string }>(
        'SELECT category FROM vehicles WHERE id = $1',
        [vehicle.id],
      );
      expect(row.rows[0].category).toBe(`Xe đầu kéo Mỹ ${suffix}`);

      await expect(
        categories.remove(category!.id, actor),
      ).rejects.toMatchObject({
        status: 409,
      });
      // Kể cả SQL tay bỏ qua service cũng bị khóa ngoại chặn.
      await expect(
        pool.query('DELETE FROM vehicle_categories WHERE id = $1', [
          category!.id,
        ]),
      ).rejects.toMatchObject({ code: '23503' });
    });

    it('derives a slug from the name and reports a duplicate slug clearly', async () => {
      const input = {
        name: `Xe nâng ${suffix}`,
        slug: `xe-nang-${suffix}`,
        description: '',
        sortOrder: 60,
      };
      const first = await categories.create(input, actor);
      createdCategories.push(first!.id);
      expect(first).toMatchObject({
        slug: `xe-nang-${suffix}`,
        vehicleCount: 0,
      });

      await expect(
        categories.create({ ...input, name: `Xe nâng khác ${suffix}` }, actor),
      ).rejects.toThrow('Slug danh mục đã được dùng.');
    });

    it('creates missing categories when importing sample vehicles', async () => {
      const name = `Xe quét đường ${suffix}`;
      await database.withTransaction(async (client) => {
        await ensureVehicleCategories(client, [name, name.toUpperCase()]);
        const inserted = await insertVehicleIfMissing(
          client,
          vehicleInput({ slug: `import-${suffix}`, category: name }),
        );
        expect(inserted.rowCount).toBe(1);
      });
      const result = await pool.query<{
        id: string;
        slug: string;
        vehicleId: string;
      }>(
        `SELECT c.id, c.slug, v.id AS "vehicleId"
       FROM vehicle_categories c JOIN vehicles v ON v.category_id = c.id
       WHERE v.slug = $1`,
        [`import-${suffix}`],
      );
      expect(result.rows).toHaveLength(1);
      expect(result.rows[0].slug).toBe(`xe-quet-duong-${suffix}`);
      createdVehicles.push(result.rows[0].vehicleId);
      createdCategories.push(result.rows[0].id);
    });

    it('accepts any existing category in the contact form and stores its canonical name', async () => {
      const contacts = new ContactSubmissionsService(database);
      const submit = (category: string) =>
        contacts.create(
          parseContactSubmission({
            name: `Khách ${suffix}`,
            phone: '0901234567',
            category,
            consent: true,
          }),
        );

      const category = await categories.create(
        {
          name: `Xe cẩu ${suffix}`,
          slug: `xe-cau-${suffix}`,
          description: '',
          sortOrder: 70,
        },
        actor,
      );
      createdCategories.push(category!.id);

      const created = await submit(`XE CẨU ${suffix}`);
      const other = await submit('Khác / cần tư vấn');
      const stored = await pool.query<{ category: string }>(
        'SELECT category FROM contact_submissions WHERE id = ANY($1::uuid[]) ORDER BY created_at',
        [[created.id, other.id]],
      );
      expect(stored.rows.map((row) => row.category).sort()).toEqual(
        ['Khác / cần tư vấn', `Xe cẩu ${suffix}`].sort(),
      );
      await expect(submit(`Không có ${suffix}`)).rejects.toMatchObject({
        status: 400,
      });
      await pool.query(
        'DELETE FROM contact_submissions WHERE id = ANY($1::uuid[])',
        [[created.id, other.id]],
      );
    });
  },
);

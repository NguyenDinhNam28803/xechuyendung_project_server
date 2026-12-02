import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { PoolClient, QueryResultRow } from 'pg';
import { type Actor, insertActivity } from '../activity/activity.service.js';
import { isUniqueViolation } from '../common/database-errors.js';
import { slugify, slugPattern } from '../common/slug.js';
import { queryPage } from '../common/paged-query.js';
import type { PageResult, PaginationQuery } from '../common/pagination.js';
import { readBody, readInteger, readText } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';

export type VehicleCategoryInput = {
  name: string;
  /** Dùng trong URL `/xe?loai=<slug>`; bỏ trống khi tạo thì sinh từ tên. */
  slug: string;
  description: string;
  sortOrder: number;
};

type CategoryRow = QueryResultRow & {
  id: string;
  name: string;
  slug: string;
  description: string;
  sortOrder: number;
  vehicleCount: number;
  createdAt: Date;
  updatedAt: Date;
};

const fields = ['name', 'slug', 'description', 'sortOrder'] as const;

export function parseVehicleCategoryInput(
  body: unknown,
  partial = false,
): Partial<VehicleCategoryInput> {
  const record = readBody(body, fields);
  if (partial && Object.keys(record).length === 0) {
    throw new BadRequestException('Không có thay đổi nào để lưu.');
  }
  const input: Partial<VehicleCategoryInput> = {};
  if (!partial || record.name !== undefined) {
    input.name = readText(record.name, 'name', 100);
  }
  if (record.slug !== undefined && record.slug !== '') {
    const slug = readText(record.slug, 'slug', 100);
    if (!slugPattern.test(slug)) {
      throw new BadRequestException(
        'Slug chỉ gồm chữ thường không dấu, số và dấu gạch ngang.',
      );
    }
    input.slug = slug;
  } else if (!partial) {
    input.slug = slugify(input.name ?? '');
    if (!input.slug) {
      throw new BadRequestException('Không tạo được slug từ tên danh mục.');
    }
  }
  if (record.description !== undefined) {
    input.description = readText(record.description, 'description', 500, {
      allowEmpty: true,
    });
  } else if (!partial) {
    input.description = '';
  }
  if (record.sortOrder !== undefined) {
    input.sortOrder = readInteger(record.sortOrder, 'sortOrder', 0, 10_000);
  } else if (!partial) {
    input.sortOrder = 0;
  }
  return input;
}

const selectedColumns = `
  c.id, c.name, c.slug, c.description, c.sort_order AS "sortOrder",
  (SELECT COUNT(*) FROM vehicles v WHERE v.category_id = c.id)::int AS "vehicleCount",
  c.created_at AS "createdAt", c.updated_at AS "updatedAt"
`;
/** Trùng tên (không phân biệt hoa thường) hoặc trùng slug → 409 nói rõ trường nào. */
function rethrowCategoryConflict(error: unknown): never {
  if (isUniqueViolation(error)) {
    const constraint =
      typeof error === 'object' && error !== null && 'constraint' in error
        ? error.constraint
        : undefined;
    throw new ConflictException(
      constraint === 'vehicle_categories_slug_key'
        ? 'Slug danh mục đã được dùng.'
        : 'Danh mục này đã tồn tại.',
    );
  }
  throw error;
}

/**
 * Danh mục xe. Xe tham chiếu danh mục bằng khóa ngoại `vehicles.category_id`;
 * cột `vehicles.category` là bản sao tên do trigger đồng bộ (migration 009),
 * nên đổi tên danh mục tự cập nhật trên xe. Không xóa được danh mục còn xe.
 */
@Injectable()
export class VehicleCategoriesService {
  constructor(private readonly database: DatabaseService) {}

  async findPublic() {
    const result = await this.database.query<{
      name: string;
      slug: string;
      description: string;
    }>(
      `SELECT name, slug, description FROM vehicle_categories
       ORDER BY sort_order, name`,
    );
    return result.rows;
  }

  findAll(query: PaginationQuery): Promise<PageResult<CategoryRow>> {
    return queryPage<CategoryRow>(
      this.database,
      {
        columns: selectedColumns,
        table: 'vehicle_categories c',
        searchExpression: "(c.name || ' ' || c.description)",
        orderBy: 'c.sort_order, c.name, c.id',
      },
      query,
    );
  }

  async create(input: VehicleCategoryInput, actor: Actor) {
    try {
      return await this.database.withTransaction(async (client) => {
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO vehicle_categories (name, slug, description, sort_order)
           VALUES ($1, $2, $3, $4) RETURNING id`,
          [input.name, input.slug, input.description, input.sortOrder],
        );
        const id = inserted.rows[0].id;
        await insertActivity(client, {
          actor,
          action: 'CREATE',
          entityType: 'vehicle_category',
          entityId: id,
          entityLabel: input.name,
        });
        return this.findOne(client, id);
      });
    } catch (error) {
      rethrowCategoryConflict(error);
    }
  }

  async update(id: string, input: Partial<VehicleCategoryInput>, actor: Actor) {
    try {
      return await this.database.withTransaction(async (client) => {
        const current = await client.query<{ name: string }>(
          'SELECT name FROM vehicle_categories WHERE id = $1 FOR UPDATE',
          [id],
        );
        const previous = current.rows[0];
        if (!previous) throw new NotFoundException('Không tìm thấy danh mục.');

        await client.query(
          `UPDATE vehicle_categories SET
             name = COALESCE($2, name),
             slug = COALESCE($3, slug),
             description = COALESCE($4, description),
             sort_order = COALESCE($5, sort_order)
           WHERE id = $1`,
          [
            id,
            input.name ?? null,
            input.slug ?? null,
            input.description ?? null,
            input.sortOrder ?? null,
          ],
        );
        let label = previous.name;
        if (input.name !== undefined && input.name !== previous.name) {
          // Trigger đã đổi tên trên các xe; chỉ đếm để ghi nhật ký.
          const moved = await client.query<{ total: number }>(
            'SELECT COUNT(*)::int AS total FROM vehicles WHERE category_id = $1',
            [id],
          );
          label = `${previous.name} → ${input.name} (${moved.rows[0].total} xe)`;
        }
        await insertActivity(client, {
          actor,
          action: 'UPDATE',
          entityType: 'vehicle_category',
          entityId: id,
          entityLabel: label,
        });
        return this.findOne(client, id);
      });
    } catch (error) {
      rethrowCategoryConflict(error);
    }
  }

  async remove(id: string, actor: Actor) {
    await this.database.withTransaction(async (client) => {
      const current = await client.query<{ name: string }>(
        'SELECT name FROM vehicle_categories WHERE id = $1 FOR UPDATE',
        [id],
      );
      const category = current.rows[0];
      if (!category) throw new NotFoundException('Không tìm thấy danh mục.');
      const usage = await client.query<{ total: number }>(
        'SELECT COUNT(*)::int AS total FROM vehicles WHERE category_id = $1',
        [id],
      );
      if (usage.rows[0].total > 0) {
        throw new ConflictException(
          `Danh mục đang được ${usage.rows[0].total} xe sử dụng. Hãy chuyển các xe sang danh mục khác trước khi xóa.`,
        );
      }
      await client.query('DELETE FROM vehicle_categories WHERE id = $1', [id]);
      await insertActivity(client, {
        actor,
        action: 'DELETE',
        entityType: 'vehicle_category',
        entityId: id,
        entityLabel: category.name,
      });
    });
  }

  private async findOne(client: PoolClient, id: string) {
    const result = await client.query<CategoryRow>(
      `SELECT ${selectedColumns} FROM vehicle_categories c WHERE c.id = $1`,
      [id],
    );
    return result.rows[0];
  }
}

/**
 * Import nội dung mẫu: tạo danh mục còn thiếu theo tên (không phân biệt hoa
 * thường) trước khi chèn xe, vì xe chỉ được gắn vào danh mục đã tồn tại.
 * Slug trùng với danh mục khác thì thêm hậu tố ngắn.
 */
export async function ensureVehicleCategories(
  client: PoolClient,
  names: string[],
) {
  const unique = [
    ...new Map(names.map((name) => [name.toLowerCase(), name])).values(),
  ];
  if (unique.length === 0) return;
  await client.query(
    `INSERT INTO vehicle_categories (name, slug, sort_order)
     SELECT t.name,
            CASE WHEN EXISTS (SELECT 1 FROM vehicle_categories c WHERE c.slug = t.slug)
                 THEN left(t.slug, 94) || '-' || substr(md5(t.name), 1, 5)
                 ELSE t.slug END,
            100
     FROM unnest($1::text[], $2::text[]) AS t(name, slug)
     WHERE t.slug <> ''
       AND NOT EXISTS (
         SELECT 1 FROM vehicle_categories c WHERE lower(c.name) = lower(t.name)
       )
     ON CONFLICT DO NOTHING`,
    [unique, unique.map((name) => slugify(name))],
  );
}

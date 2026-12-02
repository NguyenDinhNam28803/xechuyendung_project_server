import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import {
  type Actor,
  insertActivity,
  systemActor,
} from '../activity/activity.service.js';
import { queryPage } from '../common/paged-query.js';
import type { PageResult, PaginationQuery } from '../common/pagination.js';
import { searchExpressions } from '../common/search.js';
import { businessTimeZone } from '../common/time.js';
import { DatabaseService } from '../database/database.service.js';
import {
  type ContactSubmissionInput,
  otherContactCategory,
} from './contact-submissions.validation.js';

export type ContactStatus =
  'new' | 'in_progress' | 'contacted' | 'closed' | 'spam';

/** Nhãn hiển thị trong nhật ký hoạt động (khớp contactStatusLabels phía client). */
const contactStatusLabels: Record<ContactStatus, string> = {
  new: 'Mới',
  in_progress: 'Đang xử lý',
  contacted: 'Đã liên hệ',
  closed: 'Hoàn tất',
  spam: 'Spam',
};

type ContactRow = QueryResultRow & {
  id: string;
  name: string;
  phone: string;
  category: string;
  location: string;
  message: string;
  vehicleSlug: string;
  status: ContactStatus;
  consentText: string;
  consentAt: Date;
  firstHandledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/** Cột được phép sắp xếp trong hộp thư liên hệ (`sort` trong body tìm kiếm). */
export const contactSortColumns = {
  createdAt: 'created_at',
  name: 'name',
  category: 'category',
  status: 'status',
};
export const contactDefaultOrder = 'created_at DESC, id DESC';

/** Thời hạn lưu trữ đã được doanh nghiệp phê duyệt. */
export const contactRetentionDays = 90;
const purgeLockKey = 7_804_202_032;

@Injectable()
export class ContactSubmissionsService {
  constructor(private readonly database: DatabaseService) {}

  /**
   * Dòng xe quan tâm phải là một danh mục xe đang có (không phân biệt hoa
   * thường, lưu theo tên chuẩn) hoặc lựa chọn "Khác / cần tư vấn". Lưu dạng
   * TEXT, không khóa ngoại: yêu cầu liên hệ là bản ghi lịch sử, giữ nguyên tên
   * dòng xe tại thời điểm gửi kể cả khi danh mục sau này đổi tên hay bị xóa.
   */
  async create(input: ContactSubmissionInput) {
    const category = await this.resolveCategory(input.category);
    const result = await this.database.query<ContactRow>(
      `INSERT INTO contact_submissions (
        name, phone, category, location, message, vehicle_slug,
        consent_text, consent_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
      RETURNING id`,
      [
        input.name,
        input.phone,
        category,
        input.location,
        input.message,
        input.vehicleSlug || null,
        input.consentText,
      ],
    );
    return { ok: true, id: result.rows[0].id };
  }

  private async resolveCategory(value: string) {
    if (value === otherContactCategory) return value;
    const result = await this.database.query<{ name: string }>(
      'SELECT name FROM vehicle_categories WHERE lower(name) = lower($1)',
      [value],
    );
    if (!result.rows[0]) {
      throw new BadRequestException('Dòng xe quan tâm không hợp lệ.');
    }
    return result.rows[0].name;
  }

  findRecent(
    query: PaginationQuery,
    status?: ContactStatus,
    orderBy = contactDefaultOrder,
  ): Promise<PageResult<ContactRow>> {
    return queryPage<ContactRow>(
      this.database,
      {
        filters: [{ column: 'status', value: status }],
        columns: `id, name, phone, category, location, message,
                  vehicle_slug AS "vehicleSlug", status,
                  consent_text AS "consentText", consent_at AS "consentAt",
                  first_handled_at AS "firstHandledAt",
                  created_at AS "createdAt", updated_at AS "updatedAt"`,
        table: 'contact_submissions',
        searchExpression: searchExpressions.contactSubmissions,
        orderBy,
      },
      query,
    );
  }

  async updateStatus(id: string, status: ContactStatus, actor: Actor) {
    return this.database.withTransaction(async (client) => {
      const result = await client.query<ContactRow>(
        // first_handled_at ghi một lần, khi yêu cầu rời trạng thái "new"
        // lần đầu, để tính thời gian phản hồi trên dashboard.
        `UPDATE contact_submissions
         SET status = $1::varchar,
             first_handled_at = CASE
               WHEN $1::varchar <> 'new' THEN COALESCE(first_handled_at, NOW())
               ELSE first_handled_at
             END
         WHERE id = $2
         RETURNING id, status`,
        [status, id],
      );
      const submission = result.rows[0];
      if (!submission) {
        throw new NotFoundException('Không tìm thấy yêu cầu tư vấn.');
      }
      await insertActivity(client, {
        actor,
        action: 'UPDATE',
        entityType: 'contact_submission',
        entityId: submission.id,
        entityLabel: `Cập nhật trạng thái yêu cầu liên hệ thành “${contactStatusLabels[status]}”`,
      });
      return { id: submission.id, status: submission.status };
    });
  }

  async remove(id: string, actor: Actor) {
    await this.database.withTransaction(async (client) => {
      const result = await client.query<{ id: string }>(
        'DELETE FROM contact_submissions WHERE id = $1 RETURNING id',
        [id],
      );
      const submission = result.rows[0];
      if (!submission) {
        throw new NotFoundException('Không tìm thấy yêu cầu tư vấn.');
      }
      await insertActivity(client, {
        actor,
        action: 'DELETE',
        entityType: 'contact_submission',
        entityId: submission.id,
        entityLabel: 'Xóa yêu cầu liên hệ',
      });
    });
  }

  /**
   * Xóa yêu cầu liên hệ quá hạn lưu trữ. Chạy dưới advisory lock nên khi có
   * nhiều instance, chỉ một instance thực hiện; audit chỉ ghi số lượng, không
   * ghi dữ liệu cá nhân.
   */
  async purgeExpired() {
    if (!this.database.isConfigured) return 0;
    const outcome = await this.database.runExclusive(
      purgeLockKey,
      async (client) => {
        // Lưu số đếm theo ngày/danh mục/trạng thái (không có dữ liệu cá nhân)
        // trước khi xóa để biểu đồ xu hướng vẫn xem được quá thời hạn lưu.
        // NOW() cố định trong transaction nên hai câu lệnh dùng cùng mốc.
        await client.query(
          `INSERT INTO contact_daily_stats (day, category, status, total)
           SELECT (created_at AT TIME ZONE $2)::date, category, status,
                  COUNT(*)::int
           FROM contact_submissions
           WHERE created_at < NOW() - ($1 * INTERVAL '1 day')
           GROUP BY 1, 2, 3
           ON CONFLICT (day, category, status)
           DO UPDATE SET total = contact_daily_stats.total + EXCLUDED.total`,
          [contactRetentionDays, businessTimeZone],
        );
        const result = await client.query<{ id: string }>(
          `DELETE FROM contact_submissions
           WHERE created_at < NOW() - ($1 * INTERVAL '1 day')
           RETURNING id`,
          [contactRetentionDays],
        );
        const deletedCount = result.rowCount ?? 0;
        if (deletedCount > 0) {
          await insertActivity(client, {
            actor: systemActor,
            action: 'DELETE',
            entityType: 'contact_submission',
            entityId: null,
            entityLabel: `Tự động xóa ${deletedCount} yêu cầu liên hệ quá ${contactRetentionDays} ngày`,
          });
        }
        return deletedCount;
      },
    );
    return outcome.acquired ? outcome.result : 0;
  }
}

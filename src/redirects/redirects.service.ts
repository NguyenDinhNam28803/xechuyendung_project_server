import { Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';

export const redirectTypes = ['vehicle', 'article'] as const;
export type RedirectType = (typeof redirectTypes)[number];

/**
 * Tra slug cũ (ghi bởi trigger của migration 011) ra slug hiện tại. Chỉ trả
 * khi nội dung đích đang công khai, để không lộ bản nháp qua link cũ.
 */
@Injectable()
export class RedirectsService {
  constructor(private readonly database: DatabaseService) {}

  async resolve(type: RedirectType, oldSlug: string) {
    const query =
      type === 'vehicle'
        ? `SELECT v.slug FROM slug_redirects r JOIN vehicles v ON v.id = r.vehicle_id
           WHERE r.entity_type = 'vehicle' AND r.old_slug = $1 AND v.is_published`
        : `SELECT a.slug FROM slug_redirects r JOIN articles a ON a.id = r.article_id
           WHERE r.entity_type = 'article' AND r.old_slug = $1 AND a.is_published`;
    const result = await this.database.query<{ slug: string }>(query, [
      oldSlug,
    ]);
    if (!result.rows[0]) throw new NotFoundException('Không có chuyển hướng.');
    return { slug: result.rows[0].slug };
  }
}

import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import {
  type RedirectType,
  redirectTypes,
  RedirectsService,
} from './redirects.service.js';

@Controller('api/v1/redirects')
export class RedirectsController {
  constructor(private readonly redirects: RedirectsService) {}

  /** GET /api/v1/redirects/vehicle/xe-cu → { slug: "xe-moi" } hoặc 404. */
  @Get(':type/:slug')
  resolve(@Param('type') type: string, @Param('slug') slug: string) {
    if (
      !redirectTypes.includes(type as RedirectType) ||
      !/^[a-z0-9-]{1,120}$/.test(slug)
    ) {
      throw new NotFoundException('Không có chuyển hướng.');
    }
    return this.redirects.resolve(type as RedirectType, slug);
  }
}

import {
  BadRequestException,
  Controller,
  HttpCode,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Actor } from '../activity/activity.service.js';
import { AdminAuthGuard } from '../auth/admin-auth.guard.js';
import { CurrentActor } from '../auth/admin-principal.js';
import { RateLimit, RateLimitGuard } from '../security/rate-limit.guard.js';
import { maximumUploadBytes } from './image-processing.js';
import { MediaService } from './media.service.js';

/** Phần của file multer mà endpoint dùng (bộ nhớ, không ghi đĩa tạm). */
type UploadedImageFile = { buffer: Buffer; originalname?: string };

@Controller('api/v1/admin/media')
@UseGuards(AdminAuthGuard)
export class MediaController {
  constructor(private readonly media: MediaService) {}

  /**
   * multipart/form-data, một trường `file`. Giới hạn của multer chặn file quá
   * cỡ (413) trước khi đọc hết vào bộ nhớ; 120 ảnh/giờ mỗi IP là đủ cho biên
   * tập viên và chặn việc dùng endpoint làm kho chứa file.
   */
  @Post()
  @HttpCode(201)
  @RateLimit(120, 60 * 60 * 1000)
  @UseGuards(RateLimitGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: maximumUploadBytes, files: 1, fields: 0, parts: 1 },
    }),
  )
  upload(
    @UploadedFile() file: UploadedImageFile | undefined,
    @CurrentActor() actor: Actor,
  ) {
    if (!file) {
      throw new BadRequestException(
        'Vui lòng chọn một file ảnh (trường "file").',
      );
    }
    return this.media.upload(file, actor);
  }
}

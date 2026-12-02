import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { SecurityModule } from '../security/security.module.js';
import { MediaController } from './media.controller.js';
import { createMediaStorage, mediaStorageToken } from './media-storage.js';
import { MediaService } from './media.service.js';

@Module({
  imports: [AuthModule, SecurityModule],
  controllers: [MediaController],
  providers: [
    { provide: mediaStorageToken, useFactory: () => createMediaStorage() },
    MediaService,
  ],
})
export class MediaModule {}

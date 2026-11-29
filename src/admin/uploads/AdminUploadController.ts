import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Request } from 'express';
import { VerifiedTokenModel } from 'src/infra/auth/models/VerifiedTokenModel';
import { AdminGuard } from '../AdminGuard';
import { AdminUploadService } from './AdminUploadService';

/** Admins adding documents to a student's account (the Uploads page). */
@Controller('admin/uploads')
@UseGuards(AdminGuard)
export class AdminUploadController {
  constructor(
    @Inject(AdminUploadService) private uploads: AdminUploadService,
  ) {}

  private by(request: Request) {
    return (request['user'] as VerifiedTokenModel).email;
  }

  @Get()
  list(@Query('userId') userId?: string) {
    return this.uploads.list({ userId: userId || undefined });
  }

  /** One file per request. Answers once it's queued; poll the list for progress. */
  @Post()
  // No size cap here: the student's plan sets it, checked in the service (as with the
  // student's own upload, which has no cap at this layer either).
  @UseInterceptors(FileInterceptor('document'))
  upload(
    @UploadedFile() file: Express.Multer.File,
    @Body('userId') userId: string,
    @Body('notify') notify: string,
    @Req() request: Request,
  ) {
    return this.uploads.start({
      file,
      userId,
      notify: notify === 'true',
      by: this.by(request),
    });
  }

  /** The chosen student's file size limit, from their plan. */
  @Get('limit/:userId')
  limit(@Param('userId') userId: string) {
    return this.uploads.limitFor(userId);
  }

  @Post(':id/remove')
  remove(@Param('id') id: string, @Req() request: Request) {
    return this.uploads.remove(id, this.by(request));
  }
}

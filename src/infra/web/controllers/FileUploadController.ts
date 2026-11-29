import {
  Controller,
  Post,
  UseGuards,
  UploadedFile,
  UseInterceptors,
  Inject,
  HttpException,
  HttpStatus,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Request, Response } from 'express';
import { AuthGuard } from 'src/infra/auth/guards/AuthGuard';
import { VerifiedTokenModel } from 'src/infra/auth/models/VerifiedTokenModel';
import { ExaminerService } from 'src/integrations/open-ai/services/ExaminerService';
import { splitPdfPagesToIndividualFiles } from 'src/utils';
import { DocumentUploadService } from '../services/DocumentUploadService';

@Controller('file-upload')
export class FileUploadController {
  constructor(
    @Inject(ExaminerService) private examinerService: ExaminerService,
    @Inject(DocumentUploadService)
    private documentUploadService: DocumentUploadService,
  ) {}

  @UseGuards(AuthGuard)
  @Post('')
  @UseInterceptors(FileInterceptor('document'))
  public async uploadFile(
    @UploadedFile() file: Express.Multer.File,
    @Query('pages') pages: string,
    @Query('start') start: string,
    @Query('end') end: string,
    @Res() res: Response,
  ) {
    try {
      const pdfPageRange =
        pages === 'custom' ? { start: Number(start), end: Number(end) } : {};
      const uploadedFile = await this.examinerService.uploadFile(
        file,
        pdfPageRange,
      );

      return {
        data: {
          fileId: uploadedFile.id,
        },
        message: 'File uploaded successfully',
        status: HttpStatus.CREATED,
      };
    } catch (error) {
      throw new HttpException(
        error || 'Failed to upload file',
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  @UseGuards(AuthGuard)
  @Post('/v2')
  @UseInterceptors(FileInterceptor('document'))
  public async uploadFileV2(
    @UploadedFile() file: Express.Multer.File,
    @Req() request: Request,
    @Res() res: Response,
  ) {
    try {
      const userToken = request['user'] as VerifiedTokenModel;
      const data = await this.documentUploadService.upload(file, userToken.sub);

      res.status(HttpStatus.CREATED).json({
        data,
        message: 'File uploaded successfully',
        status: HttpStatus.CREATED,
      });
    } catch (error) {
      console.log(error);
      throw new HttpException(
        error?.message ?? 'V2: Failed to upload file',
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  @UseGuards(AuthGuard)
  @Post('/extract-written-text')
  @UseInterceptors(FileInterceptor('document'))
  public async extractWrittenText(
    @UploadedFile() file: Express.Multer.File,
    @Query('start') start: string,
    @Query('end') end: string,
  ) {
    try {
      let splitPages = await splitPdfPagesToIndividualFiles(file.buffer);
      if (start?.trim()?.length && end?.trim()?.length) {
        splitPages = splitPages.slice(Number(start) - 1, Number(end));
      }
      const extractedTexts = await Promise.all(
        splitPages.map(async (page) => {
          const text = await this.examinerService.handWrittenPDFOCR(page);
          return text;
        }),
      );

      return extractedTexts;
    } catch (error) {
      throw new HttpException(
        error.message ?? 'Failed to extract written text',
        error.status ?? HttpStatus.BAD_REQUEST,
      );
    }
  }
}

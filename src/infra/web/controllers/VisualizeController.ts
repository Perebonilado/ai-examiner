import {
  Body,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Inject,
  Param,
  Post,
  Req,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { AuthGuard } from 'src/infra/auth/guards/AuthGuard';
import { VerifiedTokenModel } from 'src/infra/auth/models/VerifiedTokenModel';
import { RequireFeature } from 'src/features/FeatureGuard';
import { VisualChapterService } from '../services/visualize/VisualChapterService';
import { VisualizeService } from '../services/visualize/VisualizeService';

const pageNumber = (value: string) => {
  const page = Number(value);
  if (!Number.isInteger(page) || page < 1) {
    throw new HttpException(
      'page must be a positive whole number',
      HttpStatus.BAD_REQUEST,
    );
  }
  return page;
};

/**
 * Visualize (in Easy Read): a page of the student's document as a narrated, animated illustration.
 * Making one takes a minute or so, so the app starts it and polls the document's list for progress.
 * Behind the 'visualize' feature flag: every route answers "not found" for someone it is off for.
 */
@Controller('visualize')
@UseGuards(AuthGuard, RequireFeature('visualize'))
export class VisualizeController {
  constructor(
    @Inject(VisualizeService) private visualizeService: VisualizeService,
    @Inject(VisualChapterService) private chapterService: VisualChapterService,
  ) {}

  // ---- Whole chapters: one continuous video for a topic of the document ----

  /** Every chapter of the document, where its video stands, and this month's allowance. */
  @UseGuards(AuthGuard)
  @Get(':documentId/chapters')
  public async chapters(
    @Req() request: Request,
    @Param('documentId') documentId: string,
  ) {
    const userId = (request['user'] as VerifiedTokenModel).sub;
    await this.visualizeService.findDocument(documentId, userId);
    const [chapters, allowance] = await Promise.all([
      this.chapterService.list(documentId),
      this.visualizeService.allowance(userId),
    ]);
    return { chapters, allowance };
  }

  /** The whole document: makes every chapter that has no video yet, one after another. */
  @UseGuards(AuthGuard)
  @Post(':documentId/document')
  public async startDocument(
    @Req() request: Request,
    @Param('documentId') documentId: string,
  ) {
    const userId = (request['user'] as VerifiedTokenModel).sub;
    const document = await this.visualizeService.findDocument(
      documentId,
      userId,
    );
    const chapters = await this.chapterService.startDocument(document, userId);
    return {
      chapters,
      allowance: await this.visualizeService.allowance(userId),
    };
  }

  /** Starts making a chapter's video, or says where it stands. `retry` makes what failed again. */
  @UseGuards(AuthGuard)
  @Post(':documentId/chapters/:topicId')
  public async startChapter(
    @Req() request: Request,
    @Param('documentId') documentId: string,
    @Param('topicId') topicId: string,
    @Body() body: { retry?: unknown },
  ) {
    const userId = (request['user'] as VerifiedTokenModel).sub;
    const document = await this.visualizeService.findDocument(
      documentId,
      userId,
    );
    return await this.chapterService.start(
      document,
      userId,
      topicId,
      body?.retry === true,
    );
  }

  /** The chapter as one video: its scenes in order, and the checklist of what it explains. */
  @UseGuards(AuthGuard)
  @Get(':documentId/chapters/:topicId')
  public async chapter(
    @Req() request: Request,
    @Param('documentId') documentId: string,
    @Param('topicId') topicId: string,
  ) {
    const userId = (request['user'] as VerifiedTokenModel).sub;
    await this.visualizeService.findDocument(documentId, userId);
    return await this.chapterService.manifest(documentId, topicId);
  }

  /** One scene of the chapter: narration with timings and the drawing script. */
  @UseGuards(AuthGuard)
  @Get(':documentId/chapters/:topicId/scenes/:seq')
  public async chapterScene(
    @Req() request: Request,
    @Param('documentId') documentId: string,
    @Param('topicId') topicId: string,
    @Param('seq') seq: string,
  ) {
    const userId = (request['user'] as VerifiedTokenModel).sub;
    await this.visualizeService.findDocument(documentId, userId);
    return await this.chapterService.getScene(
      documentId,
      topicId,
      pageNumber(seq),
    );
  }

  /** One scene's narration (MP3). */
  @UseGuards(AuthGuard)
  @Get(':documentId/chapters/:topicId/scenes/:seq/audio')
  public async chapterAudio(
    @Req() request: Request,
    @Param('documentId') documentId: string,
    @Param('topicId') topicId: string,
    @Param('seq') seq: string,
  ) {
    const userId = (request['user'] as VerifiedTokenModel).sub;
    await this.visualizeService.findDocument(documentId, userId);
    const audio = await this.chapterService.getAudio(
      documentId,
      topicId,
      pageNumber(seq),
    );
    return new StreamableFile(audio, {
      type: 'audio/mpeg',
      length: audio.length,
    });
  }

  // ---- Single pages ----

  /** Every page of the document that has a visual or is being made, and this month's allowance. */
  @UseGuards(AuthGuard)
  @Get(':documentId')
  public async list(
    @Req() request: Request,
    @Param('documentId') documentId: string,
  ) {
    const userId = (request['user'] as VerifiedTokenModel).sub;
    await this.visualizeService.findDocument(documentId, userId);
    const [pages, allowance] = await Promise.all([
      this.visualizeService.list(documentId),
      this.visualizeService.allowance(userId),
    ]);
    return { pages, allowance };
  }

  /** Starts making a page's visual, or says where it stands. `retry` re-makes a failed page. */
  @UseGuards(AuthGuard)
  @Post(':documentId/pages/:page')
  public async start(
    @Req() request: Request,
    @Param('documentId') documentId: string,
    @Param('page') page: string,
    @Body() body: { retry?: unknown },
  ) {
    const userId = (request['user'] as VerifiedTokenModel).sub;
    const document = await this.visualizeService.findDocument(
      documentId,
      userId,
    );
    return await this.visualizeService.start(
      document,
      userId,
      pageNumber(page),
      body?.retry === true,
    );
  }

  /** The finished scene: narration with timings and the drawing script. */
  @UseGuards(AuthGuard)
  @Get(':documentId/pages/:page')
  public async scene(
    @Req() request: Request,
    @Param('documentId') documentId: string,
    @Param('page') page: string,
  ) {
    const userId = (request['user'] as VerifiedTokenModel).sub;
    await this.visualizeService.findDocument(documentId, userId);
    return await this.visualizeService.getScene(documentId, pageNumber(page));
  }

  /** The narration (MP3). */
  @UseGuards(AuthGuard)
  @Get(':documentId/pages/:page/audio')
  public async audio(
    @Req() request: Request,
    @Param('documentId') documentId: string,
    @Param('page') page: string,
  ) {
    const userId = (request['user'] as VerifiedTokenModel).sub;
    await this.visualizeService.findDocument(documentId, userId);
    const audio = await this.visualizeService.getAudio(
      documentId,
      pageNumber(page),
    );
    return new StreamableFile(audio, {
      type: 'audio/mpeg',
      length: audio.length,
    });
  }
}

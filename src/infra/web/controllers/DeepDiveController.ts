import {
  Body,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Inject,
  Logger,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { sseEvent } from '../services/document-chat/chatPrompt';
import { AuthGuard } from 'src/infra/auth/guards/AuthGuard';
import { VerifiedTokenModel } from 'src/infra/auth/models/VerifiedTokenModel';
import { RequireFeature } from 'src/features/FeatureGuard';
import { BUSY_MESSAGE, DeepDiveService, isBusy } from '../services/deep-dive/DeepDiveService';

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
 * Deep Dive (in Easy Read): open any idea on a page into a short page of its own, and keep going
 * down. Behind the 'deepDive' feature flag: every route answers "not found" for someone it is off for.
 */
@Controller('deep-dive')
@UseGuards(AuthGuard, RequireFeature('deepDive'))
export class DeepDiveController {
  private readonly logger = new Logger(DeepDiveController.name);
  constructor(@Inject(DeepDiveService) private deepDive: DeepDiveService) {}

  /**
   * The full explanation of one idea, streamed as server-sent events while it is written:
   * "delta" { text } many times, "figure" { id, svg } as each drawing is ready (the text marks
   * where it goes with ":::figure id"), then "done" { status }, or "error" { message }.
   * Body: { page, label, key, path }.
   */
  @Post(':documentId/ideas/full')
  public async full(
    @Req() request: Request,
    @Res() res: Response,
    @Param('documentId') documentId: string,
    @Body() body: { page?: unknown; label?: unknown; key?: unknown; path?: unknown },
  ) {
    const userId = (request['user'] as VerifiedTokenModel).sub;
    let prepared: Awaited<ReturnType<DeepDiveService['prepareExplanation']>>;
    try {
      prepared = await this.deepDive.prepareExplanation(documentId, userId, body ?? {});
    } catch (error) {
      res
        .status(error?.status ?? HttpStatus.BAD_REQUEST)
        .json({ message: error?.message ?? 'Could not open this idea' });
      return;
    }
    res.status(HttpStatus.OK);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    const abort = new AbortController();
    // The reader closed Deep Dive or lost the connection: stop writing (and paying for) it.
    res.on('close', () => {
      if (!res.writableEnded) abort.abort();
    });
    const send = (event: string, data: unknown) => {
      if (!res.writableEnded && !res.destroyed) res.write(sseEvent(event, data));
    };
    try {
      const status = await this.deepDive.explain(prepared, abort.signal, {
        text: (text) => send('delta', { text }),
        figure: (id, svg) => send('figure', { id, svg }),
      });
      if (status !== 'stopped') send('done', { status });
    } catch (error) {
      if (isBusy(error)) {
        this.logger.warn(`Deep Dive lesson: Claude is busy (${error?.status ?? ''})`);
        send('error', { message: BUSY_MESSAGE, busy: true });
      } else {
        this.logger.error(`Deep Dive lesson failed: ${error?.message ?? error}`);
        send('error', { message: 'Couldn\'t finish the lesson. Try again.' });
      }
    } finally {
      if (!res.writableEnded) res.end();
    }
  }

  /** The ideas on one simplified page that can be opened. */
  @Get(':documentId/pages/:page')
  public terms(
    @Req() request: Request,
    @Param('documentId') documentId: string,
    @Param('page') page: string,
  ) {
    const userId = (request['user'] as VerifiedTokenModel).sub;
    return this.deepDive.termsFor(documentId, userId, pageNumber(page));
  }

  /** The page for one idea. Body: { page, label, key, path: labels from the page down }. */
  @Post(':documentId/ideas')
  public idea(
    @Req() request: Request,
    @Param('documentId') documentId: string,
    @Body() body: { page?: unknown; label?: unknown; key?: unknown; path?: unknown },
  ) {
    const userId = (request['user'] as VerifiedTokenModel).sub;
    return this.deepDive.concept(documentId, userId, body ?? {});
  }
}

import { isAdminUserId } from 'src/admin/adminAccess';
import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Op } from 'sequelize';
import * as moment from 'moment';
import {
  freePlanVisualsPerMonth,
  paidPlanVisualsPerMonth,
} from 'src/constants';
import { CourseDocumentModel } from 'src/infra/db/models/CourseDocumentModel';
import { DocumentTopicModel } from 'src/infra/db/models/DocumentTopicModel';
import { VisualChapterSceneModel } from 'src/infra/db/models/VisualChapterSceneModel';
import {
  VisualSceneModel,
  VisualSceneStep,
} from 'src/infra/db/models/VisualSceneModel';
import {
  CLAUDE_CONN,
  ClaudeConn,
} from 'src/integrations/vercel-ai/services/ClaudeConn';
import { CourseDocumentQueryService } from 'src/query/services/CourseDocumentQueryService';
import { SimplifiedPageQueryService } from 'src/query/services/SimplifiedPageQueryService';
import { StoredFileQueryService } from 'src/query/services/StoredFileQueryService';
import { EasyReadAllowanceService } from '../EasyReadAllowanceService';
import { DocumentPdfService } from '../easy-read/DocumentPdfService';
import { VoiceBalance, creditsFor, voiceShortfall } from './narrationVoice';
import { cutPage } from './pagePdf';
import { makeScene } from './sceneMaker';
import {
  MIN_PAGE_WORDS,
  SCENE_VERSION,
  SceneDocument,
  buildUserPrompt,
  wordCount,
} from './sceneContract';

export const VISUALIZE_LIMIT_REACHED = 'VISUALIZE_LIMIT_REACHED';
export const VISUALIZE_VOICE_UNAVAILABLE = 'VISUALIZE_VOICE_UNAVAILABLE';

/**
 * Turned away before anything is drawn: the voice account cannot pay for the narration, so the
 * video would fail at its very end. The reason goes to the log for admins; the student is told
 * plainly that videos cannot be made for now.
 */
export const voiceUnavailable = (
  logger: Logger,
  short: VoiceBalance & { needed: number },
  what: string,
) => {
  logger.warn(
    `Visualize turned away (${what}): the voice account has ${short.remaining} credits left and this needs up to ${short.needed}` +
      (short.resetsOn ? `; it refills on ${short.resetsOn.slice(0, 10)}` : '') +
      '. Add credits to the ElevenLabs account behind ELEVENLABS_API_KEY.',
  );
  return new HttpException(
    {
      statusCode: HttpStatus.SERVICE_UNAVAILABLE,
      code: VISUALIZE_VOICE_UNAVAILABLE,
      message:
        "Videos can't be made right now. Videos you've already made still play.",
    },
    HttpStatus.SERVICE_UNAVAILABLE,
  );
};
/** A page still "making" after this long, with no work running here, was lost (e.g. a restart). */
const STALE_MS = 6 * 60 * 1000;
const SUMMARY_FIELDS = [
  'pageNumber',
  'status',
  'step',
  'title',
  'reason',
  'durationMs',
  'updatedOn',
];

export interface VisualSummary {
  page: number;
  status: 'making' | 'ready' | 'failed' | 'not_suitable';
  step: VisualSceneStep | null;
  title: string | null;
  reason: string | null;
  durationMs: number | null;
}

/**
 * Visualize: turns one page of a document into a narrated, animated illustration.
 * Claude writes the narration and a drawing script; the script is checked; the narration is
 * voiced with a timing for every word; the result is saved and replayed from then on.
 * Work runs in this process and its progress is kept on the row, so the app can poll for it.
 */
@Injectable()
export class VisualizeService {
  private readonly logger = new Logger(VisualizeService.name);
  private readonly jobs = new Map<string, Promise<void>>();
  /** Documents fetched lately, so several pages of one document cost one download. */
  private readonly pdfs = new Map<
    string,
    { at: number; pdf: Promise<Buffer> }
  >();

  constructor(
    @Inject(CourseDocumentQueryService)
    private courseDocumentQueryService: CourseDocumentQueryService,
    @Inject(SimplifiedPageQueryService)
    private simplifiedPageQueryService: SimplifiedPageQueryService,
    @Inject(EasyReadAllowanceService)
    private easyReadAllowanceService: EasyReadAllowanceService,
    @Inject(StoredFileQueryService)
    private storedFileQueryService: StoredFileQueryService,
    @Inject(DocumentPdfService) private documentPdfService: DocumentPdfService,
    @Inject(CLAUDE_CONN) private readonly claude: ClaudeConn,
  ) {}

  /**
   * One page of the document as printed, for the model to look at. Null when it cannot be had:
   * the scene is then made from the page's text alone, as before.
   */
  private async pagePdf(documentId: string, page: number) {
    try {
      const now = Date.now();
      for (const [key, entry] of this.pdfs)
        if (now - entry.at > 10 * 60 * 1000) this.pdfs.delete(key);
      let entry = this.pdfs.get(documentId);
      if (!entry) {
        const storedFile =
          await this.storedFileQueryService.findByDocumentId(documentId);
        if (!storedFile?.originalFileId) return null;
        entry = { at: now, pdf: this.documentPdfService.getPdf(storedFile) };
        entry.pdf.catch(() => this.pdfs.delete(documentId));
        if (this.pdfs.size >= 3)
          this.pdfs.delete(this.pdfs.keys().next().value);
        this.pdfs.set(documentId, entry);
      }
      return await cutPage(await entry.pdf, page);
    } catch (error) {
      this.logger.warn(
        `Visualize document ${documentId} page ${page}: the page could not be attached (${error?.message ?? error})`,
      );
      return null;
    }
  }

  /** The user's document, or 404 (also for someone else's document). */
  public async findDocument(documentId: string, userId: string) {
    const document = documentId
      ? await this.courseDocumentQueryService.findCourseDocumentById(
          documentId,
          userId,
        )
      : null;
    if (!document) throw new NotFoundException('Document not found');
    return document;
  }

  /** Every page of the document that has been visualized or is being made. */
  public async list(documentId: string): Promise<VisualSummary[]> {
    const rows = await VisualSceneModel.findAll({
      where: { documentId, version: SCENE_VERSION },
      attributes: SUMMARY_FIELDS,
      order: [['pageNumber', 'ASC']],
    });
    return rows.map((row) => this.summary(row));
  }

  /** This month's count against the plan's limit. */
  public async allowance(userId: string) {
    const paid = await this.easyReadAllowanceService.hasActivePaidPlan(userId);
    // Admin accounts have no monthly limit, even the one paid plans have.
    const unlimited = await isAdminUserId(userId);
    const limit = paid ? paidPlanVisualsPerMonth : freePlanVisualsPerMonth;
    const since = { [Op.gte]: moment().utc().startOf('month').toDate() };
    const status = { [Op.in]: ['making', 'ready'] };
    // Page videos and the scenes of chapter videos count alike.
    const [single, inChapters] = await Promise.all([
      VisualSceneModel.count({ where: { userId, status, createdOn: since } }),
      VisualChapterSceneModel.count({
        where: { userId, status, createdOn: since },
      }),
    ]);
    const used = single + inChapters;
    return {
      paid,
      unlimited,
      limit,
      used,
      remaining: unlimited ? limit : Math.max(0, limit - used),
      resetsOn: moment().utc().add(1, 'month').startOf('month').toISOString(),
    };
  }

  /**
   * Starts making a page's visual, or returns where it already stands. `retry` makes a failed
   * (or unsuitable) page again.
   */
  public async start(
    document: CourseDocumentModel,
    userId: string,
    page: number,
    retry = false,
  ): Promise<VisualSummary> {
    const key = this.key(document.id, page);
    const where = {
      documentId: document.id,
      pageNumber: page,
      version: SCENE_VERSION,
    };
    let row = await VisualSceneModel.findOne({
      where,
      attributes: ['id', ...SUMMARY_FIELDS],
    });

    const lost =
      row?.status === 'making' &&
      !this.jobs.has(key) &&
      Date.now() - new Date(row.updatedOn ?? 0).getTime() > STALE_MS;
    const again =
      row &&
      (lost || (retry && row.status !== 'ready' && row.status !== 'making'));
    if (row && !again) return this.summary(row);

    // Before anything is drawn: a narration the voice account cannot pay for fails at the very end.
    const short = await voiceShortfall(creditsFor(1));
    if (short)
      throw voiceUnavailable(
        this.logger,
        short,
        `document ${document.id} page ${page}`,
      );

    // A new visual counts against the month; replaying or re-making a failed one does not.
    if (!row) {
      const allowance = await this.allowance(userId);
      if (!allowance.unlimited && allowance.remaining <= 0) {
        throw new HttpException(
          {
            statusCode: HttpStatus.FORBIDDEN,
            code: VISUALIZE_LIMIT_REACHED,
            message: allowance.paid
              ? "You have reached this month's limit for Visualize."
              : 'You have used your free Visualize pages for this month. Upgrade to make more.',
            resetsOn: allowance.resetsOn,
          },
          HttpStatus.FORBIDDEN,
        );
      }
    }

    const pages = await this.simplifiedPageQueryService.findPageTexts(
      document.id,
    );
    const pageText =
      pages.find((entry) => entry.pageNumber === page)?.sourceText ?? '';
    if (
      !pages.length ||
      page < 1 ||
      page > Math.max(...pages.map((entry) => entry.pageNumber))
    ) {
      throw new NotFoundException(
        'That page is not ready yet. Open it in Easy Read first.',
      );
    }

    const fresh = {
      status: 'making' as const,
      step: 'writing' as const,
      reason: null,
      updatedOn: new Date(),
    };
    if (row) {
      await VisualSceneModel.update(fresh, { where: { id: row.id } });
    } else {
      try {
        row = await VisualSceneModel.create({
          ...where,
          userId,
          ...fresh,
        } as VisualSceneModel);
      } catch (error) {
        // Two requests at once: the other one made the row.
        const existing = await VisualSceneModel.findOne({
          where,
          attributes: SUMMARY_FIELDS,
        });
        if (existing) return this.summary(existing);
        throw error;
      }
    }

    const rowId = row.id;
    const job = this.make({
      rowId,
      document,
      page,
      pageText,
      previousText:
        pages.find((entry) => entry.pageNumber === page - 1)?.sourceText ?? '',
      nextText:
        pages.find((entry) => entry.pageNumber === page + 1)?.sourceText ?? '',
    })
      .catch(async (error) => {
        this.logger.error(
          `Visualize failed for document ${document.id} page ${page}: ${error?.message ?? error}`,
        );
        await VisualSceneModel.update(
          {
            status: 'failed',
            step: null,
            reason: 'This page could not be made. Try again.',
            updatedOn: new Date(),
          },
          { where: { id: rowId } },
        ).catch(() => undefined);
      })
      .finally(() => this.jobs.delete(key));
    this.jobs.set(key, job);

    return {
      page,
      status: 'making',
      step: 'writing',
      title: null,
      reason: null,
      durationMs: null,
    };
  }

  /** The finished scene for a page. */
  public async getScene(
    documentId: string,
    page: number,
  ): Promise<SceneDocument> {
    const row = await VisualSceneModel.findOne({
      where: {
        documentId,
        pageNumber: page,
        version: SCENE_VERSION,
        status: 'ready',
      },
      attributes: ['scene'],
    });
    if (!row?.scene)
      throw new NotFoundException('This page has no visual yet.');
    return JSON.parse(row.scene) as SceneDocument;
  }

  public async getAudio(documentId: string, page: number): Promise<Buffer> {
    const row = await VisualSceneModel.findOne({
      where: {
        documentId,
        pageNumber: page,
        version: SCENE_VERSION,
        status: 'ready',
      },
      attributes: ['audio'],
    });
    if (!row?.audio)
      throw new NotFoundException('This page has no narration yet.');
    return row.audio;
  }

  private async make({
    rowId,
    document,
    page,
    pageText,
    previousText,
    nextText,
  }: {
    rowId: string;
    document: CourseDocumentModel;
    page: number;
    pageText: string;
    previousText: string;
    nextText: string;
  }) {
    const startedAt = Date.now();
    const setStep = (step: VisualSceneStep) =>
      VisualSceneModel.update(
        { step, updatedOn: new Date() },
        { where: { id: rowId } },
      );
    const notSuitable = (reason: string) =>
      VisualSceneModel.update(
        {
          status: 'not_suitable',
          step: null,
          reason: reason.slice(0, 380),
          updatedOn: new Date(),
        },
        { where: { id: rowId } },
      );

    if (wordCount(pageText) < MIN_PAGE_WORDS) {
      await notSuitable('Too little to draw on this page.');
      return;
    }

    const topic = await DocumentTopicModel.findOne({
      where: {
        documentId: document.id,
        startPage: { [Op.lte]: page },
        endPage: { [Op.gte]: page },
      },
      attributes: ['title'],
    }).catch(() => null);

    const pagePdf = await this.pagePdf(document.id, page);
    const made = await makeScene({
      claude: this.claude,
      user: buildUserPrompt({
        documentTitle: document.title,
        topicTitle: topic?.title,
        pageNumber: page,
        pageText,
        previousText,
        nextText,
      }),
      groundingText: pageText,
      pagePdf,
      onStep: setStep,
      log: (message) =>
        this.logger.warn(
          `Visualize document ${document.id} page ${page}: ${message}`,
        ),
    });
    if (made.fit === false) {
      await notSuitable(made.reason);
      return;
    }
    await VisualSceneModel.update(
      {
        status: 'ready',
        step: null,
        title: made.document.title,
        reason: null,
        scene: JSON.stringify(made.document),
        audio: made.audio,
        durationMs: made.document.totalMs,
        model: made.model,
        inputTokens: made.inputTokens,
        outputTokens: made.outputTokens,
        updatedOn: new Date(),
      },
      { where: { id: rowId } },
    );
    this.logger.log(
      [
        `visualize doc=${document.id} page=${page}`,
        `total=${Date.now() - startedAt}ms`,
        `beats=${made.document.beats.length}`,
        `elements=${made.elements}`,
        `formulas=${Object.keys(made.document.math ?? {}).length}`,
        `page=${pagePdf ? `attached(${Math.round(pagePdf.length / 1024)}kB)` : 'text-only'}`,
        `audio=${made.document.totalMs}ms`,
        `repairs=${made.repairs}`,
        `looked=${made.look.checked}`,
        `redrawn=${made.look.redrawn}`,
        `in=${made.inputTokens}`,
        `out=${made.outputTokens}`,
        `model=${made.model}`,
      ].join(' '),
    );
  }

  private key(documentId: string, page: number) {
    return `${documentId}#${page}`;
  }

  private summary(row: VisualSceneModel): VisualSummary {
    return {
      page: row.pageNumber,
      status: row.status,
      step: row.status === 'making' ? (row.step ?? 'writing') : null,
      title: row.title ?? null,
      reason: row.reason ?? null,
      durationMs: row.durationMs ?? null,
    };
  }
}

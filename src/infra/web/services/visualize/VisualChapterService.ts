import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { CourseDocumentModel } from 'src/infra/db/models/CourseDocumentModel';
import { DocumentTopicModel } from 'src/infra/db/models/DocumentTopicModel';
import {
  VisualChapterModel,
  VisualChapterStep,
} from 'src/infra/db/models/VisualChapterModel';
import { VisualChapterSceneModel } from 'src/infra/db/models/VisualChapterSceneModel';
import {
  CLAUDE_CONN,
  ClaudeConn,
} from 'src/integrations/vercel-ai/services/ClaudeConn';
import { SimplifiedPageQueryService } from 'src/query/services/SimplifiedPageQueryService';
import { inBatches, makeChapterScene, planChapter } from './chapterMaker';
import {
  ChapterPage,
  ChapterPlan,
  MAX_CHAPTER_PAGES,
  scenePoints,
} from './chapterPlan';
import { creditsFor, voiceShortfall } from './narrationVoice';
import { SCENE_VERSION, SceneDocument } from './sceneContract';
import { CoveredPoint } from './sceneMaker';
import {
  VISUALIZE_LIMIT_REACHED,
  VisualizeService,
  voiceUnavailable,
} from './VisualizeService';

export const CHAPTER_TOO_LONG = 'CHAPTER_TOO_LONG';
/** Scenes made at the same time. */
const AT_ONCE = 4;
/** A chapter still "making" after this long, with no work running here, was lost (e.g. a restart). */
const STALE_MS = 25 * 60 * 1000;

export interface ChapterSummary {
  topicId: string;
  title: string;
  startPage: number;
  endPage: number;
  pageCount: number;
  status: 'none' | 'making' | 'ready' | 'failed';
  step: VisualChapterStep | null;
  scenesDone: number;
  scenesTotal: number;
  durationMs: number | null;
  reason: string | null;
}

export interface ChapterManifest extends ChapterSummary {
  totalMs: number;
  /** True when every page is in the video and every point on the checklist is explained. */
  complete: boolean;
  scenes: {
    seq: number;
    pages: number[];
    title: string | null;
    status: 'making' | 'ready' | 'failed';
    durationMs: number | null;
    /** Where this scene starts in the whole video. */
    startMs: number;
  }[];
  /** The checklist, page by page: what the video explains and when. */
  coverage: {
    page: number;
    points: {
      text: string;
      covered: boolean;
      seq: number;
      atMs: number | null;
    }[];
  }[];
  /** Said plainly: what is on the pages but not in the video. */
  leftOut: { page: number; text: string; why: string }[];
}

const pagesOf = (value: string) =>
  String(value || '')
    .split(',')
    .map((part) => Number(part))
    .filter((page) => Number.isInteger(page) && page > 0);

/**
 * Visualize, whole chapter: one continuous video for a topic of the document. The chapter is
 * planned first (every page placed, every examinable point listed), then each scene is made as
 * the next part of the same story and checked against its list. Work runs in this process and its
 * progress is kept on the rows, so the app can poll for it.
 */
@Injectable()
export class VisualChapterService {
  private readonly logger = new Logger(VisualChapterService.name);
  private readonly jobs = new Map<string, Promise<void>>();

  constructor(
    @Inject(SimplifiedPageQueryService)
    private simplifiedPageQueryService: SimplifiedPageQueryService,
    @Inject(VisualizeService) private visualizeService: VisualizeService,
    @Inject(CLAUDE_CONN) private readonly claude: ClaudeConn,
  ) {}

  /** Every chapter of the document, and where its video stands. */
  public async list(documentId: string): Promise<ChapterSummary[]> {
    const [topics, rows] = await Promise.all([
      DocumentTopicModel.findAll({
        where: { documentId },
        attributes: ['id', 'title', 'startPage', 'endPage'],
        order: [['startPage', 'ASC']],
      }),
      VisualChapterModel.findAll({
        where: { documentId, version: SCENE_VERSION },
        attributes: { exclude: ['plan'] },
      }),
    ]);
    return topics
      .filter(
        (topic) =>
          Number(topic.startPage) >= 1 &&
          Number(topic.endPage) >= Number(topic.startPage),
      )
      .map((topic) =>
        this.summary(
          topic,
          rows.find((row) => row.topicId === String(topic.id)),
        ),
      );
  }

  /**
   * Starts making a chapter's video, or returns where it already stands. `retry` makes a failed
   * chapter again, or the scenes of a finished one that failed.
   */
  public async start(
    document: CourseDocumentModel,
    userId: string,
    topicId: string,
    retry = false,
    options: {
      after?: Promise<unknown>;
      skipAllowance?: boolean;
      /** The whole document's voice was checked already. */
      skipVoiceCheck?: boolean;
    } = {},
  ): Promise<ChapterSummary> {
    const topic = await this.findTopic(document.id, topicId);
    const where = {
      documentId: document.id,
      topicId: String(topic.id),
      version: SCENE_VERSION,
    };
    let row = await VisualChapterModel.findOne({
      where,
      attributes: { exclude: ['plan'] },
    });
    const key = `${document.id}#${topic.id}`;
    const lost =
      row?.status === 'making' &&
      !this.jobs.has(key) &&
      Date.now() - new Date(row.updatedOn ?? 0).getTime() > STALE_MS;
    const again = row && (lost || (retry && row.status !== 'making'));
    if (row && !again) return this.summary(topic, row);

    const startPage = Number(topic.startPage);
    const endPage = Number(topic.endPage);
    const pageCount = endPage - startPage + 1;
    if (pageCount > MAX_CHAPTER_PAGES) {
      throw new HttpException(
        {
          statusCode: HttpStatus.BAD_REQUEST,
          code: CHAPTER_TOO_LONG,
          message: `This chapter is ${pageCount} pages. A chapter video can cover up to ${MAX_CHAPTER_PAGES} pages.`,
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    // Before anything is drawn: a chapter is normally one scene, so one narration, per page.
    if (!options.skipVoiceCheck) {
      const short = await voiceShortfall(creditsFor(pageCount));
      if (short)
        throw voiceUnavailable(
          this.logger,
          short,
          `document ${document.id} chapter ${topic.id}`,
        );
    }
    // A new chapter counts as its pages against the month; making a failed one again does not.
    if (!row && !options.skipAllowance) {
      const allowance = await this.visualizeService.allowance(userId);
      if (!allowance.unlimited && allowance.remaining < pageCount) {
        throw new HttpException(
          {
            statusCode: HttpStatus.FORBIDDEN,
            code: VISUALIZE_LIMIT_REACHED,
            message: `This chapter needs ${pageCount} Visualize pages and you have ${allowance.remaining} left this month.`,
            resetsOn: allowance.resetsOn,
          },
          HttpStatus.FORBIDDEN,
        );
      }
    }

    const texts = await this.simplifiedPageQueryService.findPageTexts(
      document.id,
    );
    const pages: ChapterPage[] = [];
    for (let page = startPage; page <= endPage; page++) {
      pages.push({
        pageNumber: page,
        text:
          texts.find((entry) => entry.pageNumber === page)?.sourceText ?? '',
      });
    }
    if (!pages.some((page) => page.text.trim())) {
      throw new NotFoundException(
        'This chapter is not ready yet. Open it in Easy Read first.',
      );
    }

    const fresh = {
      status: 'making' as const,
      step: 'planning' as const,
      reason: null,
      startPage,
      endPage,
      updatedOn: new Date(),
    };
    if (row) {
      await VisualChapterModel.update(fresh, { where: { id: row.id } });
    } else {
      try {
        row = await VisualChapterModel.create({
          ...where,
          userId,
          title: topic.title,
          ...fresh,
        } as VisualChapterModel);
      } catch (error) {
        // Two requests at once: the other one made the row.
        const existing = await VisualChapterModel.findOne({
          where,
          attributes: { exclude: ['plan'] },
        });
        if (existing) return this.summary(topic, existing);
        throw error;
      }
    }

    const chapterId = row.id;
    // In a queue (the whole document), a chapter waits for the one before it.
    const job = (options.after ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => this.run({ chapterId, userId, document, topic, pages }))
      .catch(async (error) => {
        this.logger.error(
          `Chapter video failed for document ${document.id} topic ${topic.id}: ${error?.message ?? error}`,
        );
        await VisualChapterModel.update(
          {
            status: 'failed',
            step: null,
            reason: 'This chapter could not be made. Try again.',
            updatedOn: new Date(),
          },
          { where: { id: chapterId } },
        ).catch(() => undefined);
      })
      .finally(() => this.jobs.delete(key));
    this.jobs.set(key, job);

    return {
      ...this.summary(topic, row),
      status: 'making',
      step: 'planning',
      reason: null,
    };
  }

  /**
   * The whole document: every chapter that has no video yet (or failed) is made, one after
   * another, so a long document never starts dozens of jobs at once. Returns where every chapter
   * stands.
   */
  public async startDocument(
    document: CourseDocumentModel,
    userId: string,
  ): Promise<ChapterSummary[]> {
    const chapters = await this.list(document.id);
    const todo = chapters.filter(
      (chapter) =>
        (chapter.status === 'none' || chapter.status === 'failed') &&
        chapter.pageCount <= MAX_CHAPTER_PAGES,
    );
    const needed = todo
      .filter((chapter) => chapter.status === 'none')
      .reduce((sum, chapter) => sum + chapter.pageCount, 0);
    if (needed > 0) {
      const allowance = await this.visualizeService.allowance(userId);
      if (!allowance.unlimited && allowance.remaining < needed) {
        throw new HttpException(
          {
            statusCode: HttpStatus.FORBIDDEN,
            code: VISUALIZE_LIMIT_REACHED,
            message: `The rest of this document needs ${needed} Visualize pages and you have ${allowance.remaining} left this month.`,
            resetsOn: allowance.resetsOn,
          },
          HttpStatus.FORBIDDEN,
        );
      }
    }
    // The voice for every chapter still to make, checked once before any is started.
    const pagesToVoice = todo.reduce(
      (sum, chapter) => sum + chapter.pageCount,
      0,
    );
    if (pagesToVoice > 0) {
      const short = await voiceShortfall(creditsFor(pagesToVoice));
      if (short)
        throw voiceUnavailable(
          this.logger,
          short,
          `document ${document.id}, ${todo.length} chapters`,
        );
    }
    // Start behind anything already being made for this document.
    let tail: Promise<unknown> = Promise.all(
      chapters
        .filter((chapter) => chapter.status === 'making')
        .map((chapter) => this.jobs.get(`${document.id}#${chapter.topicId}`))
        .filter(Boolean),
    );
    for (const chapter of todo) {
      await this.start(
        document,
        userId,
        chapter.topicId,
        chapter.status === 'failed',
        { after: tail, skipAllowance: true, skipVoiceCheck: true },
      );
      tail = this.jobs.get(`${document.id}#${chapter.topicId}`) ?? tail;
    }
    return this.list(document.id);
  }

  /** Everything the player needs to show the chapter as one video, and the checklist under it. */
  public async manifest(
    documentId: string,
    topicId: string,
  ): Promise<ChapterManifest> {
    const topic = await this.findTopic(documentId, topicId);
    const row = await VisualChapterModel.findOne({
      where: { documentId, topicId: String(topic.id), version: SCENE_VERSION },
    });
    if (!row) throw new NotFoundException('This chapter has no video yet.');
    const scenes = await VisualChapterSceneModel.findAll({
      where: { chapterId: row.id },
      attributes: ['seq', 'pages', 'status', 'title', 'durationMs', 'coverage'],
      order: [['seq', 'ASC']],
    });
    const plan: ChapterPlan | null = row.plan ? JSON.parse(row.plan) : null;

    let clock = 0;
    const timeline = scenes.map((scene) => {
      const entry = {
        seq: scene.seq,
        pages: pagesOf(scene.pages),
        title: scene.title ?? null,
        status: scene.status,
        durationMs: scene.status === 'ready' ? (scene.durationMs ?? 0) : null,
        startMs: clock,
      };
      if (scene.status === 'ready') clock += scene.durationMs ?? 0;
      return entry;
    });

    const byPage = new Map<
      number,
      ChapterManifest['coverage'][number]['points']
    >();
    const leftOut: ChapterManifest['leftOut'] = [...(plan?.leftOut ?? [])];
    scenes.forEach((scene, index) => {
      const start = timeline[index].startMs;
      const points: CoveredPoint[] =
        scene.status === 'ready' && scene.coverage
          ? JSON.parse(scene.coverage)
          : plan?.scenes[scene.seq - 1]
            ? scenePoints(plan, scene.seq - 1).map((point) => ({
                ...point,
                covered: false,
                atMs: null,
              }))
            : [];
      for (const point of points) {
        const list = byPage.get(point.page) ?? [];
        list.push({
          text: point.text,
          covered: point.covered,
          seq: scene.seq,
          atMs:
            point.covered && point.atMs !== null ? start + point.atMs : null,
        });
        byPage.set(point.page, list);
        if (scene.status === 'ready' && !point.covered) {
          leftOut.push({
            page: point.page,
            text: point.text,
            why: 'Not explained in the video. Read it on the page.',
          });
        }
      }
      if (scene.status === 'failed') {
        for (const page of pagesOf(scene.pages)) {
          leftOut.push({
            page,
            text: `Page ${page} is not in the video.`,
            why: 'It could not be made. Try again.',
          });
        }
      }
    });

    const summary = this.summary(topic, row);
    return {
      ...summary,
      totalMs: clock,
      complete:
        row.status === 'ready' &&
        scenes.length > 0 &&
        scenes.every((scene) => scene.status === 'ready') &&
        leftOut.length === 0,
      scenes: timeline,
      coverage: Array.from(byPage.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([page, points]) => ({ page, points })),
      leftOut: leftOut.sort((a, b) => a.page - b.page),
    };
  }

  public async getScene(
    documentId: string,
    topicId: string,
    seq: number,
  ): Promise<SceneDocument> {
    const row = await this.findScene(documentId, topicId, seq, ['scene']);
    if (!row?.scene)
      throw new NotFoundException('This part of the chapter is not ready.');
    return JSON.parse(row.scene) as SceneDocument;
  }

  public async getAudio(
    documentId: string,
    topicId: string,
    seq: number,
  ): Promise<Buffer> {
    const row = await this.findScene(documentId, topicId, seq, ['audio']);
    if (!row?.audio)
      throw new NotFoundException(
        'This part of the chapter has no narration yet.',
      );
    return row.audio;
  }

  private async findScene(
    documentId: string,
    topicId: string,
    seq: number,
    attributes: string[],
  ) {
    const chapter = await VisualChapterModel.findOne({
      where: { documentId, topicId: String(topicId), version: SCENE_VERSION },
      attributes: ['id'],
    });
    if (!chapter) return null;
    return VisualChapterSceneModel.findOne({
      where: { chapterId: chapter.id, seq, status: 'ready' },
      attributes,
    });
  }

  private async findTopic(documentId: string, topicId: string) {
    const id = Number(topicId);
    const topic = Number.isInteger(id)
      ? await DocumentTopicModel.findOne({
          where: { id, documentId },
          attributes: ['id', 'title', 'startPage', 'endPage'],
        })
      : null;
    if (
      !topic ||
      !(Number(topic.startPage) >= 1) ||
      Number(topic.endPage) < Number(topic.startPage)
    ) {
      throw new NotFoundException('Chapter not found');
    }
    return topic;
  }

  private async run({
    chapterId,
    userId,
    document,
    topic,
    pages,
  }: {
    chapterId: string;
    userId: string;
    document: CourseDocumentModel;
    topic: DocumentTopicModel;
    pages: ChapterPage[];
  }) {
    const startedAt = Date.now();
    const tag = `chapter doc=${document.id} topic=${topic.id}`;
    const touch = (values: Partial<VisualChapterModel>) =>
      VisualChapterModel.update(
        { ...values, updatedOn: new Date() },
        { where: { id: chapterId } },
      );
    let inputTokens = 0;
    let outputTokens = 0;
    await touch({ step: 'planning' });

    // A chapter that was planned before    // A chapter that was planned before keeps its plan and its finished scenes: only what is
    // missing is made again.
    const existing = await VisualChapterModel.findOne({
      where: { id: chapterId },
      attributes: ['plan'],
    });
    let plan: ChapterPlan | null = existing?.plan
      ? JSON.parse(existing.plan)
      : null;
    if (!plan) {
      const planned = await planChapter({
        claude: this.claude,
        documentTitle: document.title,
        chapterTitle: topic.title,
        pages,
        log: (message) => this.logger.warn(`${tag}: ${message}`),
      });
      plan = planned.plan;
      inputTokens += planned.inputTokens;
      outputTokens += planned.outputTokens;
      this.logger.log(
        `${tag} planned scenes=${plan.scenes.length} points=${planned.counts.kept} (plan ${planned.counts.planned}, second list ${planned.counts.second}) leftOut=${plan.leftOut.length}`,
      );
      await VisualChapterSceneModel.destroy({ where: { chapterId } });
      await VisualChapterSceneModel.bulkCreate(
        plan.scenes.map(
          (scene, index) =>
            ({
              chapterId,
              userId,
              seq: index + 1,
              pages: scene.pages.join(','),
              status: 'making',
            }) as VisualChapterSceneModel,
        ),
        { individualHooks: true },
      );
      await touch({
        plan: JSON.stringify(plan),
        title: plan.title,
        scenesTotal: plan.scenes.length,
        scenesDone: 0,
      });
    }

    await touch({ step: 'drawing' });
    const rows = await VisualChapterSceneModel.findAll({
      where: { chapterId },
      attributes: ['id', 'seq', 'status'],
      order: [['seq', 'ASC']],
    });
    let done = rows.filter((row) => row.status === 'ready').length;
    const settled = plan;
    await inBatches(
      rows.filter((row) => row.status !== 'ready'),
      AT_ONCE,
      async (row) => {
        const index = row.seq - 1;
        try {
          await VisualChapterSceneModel.update(
            { status: 'making', updatedOn: new Date() },
            { where: { id: row.id } },
          );
          const made = await makeChapterScene({
            claude: this.claude,
            documentTitle: document.title,
            plan: settled,
            index,
            pages,
            log: (message) =>
              this.logger.warn(`${tag} scene ${row.seq}: ${message}`),
          });
          if (made.fit === false)
            throw new Error(`Nothing to draw: ${made.reason}`);
          inputTokens += made.inputTokens;
          outputTokens += made.outputTokens;
          await VisualChapterSceneModel.update(
            {
              status: 'ready',
              title: made.document.title,
              scene: JSON.stringify(made.document),
              audio: made.audio,
              durationMs: made.document.totalMs,
              coverage: JSON.stringify(made.coverage),
              updatedOn: new Date(),
            },
            { where: { id: row.id } },
          );
          done += 1;
          await touch({ scenesDone: done });
        } catch (error) {
          this.logger.error(
            `${tag} scene ${row.seq} failed: ${error?.message ?? error}`,
          );
          await VisualChapterSceneModel.update(
            { status: 'failed', updatedOn: new Date() },
            { where: { id: row.id } },
          );
        }
      },
    );

    await touch({ step: 'finishing' });
    const finished = await VisualChapterSceneModel.findAll({
      where: { chapterId },
      attributes: ['status', 'durationMs'],
    });
    const ready = finished.filter((scene) => scene.status === 'ready');
    const failed = finished.length - ready.length;
    await touch({
      status: ready.length ? 'ready' : 'failed',
      step: null,
      scenesDone: ready.length,
      durationMs: ready.reduce(
        (sum, scene) => sum + (scene.durationMs ?? 0),
        0,
      ),
      reason: !ready.length
        ? 'This chapter could not be made. Try again.'
        : failed
          ? `${failed} part${failed > 1 ? 's' : ''} of this chapter could not be made.`
          : null,
      inputTokens,
      outputTokens,
    });
    this.logger.log(
      `${tag} total=${Date.now() - startedAt}ms scenes=${ready.length}/${finished.length} in=${inputTokens} out=${outputTokens}`,
    );
  }

  private summary(
    topic: DocumentTopicModel,
    row?: VisualChapterModel | null,
  ): ChapterSummary {
    const startPage = Number(topic.startPage);
    const endPage = Number(topic.endPage);
    return {
      topicId: String(topic.id),
      title: row?.title || topic.title,
      startPage,
      endPage,
      pageCount: endPage - startPage + 1,
      status: row?.status ?? 'none',
      step: row?.status === 'making' ? (row.step ?? 'planning') : null,
      scenesDone: row?.scenesDone ?? 0,
      scenesTotal: row?.scenesTotal ?? 0,
      durationMs: row?.durationMs ?? null,
      reason: row?.reason ?? null,
    };
  }
}

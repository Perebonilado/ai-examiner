import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  CLAUDE_CONN,
  ClaudeConn,
} from 'src/integrations/vercel-ai/services/ClaudeConn';
import { CourseDocumentQueryService } from 'src/query/services/CourseDocumentQueryService';
import { SimplifiedPageQueryService } from 'src/query/services/SimplifiedPageQueryService';
import {
  CONCEPT_SYSTEM,
  EXPLAIN_SYSTEM,
  explainPrompt,
  ConceptSchema,
  DiveConcept,
  DiveTerms,
  PAGE_IDEAS_SYSTEM,
  PageIdeasSchema,
  conceptPrompt,
  ideaKey,
  pageContentToText,
  pageIdeasPrompt,
  toConcept,
  toTerms,
} from './deepDive';
import { DrawingSplitter, queueDrawing } from './deepDiveDrawing';

/** Fast enough to have the page ready about when the dive animation lands (2 to 4 seconds
 *  without thinking first, against 6 to 12 with it). */
const MODEL = process.env.DEEP_DIVE_MODEL || 'claude-haiku-5-5';
/** The full explanation is long and has drawings: a stronger model, streamed so it shows as it is
 *  written (first words in about a second, all of it in about ten). */
const EXPLAIN_MODEL = process.env.DEEP_DIVE_EXPLAIN_MODEL || 'claude-sonnet-5-5';
const MAX_LABEL = 80;
const MAX_PATH = 12;

/** A small least-recently-used memory. Answers are kept per document, so everyone reading the
 *  same document shares them, and a restart simply asks again. */
class Lru<V> {
  private map = new Map<string, V>();
  constructor(private max: number) {}
  get(key: string) {
    const value = this.map.get(key);
    if (value !== undefined) {
      this.map.delete(key);
      this.map.set(key, value);
    }
    return value;
  }
  set(key: string, value: V) {
    this.map.delete(key);
    this.map.set(key, value);
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
  }
  delete(key: string) {
    this.map.delete(key);
  }
}

/** Said when Claude is too busy, after the request has been retried a few times. */
export const BUSY_MESSAGE =
  'Lots of students are learning right now. Try again in a minute.';

/** Is this failure Claude being rate-limited or overloaded (worth waiting for, not a bug)? */
export const isBusy = (error: any): boolean => {
  const inner = error?.cause ?? error;
  const status = Number(inner?.status ?? error?.status);
  return (
    status === 429 ||
    status === 529 ||
    /rate.?limit|overloaded/i.test(String(inner?.message ?? '') + String(inner?.error?.type ?? ''))
  );
};

/** Turns "Claude is busy" into a friendly 503 the app can show; anything else is passed on. */
const busyToFriendly = (error: any): never => {
  if (isBusy(error))
    throw new HttpException({ message: BUSY_MESSAGE, code: 'DEEP_DIVE_BUSY' }, HttpStatus.SERVICE_UNAVAILABLE);
  throw error;
};

const cleanLabel = (value: unknown) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_LABEL);

@Injectable()
export class DeepDiveService {
  private readonly logger = new Logger(DeepDiveService.name);
  private terms = new Lru<Promise<DiveTerms>>(600);
  private concepts = new Lru<Promise<DiveConcept>>(3000);
  /** Finished full explanations. Only complete ones are kept. */
  private explanations = new Lru<string>(1500);

  constructor(
    @Inject(CourseDocumentQueryService)
    private courseDocumentQueryService: CourseDocumentQueryService,
    @Inject(SimplifiedPageQueryService)
    private simplifiedPageQueryService: SimplifiedPageQueryService,
    @Inject(CLAUDE_CONN) private readonly claude: ClaudeConn,
  ) {}

  /** The user's document, or 404 (also for someone else's document). */
  private async findDocument(documentId: string, userId: string) {
    const document = documentId
      ? await this.courseDocumentQueryService.findCourseDocumentById(
          documentId,
          userId,
        )
      : null;
    if (!document) throw new NotFoundException('Document not found');
    return document;
  }

  /** The page as the student reads it in Easy Read. */
  private async pageText(documentId: string, page: number) {
    const [row] = await this.simplifiedPageQueryService.findDoneContent(
      documentId,
      [page],
    );
    const text = pageContentToText(row?.content ?? '');
    if (!text)
      throw new NotFoundException(
        'That page is not ready yet. Open it in Easy Read first.',
      );
    return text;
  }

  /** Remembers an answer while it is being made, so two taps make one request, and forgets
   *  failures so the next tap tries again. */
  private remember<V>(cache: Lru<Promise<V>>, key: string, make: () => Promise<V>) {
    const known = cache.get(key);
    if (known) return known;
    const made = make().catch((error) => {
      cache.delete(key);
      throw error;
    });
    cache.set(key, made);
    return made;
  }

  /** The ideas on one Easy Read page that can be opened. */
  public async termsFor(documentId: string, userId: string, page: number) {
    const document = await this.findDocument(documentId, userId);
    return this.remember(this.terms, `${document.id}#${page}`, async () => {
      const text = await this.pageText(document.id, page);
      const started = Date.now();
      const { object } = await this.claude
        .generateObject(
        {
          schemaName: 'page_ideas',
          schema: PageIdeasSchema,
          messages: [
            { role: 'system', content: PAGE_IDEAS_SYSTEM },
            { role: 'user', content: pageIdeasPrompt(document.title, page, text) },
          ],
        },
        { model: MODEL, thinking: 'off' },
      )
        .catch(busyToFriendly);
      const terms = toTerms(page, text, object);
      this.logger.log(
        `deep-dive terms doc=${document.id} page=${page} ideas=${terms.ideas.length} ms=${Date.now() - started}`,
      );
      return terms;
    });
  }

  /** Checks what the app sent about an idea: which page, which idea, and the path to it. */
  private ideaInput(input: { page?: unknown; label?: unknown; key?: unknown; path?: unknown }) {
    const page = Number(input.page);
    const label = cleanLabel(input.label);
    const key = ideaKey(String(input.key || label));
    if (!Number.isInteger(page) || page < 1 || !label || !key) {
      throw new HttpException(
        'Say which idea to open: page, label and key.',
        HttpStatus.BAD_REQUEST,
      );
    }
    const path = (Array.isArray(input.path) ? input.path : [])
      .map(cleanLabel)
      .filter(Boolean)
      .slice(-MAX_PATH);
    return { page, label, key, path };
  }

  /** Checks the request and the document before a stream starts, so problems come back as
   *  ordinary errors. */
  public async prepareExplanation(
    documentId: string,
    userId: string,
    input: { page?: unknown; label?: unknown; key?: unknown; path?: unknown },
  ) {
    const idea = this.ideaInput(input);
    const document = await this.findDocument(documentId, userId);
    return { document, ...idea };
  }

  /**
   * The full explanation of one idea, step by step with figures, sent piece by piece as it is
   * written. A finished one is kept and sent again at once. Builds on the short page if the
   * reader has seen it.
   */
  public async explain(
    prepared: Awaited<ReturnType<DeepDiveService['prepareExplanation']>>,
    signal: AbortSignal,
    sink: { text: (text: string) => void; figure: (id: number, svg: string | null) => void },
  ): Promise<'done' | 'stopped' | 'truncated'> {
    const onText = sink.text;
    const { document, page, label, key, path } = prepared;
    const cacheKey = `${document.id}#${key}`;
    const kept = this.explanations.get(cacheKey);
    if (kept) {
      onText(kept);
      return 'done';
    }
    const text = await this.pageText(document.id, page);
    const short = await this.concepts
      .get(cacheKey)
      ?.then((c) => c.paragraphs.map((p) => p.text).join('\n\n'))
      .catch(() => undefined);
    const started = Date.now();
    // Drawings are made alongside the lesson and sent the moment each is ready.
    const drawings = new Map<number, Promise<string | null>>();
    const splitter = new DrawingSplitter(onText, (id, description) => {
      const job = queueDrawing(this.claude, {
        description,
        idea: label,
        documentTitle: document.title,
        signal,
        log: (m) => this.logger.log(`deep-dive drawing ${id} "${key}": ${m}`),
      })
        .catch((error) => {
          // Busy, too slow or broken: the lesson carries on without this drawing.
          this.logger.warn(`deep-dive drawing ${id} "${key}" not made: ${error?.message ?? error}`);
          return null;
        })
        .then((svg) => {
          if (!signal.aborted) sink.figure(id, svg);
          return svg;
        });
      drawings.set(id, job);
    });
    const result = await this.claude.streamText({
      system: EXPLAIN_SYSTEM,
      model: EXPLAIN_MODEL,
      effort: 'low',
      maxTokens: 9000,
      signal,
      messages: [
        {
          role: 'user',
          content: explainPrompt({
            documentTitle: document.title,
            page,
            pageText: text,
            label,
            path,
            summary: short,
          }),
        },
      ],
      onText: (text) => splitter.push(text),
    });
    splitter.end();
    if (signal.aborted || result.stopReason === null) return 'stopped';
    const svgs = new Map<number, string | null>();
    for (const [id, job] of drawings) svgs.set(id, await job);
    if (signal.aborted) return 'stopped';
    this.logger.log(
      `deep-dive explain doc=${document.id} key="${key}" chars=${result.text.length} drawings=${drawings.size} stop=${result.stopReason} ms=${Date.now() - started}`,
    );
    if (result.stopReason === 'max_tokens') return 'truncated';
    // Kept with its drawings in place, so next time it all arrives at once.
    let id = 0;
    const final = result.text.replace(/^:::\s*draw\s*\n[\s\S]*?\n:::\s*$/gim, () => {
      const svg = svgs.get(++id);
      return svg ? `:::drawing\n${svg.replace(/\n\s*/g, ' ')}\n:::` : '';
    });
    this.explanations.set(cacheKey, final);
    return 'done';
  }

  /** The page for one idea, with the simpler ideas underneath it marked. */
  public async concept(
    documentId: string,
    userId: string,
    input: { page?: unknown; label?: unknown; key?: unknown; path?: unknown },
  ) {
    const { page, label, key, path } = this.ideaInput(input);
    const document = await this.findDocument(documentId, userId);
    // One page per idea per document, however the student got to it. The app leaves out ideas
    // that are already on its path.
    return this.remember(this.concepts, `${document.id}#${key}`, async () => {
      const text = await this.pageText(document.id, page);
      const started = Date.now();
      const { object } = await this.claude
        .generateObject(
        {
          schemaName: 'deep_dive_page',
          schema: ConceptSchema,
          messages: [
            { role: 'system', content: CONCEPT_SYSTEM },
            {
              role: 'user',
              content: conceptPrompt({
                documentTitle: document.title,
                page,
                pageText: text,
                label,
                path,
              }),
            },
          ],
        },
        { model: MODEL, thinking: 'off' },
      )
        .catch(busyToFriendly);
      const concept = toConcept(key, label, [], object);
      this.logger.log(
        `deep-dive idea doc=${document.id} key="${key}" level=${concept.level} below=${concept.paragraphs.reduce((n, p) => n + p.ideas.length, 0)} ms=${Date.now() - started}`,
      );
      return concept;
    });
  }
}

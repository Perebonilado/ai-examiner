import * as fs from 'fs';
import * as path from 'path';
import Anthropic from '@anthropic-ai/sdk';
import { ClaudeConn } from 'src/integrations/vercel-ai/services/ClaudeConn';
import { DRAWING_COLOURS } from './deepDive';

/**
 * Deep Dive's drawings. The lesson describes what to draw; a separate request draws it with time
 * to plan the coordinates, then the drawing is looked at as a picture, and redrawn once if it is
 * wrong. Graphs and number lines are not drawn here: the app draws those exactly from the maths.
 *
 * Every drawing, from every lesson, waits its turn in one queue, so a rush of students never
 * fires more than a few drawings at Claude at once. When the queue is long, drawings skip the
 * look-and-redraw step so it drains faster.
 */

const DRAW_MODEL = process.env.DEEP_DIVE_DRAW_MODEL || 'claude-sonnet-5-5';
/** How hard the drawer thinks before drawing: more is slower but places things better. */
const DRAW_EFFORT = (process.env.DEEP_DIVE_DRAW_EFFORT as 'low' | 'medium') || 'medium';
const W = 640;
const H = 400;

export const DRAW_SYSTEM = [
  'You draw one diagram for a teacher\'s whiteboard lesson, as an SVG. A student who is struggling will learn from it, so it must be exactly right and very clear.',
  `Before you draw, plan it: decide each thing\'s exact coordinates on the ${W} by ${H} canvas and work out where things meet. Then write the SVG.`,
  '',
  'Accuracy:',
  '- Draw exactly what the description asks for, and every label it names. Nothing extra.',
  '- Things that touch share exact coordinates. Things that must not touch have clear space between them.',
  '- A point on a curve or a line is computed on it. A line that touches a curve at one point (a tangent) is worked out from the same equation as the curve, touches it there and does not cross it nearby.',
  '- When sizes are compared, keep the true proportions: twice as big looks twice as big.',
  '- Arrows start and end at the edges of what they connect, with a small filled triangle as the arrowhead (no markers).',
  '',
  'Clarity:',
  '- Simple flat shapes, main lines 3px thick, on a white background.',
  '- Labels 16 to 20px, font-family "Plus Jakarta Sans, Arial, sans-serif", in dark ink, 1 to 4 words each, right next to what they name (a short leader line if needed). Never on top of another line, shape or label, and at least 14px inside the canvas edge.',
  `- Only these colours: ${Object.entries(DRAWING_COLOURS).map(([n, c]) => `${n} ${c}`).join(', ')}.`,
  '- No images, links, scripts, styles, filters, gradients, patterns, masks, clip paths or animation. Under 60 elements.',
  '',
  `Reply with the SVG only: <svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg"> ... </svg>`,
].join('\n');

export const REVIEW_SYSTEM = [
  'You check a diagram drawn for a struggling student before it goes on the whiteboard. You see the picture and what it was meant to show.',
  'Report only real defects a student would notice:',
  '- something the description asks for is missing, wrong or drawn as something else',
  '- a line meant to touch a curve crosses it or misses it; things that should meet do not, or overlap when they should not',
  '- a label that is cut off, too small, on top of a line or another label, or next to the wrong thing',
  '- proportions that mislead, or anything confusing',
  'Reply with JSON only: {"problems": ["..."]}. An empty list when it is good. At most 5, each saying what is wrong, where, and how to fix it.',
].join('\n');

export const extractSvg = (text: string) => {
  const m = String(text || '').match(/<svg[\s\S]*<\/svg>/i);
  return m ? m[0] : null;
};

export const parseProblems = (text: string): string[] => {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return [];
  try {
    const list = JSON.parse(m[0])?.problems;
    return Array.isArray(list) ? list.map(String).filter(Boolean).slice(0, 5) : [];
  } catch {
    return [];
  }
};

/** The fonts the check draws labels with (shipped with the server, so no system fonts needed). */
const FONT_FILES = (() => {
  const dirs = [
    path.join(__dirname, '../../../../assets/fonts'),
    path.join(process.cwd(), 'dist/assets/fonts'),
    path.join(process.cwd(), 'src/assets/fonts'),
  ];
  const dir = dirs.find((d) => fs.existsSync(path.join(d, 'NotoSans-Regular.ttf')));
  return dir ? ['NotoSans-Regular.ttf', 'NotoSans-Bold.ttf'].map((f) => path.join(dir, f)).filter((f) => fs.existsSync(f)) : [];
})();

/** The drawing as a picture, for the check: rendered straight from the SVG in a few
 *  milliseconds, with no browser. Null if it cannot be rendered. */
export const picture = (svg: string): Buffer | null => {
  try {
    // Loaded only when used, so the server starts even where the renderer is missing.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { Resvg } = require('@resvg/resvg-js');
    const rendered = new Resvg(svg, {
      fitTo: { mode: 'width', value: 800 },
      background: '#ffffff',
      font: {
        loadSystemFonts: !FONT_FILES.length,
        fontFiles: FONT_FILES,
        defaultFontFamily: 'Noto Sans',
        sansSerifFamily: 'Noto Sans',
      },
    }).render();
    return Buffer.from(rendered.asPng());
  } catch {
    return null;
  }
};

const ask = async (
  claude: ClaudeConn,
  system: string,
  messages: Anthropic.Beta.BetaMessageParam[],
  signal: AbortSignal,
  effort: 'low' | 'medium',
  maxTokens: number,
) =>
  (
    await claude.streamText({
      system,
      model: DRAW_MODEL,
      effort,
      maxTokens,
      signal,
      messages,
      onText: () => undefined,
    })
  ).text;

/** Draws one diagram from its description. Null if it cannot be drawn. */
export const makeDrawing = async (
  claude: ClaudeConn,
  opts: { description: string; idea: string; documentTitle: string; signal: AbortSignal; log?: (m: string) => void; quick?: boolean },
): Promise<string | null> => {
  const brief = [
    `Lesson: ${opts.idea} (from the student\'s notes "${opts.documentTitle}").`,
    'Draw this:',
    opts.description,
  ].join('\n');
  const first: Anthropic.Beta.BetaMessageParam = { role: 'user', content: brief };
  let svg = extractSvg(await ask(claude, DRAW_SYSTEM, [first], opts.signal, DRAW_EFFORT, 16000));
  if (!svg || opts.signal.aborted || opts.quick) return svg;
  try {
    const png = picture(svg);
    if (!png) return svg;
    const review = await ask(
      claude,
      REVIEW_SYSTEM,
      [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } },
            { type: 'text', text: `What the drawing must show:\n${opts.description}` },
          ],
        },
      ],
      opts.signal,
      'low',
      3000,
    );
    const problems = parseProblems(review);
    opts.log?.(`drawing checked: ${problems.length ? problems.join(' | ') : 'fine'}`);
    if (!problems.length || opts.signal.aborted) return svg;
    const fixed = extractSvg(
      await ask(
        claude,
        DRAW_SYSTEM,
        [
          first,
          { role: 'assistant', content: svg },
          { role: 'user', content: `A teacher looked at your drawing and found these problems:\n- ${problems.join('\n- ')}\nDraw it again with them fixed. Reply with the SVG only.` },
        ],
        opts.signal,
        DRAW_EFFORT, 16000,
      ),
    );
    return fixed || svg;
  } catch (error) {
    // The check is a bonus: if it cannot run, the first drawing stands.
    opts.log?.(`drawing check skipped: ${error?.message ?? error}`);
    return svg;
  }
};

/**
 * Splits the lesson as it streams: ":::draw" blocks are taken out and replaced by ":::figure N",
 * and each description is handed to `onDraw`. Everything else passes straight through, so the
 * reader sees the words as they are written.
 */
export class DrawingSplitter {
  private pending = '';
  private atLineStart = true;
  private drawing: string[] | null = null;
  private count = 0;

  constructor(
    private forward: (text: string) => void,
    private onDraw: (id: number, description: string) => void,
  ) {}

  push(chunk: string) {
    this.pending += chunk;
    for (;;) {
      const nl = this.pending.indexOf('\n');
      if (this.drawing) {
        if (nl < 0) return;
        const line = this.pending.slice(0, nl);
        this.pending = this.pending.slice(nl + 1);
        if (/^:::\s*$/.test(line.trim())) this.closeDrawing();
        else this.drawing.push(line);
        continue;
      }
      if (this.atLineStart && this.pending.startsWith(':')) {
        // Could be ":::draw": wait for the whole line before deciding.
        if (nl < 0) return;
        const line = this.pending.slice(0, nl);
        this.pending = this.pending.slice(nl + 1);
        if (/^:::\s*draw\s*$/i.test(line.trim())) this.drawing = [];
        else this.forward(`${line}\n`);
        this.atLineStart = true;
        continue;
      }
      if (!this.pending) return;
      const upto = nl < 0 ? this.pending.length : nl + 1;
      const out = this.pending.slice(0, upto);
      this.pending = this.pending.slice(upto);
      this.forward(out);
      this.atLineStart = out.endsWith('\n');
      if (nl < 0) return;
    }
  }

  /** The end of the lesson: anything still held goes out. */
  end() {
    if (this.drawing) {
      if (this.pending.trim()) this.drawing.push(this.pending);
      this.pending = '';
      this.closeDrawing();
    }
    if (this.pending) this.forward(this.pending);
    this.pending = '';
  }

  private closeDrawing() {
    const description = (this.drawing || []).join('\n').trim();
    this.drawing = null;
    this.atLineStart = true;
    if (!description) return;
    const id = ++this.count;
    this.forward(`:::figure ${id}\n`);
    this.onDraw(id, description);
  }
}

/* ---------- the queue ---------- */

/** How many drawings are made at once, across every lesson on this server. */
const AT_ONCE = Math.max(1, Number(process.env.DEEP_DIVE_DRAWINGS_AT_ONCE) || 4);
/** Past this many waiting, drawings skip the check and redraw, so the queue drains faster. */
const BUSY_WAITING = AT_ONCE * 2;
/** Past this many waiting, new drawings are not made at all: the lesson goes on without them. */
const MAX_WAITING = Math.max(BUSY_WAITING, Number(process.env.DEEP_DIVE_DRAWINGS_MAX_WAITING) || 200);
/** A drawing that takes longer than this is given up on, so it cannot hold a place for ever. */
const DRAWING_TIMEOUT_MS = 150_000;

interface QueuedDrawing {
  run: (quick: boolean) => Promise<string | null>;
  signal: AbortSignal;
  resolve: (svg: string | null) => void;
}

const waiting: QueuedDrawing[] = [];
let running = 0;

const pump = () => {
  while (running < AT_ONCE && waiting.length) {
    const job = waiting.shift() as QueuedDrawing;
    if (job.signal.aborted) {
      job.resolve(null);
      continue;
    }
    running++;
    const quick = waiting.length >= BUSY_WAITING;
    job
      .run(quick)
      .catch(() => null)
      .then((svg) => {
        running--;
        job.resolve(svg);
        pump();
      });
  }
};

/** How the queue stands, for logs and tests. */
export const drawingQueue = () => ({ running, waiting: waiting.length, atOnce: AT_ONCE });

/** Puts any drawing job in the queue. `run` gets `quick` = true when the queue is busy. */
export const enqueueDrawing = (
  run: (quick: boolean, signal: AbortSignal) => Promise<string | null>,
  requestSignal: AbortSignal,
  log?: (m: string) => void,
): Promise<string | null> => {
  if (requestSignal.aborted) return Promise.resolve(null);
  if (waiting.length >= MAX_WAITING) {
    log?.('skipped: too many drawings waiting');
    return Promise.resolve(null);
  }
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(DRAWING_TIMEOUT_MS)]);
  return new Promise((resolve) => {
    waiting.push({
      signal,
      resolve,
      run: (quick) => {
        if (quick) log?.('queue is busy: drawing without the check');
        return run(quick, signal);
      },
    });
    pump();
  });
};

/**
 * Makes a drawing when its turn comes. Resolves with the SVG, or null when it could not be made
 * (the lesson was closed, the queue was full, Claude was too busy, or it took too long).
 */
export const queueDrawing = (
  claude: ClaudeConn,
  opts: { description: string; idea: string; documentTitle: string; signal: AbortSignal; log?: (m: string) => void },
): Promise<string | null> =>
  enqueueDrawing((quick, signal) => makeDrawing(claude, { ...opts, signal, quick }), opts.signal, opts.log);

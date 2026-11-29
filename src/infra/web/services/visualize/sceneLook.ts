import * as fs from 'fs';
import Anthropic from '@anthropic-ai/sdk';
import { ClaudeConn } from 'src/integrations/vercel-ai/services/ClaudeConn';
import { Beat, SceneDocument } from './sceneContract';
import { buildSceneFrame } from './sceneFrame';

/**
 * The look check: before a scene is kept, it is drawn exactly as the app will draw it, a few
 * moments are photographed, and a reviewer looks at them for things a viewer would notice
 * (shapes on top of each other, something cut off, an empty frame, a picture that does not show
 * what is being said). The drawing model is then shown its own frames and asked to fix them.
 *
 * Drawing needs a browser on the machine. Where there is none the check is skipped and the scene
 * is kept as it passed the other checks. Set VISUALIZE_CHROME_PATH to a Chrome or Chromium
 * binary to turn it on, or VISUALIZE_LOOK_CHECK=off to turn it off.
 */

const BROWSERS = [
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
];

export const findBrowser = (): string | null => {
  const chosen = process.env.VISUALIZE_CHROME_PATH;
  if (chosen) return fs.existsSync(chosen) ? chosen : null;
  return BROWSERS.find((candidate) => fs.existsSync(candidate)) ?? null;
};

export const lookCheckAvailable = () =>
  process.env.VISUALIZE_LOOK_CHECK !== 'off' && !!findBrowser();

const FRAME_W = 960;
const FRAME_H = 540;
const MAX_FRAMES = 6;
const RENDER_TIMEOUT_MS = 20_000;

let browser: Promise<any> | null = null;

const openBrowser = () => {
  if (browser) return browser;
  const executablePath = findBrowser();
  if (!executablePath)
    return Promise.reject(new Error('No browser to draw with.'));
  // Loaded only when it is used, so a server without a browser never touches it.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const puppeteer = require('puppeteer-core');
  const args = [
    '--hide-scrollbars',
    '--mute-audio',
    '--disable-gpu',
    '--disable-extensions',
  ];
  // Containers that run as root cannot use Chrome's sandbox; say so explicitly to allow that.
  if (process.env.VISUALIZE_CHROME_NO_SANDBOX === '1')
    args.push('--no-sandbox');
  const opened: Promise<any> = puppeteer
    .launch({
      executablePath,
      headless: 'new',
      args,
      // Left on, these swallow the server's own shutdown signals and it never stops.
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    })
    .then((instance: any) => {
      // The browser goes when the server goes.
      process.once('exit', () => {
        try {
          instance.process()?.kill();
        } catch {
          // Already gone.
        }
      });
      instance.on('disconnected', () => {
        if (browser === opened) browser = null;
      });
      return instance;
    });
  opened.catch(() => {
    if (browser === opened) browser = null;
  });
  browser = opened;
  return opened;
};

/** Closes the drawing browser (for scripts and tests; the server keeps it open between scenes). */
export const closeLookBrowser = async () => {
  const current = browser;
  browser = null;
  if (current)
    await current
      .then((instance: any) => instance.close())
      .catch(() => undefined);
};

export interface LookMoment {
  /** Milliseconds into the narration. */
  t: number;
  /** What the voice is saying then. */
  saying: string;
}

/** The moments worth looking at: late in each beat, when what it describes has happened. */
export const lookMoments = (beats: Beat[]): LookMoment[] => {
  const step = Math.max(1, Math.ceil(beats.length / MAX_FRAMES));
  const chosen = beats.filter(
    (_, index) => index % step === step - 1 || index === beats.length - 1,
  );
  return chosen.slice(0, MAX_FRAMES).map((beat) => ({
    t: Math.round(beat.s + (beat.e - beat.s) * 0.78),
    saying: beat.text,
  }));
};

/** Draws the scene in a real browser and photographs it at each moment (JPEG). */
export const renderFrames = async (
  scene: SceneDocument,
  times: number[],
): Promise<Buffer[]> => {
  const instance = await openBrowser();
  const page = await instance.newPage();
  const work = (async () => {
    await page.setViewport({
      width: FRAME_W,
      height: FRAME_H,
      deviceScaleFactor: 1,
    });
    // The frame has no network by policy; this makes sure of it from outside as well.
    await page.setRequestInterception(true);
    page.on('request', (request: any) =>
      request.abort().catch(() => undefined),
    );
    await page.setContent(buildSceneFrame(scene, 'light'), {
      waitUntil: 'domcontentloaded',
      timeout: 8000,
    });
    const frames: Buffer[] = [];
    for (const t of times) {
      await page.evaluate(
        (ms: number) =>
          new Promise<void>((done) => {
            window.postMessage({ type: 'time', t: ms }, '*');
            requestAnimationFrame(() => requestAnimationFrame(() => done()));
          }),
        t,
      );
      frames.push(
        Buffer.from(await page.screenshot({ type: 'jpeg', quality: 82 })),
      );
    }
    return frames;
  })();
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('Drawing the frames took too long.')),
      RENDER_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
    await page.close().catch(() => undefined);
  }
};

const REVIEW_SYSTEM = [
  'You check frames from a short animated explainer video for students before it is published. The video is drawn by a script, so mistakes are geometric: things placed wrongly, not artistic taste.',
  'You are shown a few frames in order. With each you are told what the voice is saying at that moment.',
  '',
  'Report only defects a student watching would notice:',
  '- things on top of each other so one cannot be read or seen (a number over a label, two name tags colliding, a shape hiding the thing being talked about)',
  '- something cut off by the edge of the frame that is not plainly meant to run off it',
  '- the main subject drawn small with most of the frame empty, or a frame that is nearly blank',
  '- parts that should join or touch but leave a gap, or are misaligned',
  '- a shape that does not look like the thing it is meant to be',
  '- the frame not showing what the voice is describing at that moment',
  '- the thing being described sitting in the lowest sixth of the frame, where captions will cover it',
  '- text, figures or formulas too small to read, or colours too faint to see',
  '- a formula or a line of working lying across a curve, an axis, a shape or another formula',
  '- on a maths or physics scene: the voice saying a formula or a result that the frame does not show written out, a graph whose axes or points carry no symbols, or a line of working that is plainly wrong (it does not follow from the line above, or the arithmetic is off)',
  '',
  'Be strict about what counts. Report a defect only if it is bad enough that the video should not go out as it is; small imperfections are fine, and most scenes have none or one. A scene that is fine gets an empty list.',
  'Frames are often close-up camera views. Something lying outside the view is not a defect unless it is the thing the voice is describing at that moment. A shape still fading or drawing itself in is not a defect.',
  'The last sentence of a scene may point ahead to what comes next; the picture does not have to show that. Do not ask for more detail, a different style, or extra content, and do not report anything you are unsure about.',
  'Reply with JSON only: {"problems": ["..."]}. At most four. Each one says which frame, what is wrong and where in the frame, and what to change, in one or two sentences.',
].join('\n');

const image = (frame: Buffer): Anthropic.Beta.BetaImageBlockParam => ({
  type: 'image',
  source: {
    type: 'base64',
    media_type: 'image/jpeg',
    data: frame.toString('base64'),
  },
});

/** The frames laid out for a model to look at: a line of words, then the picture, for each. */
export const framesContent = (
  frames: Buffer[],
  moments: LookMoment[],
): Anthropic.Beta.BetaContentBlockParam[] =>
  frames.flatMap((frame, index) => [
    {
      type: 'text' as const,
      text: `Frame ${index + 1} (${(moments[index].t / 1000).toFixed(1)} s). The voice is saying: "${moments[index].saying}"`,
    },
    image(frame),
  ]);

export const parseReview = (text: string): string[] => {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return [];
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    if (!Array.isArray(parsed?.problems)) return [];
    return parsed.problems
      .filter(
        (entry: unknown) =>
          typeof entry === 'string' && entry.trim().length > 8,
      )
      .map((entry: string) => entry.trim().slice(0, 400))
      .slice(0, 4);
  } catch {
    return [];
  }
};

/** A reviewer looks at the frames. Returns what is wrong, or an empty list. */
export const reviewFrames = async (
  claude: ClaudeConn,
  title: string,
  frames: Buffer[],
  moments: LookMoment[],
): Promise<{
  problems: string[];
  inputTokens: number;
  outputTokens: number;
}> => {
  const result = await claude.streamText({
    system: REVIEW_SYSTEM,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `The video is called "${title}". Its frames, in order:`,
          },
          ...framesContent(frames, moments),
          { type: 'text', text: 'List the defects, as JSON.' },
        ],
      },
    ],
    model:
      process.env.VISUALIZE_REVIEW_MODEL ||
      process.env.VISUALIZE_MODEL ||
      'claude-opus-5-5',
    effort: 'low',
    maxTokens: 3000,
    onText: () => undefined,
  });
  return {
    problems: parseReview(result.text),
    inputTokens:
      (result.usage?.input_tokens ?? 0) +
      (result.usage?.cache_read_input_tokens ?? 0) +
      (result.usage?.cache_creation_input_tokens ?? 0),
    outputTokens: result.usage?.output_tokens ?? 0,
  };
};

/** What the drawing model is told, with its own frames in front of it. */
export const buildLookRepair = (
  frames: Buffer[],
  moments: LookMoment[],
  problems: string[],
): Anthropic.Beta.BetaContentBlockParam[] => [
  {
    type: 'text',
    text: 'Your scene runs. Here is how it actually looks: frames taken from it, each with what the voice is saying at that moment.',
  },
  ...framesContent(frames, moments),
  {
    type: 'text',
    text: [
      'Someone looking at these frames found:',
      ...problems.map((problem) => `- ${problem}`),
      '',
      'Look at the frames yourself as well, and fix what is wrong: move, resize or redraw the shapes involved, and check the camera and name tags again. Keep everything that already looks right, and keep the narration unless a problem is about it.',
      'Return the complete corrected answer, every section, in the same format.',
    ].join('\n'),
  },
];

import { ClaudeConn } from 'src/integrations/vercel-ai/services/ClaudeConn';
import {
  ChapterPage,
  ChapterPlan,
  PLAN_SYSTEM,
  POINTS_SYSTEM,
  PlanPoint,
  buildChapterPrompt,
  buildChapterScenePrompt,
  parsePlan,
  parsePoints,
  sceneBudget,
  scenePoints,
  settlePlan,
} from './chapterPlan';
import { MadeScene, MakeStep, makeScene } from './sceneMaker';

/**
 * The two jobs of making a chapter video, with no database in sight:
 *  1. plan the chapter (the scenes in order, and the checklist of points each must explain);
 *  2. make one scene of it.
 */

const PLAN_MODEL = 'claude-opus-5-5';
const POINTS_MODEL = 'claude-sonnet-5-5';

export interface PlannedChapter {
  plan: ChapterPlan;
  /** How many points each pass found, and how many survived: for the log. */
  counts: { planned: number; second: number; kept: number };
  inputTokens: number;
  outputTokens: number;
}

export const planChapter = async ({
  claude,
  documentTitle,
  chapterTitle,
  pages,
  log = () => undefined,
}: {
  claude: ClaudeConn;
  documentTitle: string;
  chapterTitle: string;
  pages: ChapterPage[];
  log?: (message: string) => void;
}): Promise<PlannedChapter> => {
  let inputTokens = 0;
  let outputTokens = 0;
  const user = buildChapterPrompt(documentTitle, chapterTitle, pages);
  const ask = async (system: string, model: string) => {
    const result = await claude.streamText({
      system,
      messages: [{ role: 'user', content: user }],
      model,
      effort: 'low',
      maxTokens: 24000,
      onText: () => undefined,
    });
    inputTokens +=
      (result.usage?.input_tokens ?? 0) +
      (result.usage?.cache_read_input_tokens ?? 0) +
      (result.usage?.cache_creation_input_tokens ?? 0);
    outputTokens += result.usage?.output_tokens ?? 0;
    if (result.stopReason === 'max_tokens')
      throw new Error('The answer was cut off.');
    return result.text;
  };

  // Two independent readings of the chapter: the plan (with its own list of points), and a second
  // list made by a different model that knows nothing of the plan.
  const [planText, pointsText] = await Promise.all([
    ask(
      PLAN_SYSTEM,
      process.env.VISUALIZE_PLAN_MODEL ||
        process.env.VISUALIZE_MODEL ||
        PLAN_MODEL,
    ),
    ask(POINTS_SYSTEM, process.env.VISUALIZE_CHECK_MODEL || POINTS_MODEL).catch(
      (error) => {
        // The plan's own list still stands if the second reading fails.
        log(`second list of points failed: ${error?.message ?? error}`);
        return '';
      },
    ),
  ]);
  const draft = parsePlan(planText);
  let extra: Record<number, PlanPoint[]> = {};
  if (pointsText) {
    try {
      extra = parsePoints(pointsText);
    } catch (error) {
      log(
        `second list of points could not be read: ${error?.message ?? error}`,
      );
    }
  }
  const plan = settlePlan(draft, pages, extra);
  if (!plan.scenes.length) throw new Error('The chapter plan has no scenes.');
  if (!plan.title) plan.title = chapterTitle;
  return {
    plan,
    counts: {
      planned: draft.scenes.reduce(
        (sum, scene) => sum + scene.points.length,
        0,
      ),
      second: Object.values(extra).reduce((sum, list) => sum + list.length, 0),
      kept: plan.scenes.reduce((sum, scene) => sum + scene.points.length, 0),
    },
    inputTokens,
    outputTokens,
  };
};

export const makeChapterScene = ({
  claude,
  documentTitle,
  plan,
  index,
  pages,
  voice,
  onStep,
  log,
}: {
  claude: ClaudeConn;
  documentTitle: string;
  plan: ChapterPlan;
  index: number;
  pages: ChapterPage[];
  voice?: boolean;
  onStep?: (step: MakeStep) => unknown;
  log?: (message: string) => void;
}): Promise<MadeScene> => {
  const points = scenePoints(plan, index);
  const own = pages.filter((page) =>
    plan.scenes[index].pages.includes(page.pageNumber),
  );
  return makeScene({
    claude,
    user: buildChapterScenePrompt({ documentTitle, plan, index, pages }),
    groundingText: own.map((page) => page.text).join('\n\n'),
    limits: sceneBudget(points.length),
    points,
    voice,
    onStep,
    log,
  });
};

/** Runs `work` over `items`, a few at a time, in order of starting. */
export const inBatches = async <T>(
  items: T[],
  size: number,
  work: (item: T, index: number) => Promise<void>,
) => {
  let next = 0;
  const runner = async () => {
    while (next < items.length) {
      const index = next++;
      await work(items[index], index);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, runner),
  );
};

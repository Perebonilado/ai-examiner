import {
  ChapterPlan,
  MAX_POINTS_PER_SCENE,
  parsePlan,
  parsePoints,
  sceneBudget,
  scenePoints,
  settlePlan,
} from './chapterPlan';
import { missingTerms, parseJudgement } from './sceneMaker';

const long = (subject: string) =>
  `${subject}. ` +
  'Blood enters the glomerulus through the afferent arteriole and leaves through the efferent arteriole. ' +
  'The efferent arteriole is narrower, so pressure builds up inside the capillaries and pushes water and small solutes out. ' +
  'Large proteins and blood cells are held back by the filtration membrane and stay in the blood. ' +
  'The fluid that collects in the capsule is called the glomerular filtrate and it then enters the tubule.';

const pages = [
  { pageNumber: 3, text: long('Filtration') },
  { pageNumber: 4, text: 'Chapter summary.' },
  {
    pageNumber: 5,
    text:
      long('Reabsorption') +
      ' Glucose is reabsorbed in the proximal convoluted tubule by active transport.',
  },
];

const point = (
  page: number,
  text: string,
  quote: string,
  terms: string[] = [],
) => ({ page, text, quote, terms });
const draft = (scenes: ChapterPlan['scenes']): ChapterPlan => ({
  title: 'The kidney',
  throughline: '',
  carries: '',
  scenes,
  leftOut: [],
});
const scene = (numbers: number[], points: ReturnType<typeof point>[] = []) => ({
  pages: numbers,
  focus: '',
  opensWith: '',
  handsTo: '',
  points,
});

describe('chapter plan', () => {
  it('puts back a page the plan forgot, and folds a thin page into its neighbour', () => {
    const plan = settlePlan(draft([scene([3])]), pages);
    const all = plan.scenes.flatMap((entry) => entry.pages).sort();
    expect(all).toEqual([3, 4, 5]);
    // Page 4 has almost nothing on it: it shares a scene. Page 5 gets its own.
    expect(plan.scenes.map((entry) => entry.pages)).toEqual([[3, 4], [5]]);
  });

  it('ignores pages that are not in the chapter', () => {
    const plan = settlePlan(draft([scene([3]), scene([9]), scene([5])]), pages);
    expect(plan.scenes.flatMap((entry) => entry.pages)).toEqual([3, 4, 5]);
  });

  it('keeps only points whose quoted words are on the page, each once', () => {
    const real = point(
      3,
      'The efferent arteriole is narrower, which raises the pressure.',
      'The efferent arteriole is narrower, so pressure builds up',
      ['efferent arteriole'],
    );
    const invented = point(
      3,
      'The kidney makes insulin.',
      'the kidney secretes insulin into the blood',
    );
    const twice = point(
      3,
      'Pressure builds because the efferent arteriole is narrower.',
      'efferent arteriole is narrower, so pressure builds up inside',
    );
    const plan = settlePlan(
      draft([scene([3], [real, invented, twice]), scene([5])]),
      pages,
    );
    expect(plan.scenes[0].points.map((entry) => entry.text)).toEqual([
      real.text,
    ]);
  });

  it('adds what the second list found and the plan missed', () => {
    const planned = point(
      3,
      'Blood enters through the afferent arteriole.',
      'Blood enters the glomerulus through the afferent arteriole',
    );
    const extra = {
      3: [
        point(
          3,
          'Blood comes in by the afferent arteriole.',
          'enters the glomerulus through the afferent arteriole',
        ),
        point(
          3,
          'Proteins and blood cells stay in the blood.',
          'Large proteins and blood cells are held back',
        ),
      ],
      5: [
        point(
          5,
          'Glucose is reabsorbed by active transport.',
          'Glucose is reabsorbed in the proximal convoluted tubule',
          ['proximal convoluted tubule'],
        ),
      ],
      8: [
        point(8, 'Not in this chapter.', 'words from some other page entirely'),
      ],
    };
    const plan = settlePlan(
      draft([scene([3], [planned]), scene([5])]),
      pages,
      extra,
    );
    expect(plan.scenes[0].points).toHaveLength(2);
    expect(plan.scenes[1].points.map((entry) => entry.terms)).toEqual([
      ['proximal convoluted tubule'],
    ]);
  });

  it('splits a scene that has too much to explain', () => {
    const words = long('Filtration').split(' ');
    const many = Array.from({ length: MAX_POINTS_PER_SCENE + 4 }, (_, index) =>
      // Each point is about something different, in words no other point uses.
      point(
        3,
        `${'abcdefghijklmnopqrstuvwxyz'[index].repeat(5)} ${'abcdefghijklmnopqrstuvwxyz'[index].repeat(7)} happens.`,
        words.slice(index * 4, index * 4 + 4).join(' '),
      ),
    );
    const plan = settlePlan(draft([scene([3], many), scene([5])]), pages);
    const forPage3 = plan.scenes.filter((entry) => entry.pages.includes(3));
    expect(forPage3).toHaveLength(2);
    expect(
      forPage3.every((entry) => entry.points.length <= MAX_POINTS_PER_SCENE),
    ).toBe(true);
    expect(forPage3.reduce((sum, entry) => sum + entry.points.length, 0)).toBe(
      many.length,
    );
  });

  it('reads the plan and the second list as the model returns them', () => {
    const plan = parsePlan(
      '<plan>{"title":"The kidney","throughline":"t","carries":"blood: red","scenes":[{"pages":[3],"focus":"f","opensWith":"","handsTo":"h","points":[{"page":3,"text":"Blood enters the glomerulus.","quote":"Blood enters the glomerulus","terms":["glomerulus",""]}]}]}</plan>',
    );
    expect(plan.scenes[0].points[0].terms).toEqual(['glomerulus']);
    expect(
      parsePoints(
        '<points>{"3":[{"text":"Blood enters the glomerulus.","quote":"q","terms":[]}],"x":[]}</points>',
      )[3],
    ).toHaveLength(1);
    expect(() => parsePlan('no plan here')).toThrow();
  });

  it('gives a scene more room the more it has to explain', () => {
    expect(sceneBudget(2)).toEqual({ maxWords: 170, maxBeats: 10 });
    expect(sceneBudget(8).maxWords).toBe(250);
    expect(sceneBudget(8).maxBeats).toBe(14);
    expect(sceneBudget(30).maxWords).toBe(280);
  });

  it('checks the checklist against the narration', () => {
    const plan = settlePlan(
      draft([
        scene(
          [3],
          [
            point(
              3,
              'The efferent arteriole is narrower.',
              'The efferent arteriole is narrower, so pressure',
              ['efferent arteriole'],
            ),
          ],
        ),
        scene([5]),
      ]),
      pages,
    );
    const points = scenePoints(plan, 0);
    expect(points[0].id).toBe('s1p1');
    expect(
      missingTerms(points, ['Blood leaves by a narrower vessel.']),
    ).toEqual({ s1p1: ['efferent arteriole'] });
    expect(
      missingTerms(points, ['It leaves through the efferent arterioles.']),
    ).toEqual({});
    expect(parseJudgement('{"covered": {"s1p1": 2}}', points, 4)).toEqual([
      { id: 's1p1', beat: 2 },
    ]);
    expect(parseJudgement('{"covered": {"s1p1": 9}}', points, 4)).toEqual([
      { id: 's1p1', beat: null },
    ]);
    expect(parseJudgement('not json', points, 4)).toEqual([
      { id: 's1p1', beat: null },
    ]);
  });
});

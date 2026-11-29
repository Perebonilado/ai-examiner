import { EXAMPLE_OUTPUT, EXAMPLE_PAGE } from './sceneExample';
import {
  MAX_ZOOM,
  NARRATION_JOINER,
  STAGE_H,
  STAGE_W,
  beatsFromAlignment,
  cameraViewAt,
  dryRun,
  estimateBeats,
  groundParts,
  labelFramingProblems,
  parseSceneOutput,
  staticProblems,
  wordTime,
} from './sceneContract';
import { alignToText } from './narrationVoice';

describe('scene contract', () => {
  const scene = parseSceneOutput(EXAMPLE_OUTPUT);

  it('reads every section of the worked example', () => {
    expect(scene.fit).toBe(true);
    expect(scene.title).toBe('Crossing a synapse');
    expect(scene.beats).toHaveLength(8);
    expect(scene.script).toMatch(/^function scene\(api\)/);
    expect(Object.keys(scene.parts)).toEqual([
      'channel',
      'vesicle',
      'receptor',
      'ending',
      'next',
    ]);
  });

  it('accepts the worked example', () => {
    expect(staticProblems(scene)).toEqual([]);
    const { beats, totalMs } = estimateBeats(scene.beats);
    const result = dryRun(scene.script, beats, totalMs);
    expect(result.problems).toEqual([]);
    expect(result.elements).toBeGreaterThan(40);
  });

  it('reads a page that cannot be drawn', () => {
    const none = parseSceneOutput(
      '<title>Contents</title>\n<fit>no</fit>\n<reason>A list of chapter names.</reason>',
    );
    expect(none.fit).toBe(false);
    expect(none.reason).toBe('A list of chapter names.');
  });

  it('says what is missing', () => {
    expect(() => parseSceneOutput('<title>x</title><fit>yes</fit>')).toThrow(
      /narration/,
    );
  });

  it('refuses scripts that reach outside the drawing', () => {
    const bad = (script: string) =>
      staticProblems({ ...scene, script: `function scene(api){ ${script} }` });
    expect(bad('fetch("/x")').join()).toMatch(/fetch/);
    expect(bad('window.parent.postMessage(1)').join()).toMatch(/page globals/);
    expect(bad('setTimeout(() => 1, 5)').join()).toMatch(/timers/);
    expect(bad('const c = "#ff0000"').join()).toMatch(/hex colour/);
    expect(bad('const r = Math.random()').join()).toMatch(/Math.random/);
  });

  it('catches a script that throws, writes NaN, or never moves', () => {
    const { beats, totalMs } = estimateBeats(scene.beats);
    const run = (body: string) =>
      dryRun(`function scene(api){ ${body} }`, beats, totalMs).problems.join(
        ' ',
      );
    expect(run('return { draw(t) { nothing.here(); } };')).toMatch(/failed/);
    expect(
      run(
        'const c = api.mk("circle", {}); return { draw(t) { c.setAttribute("cx", t / undefined); } };',
      ),
    ).toMatch(/NaN/);
    expect(
      run(
        'for (let i = 0; i < 8; i++) api.mk("circle", { r: 4 }); return { draw(t) {} };',
      ),
    ).toMatch(/barely changes/);
    expect(run('return 5;')).toMatch(/draw/);
  });

  it('keeps a quote only when it is on the page', () => {
    const parts = groundParts(
      {
        a: {
          title: 'A',
          text: 'x',
          quote: 'binds receptors on the postsynaptic membrane',
        },
        b: { title: 'B', text: 'y', quote: 'made up words here' },
      },
      EXAMPLE_PAGE,
    );
    expect(parts.a.quote).toBeDefined();
    expect(parts.b.quote).toBeUndefined();
  });

  it('turns character timings into beats and words', () => {
    const beats = ['Hi there.', 'Calcium rushes in.'];
    const text = beats.join(NARRATION_JOINER);
    const starts = Array.from(text, (_, i) => i * 0.1);
    const ends = starts.map((s) => s + 0.1);
    const timed = beatsFromAlignment(beats, starts, ends);
    expect(timed.beats[0].s).toBe(0);
    expect(timed.beats[1].s).toBe(1100);
    expect(wordTime(timed.beats, 1, 'rushes')).toBe(1900);
    expect(wordTime(timed.beats, 1, 'missing')).toBe(1100);
    expect(timed.totalMs).toBeGreaterThan(timed.beats[1].e);
  });

  it('lines timings up with the text even when the service drops characters', () => {
    const aligned = alignToText('a\n\nb', ['a', 'b'], [0, 1], [0.5, 1.5]);
    expect(aligned.starts).toEqual([0, 0.5, 0.5, 1]);
    expect(aligned.ends).toEqual([0.5, 0.5, 0.5, 1.5]);
  });

  it('holds the camera inside the picture', () => {
    // Asked to slide down and zoom far in, the view still never passes a stage edge.
    const slid = cameraViewAt([{ t: 0, cx: 320, cy: 340, s: 1 }], 5000);
    expect(slid).toEqual({ cx: STAGE_W / 2, cy: STAGE_H / 2, s: 1 });
    const zoomed = cameraViewAt([{ t: 0, cx: 0, cy: 0, s: 3 }], 5000);
    expect(zoomed.s).toBe(MAX_ZOOM);
    expect(zoomed.cx - STAGE_W / (2 * zoomed.s)).toBeCloseTo(0);
    expect(zoomed.cy - STAGE_H / (2 * zoomed.s)).toBeCloseTo(0);
  });

  it('catches a name tag the camera is not showing', () => {
    const camera = [{ t: 0, cx: 90, cy: 110, s: 1.5 }];
    const inView = { text: 'nucleus', x: 100, y: 120, from: 2000, to: 4000 };
    const outOfView = {
      text: 'membrane',
      x: 600,
      y: 250,
      from: 2000,
      to: 4000,
    };
    expect(labelFramingProblems(camera, [inView])).toEqual([]);
    expect(labelFramingProblems(camera, [outOfView])[0]).toContain('membrane');
    expect(labelFramingProblems([], [{ ...inView, x: 900 }])[0]).toContain(
      'off the stage',
    );
    // Once the camera is back to wide, the same tag is fine.
    // A spot the captions would cover is caught too.
    expect(labelFramingProblems([], [{ ...inView, y: 345 }])[0]).toContain(
      'under the captions',
    );
    expect(
      labelFramingProblems(
        [...camera, { t: 1000, cx: STAGE_W / 2, cy: STAGE_H / 2, s: 1 }],
        [outOfView],
      ),
    ).toEqual([]);
  });
});

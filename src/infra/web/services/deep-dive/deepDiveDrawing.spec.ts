import { DrawingSplitter, extractSvg, parseProblems } from './deepDiveDrawing';

const run = (chunks: string[]) => {
  const out: string[] = [];
  const draws: [number, string][] = [];
  const splitter = new DrawingSplitter((t) => out.push(t), (id, d) => draws.push([id, d]));
  chunks.forEach((c) => splitter.push(c));
  splitter.end();
  return { text: out.join(''), pieces: out, draws };
};

describe('Deep Dive drawings', () => {
  it('passes words through as they arrive, mid-line too', () => {
    const { pieces } = run(['Let us ', 'look at ', 'the board.\nNext']);
    expect(pieces).toEqual(['Let us ', 'look at ', 'the board.\n', 'Next']);
  });

  it('takes drawing blocks out, however they are split, and leaves a numbered place for each', () => {
    const { text, draws } = run([
      'Look:\n:', '::dr', 'aw\nA hill with a ruler', ' resting on it.\nLabel the hill.\n:', '::\nSee how it leans.\n',
      ':::draw\nTwo boxes.\n:::\n',
    ]);
    expect(text).toBe('Look:\n:::figure 1\nSee how it leans.\n:::figure 2\n');
    expect(draws).toEqual([[1, 'A hill with a ruler resting on it.\nLabel the hill.'], [2, 'Two boxes.']]);
  });

  it('leaves graphs, number lines and lines starting with a colon alone', () => {
    const { text, draws } = run([':::graph\n{"x": [0, 1]}\n:::\n', ': not a drawing\n']);
    expect(text).toBe(':::graph\n{"x": [0, 1]}\n:::\n: not a drawing\n');
    expect(draws).toEqual([]);
  });

  it('still draws a block the lesson never closed', () => {
    const { text, draws } = run([':::draw\nA cell with a nucleus.']);
    expect(draws).toEqual([[1, 'A cell with a nucleus.']]);
    expect(text).toBe(':::figure 1\n');
  });

  it('reads the SVG and the problems out of a reply', () => {
    expect(extractSvg('Here:\n<svg viewBox="0 0 1 1"><rect/></svg>\nDone')).toBe('<svg viewBox="0 0 1 1"><rect/></svg>');
    expect(extractSvg('no drawing')).toBeNull();
    expect(parseProblems('```json\n{"problems": ["label overlaps", ""]}\n```')).toEqual(['label overlaps']);
    expect(parseProblems('{"problems": []}')).toEqual([]);
    expect(parseProblems('not json')).toEqual([]);
  });
});

describe('Deep Dive drawing queue', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { enqueueDrawing, drawingQueue } = require('./deepDiveDrawing');
  const live = () => new AbortController().signal;
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it('never runs more than a few drawings at once, and runs the rest in order', async () => {
    const started: number[] = [];
    const finish: Array<(v: string) => void> = [];
    const results = Array.from({ length: 7 }, (_, i) =>
      enqueueDrawing(() => {
        started.push(i);
        return new Promise<string>((r) => finish.push(r));
      }, live()),
    );
    await tick();
    expect(started).toEqual([0, 1, 2, 3]);
    expect(drawingQueue()).toMatchObject({ running: 4, waiting: 3 });
    finish[0]('a');
    await tick();
    expect(started).toEqual([0, 1, 2, 3, 4]);
    for (let k = 1; k < 7; k++) {
      await tick();
      finish[k]?.('x');
    }
    await tick();
    finish.forEach((f) => f('x'));
    expect((await Promise.all(results))[0]).toBe('a');
    expect(drawingQueue()).toMatchObject({ running: 0, waiting: 0 });
  });

  it('skips the check when the queue is long', async () => {
    const quickFlags: boolean[] = [];
    const finish: Array<() => void> = [];
    const jobs = Array.from({ length: 14 }, () =>
      enqueueDrawing((quick: boolean) => {
        quickFlags.push(quick);
        return new Promise<string>((r) => finish.push(() => r('svg')));
      }, live()),
    );
    await tick();
    // The first four start at once, while nothing is waiting yet: full drawings with the check.
    expect(quickFlags).toEqual([false, false, false, false]);
    finish.shift()!();
    await tick();
    // The next one starts with nine still waiting behind it: it skips the check.
    expect(quickFlags[4]).toBe(true);
    while (finish.length) {
      finish.shift()!();
      await tick();
    }
    await Promise.all(jobs);
    expect(quickFlags).toHaveLength(14);
    expect(quickFlags[13]).toBe(false); // by the last one the queue had drained
  });

  it('drops a waiting drawing when its lesson is closed', async () => {
    const hold: Array<() => void> = [];
    const blockers = Array.from({ length: 4 }, () => enqueueDrawing(() => new Promise<string>((r) => hold.push(() => r('x'))), live()));
    const closed = new AbortController();
    let ran = false;
    const waitingJob = enqueueDrawing(async () => {
      ran = true;
      return 'never';
    }, closed.signal);
    closed.abort();
    hold.forEach((h) => h());
    await Promise.all(blockers);
    expect(await waitingJob).toBeNull();
    expect(ran).toBe(false);
  });
});

describe('Deep Dive drawing check picture', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { picture } = require('./deepDiveDrawing');
  it('renders an SVG with text to a PNG without a browser, and refuses garbage', () => {
    const png = picture('<svg viewBox="0 0 200 100" xmlns="http://www.w3.org/2000/svg"><rect x="10" y="10" width="80" height="40" fill="#6d28d9"/><text x="100" y="40" font-size="16" font-family="Plus Jakarta Sans, Arial, sans-serif">curve</text></svg>');
    expect(png).not.toBeNull();
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(picture('not an svg')).toBeNull();
  });
});

describe('Deep Dive busy', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { isBusy } = require('./DeepDiveService');
  it('knows a rate limit or overload from any other failure, wrapped or not', () => {
    expect(isBusy({ status: 429 })).toBe(true);
    expect(isBusy({ status: 529 })).toBe(true);
    expect(isBusy({ status: 400, cause: { status: 429 } })).toBe(true);
    expect(isBusy({ message: 'Overloaded' })).toBe(true);
    expect(isBusy({ error: { type: 'overloaded_error' }, message: '' })).toBe(true);
    expect(isBusy({ status: 400, message: 'bad request' })).toBe(false);
    expect(isBusy(undefined)).toBe(false);
  });
});

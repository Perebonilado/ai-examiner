import { estimateBeats, dryRun } from './sceneContract';
import { renderMath, texProblem } from './mathRender';

describe('formulas', () => {
  it('typesets TeX into plain shapes with a size', () => {
    const piece = renderMath(String.raw`m = \frac{f(a+h)-f(a)}{h}`);
    expect(piece.body).toContain('<path');
    expect(piece.body).not.toMatch(/<script|href|<text|foreignObject/i);
    expect(piece.w).toBeGreaterThan(5);
    // A fraction stands taller than a line of text and hangs below the baseline.
    expect(piece.h).toBeGreaterThan(1.5);
    expect(piece.d).toBeGreaterThan(0.3);
    expect(piece.vb.split(' ')).toHaveLength(4);
  });

  it('handles units, chemistry and boxed answers', () => {
    for (const tex of [
      String.raw`F = 9.8\,\text{m/s}^2 \times 2\,\text{kg}`,
      String.raw`\ce{2H2 + O2 -> 2H2O}`,
      String.raw`\boxed{x = 3}`,
      String.raw`\int_0^1 x^2\,dx = \tfrac{1}{3}`,
    ])
      expect(renderMath(tex).w).toBeGreaterThan(1);
  });

  it('refuses TeX that is broken, reaches outside the formula, or is a sentence', () => {
    expect(() => renderMath(String.raw`\frac{1}{`)).toThrow();
    expect(() => renderMath(String.raw`\href{x}{y}`)).toThrow(/not allowed/);
    expect(() => renderMath(String.raw`\color{red}{x}`)).toThrow(/not allowed/);
    expect(
      texProblem(
        String.raw`\text{the slope of the secant line through both points}`,
      ),
    ).toContain('units and short names');
    expect(texProblem('x'.repeat(400))).toContain('characters long');
    expect(texProblem(String.raw`v = 3\,\text{m/s}`)).toBeNull();
  });

  const run = (body: string) => {
    const { beats, totalMs } = estimateBeats([
      'One two three four five six.',
      'Seven eight nine ten eleven.',
      'Twelve thirteen fourteen fifteen.',
      'Sixteen seventeen eighteen nineteen.',
    ]);
    return dryRun(`function scene(api){ ${body} }`, beats, totalMs);
  };
  const filler =
    "const dots = [0,1,2,3,4,5].map((i) => api.mk('circle', { cx: 40 + i * 20, cy: 40, r: 5 })); const draw = (t) => dots.forEach((d, i) => api.set(d, { cy: 40 + 30 * api.seg(t, i * 900, 800) }));";

  it('collects the formulas a script shows, typeset, for the player', () => {
    const result = run(
      `${filler} const g = api.axes({ x: 60, y: 40, w: 260, h: 200, xMax: 4, yMax: 8, xStep: 1, yStep: 2, xLabel: 'x', yLabel: 'y' }); g.plot((x) => x * x / 2); const lines = api.work(380, 60, [String.raw\`m = \\frac{4.5 - 2}{1}\`, String.raw\`\\boxed{m = 2.5}\`], { size: 20 }); api.arrow(g.X(2), g.Y(2), g.X(3), g.Y(4.5)); return { draw, bottom: lines.bottom };`,
    );
    expect(result.problems).toEqual([]);
    expect(Object.keys(result.math).sort()).toEqual(
      [
        String.raw`\boxed{m = 2.5}`,
        String.raw`m = \frac{4.5 - 2}{1}`,
        'x',
        'y',
      ].sort(),
    );
    expect(result.math.x.body).toContain('<path');
  });

  it('judges a formula where it is while it shows, not where it was made', () => {
    // Made at the corner, hidden, then moved into place: fine.
    expect(
      run(
        `${filler} const f = api.math('x^2 + 1', 0, 0, { anchor: 'start' }); api.set(f, { opacity: 0 }); return { draw: (t) => { draw(t); api.set(f, { opacity: api.seg(t, 500, 300), transform: 'translate(300 120)' }); } };`,
      ).problems,
    ).toEqual([]);
    // Parked off the stage but never shown: fine. Shown there: not fine.
    expect(
      run(
        `${filler} const f = api.math('x^2 + 1', 700, 120); api.set(f, { opacity: 0 }); return { draw };`,
      ).problems,
    ).toEqual([]);
    expect(
      run(
        `${filler} const f = api.math('x^2 + 1', 300, 120); return { draw: (t) => { draw(t); api.set(f, { transform: 'translate(400, 0)' }); } };`,
      ).problems.join(' '),
    ).toContain('runs off the stage');
  });

  it('catches a formula that runs off the stage, sits under the captions, or is not valid', () => {
    expect(
      run(
        `${filler} api.math(String.raw\`\\lim_{h \\to 0} \\frac{f(a+h)-f(a)}{h} = f'(a)\`, 600, 120, { size: 26 }); return { draw };`,
      ).problems.join(' '),
    ).toContain('runs off the stage');
    expect(
      run(
        `${filler} api.math('x^2 + 1', 320, 350); return { draw };`,
      ).problems.join(' '),
    ).toContain('under the captions');
    expect(
      run(
        `${filler} api.math(String.raw\`\\frac{1}{\`, 320, 120); return { draw };`,
      ).problems.join(' '),
    ).toContain('cannot be typeset');
    expect(
      run(
        `${filler} api.axes({ x: 500, y: 40, w: 300, h: 200 }); return { draw };`,
      ).problems.join(' '),
    ).toContain('does not fit the stage');
  });
});

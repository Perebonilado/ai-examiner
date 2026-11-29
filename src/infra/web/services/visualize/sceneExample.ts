/**
 * One complete worked example in the format the model must return (see sceneContract.ts). It is
 * shown to the model as a pattern for structure, timing and finish, never as a subject to copy.
 */
export const EXAMPLE_PAGE = `Synaptic transmission. When an action potential reaches the axon terminal, voltage-gated calcium channels open and calcium enters the terminal. The rise in calcium triggers synaptic vesicles to fuse with the presynaptic membrane and release neurotransmitter into the synaptic cleft. The neurotransmitter diffuses across the cleft and binds receptors on the postsynaptic membrane, and the postsynaptic cell responds. The neurotransmitter is then removed by reuptake or broken down by enzymes, ending the signal.`;

export const EXAMPLE_OUTPUT = `<title>Crossing a synapse</title>
<fit>yes</fit>
<narration>
A nerve signal cannot jump straight to the next cell. It has to cross a tiny gap, and it does that in five steps.
First, an electrical signal arrives at the end of the nerve cell.
That opens channels in the membrane, and calcium rushes in.
Calcium is the trigger.
It makes tiny sacs, called vesicles, release a chemical messenger into the gap.
The messenger crosses the gap and binds to receptors on the next cell.
Finally, the messenger is cleared away, so the gap is ready for the next signal.
Arrive, enter, release, bind, clear. That is one signal crossing a synapse.
</narration>
<parts>
{
  "channel": { "title": "Calcium channel", "text": "A gate in the membrane. It opens when the electrical signal arrives and lets calcium in.", "quote": "voltage-gated calcium channels open and calcium enters the terminal" },
  "vesicle": { "title": "Vesicle", "text": "A small sac that stores the chemical messenger until calcium tells it to release.", "quote": "triggers synaptic vesicles to fuse with the presynaptic membrane" },
  "receptor": { "title": "Receptor", "text": "A catcher on the next cell. When the messenger fits into it, the next cell responds.", "quote": "binds receptors on the postsynaptic membrane" },
  "ending": { "title": "Nerve ending", "text": "The end of the nerve cell, where the electrical signal arrives.", "quote": "an action potential reaches the axon terminal" },
  "next": { "title": "The next cell", "text": "The cell receiving the message.", "quote": "the postsynaptic cell responds" }
}
</parts>
<script>
function scene(api) {
  const { B, at, mk, world, clamp, lerp, seg, eOut, eInOut, bump, len, grad } = api;

  // Every cue is a moment in the narration.
  const T = {
    introPulse: 500,
    gap: at(0, 'tiny') - 200,
    arrive: B[1].s,
    open: at(2, 'opens') - 100,
    ca: at(2, 'calcium') - 250,
    trig: B[3].s,
    dock: B[4].s,
    rel: at(4, 'release'),
    cross: B[5].s,
    bind: at(5, 'binds') - 1100,
    resp: at(5, 'binds') + 450,
    clr: at(6, 'cleared') - 300,
    reform: at(6, 'ready') - 200,
  };

  // The recap replays the whole scene quickly, each stage landing on its word.
  const RECAP = [
    [B[7].s - 150, T.arrive - 200], [at(7, 'enter'), T.ca - 100], [at(7, 'release'), T.rel - 150],
    [at(7, 'bind'), T.bind + 300], [at(7, 'clear'), T.clr - 100], [at(7, 'clear') + 1100, B[6].e + 200],
  ];
  const sceneTime = t => {
    if (t < RECAP[0][0]) return t;
    for (let i = 0; i + 1 < RECAP.length; i++) {
      if (t < RECAP[i + 1][0]) return lerp(RECAP[i][1], RECAP[i + 1][1], (t - RECAP[i][0]) / (RECAP[i + 1][0] - RECAP[i][0]));
    }
    return RECAP[RECAP.length - 1][1] + (t - RECAP[RECAP.length - 1][0]);
  };

  // ---- Drawing: the signal travels left to right. A nerve ending, a gap, the next cell. ----
  const A_OUT = 'M-20,158 L160,158 C195,158 195,60 265,55 C330,50 352,90 352,125 L352,235 C352,270 330,310 265,305 C195,300 195,202 160,202 L-20,202 Z';
  const A_SIDES = ['M-20,158 L160,158 C195,158 195,60 265,55 C330,50 352,90 352,125 L352,180', 'M-20,202 L160,202 C195,202 195,300 265,305 C330,310 352,270 352,235 L352,180'];
  const B_OUT = 'M660,40 L435,40 C405,40 392,75 392,115 L392,245 C392,285 405,320 435,320 L660,320 Z';
  const B_SIDES = ['M392,180 L392,115 C392,75 405,40 435,40 L660,40', 'M392,180 L392,245 C392,285 405,320 435,320 L660,320'];
  const MEMBRANE_X = 352, POST_X = 392, GAP_X = 357;
  const bandPair = d => [mk('path', { d, fill: 'none', stroke: 'var(--spark)', 'stroke-width': 18, 'stroke-linecap': 'round', opacity: 0 }), mk('path', { d, fill: 'none', stroke: 'var(--spark)', 'stroke-width': 7, 'stroke-linecap': 'round', opacity: 0 })];

  // Lit from the upper left: each cell is pale where the light falls and fuller in colour away from it.
  mk('path', { d: B_OUT, fill: grad('var(--white)', 'var(--blue-soft)', { radial: true }), stroke: 'var(--blue)', 'stroke-width': 3.5, 'stroke-linejoin': 'round', 'data-part': 'next' });
  const glowB = mk('path', { d: B_OUT, fill: 'var(--blue)', opacity: 0 });
  const waveB = mk('rect', { x: 411, y: 46, width: 8, height: 268, rx: 4, fill: 'var(--spark)', opacity: 0 });
  const bandsB = B_SIDES.map(bandPair);
  const gapHi = mk('rect', { x: 356, y: 104, width: 32, height: 152, rx: 16, fill: 'var(--spark)', opacity: 0 });
  const REC_Y = [129, 163, 197, 231];
  const recs = REC_Y.map(y => {
    const g = mk('g', { transform: 'translate(' + POST_X + ' ' + y + ')', 'data-part': 'receptor' });
    mk('path', { d: 'M-10,-8 C-1,-8 -1,8 -10,8 M-3,0 L5,0', fill: 'none', stroke: 'var(--blue)', 'stroke-width': 4.5, 'stroke-linecap': 'round' }, g);
    return mk('path', { d: 'M-10,-8 C-1,-8 -1,8 -10,8', fill: 'none', stroke: 'var(--green)', 'stroke-width': 4.5, 'stroke-linecap': 'round', opacity: 0 }, g);
  });
  const ripples = [0, 1].map(() => mk('path', { d: 'M0,150 Q11,180 0,210', fill: 'none', stroke: 'var(--spark)', 'stroke-width': 3, 'stroke-linecap': 'round', opacity: 0 }));

  mk('path', { d: A_OUT, fill: grad('var(--white)', 'var(--violet-soft)', { radial: true }), stroke: 'var(--violet)', 'stroke-width': 3.5, 'stroke-linejoin': 'round', 'data-part': 'ending' });
  const glowA = mk('path', { d: A_OUT, fill: 'var(--violet)', opacity: 0 });
  const axonPulse = mk('rect', { x: -60, y: 164, width: 50, height: 32, rx: 16, fill: 'var(--spark)', opacity: 0 });
  const bandsA = A_SIDES.map(bandPair);
  const lenA = len(bandsA[0][0]), lenB = len(bandsB[0][0]);

  // Vesicles: four in reserve, three that dock and release.
  const VR = 15, VC = 2 * Math.PI * VR;
  const RESERVE = [[218, 200], [250, 245], [250, 160], [268, 105]];
  const REST = [[300, 135], [292, 180], [300, 225]];
  const DOCK = [[336.5, 135], [336.5, 180], [336.5, 225]];
  const NT_IN = [[-4, -5], [-5, 5], [2, 0], [5, -6], [5, 6]];
  const VES_FILL = grad('var(--white)', 'var(--violet-soft)', { radial: true });
  const vesicle = withDots => {
    const g = mk('g', { 'data-part': 'vesicle' });
    mk('circle', { r: VR, fill: VES_FILL }, g);
    if (withDots) NT_IN.forEach(p => mk('circle', { cx: p[0], cy: p[1], r: 2.8, fill: 'var(--green)' }, g));
    return { g, ring: mk('circle', { r: VR, fill: 'none', stroke: 'var(--violet-deep)', 'stroke-width': 2.5, 'stroke-linecap': 'round' }, g) };
  };
  const reserve = RESERVE.map(() => vesicle(true));
  const pores = DOCK.map(d => mk('line', { x1: MEMBRANE_X, y1: d[1], x2: MEMBRANE_X, y2: d[1], stroke: 'var(--violet-soft)', 'stroke-width': 6.5, opacity: 0 }));
  const docking = REST.map(() => vesicle(false));

  // Messenger: five dots per releasing vesicle. Four of them find a receptor.
  const BINDERS = { '0-0': 0, '1-1': 1, '1-3': 2, '2-4': 3 };
  const dots = [];
  DOCK.forEach((d, k) => NT_IN.forEach((o, j) => {
    const rec = BINDERS[k + '-' + j];
    dots.push({ k, j, idx: k * 5 + j, ox: o[0], oy: o[1], rec: rec === undefined ? null : rec,
      tx: 361 + [6, 1, 8, 3, 5][j], ty: d[1] + [-30, -13, 3, 17, 31][j] + (k - 1) * 3, drift: [9, 13, 7, 14, 10][j], ph: (k * 5 + j) * 1.7,
      el: mk('circle', { r: 3.4, fill: 'var(--green)' }) });
  }));

  // Calcium channels in the membrane, one above and one below, and the calcium waiting outside.
  const CH = [[299, 57], [299, 303]];
  const chans = CH.map(c => [0, 1].map(() => mk('rect', { y: c[1] - 13, width: 8, height: 26, rx: 4, fill: 'var(--violet-deep)', 'data-part': 'channel' })));
  const CA_OUT = [[268, 20], [282, 36], [297, 16], [310, 38], [324, 22], [336, 40]];
  const CA_IN = [[298, 90], [324, 104], [322, 84], [314, 158], [340, 112], [336, 156]];
  const ions = [];
  [0, 1].forEach(side => {
    const my = y => (side ? 360 - y : y);
    CA_OUT.forEach((p, i) => ions.push({ i, ox: p[0], oy: my(p[1]), cy: CH[side][1], ix: CA_IN[i][0], iy: my(CA_IN[i][1]),
      vx: REST[side ? 2 : 0][0], vy: REST[side ? 2 : 0][1], ph: i * 1.3 + side * 2.2,
      el: mk('circle', { r: 4.2, fill: 'var(--orange)' }) }));
  });

  const band = (pair, total, p, size) => pair.forEach((el, i) => {
    if (p <= 0 || p >= 1) { el.setAttribute('opacity', 0); return; }
    el.setAttribute('stroke-dasharray', size + ' ' + (total + size));
    el.setAttribute('stroke-dashoffset', size - p * (total + size));
    el.setAttribute('opacity', (i ? 1 : 0.38) * Math.min(1, bump(p) * 4));
  });

  function draw(t) {
    const ts = sceneTime(t); // ts drives the story; t (real time) drives idle drift only

    // The signal: once in the introduction (it stops at the gap), once for real.
    const pIntro = seg(ts, T.introPulse, 2100), pMain = seg(ts, T.arrive, 1900), p = pMain > 0 && pMain < 1 ? pMain : pIntro;
    axonPulse.setAttribute('x', lerp(-70, 156, eInOut(clamp(p / 0.34))));
    axonPulse.setAttribute('opacity', p > 0 && p < 0.4 ? 0.75 * bump(p / 0.4) : 0);
    bandsA.forEach(pair => band(pair, lenA, p, 54));
    ripples.forEach((el, i) => {
      const q = seg(ts - (T.introPulse + 2000), i * 380, 900);
      el.setAttribute('transform', 'translate(' + (GAP_X + 13 * eOut(q)) + ' 0)');
      el.setAttribute('opacity', q > 0 && q < 1 ? 0.9 * (1 - q) : 0);
    });
    const charge = seg(ts, T.arrive + 1300, 600) * (1 - seg(ts, T.rel + 1500, 900));
    glowA.setAttribute('opacity', 0.2 * Math.max(charge, 0.7 * bump(seg(ts, T.introPulse + 1500, 1100))));
    gapHi.setAttribute('opacity', seg(ts, T.gap, 500) * (1 - seg(ts, B[0].e - 300, 600)) * (0.22 + 0.1 * Math.sin(t / 260)));

    // Channels open for calcium, then shut.
    const open = eOut(seg(ts, T.open, 350)) * (1 - eInOut(seg(ts, T.dock, 450)));
    chans.forEach((pair, c) => {
      const half = 0.5 + 6.5 * open;
      pair[0].setAttribute('x', CH[c][0] - half - 8);
      pair[1].setAttribute('x', CH[c][0] + half);
    });

    // Calcium: waits outside, streams through the channel, triggers, then fades.
    ions.forEach(n => {
      const wx = 1.8 * Math.sin(t / 500 + n.ph), wy = 1.8 * Math.cos(t / 610 + n.ph * 1.7);
      let x = n.ox + wx, y = n.oy + wy, o = 1, s = 1;
      if (ts >= T.reform) o = seg(ts, T.reform, 800);
      else {
        const q = seg(ts, T.ca + n.i * 150, 950);
        if (q >= 1) { x = n.ix + wx * 0.6; y = n.iy + wy * 0.6; s = 1 + 0.6 * (bump(seg(ts, T.trig, 520)) + bump(seg(ts, T.trig + 560, 520))); }
        else if (q > 0.45) { const r = eOut((q - 0.45) / 0.55); x = lerp(299, n.ix, r); y = lerp(n.cy, n.iy, r); }
        else if (q > 0) { const r = eInOut(q / 0.45); x = lerp(x, 299, r); y = lerp(y, n.cy, r); }
        const fade = seg(ts, T.dock + 500 + n.i * 90, 800);
        if (fade > 0) { const r = eInOut(fade) * 0.6; x = lerp(x, n.vx, r); y = lerp(y, n.vy, r); o = 1 - fade; }
      }
      n.el.setAttribute('cx', x); n.el.setAttribute('cy', y); n.el.setAttribute('opacity', o); n.el.setAttribute('r', 4.2 * s);
    });

    // Vesicles: drift, shiver at the trigger, dock, open, flatten into the membrane, then re-form.
    const shiver = (bump(seg(ts, T.trig, 520)) + bump(seg(ts, T.trig + 560, 520))) * 1.6;
    reserve.forEach((v, i) => v.g.setAttribute('transform', 'translate(' + (RESERVE[i][0] + 1.2 * Math.cos(t / 950 + i * 1.3)) + ' ' + (RESERVE[i][1] + 1.4 * Math.sin(t / 800 + i * 2.1) + shiver * Math.sin(t / 38 + i)) + ')'));
    const ves = docking.map((v, k) => {
      const ix = 1.2 * Math.cos(t / 900 + k * 1.1), iy = 1.4 * Math.sin(t / 820 + k * 2.3) + shiver * Math.sin(t / 36 + k * 2);
      let x, y, o, gap = 0, squash = 1, pore = 0;
      if (ts >= T.reform) { x = REST[k][0] + ix; y = REST[k][1] + iy; o = seg(ts, T.reform, 900); }
      else {
        const pd = eInOut(seg(ts, T.dock + k * 140, 1150));
        x = lerp(REST[k][0] + ix, DOCK[k][0], pd); y = lerp(REST[k][1] + iy, DOCK[k][1], pd);
        const gone = seg(ts, T.rel + 1000 + k * 60, 550);
        gap = 22 * eOut(seg(ts, T.rel - 60 + k * 60, 350)); o = 1 - gone; squash = 1 - 0.72 * eInOut(gone); pore = gap * (1 - gone);
      }
      pores[k].setAttribute('y1', DOCK[k][1] - pore / 2); pores[k].setAttribute('y2', DOCK[k][1] + pore / 2); pores[k].setAttribute('opacity', pore > 1 ? 1 : 0);
      v.g.setAttribute('transform', 'translate(' + MEMBRANE_X + ' ' + y + ') scale(' + squash + ' 1) translate(' + (x - MEMBRANE_X) + ' 0)');
      v.g.setAttribute('opacity', o);
      // The ring opens on the side that faces the membrane.
      v.ring.setAttribute('stroke-dasharray', (VC - gap) + ' ' + gap);
      v.ring.setAttribute('stroke-dashoffset', -(gap / 2));
      return [x, y];
    });

    // Messenger: inside the vesicle, out through the pore, across the gap, onto a receptor, cleared.
    dots.forEach(d => {
      const home = DOCK[d.k];
      let x = ves[d.k][0] + d.ox, y = ves[d.k][1] + d.oy, o = 1;
      if (ts >= T.reform) o = seg(ts, T.reform, 900);
      else {
        const pe = seg(ts, T.rel + 120 + d.j * 110 + d.k * 60, 800);
        if (pe >= 1) { x = d.tx + eInOut(seg(ts, T.cross, 1500)) * d.drift + 1.3 * Math.sin(t / 380 + d.ph * 2); y = d.ty + 1.6 * Math.sin(t / 420 + d.ph); }
        else if (pe > 0.35) { const q = eOut((pe - 0.35) / 0.65); x = lerp(GAP_X, d.tx, q); y = lerp(home[1], d.ty, q); }
        else if (pe > 0) { const q = eInOut(pe / 0.35); x = lerp(home[0] + d.ox, GAP_X, q); y = lerp(home[1] + d.oy, home[1], q); }
        if (d.rec !== null) { const pb = eInOut(seg(ts, T.bind + d.rec * 90, 1000)); x = lerp(x, 384.5, pb); y = lerp(y, REC_Y[d.rec], pb); }
        const pc = seg(ts, T.clr + d.idx * 45, 1300);
        if (pc > 0) { const q = eInOut(pc); y = lerp(y, y < 180 ? 112 : 248, q); x = lerp(x, 345, q); o = 1 - seg(pc, 0.68, 0.32); }
      }
      d.el.setAttribute('cx', x); d.el.setAttribute('cy', y); d.el.setAttribute('opacity', o);
    });

    // Receptors catch the messenger and the next cell fires.
    recs.forEach((el, i) => el.setAttribute('opacity', seg(ts, T.bind + 1000 + i * 90, 250) * (1 - seg(ts, T.clr + i * 40, 300))));
    glowB.setAttribute('opacity', 0.24 * seg(ts, T.resp, 500) * (1 - seg(ts, T.clr - 200, 900)));
    bandsB.forEach(pair => band(pair, lenB, seg(ts, T.resp, 1100), 54));
    const pw = seg(ts, T.resp + 250, 1200);
    waveB.setAttribute('x', lerp(411, 640, eInOut(pw)));
    waveB.setAttribute('opacity', pw > 0 && pw < 1 ? 0.9 * bump(pw) : 0);
  }

  return {
    draw,
    // Where to look and how close: the world point at the centre of the view, and the zoom.
    // Wide for the whole story, a gentle move in for each step, wide again to finish.
    camera: [
      { t: 0, cx: 320, cy: 180, s: 1 },
      { t: T.gap - 500, cx: 358, cy: 180, s: 1.25 },
      { t: T.arrive - 350, cx: 250, cy: 180, s: 1.12 },
      { t: B[2].s, cx: 300, cy: 150, s: 1.25 },
      { t: T.trig - 100, cx: 308, cy: 172, s: 1.3 },
      { t: T.dock + 200, cx: 336, cy: 180, s: 1.3 },
      { t: T.cross, cx: 372, cy: 180, s: 1.3 },
      { t: T.resp + 450, cx: 405, cy: 180, s: 1.3 },
      { t: B[6].s, cx: 358, cy: 180, s: 1.25 },
      { t: T.reform, cx: 320, cy: 180, s: 1 },
    ],
    // The only words on screen: each names one thing, only while it is being said.
    labels: [
      { text: 'the gap', x: 372, y: 120, dx: 0, dy: -84, from: T.gap + 300, to: B[0].e - 100 },
      { text: 'calcium', x: 290, y: 30, dx: -110, dy: 6, from: T.ca, to: B[2].e - 150 },
      { text: 'vesicles', x: 218, y: 200, dx: -96, dy: 62, from: at(4, 'vesicles') - 200, to: T.rel + 250 },
      { text: 'receptors', x: 388, y: 231, dx: 96, dy: 22, from: at(5, 'receptors') - 150, to: at(5, 'receptors') + 1750 },
    ],
    stages: [T.arrive, T.ca + 300, T.rel, at(5, 'binds'), T.clr + 300],
  };
}
</script>`;

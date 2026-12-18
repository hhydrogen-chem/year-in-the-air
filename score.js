// Original soundtrack, synthesized with Web Audio. No samples, nothing to license.
// renderScore(plan) -> Promise<AudioBuffer>
// plan: {dur, intro, leg, beat, nLegs, tFin, homeLegs:[i...], chimeAt (seconds into a leg)}
window.renderScore = async function renderScore(plan) {
  const SR = 44100;
  const ctx = new OfflineAudioContext(2, Math.ceil(plan.dur * SR), SR);
  const B = plan.beat, BAR = plan.leg;
  const mtof = m => 440 * Math.pow(2, (m - 69) / 12);
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  // buses
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14; comp.ratio.value = 3; comp.attack.value = 0.005; comp.release.value = 0.2;
  const master = ctx.createGain(); master.gain.value = 0.85;
  master.connect(comp); comp.connect(ctx.destination);
  // fade out
  master.gain.setValueAtTime(0.85, plan.dur - 1.7);
  master.gain.linearRampToValueAtTime(0.0001, plan.dur - 0.05);

  const irLen = Math.floor(2.4 * SR), ir = ctx.createBuffer(2, irLen, SR);
  for (let c = 0; c < 2; c++) {
    const d = ir.getChannelData(c);
    for (let i = 0; i < irLen; i++) d[i] = (rnd() * 2 - 1) * Math.exp(-i / SR / 0.55) * Math.min(1, i / (0.02 * SR));
  }
  const verb = ctx.createConvolver(); verb.buffer = ir;
  const verbOut = ctx.createGain(); verbOut.gain.value = 0.22;
  const verbLp = ctx.createBiquadFilter(); verbLp.type = 'lowpass'; verbLp.frequency.value = 6000;
  verb.connect(verbLp); verbLp.connect(verbOut); verbOut.connect(master);

  const dly = ctx.createDelay(2); dly.delayTime.value = 0.75 * B;
  const fb = ctx.createGain(); fb.gain.value = 0.33;
  const dlyLp = ctx.createBiquadFilter(); dlyLp.type = 'lowpass'; dlyLp.frequency.value = 3200;
  const dlyOut = ctx.createGain(); dlyOut.gain.value = 0.5;
  dly.connect(dlyLp); dlyLp.connect(fb); fb.connect(dly); dlyLp.connect(dlyOut); dlyOut.connect(master); dlyOut.connect(verb);

  const padBus = ctx.createGain(); padBus.gain.value = 1; padBus.connect(master);
  const padSend = ctx.createGain(); padSend.gain.value = 0.5; padBus.connect(padSend); padSend.connect(verb);

  const nb = ctx.createBuffer(1, 2 * SR, SR); { const d = nb.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = rnd() * 2 - 1; }
  const noise = (t, dur) => { const s = ctx.createBufferSource(); s.buffer = nb; s.loop = true; s.start(t, rnd() * 1.5); s.stop(t + dur + 0.05); return s; };
  const out = (node, pan = 0, send = 0) => {
    const p = ctx.createStereoPanner(); p.pan.value = pan; node.connect(p); p.connect(master);
    if (send) { const g = ctx.createGain(); g.gain.value = send; p.connect(g); g.connect(verb); }
    return p;
  };
  const kicks = [];

  function pad(t, dur, chord, gain = 0.1, cutoff = 1500) {
    const end = t + dur + 1.2;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = cutoff; f.Q.value = 0.6;
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(gain, t + 0.35);
    g.gain.setTargetAtTime(gain * 0.85, t + 0.35, 1.0); g.gain.setTargetAtTime(0, t + dur, 0.4);
    f.connect(g); g.connect(padBus);
    for (const m of chord) for (const det of [-8, 0, 8]) {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = mtof(m); o.detune.value = det;
      const og = ctx.createGain(); og.gain.value = 1 / (chord.length * 3); o.connect(og); og.connect(f);
      o.start(t); o.stop(end);
    }
  }
  function bass(t, root, gain = 0.22) {
    for (let k = 0; k < 4; k++) {
      const s = t + k * B, g = gain * (k % 2 ? 1 : 0.6);
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = mtof(root + 12);
      const o2 = ctx.createOscillator(); o2.type = 'sine'; o2.frequency.value = mtof(root + 24);
      const e = ctx.createGain(); e.gain.setValueAtTime(0, s); e.gain.linearRampToValueAtTime(g, s + 0.006);
      e.gain.setTargetAtTime(g * 0.5, s + 0.006, 0.12); e.gain.setTargetAtTime(0, s + B * 0.9, 0.02);
      const e2 = ctx.createGain(); e2.gain.value = 0.35;
      o.connect(e); o2.connect(e2); e2.connect(e); out(e);
      o.start(s); o2.start(s); o.stop(s + B + 0.1); o2.stop(s + B + 0.1);
    }
  }
  function pluck(t, m, gain = 0.06, pan = 0, bright = 4000) {
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 2;
    f.frequency.setValueAtTime(300 + bright, t); f.frequency.setTargetAtTime(300, t, 0.08);
    const e = ctx.createGain(); e.gain.setValueAtTime(gain, t); e.gain.setTargetAtTime(0, t, 0.16);
    const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = mtof(m);
    const q = ctx.createOscillator(); q.type = 'square'; q.frequency.value = mtof(m);
    const qg = ctx.createGain(); qg.gain.value = 0.25;
    o.connect(f); q.connect(qg); qg.connect(f); f.connect(e);
    const p = out(e, pan, 0.3);
    const ds = ctx.createGain(); ds.gain.value = 0.45; p.connect(ds); ds.connect(dly);
    o.start(t); q.start(t); o.stop(t + 0.9); q.stop(t + 0.9);
  }
  function kick(t, gain = 0.9) {
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(141, t); o.frequency.setTargetAtTime(46, t, 0.035);
    const e = ctx.createGain(); e.gain.setValueAtTime(gain, t); e.gain.setTargetAtTime(0, t + 0.02, 0.2);
    o.connect(e); out(e); o.start(t); o.stop(t + 0.6);
    kicks.push(t);
  }
  function clap(t, gain = 0.3) {
    const s = noise(t, 0.4);
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 2100; f.Q.value = 0.7;
    const e = ctx.createGain();
    for (const off of [0, 0.011, 0.022]) { e.gain.setValueAtTime(gain, t + off); e.gain.setTargetAtTime(gain * 0.25, t + off, 0.004); }
    e.gain.setTargetAtTime(0, t + 0.026, 0.1);
    s.connect(f); f.connect(e); out(e, 0, 0.3);
  }
  function hat(t, gain = 0.07, open = false) {
    const s = noise(t, open ? 0.3 : 0.08);
    const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 7000;
    const e = ctx.createGain(); e.gain.setValueAtTime(gain, t); e.gain.setTargetAtTime(0, t, open ? 0.07 : 0.015);
    s.connect(f); f.connect(e); out(e, 0.25, 0.05);
  }
  function whoosh(t, dur = 0.45, gain = 0.06) {
    const s = noise(t, dur);
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 0.8;
    f.frequency.setValueAtTime(500, t); f.frequency.exponentialRampToValueAtTime(3000, t + dur);
    const e = ctx.createGain(); e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(gain, t + dur * 0.5); e.gain.linearRampToValueAtTime(0, t + dur);
    const p = ctx.createStereoPanner(); p.pan.setValueAtTime(-0.6, t); p.pan.linearRampToValueAtTime(0.6, t + dur);
    s.connect(f); f.connect(e); e.connect(p); p.connect(master);
  }
  function chime(t, gain = 0.15) {
    [[81, 1], [88, 0.6], [93, 0.4]].forEach(([m, g], i) => {
      const f0 = mtof(m), s = t + i * 0.012;
      [[1, 0.9], [2.76, 0.3], [5.4, 0.12]].forEach(([r, d]) => {
        const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f0 * r;
        const e = ctx.createGain(); const a = gain * g * (r === 1 ? 1 : r < 3 ? 0.4 : 0.2);
        e.gain.setValueAtTime(a, s); e.gain.setTargetAtTime(0, s, d);
        o.connect(e); out(e, 0.15, 0.6); o.start(s); o.stop(s + d * 6);
      });
    });
  }
  function riser(t, dur, gain = 0.1) {
    const s = noise(t, dur);
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1.2;
    f.frequency.setValueAtTime(300, t); f.frequency.exponentialRampToValueAtTime(7500, t + dur);
    const e = ctx.createGain(); e.gain.setValueAtTime(0.0001, t); e.gain.exponentialRampToValueAtTime(gain, t + dur);
    s.connect(f); f.connect(e); out(e, 0, 0.5);
    const o = ctx.createOscillator(); o.frequency.setValueAtTime(220, t); o.frequency.exponentialRampToValueAtTime(880, t + dur);
    const og = ctx.createGain(); og.gain.setValueAtTime(0.0001, t); og.gain.exponentialRampToValueAtTime(gain * 0.25, t + dur);
    o.connect(og); out(og, 0, 0.5); o.start(t); o.stop(t + dur + 0.02);
    e.gain.setValueAtTime(0, t + dur + 0.01); og.gain.setValueAtTime(0, t + dur + 0.01);
  }
  function impact(t, gain = 0.85) {
    const o = ctx.createOscillator(); o.frequency.setValueAtTime(98, t); o.frequency.setTargetAtTime(38, t, 0.08);
    const e = ctx.createGain(); e.gain.setValueAtTime(gain, t); e.gain.setTargetAtTime(0, t, 0.9);
    o.connect(e); out(e, 0, 0.4); o.start(t); o.stop(t + 4);
    const s = noise(t, 3.5); const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 3000;
    const ce = ctx.createGain(); ce.gain.setValueAtTime(0.16, t); ce.gain.setTargetAtTime(0, t, 1.1);
    s.connect(f); f.connect(ce); out(ce, 0, 0.5);
  }

  // A minor: i - VI - III - VII
  const CH = [[57, 60, 64, 69], [53, 57, 60, 65], [55, 60, 64, 67], [55, 59, 62, 67]];
  const RT = [33, 29, 36, 31];
  const ARP = [0, 1, 2, 3, 2, 1, 2, 3];
  const tones = ch => ch.slice(1).concat([ch[1] + 12]);

  // hook: hit on the first frame
  impact(0, 0.75); kick(0, 1);
  pad(0, plan.intro, CH[0], 0.11, 1400);
  const ib = Math.round(plan.intro / B);
  for (let k = 0; k < 8 && (k / 2 + ib / 2) * B < plan.intro; k++)
    pluck(ib / 2 * B + k * B / 2, [69, 72, 76, 81][k % 4], 0.05, 0.3 * (k % 2 ? -1 : 1), 3000);
  riser(Math.max(0.4, plan.intro - 4 * B), Math.min(4 * B, plan.intro - 0.4), 0.09);
  for (let k = 0; k < 8; k++) clap(plan.intro - 2 * B + k * B / 4, 0.05 + 0.14 * k / 8);

  const n = plan.nLegs;
  const brk = n >= 10 ? [Math.floor(n * 0.55), Math.floor(n * 0.55) + 1] : [];
  for (let b = 0; b < n; b++) {
    const t0 = plan.intro + b * BAR, ch = CH[b % 4], root = RT[b % 4], br = brk.includes(b);
    if (!br) { kick(t0); kick(t0 + 1.5 * B, 0.7); kick(t0 + 2.5 * B, 0.8); clap(t0 + 2 * B, 0.32); bass(t0, root); }
    else kick(t0, 0.6);
    whoosh(t0 - 0.1, 0.4);
    pad(t0, BAR, ch, 0.1, br ? 900 : 1700 + 40 * Math.min(b, 25));
    if (b >= 1 && !br) {
      for (let k = 0; k < 8; k++) hat(t0 + k * B / 2, k % 2 ? 0.06 : 0.035);
      if (b >= 6) hat(t0 + 3.5 * B, 0.06, true);
    }
    const tn = tones(ch);
    for (let k = 0; k < 8; k++) {
      if (br && k % 2) continue;
      pluck(t0 + k * B / 2, tn[ARP[k]] + (b >= 14 && k === 7 ? 12 : 0), b < 4 ? 0.055 : 0.065, 0.35 * Math.sin(k * 0.8), 2500 + 100 * Math.min(b, 25));
    }
    if (plan.homeLegs.includes(b)) chime(t0 + plan.chimeAt);
  }
  riser(plan.tFin - 2 * BAR, 2 * BAR, 0.11);
  for (let k = 0; k < 8; k++) clap(plan.tFin - BAR + k * B / 2, 0.08 + 0.18 * k / 8);

  impact(plan.tFin); kick(plan.tFin, 1);
  const fins = [0, 1, 2, 3, 0];
  for (let j = 0; j < fins.length; j++) {
    const t0 = plan.tFin + j * BAR; if (t0 > plan.dur) break;
    const ci = fins[j], last = j === fins.length - 1;
    pad(t0, BAR * (last ? 1.6 : 1), CH[ci], 0.13, 2200 - 250 * j);
    bass(t0, RT[ci], j < 2 ? 0.12 : 0.06);
    if (j < 3) { kick(t0, 0.6 - 0.12 * j); kick(t0 + 2.5 * B, 0.45 - 0.1 * j); }
    const tn = tones(CH[ci]);
    for (let k = 0; k < 8; k += j < 3 ? 1 : 2) pluck(t0 + k * B / 2, tn[ARP[k]] + 12, 0.045, 0.4 * Math.sin(k), 3000);
  }
  chime(plan.tFin + 2 * BAR, 0.12);

  // sidechain the pads to the kicks
  kicks.sort((a, b) => a - b);
  for (const t of kicks) { padBus.gain.setValueAtTime(0.35, t); padBus.gain.setTargetAtTime(1, t + 0.01, 0.09); }

  return ctx.startRendering();
};

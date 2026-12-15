// The cue track: who talks when in the scene, drawn as a strip of lanes (one per character)
// under the video, plus simple voice detection used to show takes and score your timing.

export const BUCKET = 0.05; // seconds per voice-level step
const PALETTE = ['#4DA3FF', '#3DD6A3', '#B47CFF', '#FF7AC6', '#FF9F43', '#7BE0F0', '#C6F04D', '#E8DCCB', '#FF5A4E', '#FFC63B'];
const GOLD = '#ffc43d';

/** Sort, join pieces closer than `gap` seconds, drop slivers shorter than `minLen`. */
export function mergeSegs(segs, gap = 0.35, minLen = 0.15) {
  const sorted = segs.filter(([a, b]) => b > a).map(([a, b]) => [a, b]).sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const seg of sorted) {
    const last = out[out.length - 1];
    if (last && seg[0] <= last[1] + gap) last[1] = Math.max(last[1], seg[1]);
    else out.push(seg);
  }
  return out.filter(([a, b]) => b - a >= minLen);
}

/**
 * Where someone is talking in a recording. Returns per-step loudness (0..1, for drawing)
 * and talking segments in seconds from the start of the recording.
 */
export function voiceActivity(samples, rate) {
  const n = Math.max(1, Math.round(rate * BUCKET));
  const count = Math.max(1, Math.ceil(samples.length / n));
  const rms = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const from = i * n;
    const to = Math.min(samples.length, from + n);
    let sum = 0;
    for (let j = from; j < to; j++) sum += samples[j] * samples[j];
    rms[i] = Math.sqrt(sum / Math.max(1, to - from));
  }
  const sorted = Float32Array.from(rms).sort();
  const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] || 0;
  const top = pct(0.97);
  const levels = new Float32Array(count);
  const peak = Math.max(pct(0.995), 1e-4);
  for (let i = 0; i < count; i++) levels[i] = Math.min(1, rms[i] / peak);
  if (top < 0.01) return { levels, segs: [] }; // basically silent
  const noise = pct(0.1);
  const thr = Math.min(Math.max(noise * 3, top * 0.08, 0.004), top * 0.35);
  const raw = [];
  let start = -1;
  for (let i = 0; i <= count; i++) {
    const on = i < count && rms[i] > thr;
    if (on && start < 0) start = i;
    if (!on && start >= 0) {
      raw.push([start * BUCKET, i * BUCKET]);
      start = -1;
    }
  }
  return { levels, segs: mergeSegs(raw, 0.3, 0.12) };
}

/** How much of a line (in seconds, with some slack either side) has someone talking. 0..1 */
export function coverage(line, voiceSegs, slack = 0.35) {
  const a = line[0] - slack;
  const b = line[1] + slack;
  let got = 0;
  for (const [s, e] of voiceSegs) got += Math.max(0, Math.min(b, e) - Math.max(a, s));
  return Math.min(1, got / Math.max(0.25, (line[1] - line[0]) * 0.8));
}

/** Score your take against your character's marked lines. */
export function scoreTake(myLines, voiceSegsAbs) {
  if (!myLines.length) return null;
  const per = myLines.map((l) => coverage(l, voiceSegsAbs));
  const hit = per.filter((c) => c >= 0.3).length;
  const missed = myLines.map((l, i) => ({ s: l[0], e: l[1], i })).filter((_, i) => per[i] < 0.3);
  return { hit, total: myLines.length, missed, per };
}

/** What's coming up for you at time t: 'now' (talk!) or 'soon' (in seconds). */
export function nextCue(t, segs) {
  for (const [a, b] of segs) {
    if (t < a) return { state: 'soon', in: a - t, seg: [a, b] };
    if (t <= b) return { state: 'now', left: b - t, seg: [a, b] };
  }
  return null;
}

export const CHUNK_S = 5;

/**
 * Your parts for line-by-line recording: your marked lines, or (if none) the scene in
 * ~5 s chunks. Each part keeps a slightly padded range a..b of the recording, never
 * past halfway to the next or previous part.
 */
export function splitParts(lines, clip) {
  const len = clip.end - clip.start;
  let auto = false;
  let parts = lines.map(([s, e]) => ({ s: Math.max(clip.start, s), e: Math.min(clip.end, e) })).filter((p) => p.e - p.s > 0.05);
  if (!parts.length) {
    auto = true;
    const n = Math.max(1, Math.round(len / CHUNK_S));
    parts = Array.from({ length: n }, (_, k) => ({ s: clip.start + (len * k) / n, e: clip.start + (len * (k + 1)) / n }));
  }
  parts = parts.map((p, i) => {
    const prev = parts[i - 1];
    const next = parts[i + 1];
    const a = Math.max(clip.start, auto ? p.s : p.s - 0.3, prev ? (prev.e + p.s) / 2 : -Infinity);
    const b = Math.min(clip.end, auto ? p.e : p.e + 0.4, next ? (p.e + next.s) / 2 : Infinity);
    return { ...p, a, b };
  });
  return { parts, auto };
}

export const laneColor = (i) => PALETTE[i % PALETTE.length];

/** A character's colour: the colour of the player voicing them, or a fixed one if nobody is. */
export const charColor = (players, c, i) => players.find((p) => p.id === c.playerIds[0])?.color || laneColor(i);

function rr(g, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

/**
 * Draw the strip.
 * o.clip {start,end}; o.t current video time or null; o.mode 'scroll' (follows the playhead) or 'whole';
 * o.lanes [{name, color, mine, segs:[[s,e]], soft:[[s,e]]}]; o.voice {levels, start} or null;
 * o.sel {s,e} or null; o.missed [[s,e]] of your lines to outline in red; o.voiceColor.
 * Names sit in a column on the left so they never cover the timeline.
 * Returns the visible time window (and where the timeline starts) so taps can be turned back into times.
 */
export function drawStrip(cv, o) {
  const W = Math.round(cv.clientWidth);
  if (!W) return null;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const lanes = o.lanes;
  const laneH = lanes.length > 5 ? 15 : lanes.length > 3 ? 18 : 22;
  const gap = 4;
  const voiceH = o.voice ? 28 : 0;
  const H = 6 + lanes.length * (laneH + gap) + (voiceH ? voiceH + gap : 0) + 2;
  if (cv.width !== W * dpr || cv.height !== H * dpr) {
    cv.width = W * dpr;
    cv.height = H * dpr;
    cv.style.height = `${H}px`;
  }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);

  const scroll = o.mode === 'scroll' && o.t != null;
  const v0 = scroll ? o.t - 2 : o.clip.start;
  const v1 = scroll ? o.t + 6 : o.clip.end;
  const G = Math.round(Math.min(84, W * 0.26)); // name column
  const TW = W - G;
  const x = (t) => G + ((t - v0) / (v1 - v0)) * TW;

  g.save();
  g.beginPath();
  g.rect(G, 0, TW, H);
  g.clip();
  // outside the scene
  g.fillStyle = 'rgba(0,0,0,.35)';
  if (x(o.clip.start) > G) g.fillRect(G, 0, x(o.clip.start) - G, H);
  if (x(o.clip.end) < W) g.fillRect(x(o.clip.end), 0, W - x(o.clip.end), H);

  let y = 6;
  const missed = o.missed || [];
  for (const ln of lanes) {
    g.fillStyle = ln.mine ? 'rgba(255,196,61,.12)' : 'rgba(255,255,255,.05)';
    rr(g, G, y, TW, laneH, 6);
    g.fill();
    const col = ln.mine ? GOLD : ln.color;
    for (const [a, b] of ln.soft || []) {
      if (b < v0 || a > v1) continue;
      g.fillStyle = col;
      g.globalAlpha = 0.32;
      rr(g, x(a), y + 3, Math.max(3, x(b) - x(a)), laneH - 6, 4);
      g.fill();
      g.globalAlpha = 1;
    }
    for (const [a, b] of ln.segs) {
      if (b < v0 || a > v1) continue;
      g.fillStyle = col;
      rr(g, x(a), y + 1, Math.max(4, x(b) - x(a)), laneH - 2, 5);
      g.fill();
      if (ln.mine && missed.some(([ms, me]) => ms < b && me > a)) {
        g.strokeStyle = '#ff4b3e';
        g.lineWidth = 2;
        g.stroke();
      }
    }
    y += laneH + gap;
  }

  if (o.voice) {
    g.fillStyle = 'rgba(255,255,255,.05)';
    rr(g, G, y, TW, voiceH, 6);
    g.fill();
    const { levels, start } = o.voice;
    const mid = y + voiceH / 2;
    g.fillStyle = o.voiceColor || '#fff7ea';
    const i0 = Math.max(0, Math.floor((v0 - start) / BUCKET));
    const i1 = Math.min(levels.length, Math.ceil((v1 - start) / BUCKET));
    const bw = Math.max(1, (BUCKET / (v1 - v0)) * TW - 0.6);
    for (let i = i0; i < i1; i++) {
      const lv = levels[i];
      if (!lv) continue;
      const h = Math.max(1.5, lv * (voiceH - 6));
      g.fillRect(x(start + i * BUCKET), mid - h / 2, bw, h);
    }
    y += voiceH + gap;
  }

  if (o.sel) {
    g.fillStyle = 'rgba(255,196,61,.22)';
    g.fillRect(x(o.sel.s), 0, Math.max(3, x(o.sel.e) - x(o.sel.s)), H);
    g.strokeStyle = GOLD;
    g.lineWidth = 2;
    g.strokeRect(x(o.sel.s) + 1, 1, Math.max(3, x(o.sel.e) - x(o.sel.s)) - 2, H - 2);
  }

  if (o.t != null && o.t >= v0 && o.t <= v1) {
    g.fillStyle = '#fff';
    g.fillRect(x(o.t) - 1, 0, 2, H);
  }
  g.restore();

  // names, in the column on the left
  const small = lanes.length > 5;
  g.textBaseline = 'middle';
  y = 6;
  const labels = [...lanes.map((ln) => ({ text: ln.name, you: ln.mine, color: ln.mine ? GOLD : ln.color })), ...(o.voice ? [{ text: o.voiceLabel || 'Your voice', color: o.voiceColor || '#fff7ea' }] : [])];
  labels.forEach((lb, i) => {
    const h = i < lanes.length ? laneH : voiceH;
    g.fillStyle = lb.color;
    g.fillRect(0, y + 2, 3, h - 4);
    g.save();
    g.beginPath();
    g.rect(0, y, G - 4, h);
    g.clip();
    g.fillStyle = lb.you ? GOLD : '#fff7ea';
    if (lb.you && h >= 18 && !small) {
      g.font = '700 11px Outfit, system-ui, sans-serif';
      g.fillText(lb.text, 7, y + h / 2 - 5);
      g.font = '600 9px Outfit, system-ui, sans-serif';
      g.fillText('YOU', 7, y + h / 2 + 6);
    } else {
      g.font = `700 ${small ? 10 : 11}px Outfit, system-ui, sans-serif`;
      g.fillText(lb.you ? `${lb.text} (you)` : lb.text, 7, y + h / 2 + 0.5);
    }
    g.restore();
    y += h + gap;
  });
  return { v0, v1, x0: G, W };
}

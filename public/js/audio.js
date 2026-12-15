// Playback side of audio: one shared AudioContext, a cache of decoded takes,
// and SyncedMix, which plays a set of takes locked to the video on the stage.

let ctx = null;
let master = null;

export function audioCtx() {
  if (!ctx) {
    const C = window.AudioContext || window.webkitAudioContext;
    ctx = new C({ latencyHint: 'interactive' });
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 10;
    comp.ratio.value = 3.5;
    comp.attack.value = 0.004;
    comp.release.value = 0.2;
    master = ctx.createGain();
    master.gain.value = 1;
    master.connect(comp);
    comp.connect(ctx.destination);
  }
  return ctx;
}

/** iOS: 'playback' ignores the silent switch; 'play-and-record' is needed while the mic is on. */
export function setAudioSession(type) {
  try {
    if (navigator.audioSession) navigator.audioSession.type = type;
  } catch {}
}

/** Call from inside a tap/click handler. */
export function unlockAudio() {
  const c = audioCtx();
  setAudioSession('playback');
  if (c.state !== 'running') c.resume().catch(() => {});
  try {
    const b = c.createBuffer(1, 1, c.sampleRate);
    const s = c.createBufferSource();
    s.buffer = b;
    s.connect(c.destination);
    s.start(0);
  } catch {}
}

export function audioRunning() {
  return !!ctx && ctx.state === 'running';
}

const takeCache = new Map();

function decode(arrayBuffer) {
  const c = audioCtx();
  return new Promise((resolve, reject) => {
    const p = c.decodeAudioData(arrayBuffer, resolve, reject);
    if (p && typeof p.catch === 'function') p.catch(reject);
  });
}

export function loadTake(url) {
  let p = takeCache.get(url);
  if (!p) {
    p = fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`Couldn't load a take (${r.status}).`);
        return r.arrayBuffer();
      })
      .then(decode);
    p.catch(() => takeCache.delete(url));
    takeCache.set(url, p);
  }
  return p;
}

export function bufferFromSamples(samples, rate) {
  const c = audioCtx();
  const b = c.createBuffer(1, samples.length, rate);
  b.getChannelData(0).set(samples);
  return b;
}

function median(a) {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
}

/**
 * Plays takes (AudioBuffers that start at clip.start) in sync with the stage's video.
 * It (re)schedules whenever the video starts playing, stops when it pauses or buffers,
 * and corrects itself if the two drift apart.
 */
export class SyncedMix {
  constructor(stage, clip, buffers) {
    this.stage = stage;
    this.clip = clip;
    this.buffers = buffers.filter(Boolean);
    this.sources = [];
    this.anchor = null;
    this.drifts = [];
    this.offs = [];
    this.timer = null;
  }

  start() {
    this.offs.push(
      this.stage.on('state', (s) => {
        if (s === 'playing') this.schedule();
        else this.silence();
      }),
      this.stage.on('clipend', () => this.silence()),
    );
    this.timer = setInterval(() => this.check(), 200);
    if (this.stage.state === 'playing') this.schedule();
    return this;
  }

  stop() {
    this.offs.forEach((off) => off());
    this.offs = [];
    clearInterval(this.timer);
    this.silence();
  }

  latency() {
    const c = audioCtx();
    return c.outputLatency || c.baseLatency || 0;
  }

  schedule() {
    this.silence();
    const c = audioCtx();
    if (c.state !== 'running') c.resume().catch(() => {});
    const lead = 0.04;
    const pos = this.stage.time() - this.clip.start + this.latency() + lead;
    const when = c.currentTime + lead;
    for (const b of this.buffers) {
      if (pos >= b.duration) continue;
      const s = c.createBufferSource();
      s.buffer = b;
      s.connect(master);
      if (pos >= 0) s.start(when, pos);
      else s.start(when - pos, 0);
      this.sources.push(s);
    }
    this.anchor = { ctxTime: when, pos };
    this.drifts = [];
  }

  silence() {
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {}
      try {
        s.disconnect();
      } catch {}
    }
    this.sources = [];
    this.anchor = null;
  }

  check() {
    const c = audioCtx();
    if (c.state !== 'running' || this.stage.state !== 'playing') return;
    if (!this.anchor) {
      this.schedule();
      return;
    }
    const audioPos = this.anchor.pos + (c.currentTime - this.anchor.ctxTime);
    const videoPos = this.stage.time() - this.clip.start + this.latency();
    this.drifts.push(audioPos - videoPos);
    if (this.drifts.length > 5) this.drifts.shift();
    if (this.drifts.length >= 3 && Math.abs(median(this.drifts)) > 0.12) this.schedule();
  }
}

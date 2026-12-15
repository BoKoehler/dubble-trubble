// Recording side of audio: opens the mic, captures raw samples with exact timing,
// lines them up against the video clock, and turns them into a small WAV file.
import { setAudioSession } from './audio.js';

const TARGET_RATE = 24000;

function median(a) {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
}

/**
 * How far the audio clock was ahead of the video at any moment of the take.
 * Normally that's one constant (the median of every sample, which shrugs off jitter).
 * If the video stalled mid-take (buffering), the gap jumps. Then the take is split where
 * the video stopped, each part uses its own gap, and whatever was recorded while the
 * picture was frozen is written over by what came after, so nothing else moves.
 */
function alignment(pairs) {
  const all = median(pairs.map((p) => p.off));
  const seg = [];
  for (let i = 0, k = 0; i < pairs.length; i++) {
    if (i && pairs[i].a - pairs[i - 1].a > 0.25) k++; // no marks for a while: the video wasn't playing
    seg.push(k);
  }
  const W = 45; // samples either side, ~1.5 s of frames
  const local = pairs.map((_, i) => {
    let lo = i;
    let hi = i;
    while (lo > 0 && i - lo < W && seg[lo - 1] === seg[i]) lo--;
    while (hi < pairs.length - 1 && hi - i < W && seg[hi + 1] === seg[i]) hi++;
    return median(pairs.slice(lo, hi + 1).map((p) => p.off));
  });
  if (local.every((o) => Math.abs(o - all) < 0.08)) return () => all;
  return (t) => {
    if (t <= pairs[0].a) return local[0];
    let lo = 0;
    let hi = pairs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (pairs[mid].a <= t) lo = mid;
      else hi = mid - 1;
    }
    return local[lo]; // the last moment the video was known to be at, before this sound
  };
}

export class MicTake {
  constructor() {
    this.chunks = [];
    this.pairs = [];
    this.collecting = false;
    this.level = 0;
    this.closed = false;
  }

  /** MUST be called synchronously inside a tap handler: it creates the AudioContext there. */
  open() {
    const C = window.AudioContext || window.webkitAudioContext;
    this.ctx = new C({ latencyHint: 'interactive' });
    if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
    this.ready = this.connect();
    return this.ready;
  }

  async connect() {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      throw new Error("This browser can't use the microphone here. Open the game over https in Safari or Chrome.");
    }
    setAudioSession('play-and-record');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
    } catch (e) {
      setAudioSession('playback');
      if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) {
        throw new Error('Microphone access is blocked. Allow the mic for this site in your browser settings, then tap again.');
      }
      throw new Error("Couldn't start your microphone. Is another app using it?");
    }
    if (this.closed) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error('cancelled');
    }
    this.stream = stream;

    // Some iPhones run the mic at a different rate than a fresh AudioContext, which garbles audio.
    const trackRate = stream.getAudioTracks()[0]?.getSettings?.().sampleRate;
    if (trackRate && trackRate !== this.ctx.sampleRate) {
      try {
        const C = window.AudioContext || window.webkitAudioContext;
        const c2 = new C({ sampleRate: trackRate, latencyHint: 'interactive' });
        if (c2.state !== 'running') await Promise.race([c2.resume().catch(() => {}), new Promise((r) => setTimeout(r, 600))]);
        // Only switch if the new context is actually allowed to run; otherwise keep the one from the tap.
        if (c2.state === 'running') {
          this.ctx.close().catch(() => {});
          this.ctx = c2;
        } else c2.close().catch(() => {});
      } catch {}
    }
    if (this.ctx.state !== 'running') {
      try {
        await this.ctx.resume();
      } catch {}
    }

    const ctx = this.ctx;
    this.rate = ctx.sampleRate;
    const src = ctx.createMediaStreamSource(stream);
    const sink = ctx.createGain();
    sink.gain.value = 0;
    sink.connect(ctx.destination);

    if (ctx.audioWorklet && window.AudioWorkletNode) {
      await ctx.audioWorklet.addModule('/js/capture-worklet.js');
      const node = new AudioWorkletNode(ctx, 'capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
        channelCountMode: 'explicit',
        channelInterpretation: 'speakers',
      });
      node.port.onmessage = (e) => this.onChunk(e.data.frame, e.data.data);
      src.connect(node);
      node.connect(sink);
      this.node = node;
    } else {
      const sp = ctx.createScriptProcessor(4096, 1, 1);
      sp.onaudioprocess = (e) => {
        const data = new Float32Array(e.inputBuffer.getChannelData(0));
        const frame = Math.round(e.playbackTime * ctx.sampleRate) - data.length;
        this.onChunk(frame, data);
      };
      src.connect(sp);
      sp.connect(sink);
      this.node = sp;
    }
    this.src = src;
    this.sink = sink;
  }

  onChunk(frame, data) {
    let peak = 0;
    for (let i = 0; i < data.length; i += 4) {
      const v = Math.abs(data[i]);
      if (v > peak) peak = v;
    }
    this.level = Math.max(peak, this.level * 0.85);
    if (this.collecting) this.chunks.push({ frame, data });
  }

  begin() {
    this.chunks = [];
    this.pairs = [];
    this.collecting = true;
  }

  /** Call often while the video plays: records how the audio clock relates to video time. */
  mark(videoTime) {
    if (this.collecting && this.ctx) {
      const a = this.ctx.currentTime;
      this.pairs.push({ a, off: a - videoTime });
    }
  }

  /**
   * Stop collecting and cut out exactly clip.start..clip.end (in video time).
   * Returns the raw sound at 24 kHz; makeTake() turns it into a finished take.
   */
  async finish(clip) {
    // The last few milliseconds of sound are still on their way from the audio thread.
    await new Promise((r) => setTimeout(r, 120));
    this.collecting = false;
    if (!this.chunks.length) throw new Error("Your mic didn't send any sound. Check it's allowed for this site, then try again.");
    if (this.pairs.length < 3) throw new Error('The recording lost track of the video. Give it another go.');
    const sr = this.rate;
    const offsetAt = alignment(this.pairs);
    const len = Math.max(1, Math.round((clip.end - clip.start) * sr));
    const out = new Float32Array(len);
    for (const { frame, data } of this.chunks) {
      const at = frame - Math.round((clip.start + offsetAt(frame / sr)) * sr);
      if (at >= len || at + data.length <= 0) continue;
      const from = Math.max(0, -at);
      const to = Math.min(data.length, len - at);
      out.set(data.subarray(from, to), at + from);
    }
    this.chunks = [];
    return sr === TARGET_RATE ? out : resample(out, sr, TARGET_RATE);
  }

  close() {
    this.closed = true;
    this.collecting = false;
    try {
      this.stream?.getTracks().forEach((t) => t.stop());
    } catch {}
    try {
      this.src?.disconnect();
      this.node?.disconnect();
      this.sink?.disconnect();
    } catch {}
    if (this.node?.port) this.node.port.onmessage = null;
    this.ctx?.close().catch(() => {});
    setAudioSession('playback');
  }
}

async function resample(data, from, to) {
  const len = Math.max(1, Math.round((data.length * to) / from));
  try {
    const O = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const oac = new O(1, len, to);
    const b = oac.createBuffer(1, data.length, from);
    b.getChannelData(0).set(data);
    const s = oac.createBufferSource();
    s.buffer = b;
    s.connect(oac.destination);
    s.start(0);
    const rendered = await new Promise((resolve, reject) => {
      oac.oncomplete = (e) => resolve(e.renderedBuffer);
      const p = oac.startRendering();
      if (p && typeof p.then === 'function') p.then(resolve, reject);
    });
    return rendered.getChannelData(0);
  } catch {
    // Fallback: average + linear interpolation.
    const out = new Float32Array(len);
    const ratio = from / to;
    for (let i = 0; i < len; i++) {
      const x = i * ratio;
      const j = Math.floor(x);
      const f = x - j;
      out[i] = (data[j] || 0) * (1 - f) + (data[j + 1] || 0) * f;
    }
    return out;
  }
}

/**
 * Paste a re-recorded piece into a take (both raw, 24 kHz) at sample `at`,
 * blending 20 ms at each edge so there's no click.
 */
export function splice(base, piece, at) {
  const out = Float32Array.from(base);
  const L = Math.min(Math.round(TARGET_RATE * 0.02), piece.length >> 1);
  for (let i = 0; i < piece.length; i++) {
    const pos = at + i;
    if (pos < 0 || pos >= out.length) continue;
    let w = 1;
    if (i < L) w = i / L;
    else if (i >= piece.length - L) w = (piece.length - 1 - i) / L;
    out[pos] = out[pos] * (1 - w) + piece[i] * w;
  }
  return out;
}

/** Even out the volume a little, fade the edges, encode WAV. Keeps the raw sound for fixes. */
export function makeTake(raw) {
  const data = raw;
  let peak = 0;
  for (let i = 0; i < data.length; i++) {
    const v = Math.abs(data[i]);
    if (v > peak) peak = v;
  }
  let gain = 1;
  if (peak > 0.03 && peak < 0.7) gain = Math.min(0.85 / peak, 3);
  else if (peak > 0.98) gain = 0.98 / peak;
  const fade = Math.min(Math.round(TARGET_RATE * 0.01), data.length >> 1);
  const out = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) {
    let g = gain;
    if (i < fade) g *= i / fade;
    else if (i >= data.length - fade) g *= (data.length - 1 - i) / fade;
    out[i] = data[i] * g;
  }
  return { samples: out, raw, rate: TARGET_RATE, duration: out.length / TARGET_RATE, wav: encodeWav(out, TARGET_RATE), silent: peak < 0.01 };
}

export const TAKE_RATE = TARGET_RATE;

export function encodeWav(data, rate) {
  const buf = new ArrayBuffer(44 + data.length * 2);
  const v = new DataView(buf);
  const str = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + data.length * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, data.length * 2, true);
  let o = 44;
  for (let i = 0; i < data.length; i++, o += 2) {
    const s = Math.max(-1, Math.min(1, data[i]));
    v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

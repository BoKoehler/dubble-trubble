// Recording side of audio: opens the mic, captures raw samples with exact timing,
// lines them up against the video clock, and turns them into a small WAV file.
import { setAudioSession } from './audio.js';

const TARGET_RATE = 24000;

function median(a) {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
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
    if (this.collecting && this.ctx) this.pairs.push(this.ctx.currentTime - videoTime);
  }

  /** Stop collecting and cut out exactly clip.start..clip.end (in video time). */
  async finish(clip) {
    this.collecting = false;
    if (!this.chunks.length) throw new Error("Your mic didn't send any sound. Check it's allowed for this site, then try again.");
    if (this.pairs.length < 3) throw new Error('The recording lost track of the video. Give it another go.');
    const sr = this.rate;
    const offset = median(this.pairs);
    const startFrame = Math.round((clip.start + offset) * sr);
    const len = Math.max(1, Math.round((clip.end - clip.start) * sr));
    const out = new Float32Array(len);
    for (const { frame, data } of this.chunks) {
      const at = frame - startFrame;
      if (at >= len || at + data.length <= 0) continue;
      const from = Math.max(0, -at);
      const to = Math.min(data.length, len - at);
      out.set(data.subarray(from, to), at + from);
    }
    this.chunks = [];
    return polish(out, sr);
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

/** Resample to 24 kHz, even out the volume a little, fade the edges, encode WAV. */
async function polish(samples, rate) {
  const data = rate === TARGET_RATE ? samples : await resample(samples, rate, TARGET_RATE);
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
  return { samples: out, rate: TARGET_RATE, duration: out.length / TARGET_RATE, wav: encodeWav(out, TARGET_RATE), silent: peak < 0.01 };
}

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

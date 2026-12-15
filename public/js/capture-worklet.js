// Runs on the audio thread. Forwards raw mic samples to the page in ~43 ms chunks,
// each tagged with the exact audio-clock frame it started at, so the page can line
// the recording up with the video to the sample.
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 2048;
    this.buf = new Float32Array(this.size);
    this.n = 0;
    this.start = 0;
  }

  flush() {
    if (!this.n) return;
    const out = this.buf.slice(0, this.n);
    this.port.postMessage({ frame: this.start, data: out }, [out.buffer]);
    this.n = 0;
  }

  process(inputs) {
    const input = inputs[0];
    const ch = input && input[0];
    if (ch && ch.length) {
      if (this.n > 0 && (currentFrame !== this.start + this.n || this.n + ch.length > this.size)) this.flush();
      if (this.n === 0) this.start = currentFrame;
      this.buf.set(ch, this.n);
      this.n += ch.length;
    }
    return true;
  }
}

registerProcessor('capture', CaptureProcessor);

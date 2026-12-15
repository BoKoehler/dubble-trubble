// The "stage": one video surface that can play either a YouTube clip (IFrame API)
// or a direct video file, with a single interface for the rest of the app.

let ytApi = null;
function loadYouTubeApi() {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  if (!ytApi) {
    ytApi = new Promise((resolve, reject) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        if (typeof prev === 'function') prev();
        resolve(window.YT);
      };
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.async = true;
      s.onerror = () => reject(new Error("Couldn't reach YouTube. Check your connection."));
      document.head.appendChild(s);
      setTimeout(() => reject(new Error('YouTube took too long to load.')), 20000);
    });
    ytApi.catch(() => {
      ytApi = null;
    });
  }
  return ytApi;
}

const YT_STATES = { '-1': 'unstarted', 0: 'ended', 1: 'playing', 2: 'paused', 3: 'buffering', 5: 'cued' };
const YT_ERRORS = {
  2: 'That YouTube link looks broken.',
  5: "This video can't play here. Try another one.",
  100: 'That video was removed or is private.',
  101: "This video's owner doesn't allow it to play outside YouTube. Pick another one.",
  150: "This video's owner doesn't allow it to play outside YouTube. Pick another one.",
  153: "This video's owner doesn't allow it to play outside YouTube. Pick another one.",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Stage {
  constructor(root) {
    this.root = root;
    this.ytHost = root.querySelector('#yt-host');
    this.video = root.querySelector('#file-video');
    this.shield = root.querySelector('#stage-shield');
    this.yt = null;
    this.ytPromise = null;
    this.kind = null;
    this.clip = null;
    this.bounded = true;
    this.endFired = false;
    this.state = 'idle';
    this.lastRaw = 0;
    this.lastRawAt = 0;
    this.loadId = 0;
    this.listeners = {};
    this.bindVideo();
    const tick = () => {
      this.tick();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  on(evt, fn) {
    (this.listeners[evt] ||= new Set()).add(fn);
    return () => this.listeners[evt].delete(fn);
  }

  emit(evt, data) {
    this.listeners[evt]?.forEach((fn) => {
      try {
        fn(data);
      } catch (e) {
        console.error(e);
      }
    });
  }

  setState(s) {
    if (s === this.state) return;
    this.state = s;
    this.root.dataset.state = s;
    this.emit('state', s);
    if (s === 'playing' || s === 'cued') this.emitMeta();
  }

  emitMeta() {
    const meta = { duration: this.duration(), title: null };
    if (this.kind === 'youtube' && this.yt) {
      try {
        meta.title = this.yt.getVideoData()?.title || null;
      } catch {}
    }
    this.emit('meta', meta);
  }

  // ----- file video -----

  bindVideo() {
    const v = this.video;
    v.addEventListener('playing', () => this.kind === 'file' && this.setState('playing'));
    v.addEventListener('pause', () => this.kind === 'file' && !v.ended && this.setState('paused'));
    v.addEventListener('waiting', () => this.kind === 'file' && this.setState('buffering'));
    v.addEventListener('ended', () => {
      if (this.kind !== 'file') return;
      this.setState('ended');
      if (this.bounded) this.clipEnd();
    });
    v.addEventListener('loadedmetadata', () => this.kind === 'file' && this.emitMeta());
    v.addEventListener('error', () => {
      if (this.kind === 'file' && v.getAttribute('src')) {
        this.emit('error', "That video link didn't load. It has to be a direct link to a video file (.mp4/.webm).");
      }
    });
  }

  // ----- YouTube -----

  ensureYouTube(videoId) {
    if (this.ytPromise) return this.ytPromise;
    this.ytPromise = loadYouTubeApi().then(
      (YT) =>
        new Promise((resolve, reject) => {
          const el = document.createElement('div');
          this.ytHost.appendChild(el);
          const timer = setTimeout(() => reject(new Error('The YouTube player did not start.')), 20000);
          const player = new YT.Player(el, {
            width: '100%',
            height: '100%',
            videoId,
            playerVars: {
              playsinline: 1,
              rel: 0,
              modestbranding: 1,
              iv_load_policy: 3,
              fs: 0,
              controls: 1,
              disablekb: 1,
              autoplay: 0,
              origin: location.origin,
            },
            events: {
              onReady: () => {
                clearTimeout(timer);
                this.yt = player;
                resolve(player);
              },
              onStateChange: (e) => {
                if (this.kind !== 'youtube') return;
                const s = YT_STATES[e.data] || 'unstarted';
                this.setState(s);
                if (s === 'ended' && this.bounded) this.clipEnd();
              },
              onError: (e) => {
                if (this.kind === 'youtube') this.emit('error', YT_ERRORS[e.data] || "That video can't play here.");
              },
            },
          });
        }),
    );
    this.ytPromise.catch(() => {
      this.ytPromise = null;
      this.ytHost.innerHTML = '';
    });
    return this.ytPromise;
  }

  rawYouTubeTime() {
    try {
      return this.yt.getCurrentTime() || 0;
    } catch {
      return 0;
    }
  }

  // ----- public API -----

  /**
   * Load a clip.
   * muted: start muted. autoplay: start playing right away (only reliable when muted on phones).
   * bounded: stop at clip.end. interactive: let the user tap the player's own controls.
   */
  async load(clip, { muted = true, autoplay = false, bounded = true, interactive = false } = {}) {
    const id = ++this.loadId;
    this.clip = clip;
    this.bounded = bounded;
    this.endFired = false;
    this.setInteractive(interactive);
    this.lastRaw = clip.start || 0;
    this.lastRawAt = performance.now();

    if (clip.source === 'youtube') {
      this.show('youtube');
      this.video.pause();
      const p = await this.ensureYouTube(clip.videoId);
      if (id !== this.loadId) return false;
      if (muted) p.mute();
      else p.unMute();
      const args = { videoId: clip.videoId, startSeconds: clip.start || 0 };
      if (bounded && clip.end) args.endSeconds = clip.end;
      this.setState('loading');
      if (autoplay) p.loadVideoById(args);
      else p.cueVideoById(args);
    } else {
      this.show('file');
      if (this.yt) {
        try {
          this.yt.pauseVideo();
        } catch {}
      }
      const v = this.video;
      v.muted = muted;
      v.controls = interactive;
      if (v.getAttribute('src') !== clip.url) {
        v.setAttribute('src', clip.url);
        v.load();
      }
      await this.waitForMetadata();
      if (id !== this.loadId) return false;
      try {
        v.currentTime = clip.start || 0;
      } catch {}
      this.setState('cued');
      if (autoplay) this.play();
    }
    return true;
  }

  waitForMetadata() {
    const v = this.video;
    if (v.readyState >= 1) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(t);
        v.removeEventListener('loadedmetadata', done);
        v.removeEventListener('error', fail);
        resolve();
      };
      const fail = () => {
        clearTimeout(t);
        v.removeEventListener('loadedmetadata', done);
        v.removeEventListener('error', fail);
        reject(new Error("That video didn't load."));
      };
      const t = setTimeout(fail, 20000);
      v.addEventListener('loadedmetadata', done);
      v.addEventListener('error', fail);
    });
  }

  /** Get a clip buffered and parked on its first frame, muted, ready to start instantly. */
  async preroll(clip) {
    await this.load(clip, { muted: true, autoplay: true, bounded: true, interactive: false });
    await this.waitFor((s) => s === 'playing', 15000);
    this.pause();
    this.seek(clip.start);
    await sleep(350);
    this.endFired = false;
  }

  waitFor(pred, timeoutMs = 10000) {
    if (pred(this.state)) return Promise.resolve(this.state);
    return new Promise((resolve, reject) => {
      const off1 = this.on('state', (s) => {
        if (pred(s)) finish(null, s);
      });
      const off2 = this.on('error', (msg) => finish(new Error(msg)));
      const t = setTimeout(() => finish(new Error('The video is taking too long to load.')), timeoutMs);
      const finish = (err, s) => {
        clearTimeout(t);
        off1();
        off2();
        err ? reject(err) : resolve(s);
      };
    });
  }

  play() {
    this.endFired = false;
    if (this.kind === 'youtube' && this.yt) this.yt.playVideo();
    else if (this.kind === 'file') {
      this.video.play().catch(() => {
        this.setState('paused');
        this.emit('blocked');
      });
    }
  }

  pause() {
    if (this.kind === 'youtube' && this.yt) {
      try {
        this.yt.pauseVideo();
      } catch {}
    } else if (this.kind === 'file') this.video.pause();
  }

  seek(t) {
    this.lastRaw = t;
    this.lastRawAt = performance.now();
    if (this.kind === 'youtube' && this.yt) this.yt.seekTo(t, true);
    else if (this.kind === 'file') {
      try {
        this.video.currentTime = t;
      } catch {}
    }
  }

  mute() {
    if (this.kind === 'youtube' && this.yt) this.yt.mute();
    else this.video.muted = true;
  }

  unmute() {
    if (this.kind === 'youtube' && this.yt) this.yt.unMute();
    else this.video.muted = false;
  }

  /** Current video time in seconds, smoothed so it advances between YouTube's coarse updates. */
  time() {
    if (this.kind === 'file') return this.video.currentTime;
    if (this.kind !== 'youtube' || !this.yt) return 0;
    const raw = this.rawYouTubeTime();
    const now = performance.now();
    if (raw !== this.lastRaw) {
      this.lastRaw = raw;
      this.lastRawAt = now;
    }
    if (this.state === 'playing') return this.lastRaw + Math.min((now - this.lastRawAt) / 1000, 1);
    return this.lastRaw;
  }

  duration() {
    if (this.kind === 'file') return Number.isFinite(this.video.duration) ? this.video.duration : 0;
    if (this.kind === 'youtube' && this.yt) {
      try {
        return this.yt.getDuration() || 0;
      } catch {
        return 0;
      }
    }
    return 0;
  }

  setInteractive(on) {
    this.root.classList.toggle('interactive', !!on);
    if (this.kind === 'file') this.video.controls = !!on;
  }

  show(kind) {
    this.kind = kind;
    this.root.dataset.kind = kind;
  }

  stop() {
    this.loadId++;
    this.pause();
    this.clip = null;
    this.root.dataset.kind = 'none'; // hide the last frame until something new loads
    this.setState('idle');
  }

  clipEnd() {
    if (this.endFired) return;
    this.endFired = true;
    this.emit('clipend');
  }

  tick() {
    if (this.state === 'playing' && this.bounded && this.clip && !this.endFired) {
      if (this.time() >= this.clip.end - 0.03) {
        this.pause();
        this.clipEnd();
      }
    }
  }
}

/** Pull a YouTube video id (and optional start time) out of any YouTube URL form. */
export function parseYouTube(input) {
  const s = String(input || '').trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return { videoId: s, start: 0 };
  let url;
  try {
    url = new URL(s.startsWith('http') ? s : `https://${s}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\.|^m\.|^music\./, '');
  let id = null;
  if (host === 'youtu.be') id = url.pathname.slice(1, 12);
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (url.searchParams.get('v')) id = url.searchParams.get('v');
    else {
      const m = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{11})/);
      if (m) id = m[1];
    }
  }
  if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
  const t = url.searchParams.get('t') || url.searchParams.get('start') || '';
  let start = 0;
  const m = String(t).match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
  if (m) start = Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
  return { videoId: id, start };
}

export function parseVideoFileUrl(input) {
  try {
    const url = new URL(String(input || '').trim());
    if (!/^https?:$/.test(url.protocol)) return null;
    if (/\.(mp4|webm|mov|m4v|ogv)$/i.test(url.pathname)) return url.href;
  } catch {}
  return null;
}

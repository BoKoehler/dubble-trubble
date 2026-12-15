import { socket, call, syncClock, serverNow, toLocalTime, loadSession, saveSession, savedName, saveName } from './net.js';
import { Stage, parseYouTube, parseVideoFileUrl } from './media.js';
import { unlockAudio, audioRunning, loadTake, bufferFromSamples, SyncedMix } from './audio.js';
import { MicTake } from './recorder.js';
import { IDEAS, QUICK_SEARCHES } from './ideas.js';
import * as V from './views.js';

const $ = (s) => document.querySelector(s);
const appEl = $('#app');
const panel = $('#panel');
const overlayEl = $('#stage-overlay');
const stageEl = $('#stage');
const stage = new Stage(stageEl);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isTouch = () => matchMedia('(pointer: coarse)').matches;
const round1 = (t) => Math.round(t * 10) / 10;

// ------------------------------------------------------------------ state

const params = new URLSearchParams(location.search);
const joinParam = (params.get('join') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
const freshUi = () => ({ menu: false, qr: false, watchHere: false, backing: true, editChars: null, localPlay: 0, practice: 0 });

function loadPref(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
}
function savePref(key, on) {
  try {
    localStorage.setItem(key, on ? '1' : '0');
  } catch {}
}

const S = {
  conn: 'connecting',
  config: { search: false },
  session: loadSession(),
  room: null,
  home: {
    tab: joinParam ? 'join' : location.pathname.startsWith('/tv') ? 'tv' : 'host',
    code: joinParam,
    name: savedName(),
    error: '',
    busy: false,
  },
  picker: null,
  ui: freshUi(),
  prefs: { subs: loadPref('dt.subs', true) }, // show the original subtitles while watching and recording
  captions: 'off', // what the video is showing right now: off | checking | on | none
  rec: { state: 'idle', session: 0, roundId: null, take: null, error: null, soloRound: null, goHandled: null, mic: null, mix: null, backing: [], offEnd: null, staleFixed: null },
  lastPhase: null,
};
if (joinParam && S.session && S.session.code !== joinParam) {
  S.session = null;
  saveSession(null);
}
if (location.search || location.pathname !== '/') history.replaceState(null, '', '/');

function derive() {
  const r = S.room;
  const sess = S.session;
  const pid = sess?.kind === 'player' ? sess.playerId : null;
  const isScreen = sess?.kind === 'screen';
  const isHost = !!r && !!pid && r.hostId === pid;
  const isMain = !!r && (isScreen || (r.screenCount === 0 && isHost));
  const playsHere = !!r && (r.settings.playback === 'all' || isMain || S.ui.watchHere);
  return {
    pid,
    isScreen,
    isHost,
    isMain,
    playsHere,
    joinLink: r ? `${location.origin}/?join=${r.code}` : '',
    serverNow: serverNow(),
  };
}

const playerName = (id) => S.room?.players.find((p) => p.id === id)?.name || 'Someone';

// ------------------------------------------------------------------ rendering

let lastHtml = '';
let lastOverlay = '';

function overlay(html) {
  if (html === lastOverlay) return;
  lastOverlay = html;
  overlayEl.innerHTML = html;
}

function render() {
  const d = derive();
  document.body.classList.toggle('tv', !!d.isScreen);
  const html = S.room && S.session ? V.room(S, d) : V.home(S);
  if (html !== lastHtml) {
    const a = document.activeElement;
    const keep = a && panel.contains(a) && a.dataset.model ? { model: a.dataset.model, s: a.selectionStart, e: a.selectionEnd } : null;
    panel.innerHTML = html;
    lastHtml = html;
    if (keep) {
      const el = panel.querySelector(`[data-model="${keep.model}"]`);
      if (el) {
        el.focus({ preventScroll: true });
        try {
          el.setSelectionRange(keep.s, keep.e);
        } catch {}
      }
    }
  }
  direct(d);
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 4000);
}

async function act(type, data = {}) {
  const res = await call('act', { type, ...data });
  if (res.error) toast(res.error);
  return res;
}

// ------------------------------------------------------------------ stage director
// Decides what the video area should be doing for this device right now, and runs it.

const dir = { key: 'idle', cleanup: null, tapResolve: null };
const REC_ACTIVE = new Set(['arming', 'armed', 'countdown', 'recording', 'processing', 'review', 'listening', 'uploading']);
const recActive = () => REC_ACTIVE.has(S.rec.state);

function stagePlan(d) {
  const r = S.room;
  if (!r || !S.session) return { key: 'idle' };
  if (S.picker?.draft && d.isHost && r.phase === 'lobby') {
    const c = S.picker.draft.clip;
    return { key: `pick:${c.videoId || c.url}`, run: runPick };
  }
  if (recActive()) return { key: `rec:${S.rec.session}` };
  const round = r.round;
  if (S.ui.practice && r.phase === 'record' && round && !d.isScreen) {
    return { key: `practice:${round.id}:${S.ui.practice}`, run: (k) => runPractice(k, round) };
  }
  if (r.phase === 'preview' && round && d.playsHere) {
    return { key: `preview:${round.id}:${round.previewNo}:${S.ui.watchHere}`, run: (k) => runPreview(k, round, d) };
  }
  if (r.phase === 'premiere' && r.premiere && d.playsHere) {
    return { key: `premiere:${r.premiere.playId}:${S.ui.localPlay}`, run: (k) => runPremiere(k, r.premiere.round) };
  }
  if (d.isScreen && r.phase === 'record' && round) {
    const together = r.settings.recording === 'together';
    const turnRecording = round.turn && round.status[round.turn] === 'recording';
    const at = together ? round.goAt : turnRecording ? round.recAt[round.turn] : null;
    return { key: `tvrec:${round.id}:${at || 0}:${round.turn || ''}`, run: (k) => runTvRec(k, round, at, together) };
  }
  if (d.isScreen) return { key: `poster:${r.phase}`, run: runPoster };
  return { key: 'idle' };
}

function direct(d) {
  const plan = stagePlan(d);
  appEl.classList.toggle('stage-on', plan.key !== 'idle');
  if (plan.key === dir.key) return;
  try {
    dir.cleanup?.();
  } catch (e) {
    console.error(e);
  }
  dir.cleanup = null;
  dir.tapResolve = null;
  dir.key = plan.key;
  if (!plan.key.startsWith('rec:')) {
    stage.stop();
    overlay('');
    stageEl.classList.remove('rec');
  }
  if (plan.run) {
    plan.run(plan.key).catch((err) => {
      if (dir.key === plan.key) overlay(V.overlay.error(err?.message || 'Something went wrong with the video.'));
    });
  }
}

async function runPick(key) {
  const dr = S.picker.draft;
  const offMeta = stage.on('meta', (m) => {
    if (S.picker?.draft !== dr) return;
    let changed = false;
    if (m.title && (!dr.clip.title || dr.clip.title === 'YouTube clip')) {
      dr.clip.title = m.title.slice(0, 120);
      changed = true;
    }
    if (m.duration && !dr.duration) {
      dr.duration = m.duration;
      changed = true;
    }
    if (m.duration && !Number.isFinite(dr.clip.end)) {
      dr.clip.end = round1(Math.min(m.duration, dr.clip.start + 60));
      changed = true;
    }
    if (changed) render();
  });
  const offErr = stage.on('error', (msg) => {
    dr.error = msg;
    render();
  });
  dir.cleanup = () => {
    offMeta();
    offErr();
  };
  await stage.load({ ...dr.clip, end: Number.isFinite(dr.clip.end) ? dr.clip.end : undefined }, { muted: false, autoplay: false, bounded: false, interactive: true });
}

async function runPreview(key, round, d) {
  const auto = d.isScreen || !isTouch();
  const hint = () => {
    if (dir.key !== key) return;
    const playing = stage.state === 'playing' || stage.state === 'buffering' || stage.state === 'loading';
    overlay(playing ? '' : V.overlay.hint(d.isScreen || !isTouch() ? 'Click ▶ to play the scene' : 'Tap ▶ on the video to watch (sound on!)'));
  };
  const offState = stage.on('state', hint);
  const offEnd = stage.on('clipend', async () => {
    if (d.pid && S.room?.round?.id === round.id && !S.room.round.watched.includes(d.pid)) act('watched');
    await stage.load(round.clip, { muted: false, autoplay: false, bounded: true, interactive: true, captions: S.prefs.subs });
  });
  dir.cleanup = () => {
    offState();
    offEnd();
  };
  await stage.load(round.clip, { muted: false, autoplay: auto, bounded: true, interactive: true, captions: S.prefs.subs });
  if (dir.key !== key) return;
  if (auto) await sleep(2500);
  hint();
}

async function runPremiere(key, round) {
  overlay(V.overlay.msg('Loading the takes…'));
  const takes = Object.values(round.takes);
  const buffers = (await Promise.all(takes.map((t) => loadTake(t.url).catch(() => null)))).filter(Boolean);
  if (dir.key !== key) return;
  if (!buffers.length) {
    overlay(V.overlay.error("Couldn't load the takes. Try Watch again."));
    return;
  }
  if (!audioRunning()) {
    overlay(V.overlay.tapToStart());
    await new Promise((resolve) => {
      dir.tapResolve = resolve;
    });
    if (dir.key !== key) return;
  }
  overlay(V.overlay.titleCard(round, S.room));
  const mix = new SyncedMix(stage, round.clip, buffers);
  let offEnd = null;
  dir.cleanup = () => {
    mix.stop();
    offEnd?.();
  };
  const t0 = Date.now();
  await stage.preroll(round.clip);
  if (dir.key !== key) return;
  await sleep(Math.max(0, 2200 - (Date.now() - t0)));
  if (dir.key !== key) return;
  overlay('');
  mix.start();
  offEnd = stage.on('clipend', () => {
    mix.silence();
    if (dir.key === key) overlay(V.overlay.credits(round, S.room, true));
  });
  stage.play();
  setTimeout(() => {
    if (dir.key === key && stage.state !== 'playing' && !stage.endFired) overlay(V.overlay.tapToPlay());
  }, 5000);
}

async function runTvRec(key, round, at, together) {
  if (!at) {
    const msg = together ? 'Waiting for everyone to get ready…' : `🎙️ ${playerName(round.turn)} is getting ready…`;
    overlay(V.overlay.msg(msg));
    return;
  }
  const label = together ? 'Everyone is recording!' : `${playerName(round.turn)} is recording`;
  overlay(V.overlay.tvRecording(label));
  await stage.preroll(round.clip, { captions: S.prefs.subs });
  if (dir.key !== key) return;
  const wait = toLocalTime(at) - Date.now();
  if (wait > 0) await sleep(wait);
  else stage.seek(round.clip.start + Math.min(-wait / 1000, round.clip.end - round.clip.start - 0.5));
  if (dir.key !== key) return;
  stage.play();
}

// Watch the scene muted, with the original subtitles, to learn when your lines come.
async function runPractice(key, round) {
  const offEnd = stage.on('clipend', () => {
    if (dir.key !== key) return;
    S.ui.practice = 0;
    render();
  });
  dir.cleanup = offEnd;
  await stage.load(round.clip, { muted: true, autoplay: true, bounded: true, interactive: true, captions: S.prefs.subs });
  if (dir.key !== key) return;
  setTimeout(() => {
    if (dir.key === key && stage.state !== 'playing' && !stage.endFired) overlay(V.overlay.tapToPlay());
  }, 4000);
}

async function runPoster() {
  overlay(V.overlay.poster(S.room, derive().joinLink));
}

// ------------------------------------------------------------------ recording

function recTeardown() {
  const rec = S.rec;
  rec.offEnd?.();
  rec.offEnd = null;
  rec.mix?.stop();
  rec.mix = null;
  rec.mic?.close();
  rec.mic = null;
  stageEl.classList.remove('rec');
}

function recFail(msg) {
  const rec = S.rec;
  recTeardown();
  rec.state = 'error';
  rec.error = msg;
  act('recStatus', { status: 'waiting', roundId: rec.roundId });
  render();
}

async function loadBacking(round) {
  if (!S.ui.backing) return [];
  const mine = S.session.playerId;
  const others = Object.entries(round.takes).filter(([pid]) => pid !== mine);
  const bufs = await Promise.all(others.map(([, t]) => loadTake(t.url).catch(() => null)));
  return bufs.filter(Boolean);
}

// Runs inside the tap: the mic's AudioContext has to be created synchronously here.
function recArm() {
  const r = S.room;
  const round = r?.round;
  if (!round || r.phase !== 'record') return;
  const rec = S.rec;
  unlockAudio();
  wakeLock();
  recTeardown();
  const mic = new MicTake();
  const opening = mic.open();
  const session = ++rec.session;
  S.ui.practice = 0;
  Object.assign(rec, { state: 'arming', mic, error: null, roundId: round.id, take: null, goHandled: null, backing: [], staleFixed: null });
  render();
  (async () => {
    try {
      await opening;
      if (rec.session !== session) return;
      overlay(V.overlay.msg('Loading the scene…'));
      await stage.preroll(round.clip, { captions: S.prefs.subs });
      if (rec.session !== session) return;
      rec.backing = await loadBacking(round);
      if (rec.session !== session) return;
      overlay('');
      const together = S.room.settings.recording === 'together' && rec.soloRound !== round.id;
      const goAt = S.room.round?.goAt;
      act('recStatus', { status: 'ready', roundId: round.id });
      if (together && (!goAt || toLocalTime(goAt) > Date.now() + 800)) {
        rec.state = 'armed';
        overlay(V.overlay.hint('Waiting for everyone…'));
        render();
        checkGo();
      } else {
        startCountdown(Date.now() + 3000);
      }
    } catch (e) {
      if (rec.session === session && e?.message !== 'cancelled') recFail(e?.message || "Couldn't start recording.");
    }
  })();
}

function checkGo() {
  const rec = S.rec;
  if (rec.state !== 'armed') return;
  const goAt = S.room?.round?.goAt;
  if (!goAt || rec.goHandled === goAt) return;
  rec.goHandled = goAt;
  const at = toLocalTime(goAt);
  startCountdown(at - Date.now() > 800 ? at : Date.now() + 3000);
}

function startCountdown(at) {
  const rec = S.rec;
  const session = rec.session;
  rec.state = 'countdown';
  rec.mic.begin();
  render();
  let last = null;
  const tick = () => {
    if (rec.session !== session || rec.state !== 'countdown') return;
    const left = at - Date.now();
    if (left <= 0) {
      beginTake(session);
      return;
    }
    const n = Math.ceil(left / 1000);
    if (n !== last) {
      last = n;
      overlay(V.overlay.countdown(n));
      try {
        navigator.vibrate?.(30);
      } catch {}
    }
    setTimeout(tick, Math.min(40, left));
  };
  tick();
}

function beginTake(session) {
  const rec = S.rec;
  const clip = S.room.round.clip;
  rec.state = 'recording';
  overlay(V.overlay.onAir());
  stageEl.classList.add('rec');
  if (rec.backing.length) rec.mix = new SyncedMix(stage, clip, rec.backing).start();
  rec.offEnd = stage.on('clipend', () => finishTake(session, clip));
  stage.play();
  act('recStatus', { status: 'recording', roundId: rec.roundId });
  render();
  setTimeout(() => {
    if (rec.session === session && rec.state === 'recording' && rec.mic && rec.mic.pairs.length < 3) {
      recFail("The video didn't start playing. Try again.");
    }
  }, 9000);
  // If the video gets stuck for good (lost connection, phone call), don't stay "recording" forever.
  setTimeout(() => {
    if (rec.session === session && rec.state === 'recording') recFail('The video got stuck, so that take didn\'t finish. Try again.');
  }, (clip.end - clip.start + 25) * 1000);
}

async function finishTake(session, clip) {
  const rec = S.rec;
  if (rec.session !== session || rec.state !== 'recording') return;
  rec.state = 'processing';
  rec.offEnd?.();
  rec.offEnd = null;
  rec.mix?.stop();
  rec.mix = null;
  stageEl.classList.remove('rec');
  overlay(V.overlay.msg('Cutting your take…'));
  render();
  const mic = rec.mic;
  try {
    const take = await mic.finish(clip);
    mic.close();
    if (rec.mic === mic) rec.mic = null;
    if (rec.session !== session) return;
    take.buffer = bufferFromSamples(take.samples, take.rate);
    rec.take = take;
    rec.state = 'review';
    overlay('');
    stage.seek(clip.start);
    act('recStatus', { status: 'review', roundId: rec.roundId });
    if (take.silent) toast('We barely heard you. Is your mic working? Try Listen back.');
    render();
  } catch (e) {
    if (rec.session === session) recFail(e?.message || 'Something went wrong with that take.');
  }
}

async function recListen() {
  const rec = S.rec;
  if (rec.state !== 'review' || !rec.take) return;
  unlockAudio();
  const clip = S.room.round.clip;
  const session = rec.session;
  rec.state = 'listening';
  render();
  const mix = new SyncedMix(stage, clip, [rec.take.buffer, ...rec.backing]).start();
  rec.mix = mix;
  const off = stage.on('clipend', () => {
    off();
    mix.stop();
    if (rec.mix === mix) rec.mix = null;
    if (rec.session === session && rec.state === 'listening') {
      rec.state = 'review';
      render();
    }
  });
  rec.offEnd = off;
  try {
    await stage.load(clip, { muted: true, autoplay: true, bounded: true });
  } catch (e) {
    toast(e?.message || "Couldn't play the scene.");
    recStopListen();
  }
}

function recStopListen() {
  const rec = S.rec;
  if (rec.state !== 'listening') return;
  rec.offEnd?.();
  rec.offEnd = null;
  rec.mix?.stop();
  rec.mix = null;
  stage.pause();
  rec.state = 'review';
  render();
}

async function recKeep() {
  const rec = S.rec;
  if (!['review', 'listening'].includes(rec.state) || !rec.take) return;
  if (rec.state === 'listening') recStopListen();
  const session = rec.session;
  const s = S.session;
  rec.state = 'uploading';
  render();
  let err = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`/api/rooms/${s.code}/takes`, {
        method: 'POST',
        headers: { 'Content-Type': 'audio/wav', 'x-player-id': s.playerId, 'x-player-token': s.token, 'x-round-id': rec.roundId },
        body: rec.take.wav,
      });
      const j = await res.json().catch(() => ({}));
      if (res.ok) {
        err = null;
        break;
      }
      err = j.error || 'Saving failed.';
      if (res.status < 500) break;
    } catch {
      err = "Couldn't save your take. Check your connection.";
    }
    await sleep(800 * (attempt + 1));
  }
  if (rec.session !== session) return;
  if (err) {
    rec.state = 'review';
    toast(err);
    render();
    return;
  }
  rec.state = 'done';
  rec.take = null;
  render();
}

function recCancel() {
  const rec = S.rec;
  recTeardown();
  rec.session++;
  rec.state = 'idle';
  overlay('');
  stage.pause();
  act('recStatus', { status: 'waiting', roundId: rec.roundId });
  render();
}

function syncRec() {
  const rec = S.rec;
  const r = S.room;
  const round = r?.round;
  const pid = S.session?.playerId;
  const inRecord = r && r.phase === 'record' && round;
  if (rec.state !== 'idle' && (!inRecord || round.id !== rec.roundId)) {
    recTeardown();
    rec.session++;
    Object.assign(rec, { state: 'idle', take: null, error: null, roundId: null });
  }
  if (inRecord && round.status[pid] === 'skipped' && rec.state !== 'idle') {
    recTeardown();
    rec.session++;
    rec.state = 'idle';
  }
  // After a reload mid-recording the server may think we're still "ready"; set it straight.
  if (inRecord && ['idle', 'error'].includes(rec.state) && ['ready', 'recording', 'review'].includes(round.status[pid]) && rec.staleFixed !== round.id) {
    rec.staleFixed = round.id;
    act('recStatus', { status: 'waiting', roundId: round.id });
  }
  checkGo();
}

// ------------------------------------------------------------------ picker

function newPicker() {
  return { tab: 'ideas', query: '', results: null, loading: false, error: '', idea: null, link: '', draft: null };
}

function closePicker() {
  S.picker = null;
  if (derive().isHost) act('picking', { on: false });
  render();
}

async function runSearch(q) {
  q = String(q || '').trim();
  const p = S.picker;
  if (!q || !p) return;
  Object.assign(p, { tab: 'search', query: q, loading: true, error: '', results: null });
  render();
  try {
    const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
    const j = await res.json().catch(() => ({}));
    if (S.picker !== p) return;
    if (!res.ok) throw new Error(j.error || 'Search failed.');
    p.results = j.results || [];
  } catch (e) {
    p.error = e.message;
  }
  p.loading = false;
  render();
}

function openYouTube(q) {
  window.open(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`, '_blank', 'noopener');
}

function defaultCharacters() {
  const n = Math.max(2, Math.min(S.room?.players.length || 2, 6));
  return Array.from({ length: n }, (_, i) => `Character ${i + 1}`);
}

function selectDraft(clip, duration = 0) {
  const p = S.picker;
  p.draft = { clip: { ...clip }, duration, characters: p.idea ? [...p.idea.characters] : defaultCharacters(), error: '' };
  render();
  window.scrollTo({ top: 0 });
}

function clampEnd(t) {
  const dr = S.picker.draft;
  return round1(dr.duration ? Math.min(t, dr.duration) : t);
}

// ------------------------------------------------------------------ home / session

function homeError(msg) {
  S.home.error = msg;
  S.home.busy = false;
  render();
}

function enterRoom(sess) {
  S.session = sess;
  saveSession(sess);
  S.home.error = '';
  S.ui = freshUi();
  wakeLock();
  call('sync');
  render();
}

function leaveLocal(msg) {
  recTeardown();
  S.rec.session++;
  S.rec.state = 'idle';
  S.session = null;
  saveSession(null);
  S.room = null;
  S.picker = null;
  S.ui = freshUi();
  S.lastPhase = null;
  if (msg) S.home.error = msg;
  render();
}

async function resume() {
  const s = S.session;
  if (!s) return;
  const res = s.kind === 'screen' ? await call('screen', { code: s.code }) : await call('resume', s);
  if (res.timeout) return; // try again on the next reconnect
  if (res.error) {
    leaveLocal(res.error);
    return;
  }
  call('sync');
}

let lock = null;
async function wakeLock() {
  try {
    if ('wakeLock' in navigator && !lock && document.visibilityState === 'visible') {
      lock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => {
        lock = null;
      });
    }
  } catch {}
}

// ------------------------------------------------------------------ actions

const A = {
  'home-tab': (tab) => {
    S.home.tab = tab;
    S.home.error = '';
    render();
  },
  host: async () => {
    unlockAudio();
    const name = S.home.name.trim();
    if (!name) return homeError('Type your name first.');
    S.home.busy = true;
    S.home.error = '';
    render();
    const res = await call('create', { name });
    S.home.busy = false;
    if (res.error) return homeError(res.error);
    saveName(name);
    enterRoom({ code: res.code, playerId: res.playerId, token: res.token, kind: 'player' });
  },
  join: async () => {
    unlockAudio();
    const code = S.home.code.trim().toUpperCase();
    const name = S.home.name.trim();
    if (!/^[A-Z]{4}$/.test(code)) return homeError('Room codes are 4 letters.');
    if (!name) return homeError('Type your name first.');
    S.home.busy = true;
    S.home.error = '';
    render();
    const res = await call('join', { code, name });
    S.home.busy = false;
    if (res.error) return homeError(res.error);
    saveName(name);
    enterRoom({ code: res.code, playerId: res.playerId, token: res.token, kind: 'player' });
  },
  tv: async () => {
    unlockAudio();
    const code = S.home.code.trim().toUpperCase();
    if (!/^[A-Z]{4}$/.test(code)) return homeError('Room codes are 4 letters.');
    S.home.busy = true;
    render();
    const res = await call('screen', { code });
    S.home.busy = false;
    if (res.error) return homeError(res.error);
    enterRoom({ code: res.code, kind: 'screen' });
  },
  menu: () => {
    S.ui.menu = !S.ui.menu;
    render();
  },
  reload: () => location.reload(),
  leave: async () => {
    const tv = S.session?.kind === 'screen';
    if (!confirm(tv ? 'Disconnect this TV screen?' : 'Leave this game?')) return;
    await call('leave');
    leaveLocal();
  },
  invite: async () => {
    S.ui.menu = false;
    const d = derive();
    const text = `Come play Dubble Trouble! Room code: ${S.room.code}`;
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Dubble Trouble', text, url: d.joinLink });
      } catch {}
    } else {
      try {
        await navigator.clipboard.writeText(d.joinLink);
        toast('Invite link copied!');
      } catch {
        prompt('Send this link to your friends:', d.joinLink);
      }
    }
    render();
  },
  'toggle-qr': () => {
    S.ui.qr = !S.ui.qr;
    render();
  },
  kick: (pid) => {
    if (confirm(`Remove ${playerName(pid)} from the game?`)) act('kick', { playerId: pid });
  },
  'make-host': (pid) => {
    if (confirm(`Make ${playerName(pid)} the host?`)) act('makeHost', { playerId: pid });
  },
  'set-playback': (v) => act('settings', { playback: v }),
  'set-recording': (v) => act('settings', { recording: v }),
  'toggle-recording': () => act('settings', { recording: S.room.settings.recording === 'turns' ? 'together' : 'turns' }),

  // picker
  'open-picker': () => {
    unlockAudio();
    S.picker = newPicker();
    act('picking', { on: true });
    render();
  },
  'close-picker': () => closePicker(),
  'picker-tab': (t) => {
    S.picker.tab = t;
    S.picker.error = '';
    render();
  },
  idea: (i) => {
    const idea = IDEAS[Number(i)];
    if (!idea) return;
    S.picker.idea = idea;
    S.picker.query = idea.q;
    if (S.config.search) runSearch(idea.q);
    else {
      openYouTube(idea.q);
      S.picker.tab = 'link';
      render();
    }
  },
  quick: (i) => {
    const q = QUICK_SEARCHES[Number(i)];
    if (!q) return;
    S.picker.idea = null;
    runSearch(q.q);
  },
  search: () => {
    if (S.picker.idea && S.picker.query !== S.picker.idea.q) S.picker.idea = null;
    runSearch(S.picker.query);
  },
  'open-yt': () => {
    openYouTube(S.picker.query || S.picker.idea?.q || 'funny movie scene');
    if (S.picker.tab !== 'link') {
      S.picker.tab = 'link';
      render();
    }
  },
  'pick-result': (i) => {
    const v = S.picker.results?.[Number(i)];
    if (!v) return;
    selectDraft({ source: 'youtube', videoId: v.videoId, title: v.title, start: 0, end: Math.min(v.duration, 60) }, v.duration);
  },
  'load-link': () => {
    const raw = S.picker.link.trim();
    const yt = parseYouTube(raw);
    if (yt) {
      selectDraft({ source: 'youtube', videoId: yt.videoId, title: 'YouTube clip', start: yt.start, end: null });
      return;
    }
    const file = parseVideoFileUrl(raw);
    if (file) {
      const name = decodeURIComponent(file.split('/').pop().split('?')[0]).replace(/\.[a-z0-9]+$/i, '');
      selectDraft({ source: 'file', url: file, title: name || 'Video clip', start: 0, end: null });
      return;
    }
    S.picker.error = "That doesn't look like a YouTube link. Copy it from YouTube's Share button.";
    render();
  },
  'draft-back': () => {
    S.picker.draft = null;
    render();
  },
  'draft-start': () => {
    const c = S.picker.draft.clip;
    const oldLen = Number.isFinite(c.end) ? c.end - c.start : 60;
    c.start = round1(stage.time());
    if (!Number.isFinite(c.end) || c.end <= c.start + 3) c.end = clampEnd(c.start + Math.min(Math.max(oldLen, 10), 60));
    render();
  },
  'draft-end': () => {
    const c = S.picker.draft.clip;
    const t = round1(stage.time());
    if (t < c.start + 3) {
      toast('The end needs to be at least 3 seconds after the start.');
      return;
    }
    c.end = t;
    render();
  },
  nudge: (arg) => {
    const c = S.picker.draft.clip;
    const [which, delta] = String(arg).split(':');
    if (which === 'start') {
      c.start = Math.max(0, round1(c.start + Number(delta)));
      if (Number.isFinite(c.end) && c.end < c.start + 3) c.end = clampEnd(c.start + 3);
      stage.seek(c.start);
    } else {
      const base = Number.isFinite(c.end) ? c.end : c.start + 30;
      c.end = clampEnd(Math.max(c.start + 3, round1(base + Number(delta))));
      stage.seek(Math.max(c.start, c.end - 2));
    }
    render();
  },
  'draft-len': (s) => {
    const c = S.picker.draft.clip;
    c.end = clampEnd(c.start + Number(s));
    render();
  },
  'char-add': () => {
    S.picker.draft.characters.push('');
    render();
    const inputs = panel.querySelectorAll('[data-model^="draft.char."]');
    inputs[inputs.length - 1]?.focus();
  },
  'char-remove': (i) => {
    S.picker.draft.characters.splice(Number(i), 1);
    render();
  },
  choose: async () => {
    const dr = S.picker.draft;
    const characters = dr.characters.map((s) => s.trim()).filter(Boolean);
    const clip = { ...dr.clip, title: (dr.clip.title || '').trim() || 'Untitled scene' };
    const res = await act('chooseClip', { clip, characters: characters.length ? characters : ['Character 1', 'Character 2'] });
    if (!res.error) {
      S.picker = null;
      render();
    }
  },

  // preview + cast
  watched: () => act('watched'),
  'watch-here': () => {
    unlockAudio();
    S.ui.watchHere = true;
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },
  'replay-preview': () => act('replayPreview'),
  'to-cast': () => act('toCast'),
  'back-preview': () => act('backToPreview'),
  claim: (id) => act('claim', { charId: id }),
  shuffle: () => act('shuffleRoles'),
  'edit-chars': () => {
    S.ui.editChars = S.room.round.characters.map((c) => c.name);
    render();
  },
  'edit-add': () => {
    S.ui.editChars.push('');
    render();
  },
  'edit-remove': (i) => {
    S.ui.editChars.splice(Number(i), 1);
    render();
  },
  'edit-cancel': () => {
    S.ui.editChars = null;
    render();
  },
  'edit-save': async () => {
    const names = S.ui.editChars.map((s) => s.trim()).filter(Boolean);
    const res = await act('editCharacters', { characters: names });
    if (!res.error) {
      S.ui.editChars = null;
      render();
    }
  },
  'start-rec': () => {
    unlockAudio();
    act('startRecording');
  },

  // record
  'rec-arm': () => recArm(),
  'rec-cancel': () => recCancel(),
  'rec-listen': () => recListen(),
  'rec-stop-listen': () => recStopListen(),
  'rec-redo': () => {
    // A redo is always recorded on your own, even in all-at-once mode.
    S.rec.soloRound = S.room?.round?.id || null;
    recArm();
  },
  'rec-keep': () => recKeep(),
  'toggle-backing': (_arg, el) => {
    S.ui.backing = !!el.checked;
  },
  'toggle-subs': (_arg, el) => {
    S.prefs.subs = !!el.checked;
    savePref('dt.subs', S.prefs.subs);
    if (S.ui.practice) S.ui.practice++; // restart the practice run with the new setting
    render();
  },
  practice: () => {
    unlockAudio();
    S.ui.practice = (S.ui.practice || 0) + 1;
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },
  'stop-practice': () => {
    S.ui.practice = 0;
    render();
  },
  'scrap-scene': () => {
    const r = S.room;
    const msg = r.phase === 'record' ? 'Scrap this scene and its takes, and pick a different one?' : 'Pick a different scene?';
    if (confirm(msg)) act('nextScene');
  },
  skip: (pid) => act('skip', { playerId: pid }),
  unskip: (pid) => act('unskip', { playerId: pid }),
  'go-now': () => act('goNow'),
  'force-premiere': () => {
    if (confirm('Start the premiere with the takes recorded so far?')) act('startPremiere');
  },

  // premiere
  react: (emoji) => act('react', { emoji }),
  replay: () => {
    unlockAudio();
    act('replay');
  },
  'next-scene': () => act('nextScene'),
  rewatch: (id) => {
    unlockAudio();
    act('rewatch', { roundId: id });
  },
  'local-replay': () => {
    unlockAudio();
    S.ui.watchHere = true;
    S.ui.localPlay++;
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },
  'tap-start': () => {
    unlockAudio();
    dir.tapResolve?.();
  },
  'tap-play': () => {
    unlockAudio();
    overlay('');
    stage.play();
  },
};

// ------------------------------------------------------------------ DOM events

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const fn = A[el.dataset.act];
  if (!fn) return;
  if (el.tagName !== 'INPUT') e.preventDefault();
  fn(el.dataset.arg, el, e);
});

document.addEventListener('submit', (e) => {
  const f = e.target.closest('form[data-submit]');
  if (!f) return;
  e.preventDefault();
  document.activeElement?.blur?.();
  A[f.dataset.submit]?.();
});

document.addEventListener('input', (e) => {
  const el = e.target;
  const m = el.dataset?.model;
  if (!m) return;
  if (m === 'home.code') {
    const v = el.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    if (el.value !== v) el.value = v;
    S.home.code = v;
  } else if (m === 'home.name') S.home.name = el.value;
  else if (m === 'picker.query') S.picker.query = el.value;
  else if (m === 'picker.link') S.picker.link = el.value;
  else if (m === 'draft.title') S.picker.draft.clip.title = el.value;
  else if (m.startsWith('draft.char.')) S.picker.draft.characters[Number(m.split('.')[2])] = el.value;
  else if (m.startsWith('edit.char.')) S.ui.editChars[Number(m.split('.')[2])] = el.value;
});

// Any touch can revive audio that the phone suspended.
document.addEventListener('pointerdown', () => {
  if (S.room && !audioRunning()) unlockAudio();
}, { passive: true });

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (S.session) wakeLock();
  if (socket.disconnected) socket.connect();
});

stage.on('captions', (status) => {
  S.captions = status;
  render();
});

stage.on('error', (msg) => {
  if (!dir.key.startsWith('pick:')) toast(msg);
});

// Live bits that change every frame: playhead, mic meter, progress, and the sync marks.
function uiLoop() {
  const now = document.getElementById('pick-now');
  if (now) now.textContent = V.fmt(stage.time(), true);
  const lv = document.getElementById('rec-level');
  if (lv) lv.style.transform = `scaleX(${S.rec.mic ? Math.min(1, S.rec.mic.level * 1.8) : 0})`;
  const rec = S.rec;
  if (rec.state === 'recording' && rec.mic && stage.state === 'playing') rec.mic.mark(stage.time());
  const pg = document.getElementById('rec-progress');
  if (pg && stage.clip) {
    const c = stage.clip;
    const f = Math.max(0, Math.min(1, (stage.time() - c.start) / (c.end - c.start)));
    pg.style.transform = `scaleX(${f})`;
  }
  requestAnimationFrame(uiLoop);
}

// ------------------------------------------------------------------ socket

socket.on('connect', async () => {
  S.conn = 'online';
  render();
  await syncClock();
  if (S.session) await resume();
  render();
});

socket.on('disconnect', () => {
  S.conn = 'offline';
  render();
});

socket.on('state', (room) => {
  if (!S.session || room.code !== S.session.code) return;
  S.room = room;
  const d = derive();
  if (S.lastPhase !== room.phase) {
    S.lastPhase = room.phase;
    S.ui.watchHere = false;
    S.ui.editChars = null;
    S.ui.menu = false;
    S.ui.practice = 0;
    if (room.phase !== 'lobby') S.picker = null;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  if (S.picker && !d.isHost) S.picker = null;
  if (d.isHost && room.picking && !S.picker && room.phase === 'lobby') act('picking', { on: false });
  syncRec();
  preloadTakes(d);
  render();
});

function preloadTakes(d) {
  const r = S.room;
  const rounds = [];
  if (r.phase === 'record' && r.round) rounds.push(r.round);
  if (r.premiere) rounds.push(r.premiere.round);
  const wantAll = d.isMain || r.settings.playback === 'all';
  const forBacking = r.phase === 'record' && r.settings.recording === 'turns' && S.ui.backing;
  if (!wantAll && !forBacking) return;
  for (const round of rounds) {
    for (const [pid, t] of Object.entries(round.takes)) if (pid !== d.pid) loadTake(t.url).catch(() => {});
  }
}

socket.on('react', ({ emoji, color }) => {
  const el = document.createElement('div');
  el.className = 'floater';
  el.textContent = emoji;
  el.style.left = `${8 + Math.random() * 84}%`;
  el.style.setProperty('--c', color || '#fff');
  el.style.setProperty('--drift', `${Math.round(Math.random() * 60 - 30)}px`);
  $('#floaters').appendChild(el);
  setTimeout(() => el.remove(), 2800);
});

socket.on('kicked', () => leaveLocal('The host removed you from the game.'));
socket.on('roomClosed', () => leaveLocal('That game has ended.'));

// ------------------------------------------------------------------ boot

fetch('/api/config')
  .then((r) => r.json())
  .then((c) => {
    S.config = c;
    render();
  })
  .catch(() => {});

// Free hosts (like Render's free plan) nap after ~15 quiet minutes. A tiny request every few
// minutes during a game keeps the server awake so nobody loses the room mid-party.
setInterval(() => {
  if (S.session && document.visibilityState === 'visible') fetch('/healthz', { cache: 'no-store' }).catch(() => {});
}, 4 * 60 * 1000);

render();
requestAnimationFrame(uiLoop);

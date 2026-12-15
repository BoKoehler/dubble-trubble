import { socket, call, syncClock, serverNow, toLocalTime, loadSession, saveSession, savedName, saveName } from './net.js';
import { Stage, parseYouTube, parseVideoFileUrl } from './media.js';
import { unlockAudio, audioRunning, loadTake, bufferFromSamples, SyncedMix } from './audio.js';
import { MicTake, makeTake, splice, TAKE_RATE } from './recorder.js';
import { mergeSegs, voiceActivity, scoreTake, nextCue, drawStrip, charColor, splitParts, BUCKET } from './cues.js';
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
const freshUi = () => ({ menu: false, qr: false, watchHere: false, backing: true, editChars: null, localPlay: 0, practice: 0, practiceSound: false, sel: null });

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
  clock: null, // where the main screen's preview is: { roundId, playing, t, at }
  hold: null, // a name being held down to mark a line: { c, s }
  pending: [], // marks sent but not echoed back yet
  cue: null, // cue track facts for the screens (see cueInfo)
  rec: {
    state: 'idle',
    session: 0,
    roundId: null,
    take: null, // the take being reviewed
    base: null, // the take to go back to if a redo is cancelled
    saved: null, // the take that was uploaded
    fixing: false, // reopened a saved take to fix it
    punch: null, // redoing one part: { range: {start, end}, stageClip }
    punchBuf: null,
    live: null, // your voice level while recording, for the cue track
    lines: null, // line by line: { parts, auto, i, got }
    inLines: false, // stepping through lines (vs. reviewing the whole take)
    error: null,
    soloRound: null,
    goHandled: null,
    mic: null,
    mix: null,
    backing: [],
    offEnd: null,
    staleFixed: null,
  },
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
  S.cue = S.room && S.session ? cueInfo(d) : null;
  const html = S.room && S.session ? V.room(S, d) : V.home(S);
  if (html !== lastHtml) {
    const a = document.activeElement;
    const keep = a && panel.contains(a) && a.dataset.model ? { model: a.dataset.model, s: a.selectionStart, e: a.selectionEnd } : null;
    panel.innerHTML = html;
    lastHtml = html;
    // Draw the new cue track right away, so nothing below it jumps while it waits for a frame.
    const cv = document.getElementById('cue-strip');
    if (cv) drawCues(cv);
    updateCueText();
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
const REC_ACTIVE = new Set(['arming', 'armed', 'countdown', 'recording', 'processing', 'review', 'listening', 'uploading', 'lines', 'hearing', 'replaying']);
const LINE_LEAD = 2.5; // seconds of the scene that play before each line you record
const RECORDING_MODES = ['lines', 'group', 'turns', 'together'];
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
    return { key: `practice:${round.id}:${S.ui.practice}:${S.ui.practiceSound}`, run: (k) => runPractice(k, round) };
  }
  if (r.phase === 'preview' && round && d.playsHere) {
    return { key: `preview:${round.id}:${round.previewNo}:${S.ui.watchHere}`, run: (k) => runPreview(k, round, d) };
  }
  if (r.phase === 'premiere' && r.premiere && d.playsHere) {
    return { key: `premiere:${r.premiere.playId}:${S.ui.localPlay}`, run: (k) => runPremiere(k, r.premiere.round) };
  }
  if (r.phase === 'record' && round?.group && d.playsHere) {
    const g = round.group;
    return { key: `group:${round.id}:${g.i}:${g.step}:${g.playId}`, run: (k) => runGroup(k, round, d) };
  }
  if (d.isScreen && r.phase === 'record' && round && r.settings.recording === 'lines') {
    return { key: 'tvlines', run: async () => overlay(V.overlay.msg("🎙️ Everyone's recording their lines on their phones…")) };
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
  // The main screen tells the phones where the scene is, so they can mark lines against it.
  const shareClock = () => {
    if (dir.key !== key || !d.isMain) return;
    socket.emit('clock', { roundId: round.id, playing: stage.state === 'playing', t: stage.time(), at: serverNow() });
  };
  const offClock = stage.on('state', shareClock);
  const clockTimer = setInterval(() => stage.state === 'playing' && shareClock(), 1000);
  dir.cleanup = () => {
    offState();
    offEnd();
    offClock();
    clearInterval(clockTimer);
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

// Watch the scene before recording: muted with the original subtitles, or with sound (earbuds).
async function runPractice(key, round) {
  const sound = S.ui.practiceSound;
  const offEnd = stage.on('clipend', () => {
    if (dir.key !== key) return;
    S.ui.practice = 0;
    render();
  });
  const hint = () => {
    if (dir.key !== key || !sound) return;
    overlay(stage.state === 'playing' || stage.state === 'buffering' ? '' : V.overlay.hint('Tap ▶ to play. Earbuds if someone is recording!'));
  };
  const offState = stage.on('state', hint);
  dir.cleanup = () => {
    offEnd();
    offState();
  };
  await stage.load(round.clip, { muted: !sound, autoplay: !sound, bounded: true, interactive: true, captions: S.prefs.subs });
  if (dir.key !== key) return;
  hint();
  if (!sound) {
    setTimeout(() => {
      if (dir.key === key && stage.state !== 'playing' && !stage.endFired) overlay(V.overlay.tapToPlay());
    }, 4000);
  }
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

// A redo (all of it, or one part) didn't finish: go back to the take we had before.
function restoreBase(msg) {
  const rec = S.rec;
  rec.take = rec.base;
  rec.base = null;
  rec.punch = null;
  rec.punchBuf = null;
  rec.live = null;
  rec.state = rec.inLines ? 'lines' : 'review';
  overlay('');
  stage.pause();
  act('recStatus', { status: rec.inLines ? 'recording' : 'review', roundId: rec.roundId });
  if (msg) toast(msg);
  render();
}

function recFail(msg) {
  const rec = S.rec;
  recTeardown();
  if (rec.base) {
    restoreBase(msg);
    return;
  }
  rec.state = 'error';
  rec.error = msg;
  rec.punch = null;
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

// Your old take with a hole where you're redoing, so you hear yourself lead into the part.
function punchBacking(base, clip, range) {
  const data = Float32Array.from(base.samples);
  const a = Math.max(0, Math.round((range.start - clip.start) * TAKE_RATE));
  const b = Math.min(data.length, Math.round((range.end - clip.start) * TAKE_RATE));
  data.fill(0, a, b);
  return bufferFromSamples(data, TAKE_RATE);
}

/**
 * Start recording. Runs inside the tap: the mic's AudioContext has to be created right here.
 * punch = { range: {start, end}, stageClip } redoes just that part of the current take.
 */
function recArm(punch = null) {
  const r = S.room;
  const round = r?.round;
  if (!round || r.phase !== 'record') return;
  const rec = S.rec;
  if (punch && !punch.group && !rec.take) return;
  unlockAudio();
  wakeLock();
  recTeardown();
  const mic = new MicTake();
  const opening = mic.open();
  const session = ++rec.session;
  S.ui.practice = 0;
  S.ui.sel = null;
  window.scrollTo({ top: 0, behavior: 'smooth' }); // keep the cue track in view under the video
  const base = punch?.group ? null : rec.take || rec.base || null; // what we go back to if this redo is cancelled
  Object.assign(rec, { state: 'arming', mic, error: null, roundId: round.id, take: null, base, punch, punchBuf: null, goHandled: null, backing: [], staleFixed: null, live: null });
  render();
  (async () => {
    try {
      await opening;
      if (rec.session !== session) return;
      overlay(V.overlay.msg(punch?.line != null || punch?.group ? 'Getting ready…' : punch ? 'Getting ready to redo that part…' : 'Loading the scene…'));
      await stage.preroll(punch ? punch.stageClip : round.clip, { captions: S.prefs.subs });
      if (rec.session !== session) return;
      rec.backing = punch?.group ? [] : await loadBacking(round);
      if (rec.session !== session) return;
      overlay('');
      if (punch?.group) {
        // Line by line as a group: tell the room you're ready; the take starts when everyone on this line is.
        rec.state = 'armed';
        overlay(V.overlay.hint('Get ready…'));
        render();
        const res = await act('recStatus', { status: 'ready', roundId: round.id });
        if (rec.session !== session) return;
        if (res.error) {
          if (rec.state === 'armed') recCancel();
          return;
        }
        punch.group.acked = true;
        checkGo();
        return;
      }
      if (punch) {
        rec.punchBuf = punchBacking(base, round.clip, punch.range);
        startCountdown(Date.now() + 1500);
        return;
      }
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
  const round = S.room?.round;
  let goAt = round?.goAt;
  let id = goAt;
  if (rec.punch?.group) {
    const g = round?.group;
    if (!g || g.step !== 'rec' || !g.takers.includes(S.session?.playerId)) return;
    goAt = g.goAt;
    id = g.recId;
    rec.punch.group.recId = g.recId;
  }
  if (!goAt || rec.goHandled === id) return;
  rec.goHandled = id;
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
  const full = S.room.round.clip;
  const clip = rec.punch ? rec.punch.stageClip : full;
  rec.state = 'recording';
  overlay(V.overlay.onAir());
  stageEl.classList.add('rec');
  // Your voice, drawn live under the cue track. For a part redo, start from the old take.
  const steps = Math.ceil((full.end - full.start) / BUCKET) + 2;
  rec.live = rec.punch && rec.base?.vad ? Float32Array.from(rec.base.vad.levels) : new Float32Array(steps);
  if (rec.punch) {
    rec.live.fill(0, Math.floor((rec.punch.range.start - full.start) / BUCKET), Math.ceil((rec.punch.range.end - full.start) / BUCKET));
  }
  const buffers = rec.punchBuf ? [rec.punchBuf, ...rec.backing] : rec.backing;
  if (buffers.length) rec.mix = new SyncedMix(stage, full, buffers).start();
  rec.offEnd = stage.on('clipend', () => finishTake(session));
  stage.play();
  if (!rec.punch || rec.punch.group) act('recStatus', { status: 'recording', roundId: rec.roundId });
  render();
  setTimeout(() => {
    if (rec.session === session && rec.state === 'recording' && rec.mic && rec.mic.pairs.length < 3) {
      recFail("The video didn't start playing. Try again.");
    }
  }, 9000);
  // If the video gets stuck for good (lost connection, phone call), don't stay "recording" forever.
  setTimeout(() => {
    if (rec.session === session && rec.state === 'recording') recFail("The video got stuck, so that take didn't finish. Try again.");
  }, (clip.end - clip.start + 25) * 1000);
}

async function finishTake(session) {
  const rec = S.rec;
  if (rec.session !== session || rec.state !== 'recording') return;
  const full = S.room.round.clip;
  const punch = rec.punch;
  rec.state = 'processing';
  rec.offEnd?.();
  rec.offEnd = null;
  rec.mix?.stop();
  rec.mix = null;
  stageEl.classList.remove('rec');
  overlay(V.overlay.msg(punch ? 'Patching it in…' : 'Cutting your take…'));
  render();
  const mic = rec.mic;
  try {
    const piece = await mic.finish(punch ? punch.range : full);
    mic.close();
    if (rec.mic === mic) rec.mic = null;
    if (rec.session !== session) return;
    if (punch?.group) {
      await sendPiece(session, piece, punch);
      return;
    }
    const raw = punch ? splice(rec.base.raw, piece, Math.round((punch.range.start - full.start) * TAKE_RATE)) : piece;
    const take = makeTake(raw);
    take.buffer = bufferFromSamples(take.samples, take.rate);
    take.vad = voiceActivity(take.samples, take.rate);
    if (punch?.line != null && rec.lines) {
      // Line by line: keep it and play it straight back.
      rec.lines.got[punch.line] = true;
      Object.assign(rec, { take, base: null, punch: null, punchBuf: null, live: null, state: 'lines' });
      overlay('');
      render();
      linePlay();
      return;
    }
    Object.assign(rec, { take, base: null, punch: null, punchBuf: null, live: null, state: 'review' });
    overlay('');
    stage.seek(full.start);
    act('recStatus', { status: 'review', roundId: rec.roundId });
    if (punch) toast('Patched in ✓ Tap Listen back to check it.');
    else if (take.silent) toast('We barely heard you. Is your mic working? Try Listen back.');
    render();
  } catch (e) {
    if (rec.session === session) recFail(e?.message || 'Something went wrong with that take.');
  }
}

/** Play your take over the scene; part = {s, e} plays just around that part. */
async function recListen(part = null) {
  const rec = S.rec;
  if (rec.state !== 'review' || !rec.take) return;
  unlockAudio();
  const full = S.room.round.clip;
  const clip = part ? { ...full, start: Math.max(full.start, part.s - 1.2), end: Math.min(full.end, part.e + 0.8) } : full;
  const session = rec.session;
  rec.state = 'listening';
  render();
  const mix = new SyncedMix(stage, full, [rec.take.buffer, ...rec.backing]).start();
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
  // Keep the take on this phone so you can still fix it while the others record.
  Object.assign(rec, { state: 'done', saved: rec.take, fixing: false });
  S.ui.sel = null;
  render();
}

function recCancel() {
  const rec = S.rec;
  recTeardown();
  rec.session++;
  if (rec.base) {
    restoreBase();
    return;
  }
  rec.state = 'idle';
  rec.punch = null;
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
    Object.assign(rec, { state: 'idle', take: null, base: null, saved: null, fixing: false, punch: null, punchBuf: null, live: null, lines: null, inLines: false, error: null, roundId: null });
    S.ui.sel = null;
  }
  if (inRecord && round.status[pid] === 'skipped' && rec.state !== 'idle') {
    recTeardown();
    rec.session++;
    rec.state = 'idle';
  }
  // Line by line as a group: the host moved to another line while you were getting ready.
  if (inRecord && rec.punch?.group && ['arming', 'armed'].includes(rec.state)) {
    const g = round.group;
    const left = !g || g.i !== rec.punch.group.i || (rec.state === 'armed' && rec.punch.group.acked && round.status[pid] !== 'ready' && !(g.step === 'rec' && g.takers.includes(pid)));
    if (left) {
      recCancel();
      return;
    }
  }
  // After a reload mid-recording the server may think we're still "ready"; set it straight.
  if (inRecord && ['idle', 'error'].includes(rec.state) && ['ready', 'recording', 'review'].includes(round.status[pid]) && rec.staleFixed !== round.id) {
    rec.staleFixed = round.id;
    act('recStatus', { status: 'waiting', roundId: round.id });
  }
  checkGo();
}

// ------------------------------------------------------------------ line by line (on your own phone)

function blankTake(round) {
  const t = makeTake(new Float32Array(Math.max(1, Math.round((round.clip.end - round.clip.start) * TAKE_RATE))));
  t.buffer = bufferFromSamples(t.samples, t.rate);
  t.vad = voiceActivity(t.samples, t.rate);
  return t;
}

const lineClip = (full, p, before, after) => ({ ...full, start: Math.max(full.start, p.a - before), end: Math.min(full.end, p.b + after) });

function linesStart() {
  const r = S.room;
  const round = r?.round;
  if (!round || r.phase !== 'record') return;
  unlockAudio();
  wakeLock();
  const rec = S.rec;
  recTeardown();
  rec.session++;
  const { parts, auto } = splitParts(cueLanes(round, S.session.playerId).myLines, round.clip);
  const take = rec.take && rec.roundId === round.id ? rec.take : blankTake(round);
  Object.assign(rec, { state: 'lines', roundId: round.id, take, base: null, punch: null, error: null, lines: { parts, auto, i: 0, got: parts.map(() => false) }, inLines: true });
  S.ui.practice = 0;
  S.ui.sel = null;
  act('recStatus', { status: 'recording', roundId: round.id });
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  showLine();
}

/** Show the first frame of the run-up to the current line. */
function showLine() {
  const rec = S.rec;
  const round = S.room?.round;
  if (!rec.lines || !round) return;
  const p = rec.lines.parts[rec.lines.i];
  stage.load(lineClip(round.clip, p, LINE_LEAD, 0.6), { muted: true, autoplay: false, bounded: true, captions: S.prefs.subs }).catch(() => {});
}

function lineStopPlayback() {
  const rec = S.rec;
  rec.offEnd?.();
  rec.offEnd = null;
  rec.mix?.stop();
  rec.mix = null;
  stage.pause();
  overlay('');
}

/**
 * Playing the original with sound: phones can refuse to start (or un-mute) a video on their own.
 * Then a tap on the video itself does it, so say so. Returns a function that stops watching.
 */
function soundHint(alive) {
  let armed = false;
  const hint = () => {
    if (!armed || !alive()) return;
    const st = stage.state;
    if (st === 'playing' && stage.isMuted()) stage.unmute();
    overlay(st === 'playing' || st === 'buffering' || stage.endFired ? '' : V.overlay.hint('Tap ▶ on the video to hear the line'));
  };
  const off = stage.on('state', hint);
  const timer = setTimeout(() => {
    armed = true;
    hint();
  }, 1500);
  return () => {
    off();
    clearTimeout(timer);
  };
}

/** Hear the original line with sound, just before you record it. */
async function lineHear() {
  const rec = S.rec;
  const round = S.room?.round;
  if (rec.state !== 'lines' || !round) return;
  unlockAudio();
  const p = rec.lines.parts[rec.lines.i];
  const session = rec.session;
  rec.state = 'hearing';
  render();
  const offEnd = stage.on('clipend', () => {
    if (rec.session === session && rec.state === 'hearing') {
      lineStopPlayback();
      rec.state = 'lines';
      render();
    }
  });
  const offHint = soundHint(() => rec.session === session && rec.state === 'hearing');
  rec.offEnd = () => {
    offEnd();
    offHint();
  };
  try {
    await stage.load({ ...round.clip, start: Math.max(round.clip.start, p.s - 1), end: Math.min(round.clip.end, p.e + 0.5) }, { muted: false, autoplay: true, bounded: true, interactive: true, captions: S.prefs.subs });
  } catch (e) {
    toast(e?.message || "Couldn't play the scene.");
  }
}

/** Play your version of the current line (with a little run-up). */
async function linePlay() {
  const rec = S.rec;
  const round = S.room?.round;
  if (rec.state !== 'lines' || !round || !rec.take) return;
  unlockAudio();
  const p = rec.lines.parts[rec.lines.i];
  const session = rec.session;
  rec.state = 'replaying';
  render();
  const mix = new SyncedMix(stage, round.clip, [rec.take.buffer, ...rec.backing]).start();
  rec.mix = mix;
  const off = stage.on('clipend', () => {
    if (rec.session === session && rec.state === 'replaying') {
      lineStopPlayback();
      rec.state = 'lines';
      render();
    }
  });
  rec.offEnd = off;
  try {
    await stage.load(lineClip(round.clip, p, 1.5, 0.6), { muted: true, autoplay: true, bounded: true, captions: false });
  } catch (e) {
    toast(e?.message || "Couldn't play the scene.");
    lineStop();
  }
}

function lineStop() {
  const rec = S.rec;
  if (!['hearing', 'replaying'].includes(rec.state)) return;
  lineStopPlayback();
  rec.state = 'lines';
  render();
}

function lineRec() {
  const rec = S.rec;
  const round = S.room?.round;
  if (!rec.lines || !round) return;
  if (['hearing', 'replaying'].includes(rec.state)) lineStopPlayback();
  rec.state = 'lines';
  const L = rec.lines;
  const p = L.parts[L.i];
  recArm({ range: { start: p.a, end: p.b }, stageClip: lineClip(round.clip, p, LINE_LEAD, 0.3), line: L.i });
}

function lineGo(i) {
  const rec = S.rec;
  if (!rec.lines || !['lines', 'hearing', 'replaying'].includes(rec.state)) return;
  if (rec.state !== 'lines') lineStopPlayback();
  rec.state = 'lines';
  rec.lines.i = Math.max(0, Math.min(rec.lines.parts.length - 1, i));
  render();
  showLine();
}

function lineNext() {
  const rec = S.rec;
  if (!rec.lines) return;
  if (rec.lines.i >= rec.lines.parts.length - 1) lineFinish();
  else lineGo(rec.lines.i + 1);
}

/** Done stepping through: review the whole take (score, listen back, keep). */
function lineFinish() {
  const rec = S.rec;
  const round = S.room?.round;
  if (!rec.lines || !round) return;
  if (!rec.lines.got.some(Boolean) && rec.take?.silent) {
    toast('Record at least one line first.');
    return;
  }
  if (rec.state !== 'lines') lineStopPlayback();
  rec.inLines = false;
  rec.state = 'review';
  act('recStatus', { status: 'review', roundId: rec.roundId });
  render();
  stage.load(round.clip, { muted: true, autoplay: false, bounded: true, captions: false }).catch(() => {});
}

function linesBack() {
  const rec = S.rec;
  if (!rec.lines || rec.state !== 'review') return;
  rec.inLines = true;
  rec.state = 'lines';
  S.ui.sel = null;
  act('recStatus', { status: 'recording', roundId: rec.roundId });
  render();
  showLine();
}

// ------------------------------------------------------------------ line by line, as a group

const groupPart = () => {
  const g = S.room?.round?.group;
  return g ? g.parts[g.i] : null;
};

/** "I'm ready" for the current line: open the mic now (inside the tap) and wait for the go. */
function groupArm() {
  const round = S.room?.round;
  const g = round?.group;
  const p = groupPart();
  if (!p || !p.pids.includes(S.session?.playerId) || g.step === 'rec') return;
  // This phone is the main screen and was playing the line: tell the room it stopped.
  if (derive().isMain && ['hear', 'replay'].includes(g.step)) socket.emit('gEnded', { roundId: round.id, playId: g.playId });
  recArm({ range: { start: p.a, end: p.b }, stageClip: lineClip(round.clip, p, LINE_LEAD, 0.3), group: { i: g.i, recId: null } });
}

/** Send just your new line; the server patches it into your take. */
async function sendPiece(session, piece, punch) {
  const rec = S.rec;
  const s = S.session;
  const full = S.room.round.clip;
  rec.state = 'uploading';
  overlay(V.overlay.msg('Sending your line…'));
  render();
  const wav = makeTake(piece).wav;
  let err = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`/api/rooms/${s.code}/pieces`, {
        method: 'POST',
        headers: {
          'Content-Type': 'audio/wav',
          'x-player-id': s.playerId,
          'x-player-token': s.token,
          'x-round-id': rec.roundId,
          'x-rec-id': String(punch.group.recId),
          'x-at': String(Math.max(0, punch.range.start - full.start)),
        },
        body: wav,
      });
      const j = await res.json().catch(() => ({}));
      if (res.ok) {
        err = null;
        break;
      }
      err = j.error || 'Sending failed.';
      if (res.status < 500) break;
    } catch {
      err = "Couldn't send your line. Check your connection.";
    }
    await sleep(600 * (attempt + 1));
  }
  if (rec.session !== session) return;
  Object.assign(rec, { state: 'idle', punch: null, punchBuf: null, live: null });
  overlay('');
  if (err) {
    toast(err);
    act('recStatus', { status: 'waiting', roundId: rec.roundId });
  }
  render();
}

/** The main screen (or every phone) in group mode: show, hear, record along, or play back the current line. */
async function runGroup(key, round, d) {
  const g = round.group;
  const p = g.parts[g.i];
  const full = round.clip;
  const label = `Line ${g.i + 1} of ${g.parts.length}: ${V.partWho(S.room, round, p)}`;
  if (g.step === 'idle') {
    await stage.load(lineClip(full, p, LINE_LEAD, 0.6), { muted: true, autoplay: false, bounded: true, captions: S.prefs.subs });
    if (dir.key === key) overlay(V.overlay.hint(label));
    return;
  }
  // The main screen tells the room when the line has finished playing.
  const reportEnd = () => {
    if (dir.key === key && d.isMain) socket.emit('gEnded', { roundId: round.id, playId: g.playId });
  };
  if (g.step === 'hear') {
    overlay('');
    const offHint = soundHint(() => dir.key === key);
    const offEnd = stage.on('clipend', reportEnd);
    dir.cleanup = () => {
      offHint();
      offEnd();
    };
    await stage.load({ ...full, start: Math.max(full.start, p.s - 1), end: Math.min(full.end, p.e + 0.5) }, { muted: false, autoplay: true, bounded: true, interactive: true, captions: S.prefs.subs });
    return;
  }
  if (g.step === 'rec') {
    const names = g.takers.map(playerName).join(' & ');
    overlay(V.overlay.tvRecording(`${names} ${g.takers.length > 1 ? 'are' : 'is'} recording`));
    const sc = lineClip(full, p, LINE_LEAD, 0.3);
    await stage.preroll(sc, { captions: S.prefs.subs });
    if (dir.key !== key) return;
    const wait = toLocalTime(g.goAt) - Date.now();
    if (wait > 0) await sleep(wait);
    else stage.seek(sc.start + Math.min(-wait / 1000, sc.end - sc.start - 0.3));
    if (dir.key !== key) return;
    stage.play();
    return;
  }
  if (g.step === 'replay') {
    overlay(V.overlay.msg('Loading the takes…'));
    const buffers = (await Promise.all(Object.values(round.takes).map((t) => loadTake(t.url).catch(() => null)))).filter(Boolean);
    if (dir.key !== key) return;
    if (!audioRunning()) {
      overlay(V.overlay.tapToHear());
      await new Promise((resolve) => {
        dir.tapResolve = resolve;
      });
      if (dir.key !== key) return;
    }
    overlay('');
    const mix = new SyncedMix(stage, full, buffers);
    const offEnd = stage.on('clipend', reportEnd);
    dir.cleanup = () => {
      mix.stop();
      offEnd();
    };
    mix.start();
    await stage.load(lineClip(full, p, 1.5, 0.6), { muted: true, autoplay: true, bounded: true, captions: false });
  }
}

// ------------------------------------------------------------------ cue track

const vadCache = new Map(); // take url -> voice activity (null while loading)
function takeVad(url) {
  if (!vadCache.has(url)) {
    vadCache.set(url, null);
    loadTake(url)
      .then((b) => {
        vadCache.set(url, voiceActivity(b.getChannelData(0), b.sampleRate));
        render();
      })
      .catch(() => vadCache.delete(url));
  }
  return vadCache.get(url);
}

const sameVideo = (a, b) => !!a && !!b && a.source === b.source && (a.videoId || a.url) === (b.videoId || b.url);

/** Where the scene is right now, as far as this phone knows (its own video, or the main screen's). */
function sceneTime() {
  const r = S.room;
  const round = r?.round;
  if (!round) return null;
  const own = sameVideo(stage.clip, round.clip) && ['playing', 'paused', 'buffering', 'cued', 'ended'].includes(stage.state) ? { t: stage.time(), playing: stage.state === 'playing' } : null;
  if (own?.playing) return own;
  const c = S.clock;
  let main = null;
  if (r.phase === 'preview' && c && c.roundId === round.id) {
    const t = c.playing ? c.t + (serverNow() - c.at) / 1000 : c.t;
    main = { t: Math.min(round.clip.end, t), playing: c.playing && t < round.clip.end };
  }
  // Watching on your own phone but haven't pressed play? Follow the main screen if it's playing.
  return main?.playing ? main : own || main;
}

let laneMemo = { key: '', val: null };
/** One lane per character: marked lines, plus (faded) when earlier takes for them have someone talking. */
function cueLanes(round, pid) {
  const takes = Object.entries(round.takes).filter(([p]) => p !== pid);
  const vads = takes.map(([, t]) => takeVad(t.url));
  const key = [
    round.id,
    round.lines.map((l) => `${l.c}${l.s}${l.e}`).join(),
    S.pending.map((l) => `${l.c}${l.s}${l.e}`).join(),
    pid,
    S.room.players.map((p) => p.id + p.color).join(),
    round.characters.map((c) => c.id + c.name + c.playerIds.join('.')).join('|'),
    takes.map(([p, t]) => p + t.url).join(),
    vads.filter(Boolean).length,
  ].join('#');
  if (laneMemo.key === key) return laneMemo.val;
  const lines = [...round.lines, ...S.pending.filter((m) => m.roundId === round.id)];
  const lanes = round.characters.map((c, i) => {
    const soft = [];
    takes.forEach(([p], k) => {
      if (c.playerIds.includes(p) && vads[k]) soft.push(...vads[k].segs.map(([a, b]) => [a + round.clip.start, b + round.clip.start]));
    });
    return {
      id: c.id,
      name: c.name,
      color: charColor(S.room.players, c, i),
      mine: !!pid && c.playerIds.includes(pid),
      segs: mergeSegs(lines.filter((l) => l.c === c.id).map((l) => [l.s, l.e])),
      soft: mergeSegs(soft, 0.3, 0.1),
    };
  });
  const myLines = mergeSegs(lanes.filter((l) => l.mine).flatMap((l) => l.segs));
  laneMemo = { key, val: { lanes, myLines } };
  return laneMemo.val;
}

/** Facts the screens need about the cue track (computed before each render). */
function cueInfo(d) {
  const round = S.room?.round;
  if (!round || !['preview', 'cast', 'record'].includes(S.room.phase)) return null;
  const { lanes, myLines } = cueLanes(round, d.pid);
  const take = S.rec.take;
  const score = take?.vad && S.rec.roundId === round.id ? scoreTake(myLines, take.vad.segs.map(([a, b]) => [a + round.clip.start, b + round.clip.start])) : null;
  return { lanes, myLines, score, anyLines: lanes.some((l) => l.segs.length || l.soft.length), parts: splitParts(myLines, round.clip) };
}

let cueView = null; // last drawn time window, to turn taps into times
function drawCues(cv) {
  const round = S.room?.round;
  if (!round) return;
  const d = derive();
  const { lanes } = cueLanes(round, d.pid);
  const full = round.clip;
  const rec = S.rec;
  let t = null;
  let mode = 'whole';
  let voice = null;
  let voiceColor;
  let sel = null;
  let missed = null;
  const st = sceneTime();
  if (cv.dataset.mode === 'mark' || S.ui.practice) {
    if (st) {
      t = st.t;
      mode = 'scroll';
    }
  } else if (['countdown', 'recording'].includes(rec.state)) {
    t = stage.time();
    mode = 'scroll';
  } else if (['listening', 'hearing', 'replaying'].includes(rec.state)) {
    t = stage.time();
  } else if (cv.dataset.mode === 'group' && sameVideo(stage.clip, full) && ['playing', 'paused'].includes(stage.state)) {
    t = stage.time();
  }
  if (rec.state === 'recording' && rec.live) {
    voice = { levels: rec.live, start: full.start };
    voiceColor = '#ff6b5e';
  } else if (rec.take?.vad && ['review', 'listening', 'done', 'lines', 'hearing', 'replaying'].includes(rec.state)) {
    voice = { levels: rec.take.vad.levels, start: full.start };
  }
  if (rec.state === 'review') {
    sel = S.ui.sel;
    missed = S.cue?.score?.missed.map((m) => [m.s, m.e]) || null;
  }
  if (rec.lines && rec.inLines && ['lines', 'hearing', 'replaying'].includes(rec.state)) {
    const p = rec.lines.parts[rec.lines.i];
    sel = { s: p.a, e: p.b };
  }
  if (rec.punch && ['countdown', 'recording'].includes(rec.state)) sel = { s: rec.punch.range.start, e: rec.punch.range.end };
  if (cv.dataset.mode === 'group' && round.group) {
    const p = round.group.parts[round.group.i];
    sel = { s: p.a, e: p.b };
  }
  const sig = [lanes, t == null ? null : t.toFixed(3), mode, voice?.levels, sel?.s, sel?.e, missed?.join(), S.hold?.s, cv.clientWidth];
  if (cv === lastDraw.cv && sig.every((v, i) => v === lastDraw.sig[i])) return; // nothing moved
  lastDraw = { cv, sig };
  let shown = lanes;
  if (S.hold && st) shown = lanes.map((l) => (l.id === S.hold.c ? { ...l, segs: [...l.segs, [S.hold.s, st.t]] } : l));
  cueView = drawStrip(cv, { clip: full, t, mode, lanes: shown, voice, voiceColor, sel, missed });
}
let lastDraw = { cv: null, sig: [] };

// The words next to the strip and the badge on the video: "Your line in 2…", "🎙️ YOUR LINE".
function updateCueText() {
  const round = S.room?.round;
  const badge = document.getElementById('cue-badge');
  const next = document.getElementById('cue-next');
  let btext = '';
  let bcls = '';
  let ntext = null;
  if (round && S.session) {
    const d = derive();
    const { myLines } = cueLanes(round, d.pid);
    const rec = S.rec;
    const practicing = S.ui.practice && S.room.phase === 'record';
    const live = (rec.state === 'recording' || rec.state === 'countdown' || practicing) && sameVideo(stage.clip, round.clip);
    if (live) {
      const t = stage.time();
      if (rec.punch && rec.state !== 'idle') {
        const p = rec.punch.range;
        const line = rec.punch.line != null || !!rec.punch.group;
        if (rec.state === 'recording' && t < p.start) [btext, bcls] = [line ? `Your line in ${Math.ceil(p.start - t)}…` : `Redo starts in ${Math.ceil(p.start - t)}…`, 'soon'];
        else if (rec.state === 'recording' && t <= p.end) [btext, bcls] = [line ? '🎙️ YOUR LINE' : '🔴 Redo it now!', 'now'];
        ntext = line ? (rec.state === 'recording' && t >= p.start && t <= p.end ? '🎙️ Talk now!' : '') : 'Only the highlighted part gets replaced.';
      } else {
        const c = nextCue(t, myLines);
        if (c?.state === 'now') [btext, bcls] = ['🎙️ YOUR LINE', 'now'];
        else if (c?.state === 'soon' && c.in <= 3 && (rec.state === 'recording' || practicing)) [btext, bcls] = [`Your line in ${Math.ceil(c.in)}…`, 'soon'];
        if (!myLines.length) ntext = '';
        else if (c?.state === 'now') ntext = '🎙️ Talk now!';
        else if (c?.state === 'soon') ntext = `Your next line in ${c.in.toFixed(1)}s`;
        else ntext = "That's all your lines. Ad-lib away!";
      }
    } else if (next?.dataset.mode === 'mark') {
      const st = sceneTime();
      if (S.hold) ntext = `Marking ${round.characters.find((c) => c.id === S.hold.c)?.name || ''}… let go when they stop.`;
      else if (!st) ntext = d.playsHere ? '▶ Play the scene, then hold a name while they talk.' : 'Waiting for the scene to play on the main screen…';
      else if (!st.playing) ntext = 'Play the scene, then hold a name while they talk.';
      else ntext = 'Hold a name for as long as that character talks.';
    }
  }
  if (badge) {
    if (badge.textContent !== btext) badge.textContent = btext;
    const cls = `cue-badge ${bcls}`;
    if (badge.className !== cls) badge.className = cls;
    badge.hidden = !btext;
  }
  if (next && next.dataset.live && ntext !== null && next.textContent !== ntext) next.textContent = ntext;
}

function selectAround(t) {
  const round = S.room?.round;
  if (!round || S.rec.state !== 'review') return;
  const full = round.clip;
  const d = derive();
  const { myLines } = cueLanes(round, d.pid);
  const hit = (segs) => segs.find(([a, b]) => t >= a - 0.3 && t <= b + 0.3);
  const voiced = (S.rec.take?.vad?.segs || []).map(([a, b]) => [a + full.start, b + full.start]);
  const seg = hit(myLines) || hit(voiced) || [t - 1.5, t + 1.5];
  S.ui.sel = { s: Math.max(full.start, seg[0]), e: Math.min(full.end, seg[1]) };
  render();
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
  'toggle-recording': () => act('settings', { recording: RECORDING_MODES[(RECORDING_MODES.indexOf(S.room.settings.recording) + 1) % RECORDING_MODES.length] }),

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
  'rec-punch': () => {
    const round = S.room?.round;
    const sel = S.ui.sel;
    if (!round || !sel || S.rec.state !== 'review') return;
    const full = round.clip;
    const start = Math.max(full.start, sel.s - 0.25);
    const end = Math.min(full.end, sel.e + 0.35);
    const lead = Math.max(full.start, start - 3); // a few seconds of run-up before the part
    S.rec.soloRound = round.id;
    recArm({ range: { start, end }, stageClip: { ...full, start: lead, end: Math.min(full.end, end + 0.5) } });
  },
  'rec-listen-part': () => recListen(S.ui.sel),
  'sel-line': (arg) => {
    const [a, b] = String(arg).split(':').map(Number);
    if (Number.isFinite(a) && Number.isFinite(b)) S.ui.sel = { s: a, e: b };
    render();
  },
  'sel-clear': () => {
    S.ui.sel = null;
    render();
  },
  'rec-fix': () => {
    const rec = S.rec;
    if (rec.state !== 'done' || !rec.saved) return;
    Object.assign(rec, { state: 'review', take: rec.saved, fixing: true });
    act('recStatus', { status: 'review', roundId: rec.roundId }).then((res) => {
      if (res.error && rec.fixing && rec.state === 'review') {
        // Someone else started recording first: stay saved.
        Object.assign(rec, { state: 'done', fixing: false });
        render();
      }
    });
    render();
    const clip = S.room.round.clip;
    stage.load(clip, { muted: true, autoplay: false, bounded: true, captions: false }).catch(() => {});
  },
  'rec-keep-saved': () => {
    const rec = S.rec;
    if (!rec.fixing) return;
    if (rec.state === 'listening') recStopListen();
    Object.assign(rec, { state: 'done', take: rec.saved, fixing: false });
    S.ui.sel = null;
    act('recStatus', { status: 'waiting', roundId: rec.roundId }); // the server keeps the saved take
    render();
  },
  'lines-start': () => linesStart(),
  'line-hear': () => lineHear(),
  'line-rec': () => lineRec(),
  'line-play': () => linePlay(),
  'line-stop': () => lineStop(),
  'line-next': () => lineNext(),
  'line-go': (i) => lineGo(Number(i)),
  'line-finish': () => lineFinish(),
  'lines-back': () => linesBack(),
  'g-ready': () => groupArm(),
  'g-hear': () => {
    unlockAudio();
    act('gHear');
  },
  'g-replay': () => {
    unlockAudio();
    act('gReplay');
  },
  'g-stop': () => act('gStop'),
  'g-next': () => act('gNext'),
  'g-go': (i) => act('gGo', { i: Number(i) }),
  'clear-marks': () => {
    if (confirm('Clear the lines you marked for this scene?')) act('clearMarks');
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
  practice: (arg) => {
    unlockAudio();
    S.ui.practiceSound = arg === 'sound';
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

// ---- marking lines: hold a character's name while they talk
const MARK_LAG = 0.25; // people press a moment after a voice starts, and let go a moment after it stops

document.addEventListener('pointerdown', (e) => {
  const el = e.target.closest?.('[data-hold]');
  if (!el) return;
  e.preventDefault();
  const st = sceneTime();
  if (!st || !st.playing) {
    toast('Play the scene first, then hold a name while they talk.');
    return;
  }
  S.hold = { c: el.dataset.hold, s: st.t, at: Date.now() };
  el.classList.add('holding');
  try {
    navigator.vibrate?.(15);
  } catch {}
});

function endHold() {
  const h = S.hold;
  if (!h) return;
  S.hold = null;
  document.querySelectorAll('.hold.holding').forEach((b) => b.classList.remove('holding'));
  const st = sceneTime();
  const round = S.room?.round;
  if (!round) return;
  // If the scene ended (or stopped) while you were holding, the line runs to where it stopped.
  let end = st?.t;
  if (end == null || end < h.s) end = Math.min(round.clip.end, h.s + (Date.now() - h.at) / 1000);
  const s = h.s - MARK_LAG;
  const e = Math.min(round.clip.end, end - MARK_LAG + (end >= round.clip.end - 0.05 ? MARK_LAG : 0));
  if (e - s < 0.15) {
    if (Date.now() - h.at < 300) toast('Keep holding the name for as long as they talk.');
    return;
  }
  const m = { roundId: round.id, c: h.c, s, e };
  S.pending.push(m);
  render();
  act('mark', { c: m.c, s: m.s, e: m.e }).finally(() => {
    S.pending = S.pending.filter((x) => x !== m);
    render();
  });
}
document.addEventListener('pointerup', endHold);
document.addEventListener('pointercancel', endHold);
document.addEventListener('contextmenu', (e) => {
  if (e.target.closest?.('[data-hold]')) e.preventDefault();
});

// Tap the cue track while reviewing to pick a part to redo.
document.addEventListener('click', (e) => {
  const cv = e.target.closest?.('#cue-strip[data-mode="review"]');
  if (!cv || !cueView) return;
  const r = cv.getBoundingClientRect();
  const f = Math.max(0, Math.min(1, (((e.clientX - r.left) / r.width) * cueView.W - cueView.x0) / (cueView.W - cueView.x0)));
  selectAround(cueView.v0 + f * (cueView.v1 - cueView.v0));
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
  if (rec.state === 'recording' && rec.mic && stage.state === 'playing') {
    const t = stage.time();
    rec.mic.mark(t);
    const full = S.room?.round?.clip;
    if (rec.live && full && (!rec.punch || (t >= rec.punch.range.start && t <= rec.punch.range.end))) {
      const i = Math.floor((t - full.start) / BUCKET);
      if (i >= 0 && i < rec.live.length) rec.live[i] = Math.max(rec.live[i], Math.min(1, rec.mic.level * 1.6));
    }
  }
  const cv = document.getElementById('cue-strip');
  if (cv) drawCues(cv);
  updateCueText();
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
  // Other people's takes are drawn on the cue track while recording.
  if (r.phase === 'record' && r.round && !d.isScreen) for (const [pid, t] of Object.entries(r.round.takes)) if (pid !== d.pid) takeVad(t.url);
  if (!wantAll && !forBacking) return;
  for (const round of rounds) {
    for (const [pid, t] of Object.entries(round.takes)) if (pid !== d.pid) loadTake(t.url).catch(() => {});
  }
}

socket.on('clock', (c) => {
  S.clock = c;
});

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

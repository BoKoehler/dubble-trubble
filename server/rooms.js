// Room + game state machine. All state lives in memory; recorded takes live on disk
// (one folder per room) and are deleted when the room ends.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O (they look like 1 and 0)
const COLORS = ['#FF5A4E', '#FFC63B', '#3DD6A3', '#4DA3FF', '#B47CFF', '#FF7AC6', '#FF9F43', '#7BE0F0', '#C6F04D', '#E8DCCB'];

export const LIMITS = {
  maxPlayers: 10,
  maxCharacters: 10,
  maxHistory: 8,
  minClip: 3,
  maxClip: 180, // seconds
  maxRooms: 300,
  maxLines: 600, // marked lines per scene
  maxLinesEach: 250,
};

const IDLE_MS = 20 * 60 * 1000; // empty room lifetime
const MAX_AGE_MS = 12 * 60 * 60 * 1000;
const HOST_GRACE_MS = 45 * 1000; // host away this long -> next player becomes host
const TOGETHER_COUNTDOWN_MS = 4500;
const GROUP_COUNTDOWN_MS = 3000;
const CHUNK_S = 5; // scenes with no marked lines are split into parts this long
export const RECORDING_MODES = ['lines', 'group', 'turns', 'together'];

/** Sort, join pieces closer than `gap` seconds (same as the client's cue track). */
function mergeSegs(segs, gap = 0.35, minLen = 0.15) {
  const sorted = segs.filter(([a, b]) => b > a).map(([a, b]) => [a, b]).sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const seg of sorted) {
    const last = out[out.length - 1];
    if (last && seg[0] <= last[1] + gap) last[1] = Math.max(last[1], seg[1]);
    else out.push(seg);
  }
  return out.filter(([a, b]) => b - a >= minLen);
}
const r2 = (v) => Math.round(v * 100) / 100;

/**
 * The parts of a scene for line-by-line-as-a-group: every marked line of a cast character,
 * plus ~5 s chunks (voiced together) for anyone whose character has no marked lines.
 * Each part keeps a slightly padded range a..b of the recording, never past halfway to
 * the same performers' next or previous part.
 */
export function groupParts(round) {
  const { clip, cast } = round;
  const parts = [];
  const marked = new Set();
  for (const c of round.characters) {
    const pids = c.playerIds.filter((pid) => cast.includes(pid));
    if (!pids.length) continue;
    const segs = mergeSegs(round.lines.filter((l) => l.c === c.id).map((l) => [l.s, l.e]));
    if (segs.length) marked.add(c.id);
    for (const [s, e] of segs) parts.push({ s, e, c: c.id, pids });
  }
  const unmarked = cast.filter((pid) => {
    const mine = round.characters.filter((c) => c.playerIds.includes(pid));
    return !mine.length || mine.some((c) => !marked.has(c.id));
  });
  if (unmarked.length) {
    const len = clip.end - clip.start;
    const n = Math.max(1, Math.round(len / CHUNK_S));
    for (let k = 0; k < n; k++) parts.push({ s: clip.start + (len * k) / n, e: clip.start + (len * (k + 1)) / n, c: null, pids: unmarked });
  }
  parts.sort((x, y) => x.s - y.s || x.e - y.e);
  const keyOf = (p) => p.c || '*';
  return parts.map((p, i) => {
    const same = parts.filter((q) => keyOf(q) === keyOf(p));
    const k = same.indexOf(p);
    const prev = same[k - 1];
    const next = same[k + 1];
    const chunk = !p.c;
    const a = Math.max(clip.start, chunk ? p.s : p.s - 0.3, prev ? (prev.e + p.s) / 2 : -Infinity);
    const b = Math.min(clip.end, chunk ? p.e : p.e + 0.4, next ? (p.e + next.s) / 2 : Infinity);
    return { n: i, s: r2(p.s), e: r2(p.e), a: r2(a), b: r2(b), c: p.c, pids: p.pids };
  });
}

const rand = (bytes) => crypto.randomBytes(bytes).toString('hex');

export function cleanName(name) {
  return String(name || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 16);
}

function cleanText(s, max) {
  return String(s || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function num(n) {
  const v = Number(n);
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : NaN;
}

export function sanitizeClip(c) {
  if (!c || typeof c !== 'object') return null;
  const start = num(c.start);
  const end = num(c.end);
  if (!(start >= 0) || !(end > start)) return null;
  const len = end - start;
  if (len < LIMITS.minClip || len > LIMITS.maxClip + 0.5) return null;
  const title = cleanText(c.title, 120) || 'Untitled scene';
  if (c.source === 'youtube') {
    if (!/^[A-Za-z0-9_-]{11}$/.test(String(c.videoId || ''))) return null;
    return {
      source: 'youtube',
      videoId: c.videoId,
      title,
      start,
      end,
      thumb: `https://i.ytimg.com/vi/${c.videoId}/mqdefault.jpg`,
    };
  }
  if (c.source === 'file') {
    let url;
    try {
      url = new URL(String(c.url || ''));
    } catch {
      return null;
    }
    if (!/^https?:$/.test(url.protocol) || url.href.length > 1000) return null;
    return { source: 'file', url: url.href, title, start, end, thumb: null };
  }
  return null;
}

function sanitizeCharacters(list) {
  if (!Array.isArray(list)) return null;
  const names = list.map((n) => cleanText(n, 24)).filter(Boolean).slice(0, LIMITS.maxCharacters);
  return names.length ? names : null;
}

export class RoomManager {
  constructor(io, { dataDir }) {
    this.io = io;
    this.dataDir = dataDir;
    this.rooms = new Map();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.mkdirSync(dataDir, { recursive: true });
    setInterval(() => this.sweep(), 60 * 1000).unref();
  }

  create() {
    if (this.rooms.size >= LIMITS.maxRooms) return null;
    let code;
    do {
      code = Array.from({ length: 4 }, () => CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)]).join('');
    } while (this.rooms.has(code));
    const room = new Room(this, code);
    this.rooms.set(code, room);
    return room;
  }

  get(code) {
    return this.rooms.get(String(code || '').trim().toUpperCase());
  }

  sweep() {
    const now = Date.now();
    for (const room of this.rooms.values()) {
      const empty = !room.anyoneConnected();
      if ((empty && now - room.lastActive > IDLE_MS) || now - room.createdAt > MAX_AGE_MS) {
        this.destroy(room);
      }
    }
  }

  destroy(room) {
    room.dispose();
    this.rooms.delete(room.code);
  }
}

export class Room {
  constructor(mgr, code) {
    this.mgr = mgr;
    this.io = mgr.io;
    this.code = code;
    this.dir = path.join(mgr.dataDir, code);
    fs.mkdirSync(this.dir, { recursive: true });
    this.createdAt = Date.now();
    this.lastActive = Date.now();
    this.players = new Map(); // id -> player
    this.screens = new Set(); // socket ids of TV screens
    this.hostId = null;
    this.settings = { playback: 'screen', recording: 'lines' };
    this.phase = 'lobby';
    this.picking = false;
    this.round = null;
    this.history = []; // rounds that reached the premiere
    this.premiere = null; // { roundId, playId }
    this.seq = 0;
    this.hostTimer = null;
    this.pending = false;
  }

  get channel() {
    return `room:${this.code}`;
  }

  anyoneConnected() {
    if (this.screens.size) return true;
    for (const p of this.players.values()) if (p.connected) return true;
    return false;
  }

  touch() {
    this.lastActive = Date.now();
  }

  // ---------- players ----------

  addPlayer(rawName) {
    const name = cleanName(rawName);
    if (!name) return { error: 'Pick a name first.' };
    // Same name as someone who dropped off? Treat it as them coming back on a new device.
    for (const p of this.players.values()) {
      if (p.name.toLowerCase() === name.toLowerCase()) {
        if (!p.connected) return { player: p };
        return { error: 'Someone in this room already has that name.' };
      }
    }
    if (this.players.size >= LIMITS.maxPlayers) return { error: 'This room is full.' };
    const used = new Set([...this.players.values()].map((p) => p.color));
    const color = COLORS.find((c) => !used.has(c)) || COLORS[this.players.size % COLORS.length];
    const player = {
      id: rand(5),
      token: rand(16),
      name,
      color,
      joinedAt: Date.now(),
      sockets: new Set(),
      connected: false,
      reacts: [],
    };
    this.players.set(player.id, player);
    if (!this.hostId) this.hostId = player.id;
    this.touch();
    this.changed();
    return { player };
  }

  attach(player, socket) {
    player.sockets.add(socket.id);
    player.connected = true;
    socket.join(this.channel);
    if (player.id === this.hostId) clearTimeout(this.hostTimer);
    this.touch();
    this.changed();
  }

  attachScreen(socket) {
    this.screens.add(socket.id);
    socket.join(this.channel);
    this.touch();
    this.changed();
  }

  detach(socket) {
    socket.leave(this.channel);
    if (this.screens.delete(socket.id)) {
      this.changed();
      return;
    }
    const player = this.players.get(socket.data.playerId);
    if (!player) return;
    player.sockets.delete(socket.id);
    player.connected = player.sockets.size > 0;
    if (!player.connected) {
      this.touch();
      const r = this.round;
      if (this.phase === 'record' && r && r.takes[player.id] && r.status[player.id] !== 'done' && this.settings.recording !== 'group') {
        r.status[player.id] = 'done';
        this.checkRecordDone();
      }
      this.checkGroupTake();
      this.maybeStartGroup();
      if (player.id === this.hostId) {
        clearTimeout(this.hostTimer);
        this.hostTimer = setTimeout(() => this.migrateHost(), HOST_GRACE_MS);
      }
      this.maybeStartTogether();
    }
    this.changed();
  }

  migrateHost() {
    const host = this.players.get(this.hostId);
    if (host && host.connected) return;
    const next = [...this.players.values()].filter((p) => p.connected).sort((a, b) => a.joinedAt - b.joinedAt)[0];
    if (next) {
      this.hostId = next.id;
      this.picking = false;
      this.changed();
    }
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    for (const sid of p.sockets) {
      const s = this.io.sockets.sockets.get(sid);
      if (s) {
        s.leave(this.channel);
        s.data = {};
        s.emit('kicked');
      }
    }
    this.players.delete(id);
    if (this.round) {
      for (const c of this.round.characters) c.playerIds = c.playerIds.filter((x) => x !== id);
      if (this.round.group) for (const p of this.round.group.parts) p.pids = p.pids.filter((x) => x !== id);
      this.round.watched.delete(id);
      if (this.round.cast.includes(id) && !this.round.takes[id]) {
        this.round.status[id] = 'skipped';
      }
    }
    if (this.hostId === id) {
      this.hostId = null;
      const next = [...this.players.values()].sort((a, b) => (b.connected - a.connected) || (a.joinedAt - b.joinedAt))[0];
      this.hostId = next ? next.id : null;
    }
    if (this.phase === 'record') {
      this.maybeStartTogether();
      this.checkRecordDone();
    }
    this.changed();
  }

  // ---------- rounds ----------

  newRound(clip, characterNames) {
    return {
      id: rand(4),
      clip,
      characters: characterNames.map((name, i) => ({ id: `c${i}`, name, playerIds: [] })),
      watched: new Set(),
      previewNo: 1,
      cast: [],
      order: [],
      status: {},
      recAt: {},
      takes: {},
      goAt: null,
      lines: [], // { c: character id, s, e: video seconds, by: player id } marked while watching
      createdAt: Date.now(),
    };
  }

  discardRoundFiles(round) {
    if (!round) return;
    for (const t of Object.values(round.takes)) {
      fs.rm(path.join(this.dir, t.file), { force: true }, () => {});
    }
  }

  roundById(id) {
    if (this.round && this.round.id === id) return this.round;
    return this.history.find((r) => r.id === id) || null;
  }

  connectedIds() {
    return [...this.players.values()].filter((p) => p.connected).sort((a, b) => a.joinedAt - b.joinedAt).map((p) => p.id);
  }

  computeOrder(round) {
    const order = [];
    for (const c of round.characters) for (const pid of c.playerIds) if (round.cast.includes(pid) && !order.includes(pid)) order.push(pid);
    for (const pid of round.cast) if (!order.includes(pid)) order.push(pid);
    return order;
  }

  currentTurn(round) {
    if (!round || this.settings.recording !== 'turns') return null;
    return round.order.find((pid) => !['done', 'skipped'].includes(round.status[pid])) || null;
  }

  maybeStartTogether() {
    const r = this.round;
    if (this.phase !== 'record' || !r || this.settings.recording !== 'together' || r.goAt) return;
    // Someone fixing a take they already saved doesn't hold up the group.
    const live = r.cast.filter((pid) => this.players.get(pid)?.connected && !['done', 'skipped'].includes(r.status[pid]) && !r.takes[pid]);
    if (live.length && live.every((pid) => r.status[pid] === 'ready')) {
      r.goAt = Date.now() + TOGETHER_COUNTDOWN_MS;
    }
  }

  // ---------- line by line, as a group ----------

  /** Everyone voicing the current part is ready (or the host says go): start the take. */
  maybeStartGroup(force = false) {
    const r = this.round;
    const g = r?.group;
    if (this.phase !== 'record' || !g || g.step === 'rec') return;
    const part = g.parts[g.i];
    const live = part.pids.filter((pid) => r.cast.includes(pid) && this.players.get(pid)?.connected && r.status[pid] !== 'skipped');
    const ready = live.filter((pid) => r.status[pid] === 'ready');
    if (!ready.length || (!force && ready.length < live.length)) return;
    g.step = 'rec';
    g.recId = ++this.seq;
    g.playId = ++this.seq;
    g.goAt = Date.now() + GROUP_COUNTDOWN_MS;
    g.takers = ready;
    g.got = {};
    clearTimeout(this.groupTimer);
    clearTimeout(this.groupPlayTimer);
    // If a phone never reports back (frozen, lost signal), don't leave everyone stuck.
    const waitMs = GROUP_COUNTDOWN_MS + (part.b - part.a + 6) * 1000 + 30000;
    const recId = g.recId;
    this.groupTimer = setTimeout(() => {
      if (this.round !== r || r.group?.recId !== recId || r.group.step !== 'rec') return;
      for (const pid of g.takers) if (!(pid in g.got)) {
        g.got[pid] = false;
        if (['ready', 'recording'].includes(r.status[pid])) r.status[pid] = 'waiting';
      }
      this.checkGroupTake();
      this.changed();
    }, waitMs);
  }

  /** The main screen finished playing the line (or the replay): back to waiting. */
  groupEnded(playId) {
    const g = this.round?.group;
    if (this.phase !== 'record' || !g || !['hear', 'replay'].includes(g.step) || g.playId !== playId) return;
    clearTimeout(this.groupPlayTimer);
    g.step = 'idle';
    g.playId = ++this.seq;
    this.changed();
  }

  /** If the main screen never says the line finished playing (closed, stuck on "tap to hear"), move on anyway. */
  groupPlayWatch() {
    clearTimeout(this.groupPlayTimer);
    const r = this.round;
    const g = r?.group;
    if (!g || !['hear', 'replay'].includes(g.step)) return;
    const p = g.parts[g.i];
    const len = g.step === 'hear' ? p.e - p.s + 1.5 : p.b - p.a + 2.1;
    const playId = g.playId;
    this.groupPlayTimer = setTimeout(() => this.groupEnded(playId), (len + 25) * 1000);
  }

  /** All the takers' pieces are in (or they dropped out): play the part back for everyone. */
  checkGroupTake() {
    const r = this.round;
    const g = r?.group;
    if (this.phase !== 'record' || !g || g.step !== 'rec') return;
    const pending = g.takers.filter((pid) => !(pid in g.got) && this.players.get(pid)?.connected && r.status[pid] !== 'skipped');
    if (pending.length) return;
    clearTimeout(this.groupTimer);
    clearTimeout(this.groupPlayTimer);
    const any = g.takers.some((pid) => g.got[pid] === true);
    if (any) g.done[g.i] = true;
    g.step = any ? 'replay' : 'idle';
    g.goAt = null;
    g.playId = ++this.seq;
    this.groupPlayWatch();
  }

  groupMove(i) {
    const r = this.round;
    const g = r.group;
    g.i = i;
    g.step = 'idle';
    g.playId = ++this.seq;
    for (const pid of r.cast) if (r.status[pid] === 'ready') r.status[pid] = 'waiting';
  }

  finishGroup() {
    const r = this.round;
    if (!Object.keys(r.takes).length) return 'Nobody has recorded a line yet.';
    clearTimeout(this.groupTimer);
    clearTimeout(this.groupPlayTimer);
    r.group.step = 'idle';
    for (const pid of r.cast) r.status[pid] = r.takes[pid] ? 'done' : 'skipped';
    this.checkRecordDone();
    return null;
  }

  canAcceptPiece(pid, roundId, recId) {
    const r = this.round;
    if (!r || r.id !== roundId || this.phase !== 'record') return 'That scene is over.';
    const g = r.group;
    if (!g || g.step !== 'rec' || String(g.recId) !== String(recId)) return 'That line has moved on.';
    if (!g.takers.includes(pid) || pid in g.got) return "That wasn't your line.";
    return null;
  }

  addPiece(pid, file, duration) {
    const r = this.round;
    const old = r.takes[pid];
    if (old) fs.rm(path.join(this.dir, old.file), { force: true }, () => {});
    r.takes[pid] = { file, duration, v: ++this.seq };
    r.group.got[pid] = true;
    if (['ready', 'recording'].includes(r.status[pid])) r.status[pid] = 'waiting';
    this.touch();
    this.checkGroupTake();
    this.changed();
  }

  checkRecordDone() {
    const r = this.round;
    if (this.phase !== 'record' || !r) return;
    if (r.cast.every((pid) => ['done', 'skipped'].includes(r.status[pid]))) {
      if (Object.keys(r.takes).length) this.beginPremiere();
    }
  }

  beginPremiere() {
    const r = this.round;
    if (!r) return;
    clearTimeout(this.groupTimer);
    clearTimeout(this.groupPlayTimer);
    if (r.group) r.group.step = 'idle';
    this.phase = 'premiere';
    if (!this.history.includes(r)) {
      this.history.push(r);
      while (this.history.length > LIMITS.maxHistory) this.discardRoundFiles(this.history.shift());
    }
    this.premiere = { roundId: r.id, playId: ++this.seq };
  }

  canAcceptTake(pid, roundId) {
    const r = this.round;
    if (!r || r.id !== roundId) return 'That scene is over.';
    if (this.phase !== 'record') return 'Recording is closed for this scene.';
    if (!r.cast.includes(pid)) return "You're not in this scene's cast.";
    return null;
  }

  addTake(pid, file, duration) {
    const r = this.round;
    const old = r.takes[pid];
    if (old) fs.rm(path.join(this.dir, old.file), { force: true }, () => {});
    r.takes[pid] = { file, duration, v: ++this.seq };
    r.status[pid] = 'done';
    this.touch();
    this.maybeStartTogether();
    this.checkRecordDone();
    this.changed();
  }

  // ---------- actions from clients ----------

  act(playerId, a) {
    if (!a || typeof a !== 'object') return 'Bad request.';
    const player = this.players.get(playerId);
    if (!player) return 'You are not in this room.';
    const isHost = playerId === this.hostId;
    const r = this.round;
    const hostOnly = () => (isHost ? null : 'Only the host can do that.');
    this.touch();

    switch (a.type) {
      case 'settings': {
        const e = hostOnly();
        if (e) return e;
        if (a.playback && ['screen', 'all'].includes(a.playback)) this.settings.playback = a.playback;
        if (a.recording && RECORDING_MODES.includes(a.recording)) {
          if (this.phase === 'record') return "Can't change that mid-recording.";
          this.settings.recording = a.recording;
        }
        break;
      }
      case 'picking': {
        const e = hostOnly();
        if (e) return e;
        this.picking = !!a.on;
        break;
      }
      case 'chooseClip': {
        const e = hostOnly();
        if (e) return e;
        if (this.phase !== 'lobby') return 'Finish this scene first.';
        const clip = sanitizeClip(a.clip);
        if (!clip) return `That clip doesn't work. Keep it between ${LIMITS.minClip} and ${LIMITS.maxClip} seconds.`;
        const names = sanitizeCharacters(a.characters) || ['Character 1', 'Character 2'];
        if (r && !this.history.includes(r)) this.discardRoundFiles(r);
        this.round = this.newRound(clip, names);
        this.phase = 'preview';
        this.picking = false;
        this.premiere = null;
        break;
      }
      case 'replayPreview': {
        const e = hostOnly();
        if (e) return e;
        if (this.phase !== 'preview' || !r) return 'Not watching a preview right now.';
        r.previewNo++;
        break;
      }
      case 'watched': {
        if (this.phase !== 'preview' || !r) return null;
        r.watched.add(playerId);
        break;
      }
      case 'toCast': {
        const e = hostOnly();
        if (e) return e;
        if (this.phase !== 'preview' || !r) return 'Pick a scene first.';
        this.phase = 'cast';
        break;
      }
      case 'backToPreview': {
        const e = hostOnly();
        if (e) return e;
        if (this.phase !== 'cast' || !r) return null;
        this.phase = 'preview';
        r.previewNo++;
        break;
      }
      case 'claim': {
        if (!r || !['preview', 'cast'].includes(this.phase)) return 'Roles are locked.';
        const c = r.characters.find((x) => x.id === a.charId);
        if (!c) return 'No such character.';
        if (c.playerIds.includes(playerId)) c.playerIds = c.playerIds.filter((x) => x !== playerId);
        else c.playerIds.push(playerId);
        break;
      }
      case 'shuffleRoles': {
        const e = hostOnly();
        if (e) return e;
        if (!r || !['preview', 'cast'].includes(this.phase)) return 'Roles are locked.';
        const ids = this.connectedIds();
        for (let i = ids.length - 1; i > 0; i--) {
          const j = crypto.randomInt(i + 1);
          [ids[i], ids[j]] = [ids[j], ids[i]];
        }
        r.characters.forEach((c, i) => {
          c.playerIds = ids.length ? [ids[i % ids.length]] : [];
        });
        break;
      }
      case 'editCharacters': {
        const e = hostOnly();
        if (e) return e;
        if (!r || !['preview', 'cast'].includes(this.phase)) return 'Roles are locked.';
        const names = sanitizeCharacters(a.characters);
        if (!names) return 'Add at least one character.';
        // Match old characters by name (so removing one doesn't shift everyone's roles and lines),
        // else by position (a rename).
        const used = new Set();
        const idMap = {};
        r.characters = names.map((name, i) => {
          let old = r.characters.find((c) => !used.has(c) && c.name === name);
          if (!old && r.characters[i] && !used.has(r.characters[i]) && !names.includes(r.characters[i].name)) old = r.characters[i];
          if (old) {
            used.add(old);
            idMap[old.id] = `c${i}`;
          }
          return { id: `c${i}`, name, playerIds: old?.playerIds || [] };
        });
        r.lines = r.lines.filter((l) => idMap[l.c]).map((l) => ({ ...l, c: idMap[l.c] }));
        break;
      }
      case 'startRecording': {
        const e = hostOnly();
        if (e) return e;
        if (!r || this.phase !== 'cast') return 'Cast the roles first.';
        r.cast = this.connectedIds();
        if (!r.cast.length) return 'Nobody is here to record.';
        r.status = Object.fromEntries(r.cast.map((pid) => [pid, 'waiting']));
        r.recAt = {};
        r.order = this.computeOrder(r);
        r.goAt = null;
        r.group = this.settings.recording === 'group' ? { parts: groupParts(r), i: 0, step: 'idle', recId: 0, playId: ++this.seq, goAt: null, takers: [], got: {} } : null;
        if (r.group) r.group.done = r.group.parts.map(() => false);
        this.phase = 'record';
        break;
      }
      case 'recStatus': {
        if (this.phase !== 'record' || !r || !r.cast.includes(playerId)) return null;
        if (a.roundId && a.roundId !== r.id) return null;
        if (!['waiting', 'ready', 'recording', 'review'].includes(a.status)) return 'Bad status.';
        if (r.status[playerId] === 'skipped') return 'The host skipped you for this scene.';
        const g = r.group;
        if (g) {
          // Line by line as a group: only the people voicing the current line get ready.
          if (a.status === 'review') return null;
          if (a.status === 'ready' && (g.step === 'rec' || !g.parts[g.i].pids.includes(playerId))) return g.step === 'rec' ? 'Wait until this take is done.' : "It's not your line.";
          r.status[playerId] = a.status;
          if (a.status === 'waiting' && g.step === 'rec' && g.takers.includes(playerId) && !(playerId in g.got)) g.got[playerId] = false;
          this.checkGroupTake();
          this.maybeStartGroup();
          break;
        }
        // Reopening a saved take to fix it waits while someone else is mid-take (their mic would hear you).
        if (r.status[playerId] === 'done' && a.status !== 'waiting' && this.settings.recording === 'turns') {
          const busy = r.cast.find((pid) => pid !== playerId && ['ready', 'recording'].includes(r.status[pid]));
          if (busy) return `Wait until ${this.players.get(busy)?.name || 'they'} finishes recording.`;
        }
        // Backing out of a redo keeps the take that was already saved.
        r.status[playerId] = a.status === 'waiting' && r.takes[playerId] ? 'done' : a.status;
        if (a.status === 'recording') r.recAt[playerId] = Date.now();
        this.maybeStartTogether();
        this.checkRecordDone();
        break;
      }
      case 'goNow': {
        const e = hostOnly();
        if (e) return e;
        if (this.phase !== 'record' || !r) return null;
        if (r.group) {
          this.maybeStartGroup(true);
          break;
        }
        if (this.settings.recording !== 'together') return null;
        if (!r.goAt || r.goAt < Date.now() - 2000) r.goAt = Date.now() + TOGETHER_COUNTDOWN_MS;
        break;
      }
      case 'gHear':
      case 'gReplay':
      case 'gStop': {
        const g = r?.group;
        if (this.phase !== 'record' || !g) return null;
        if (!isHost && !r.cast.includes(playerId)) return null;
        if (g.step === 'rec') return 'Wait until the take is done.';
        if (a.type === 'gReplay' && !g.done[g.i]) return 'Nobody has recorded this line yet.';
        g.step = a.type === 'gHear' ? 'hear' : a.type === 'gReplay' ? 'replay' : 'idle';
        g.playId = ++this.seq;
        this.groupPlayWatch();
        break;
      }
      case 'gGo':
      case 'gNext': {
        const e = hostOnly();
        if (e) return e;
        const g = r?.group;
        if (this.phase !== 'record' || !g) return null;
        if (g.step === 'rec') return 'Wait until the take is done.';
        const i = a.type === 'gNext' ? g.i + 1 : Math.round(Number(a.i));
        if (a.type === 'gNext' && i >= g.parts.length) {
          const err = this.finishGroup();
          if (err) return err;
          break;
        }
        if (!(i >= 0 && i < g.parts.length)) return null;
        this.groupMove(i);
        break;
      }
      case 'skip': {
        const e = hostOnly();
        if (e) return e;
        if (this.phase !== 'record' || !r || !r.cast.includes(a.playerId)) return null;
        if (r.status[a.playerId] !== 'done') r.status[a.playerId] = 'skipped';
        this.maybeStartTogether();
        this.checkGroupTake();
        this.maybeStartGroup();
        this.checkRecordDone();
        if (this.phase === 'record' && r.cast.every((pid) => r.status[pid] === 'skipped')) {
          this.changed();
          return 'Everyone is skipped. Tap Undo on someone, or start a new scene.';
        }
        break;
      }
      case 'unskip': {
        const e = hostOnly();
        if (e) return e;
        if (this.phase !== 'record' || !r || r.status[a.playerId] !== 'skipped') return null;
        r.status[a.playerId] = 'waiting';
        break;
      }
      case 'startPremiere': {
        const e = hostOnly();
        if (e) return e;
        if (this.phase !== 'record' || !r) return null;
        if (!Object.keys(r.takes).length) return 'No takes recorded yet.';
        this.beginPremiere();
        break;
      }
      case 'replay': {
        const e = hostOnly();
        if (e) return e;
        if (this.phase !== 'premiere' || !this.premiere) return null;
        this.premiere.playId = ++this.seq;
        break;
      }
      case 'rewatch': {
        const e = hostOnly();
        if (e) return e;
        const past = this.history.find((x) => x.id === a.roundId);
        if (!past) return 'That scene is gone.';
        if (this.phase === 'record') return 'Finish recording first.';
        this.phase = 'premiere';
        this.premiere = { roundId: past.id, playId: ++this.seq };
        break;
      }
      case 'nextScene': {
        const e = hostOnly();
        if (e) return e;
        clearTimeout(this.groupTimer);
        clearTimeout(this.groupPlayTimer);
        if (r && !this.history.includes(r)) this.discardRoundFiles(r);
        this.round = null;
        this.premiere = null;
        this.phase = 'lobby';
        break;
      }
      case 'kick': {
        const e = hostOnly();
        if (e) return e;
        if (a.playerId === playerId) return "You can't kick yourself.";
        this.removePlayer(a.playerId);
        return null;
      }
      case 'makeHost': {
        const e = hostOnly();
        if (e) return e;
        const p = this.players.get(a.playerId);
        if (!p) return 'No such player.';
        if (!p.connected) return `${p.name} isn't connected right now.`;
        this.hostId = p.id;
        this.picking = false;
        break;
      }
      case 'mark': {
        // "This character is talking from s to e", marked by holding their name while watching.
        if (!r || !['preview', 'cast', 'record'].includes(this.phase)) return null;
        const c = r.characters.find((x) => x.id === a.c);
        if (!c) return null;
        const s = Math.max(r.clip.start, num(a.s));
        const e = Math.min(r.clip.end, num(a.e));
        if (!Number.isFinite(s) || !Number.isFinite(e) || e - s < 0.1 || e - s > 30) return null;
        if (r.lines.length >= LIMITS.maxLines || r.lines.filter((l) => l.by === playerId).length >= LIMITS.maxLinesEach) {
          return 'That scene has a lot of marked lines already. Clear yours to start over.';
        }
        r.lines.push({ c: c.id, s, e, by: playerId });
        break;
      }
      case 'clearMarks': {
        if (!r) return null;
        r.lines = r.lines.filter((l) => l.by !== playerId);
        break;
      }
      case 'react': {
        const now = Date.now();
        player.reacts = player.reacts.filter((t) => now - t < 3000);
        if (player.reacts.length >= 8) return null;
        player.reacts.push(now);
        const emoji = String(a.emoji || '').slice(0, 8);
        if (!['😂', '🔥', '💀', '👏', '😭', '🤯', '❤️', '🍅'].includes(emoji)) return null;
        this.io.to(this.channel).emit('react', { emoji, playerId, color: player.color, name: player.name });
        return null;
      }
      default:
        return 'Unknown action.';
    }
    this.changed();
    return null;
  }

  // ---------- snapshots ----------

  publicRound(r) {
    if (!r) return null;
    const takes = {};
    for (const [pid, t] of Object.entries(r.takes)) {
      takes[pid] = { url: `/takes/${this.code}/${t.file}`, duration: t.duration, v: t.v };
    }
    return {
      id: r.id,
      clip: r.clip,
      characters: r.characters,
      watched: [...r.watched],
      previewNo: r.previewNo,
      cast: r.cast,
      order: r.order,
      turn: this.round === r ? this.currentTurn(r) : null,
      status: r.status,
      recAt: r.recAt,
      takes,
      goAt: r.goAt,
      lines: r.lines,
      group: r.group
        ? { parts: r.group.parts, i: r.group.i, step: r.group.step, recId: r.group.recId, playId: r.group.playId, goAt: r.group.goAt, takers: r.group.takers, got: Object.keys(r.group.got), done: r.group.done }
        : null,
    };
  }

  snapshot() {
    const pr = this.premiere ? this.roundById(this.premiere.roundId) : null;
    return {
      code: this.code,
      phase: this.phase,
      hostId: this.hostId,
      picking: this.picking,
      settings: this.settings,
      players: [...this.players.values()]
        .sort((a, b) => a.joinedAt - b.joinedAt)
        .map((p) => ({ id: p.id, name: p.name, color: p.color, connected: p.connected })),
      screenCount: this.screens.size,
      round: this.publicRound(this.round),
      premiere: this.premiere && pr ? { roundId: pr.id, playId: this.premiere.playId, round: this.publicRound(pr) } : null,
      history: this.history
        .map((r) => ({
          id: r.id,
          title: r.clip.title,
          thumb: r.clip.thumb,
          cast: r.characters.map((c) => ({ name: c.name, playerIds: c.playerIds })),
        }))
        .reverse(),
      serverTime: Date.now(),
    };
  }

  // Coalesce several changes in one tick into one broadcast.
  changed() {
    if (this.pending) return;
    this.pending = true;
    queueMicrotask(() => {
      this.pending = false;
      if (this.mgr.rooms.get(this.code) !== this) return;
      this.io.to(this.channel).emit('state', this.snapshot());
    });
  }

  dispose() {
    clearTimeout(this.hostTimer);
    clearTimeout(this.groupTimer);
    clearTimeout(this.groupPlayTimer);
    this.io.to(this.channel).emit('roomClosed');
    this.io.in(this.channel).socketsLeave(this.channel);
    fs.rm(this.dir, { recursive: true, force: true }, () => {});
  }
}

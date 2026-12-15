import express from 'express';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import QRCode from 'qrcode';
import { RoomManager, cleanName } from './rooms.js';
import { searchEnabled, searchYouTube } from './youtube.js';
import { readPcm16, wavBuffer, splicePcm } from './wav.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(os.tmpdir(), 'dubble-trouble-takes');

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 64 * 1024,
  pingInterval: 10000,
  pingTimeout: 20000,
});
const rooms = new RoomManager(io, { dataDir: DATA_DIR });

// Behind Render's proxy every connection comes from the proxy, so use the original
// client address it passes along (first entry of X-Forwarded-For) for rate limits.
function clientIp(headers, fallback) {
  const xff = String(headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xff || fallback || 'unknown';
}

const reply = (ack, data) => {
  if (typeof ack === 'function') ack(data);
};

// ---------- tiny per-IP rate limiter ----------
const buckets = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  const b = buckets.get(key) || [];
  const recent = b.filter((t) => now - t < windowMs);
  recent.push(now);
  buckets.set(key, recent);
  return recent.length > max;
}
setInterval(() => buckets.clear(), 10 * 60 * 1000).unref();

// ---------- HTTP ----------

app.get('/healthz', (_req, res) => res.json({ ok: true, rooms: rooms.rooms.size }));

app.get('/api/config', (_req, res) => {
  res.json({ search: searchEnabled() });
});

app.get('/api/search', async (req, res) => {
  if (!searchEnabled()) return res.status(503).json({ error: 'Search is not set up on this server yet.' });
  if (limited(`search:${clientIp(req.headers, req.ip)}`, 30, 60 * 1000)) return res.status(429).json({ error: 'Slow down a bit.' });
  try {
    const results = await searchYouTube(req.query.q);
    res.json({ results });
  } catch (err) {
    res.status(502).json({ error: err.message || 'Search failed.' });
  }
});

app.get('/api/qr', async (req, res) => {
  const text = String(req.query.d || '').slice(0, 300);
  if (!text) return res.status(400).end();
  try {
    const svg = await QRCode.toString(text, {
      type: 'svg',
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#16110EFF', light: '#FFF7EAFF' },
    });
    res.type('image/svg+xml').set('Cache-Control', 'public, max-age=86400').send(svg);
  } catch {
    res.status(500).end();
  }
});

function parseWav(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let off = 12;
  let fmt = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') {
      fmt = {
        format: buf.readUInt16LE(off + 8),
        channels: buf.readUInt16LE(off + 10),
        sampleRate: buf.readUInt32LE(off + 12),
        bits: buf.readUInt16LE(off + 22),
      };
    } else if (id === 'data' && fmt) {
      const bytesPerSec = fmt.sampleRate * fmt.channels * (fmt.bits / 8);
      if (fmt.format !== 1 || !bytesPerSec) return null;
      return { duration: Math.min(size, buf.length - off - 8) / bytesPerSec };
    }
    off += 8 + size + (size % 2);
  }
  return null;
}

app.post(
  '/api/rooms/:code/takes',
  express.raw({ type: () => true, limit: '16mb' }),
  async (req, res) => {
    const room = rooms.get(req.params.code);
    if (!room) return res.status(404).json({ error: 'Room not found.' });
    const pid = String(req.get('x-player-id') || '');
    const token = String(req.get('x-player-token') || '');
    const roundId = String(req.get('x-round-id') || '');
    const player = room.players.get(pid);
    if (!player || player.token !== token) return res.status(403).json({ error: 'Not allowed.' });
    const info = parseWav(req.body);
    if (!info || info.duration > 200) return res.status(400).json({ error: "That recording didn't come through right." });
    const problem = room.canAcceptTake(pid, roundId);
    if (problem) return res.status(409).json({ error: problem });
    const file = `${roundId}-${pid}-${crypto.randomBytes(6).toString('hex')}.wav`;
    try {
      await fs.writeFile(path.join(room.dir, file), req.body);
    } catch {
      return res.status(500).json({ error: 'Could not save your take. Try again.' });
    }
    // Recheck: the scene may have moved on while the file was being written.
    if (room.canAcceptTake(pid, roundId)) {
      fs.rm(path.join(room.dir, file), { force: true }).catch(() => {});
      return res.status(409).json({ error: 'Recording closed while uploading.' });
    }
    room.addTake(pid, file, Math.round(info.duration * 100) / 100);
    res.json({ ok: true });
  },
);

// ---- line by line as a group: one line at a time is patched into the player's take

app.post(
  '/api/rooms/:code/pieces',
  express.raw({ type: () => true, limit: '8mb' }),
  async (req, res) => {
    const room = rooms.get(req.params.code);
    if (!room) return res.status(404).json({ error: 'Room not found.' });
    const pid = String(req.get('x-player-id') || '');
    const token = String(req.get('x-player-token') || '');
    const roundId = String(req.get('x-round-id') || '');
    const recId = String(req.get('x-rec-id') || '');
    const at = Number(req.get('x-at'));
    const player = room.players.get(pid);
    if (!player || player.token !== token) return res.status(403).json({ error: 'Not allowed.' });
    const piece = readPcm16(req.body);
    if (!piece || !piece.data.length || piece.data.length / piece.rate > 60 || !(at >= 0)) {
      return res.status(400).json({ error: "That recording didn't come through right." });
    }
    const problem = room.canAcceptPiece(pid, roundId, recId);
    if (problem) return res.status(409).json({ error: problem });
    const r = room.round;
    const total = Math.max(1, Math.round((r.clip.end - r.clip.start) * piece.rate));
    const start = Math.round(at * piece.rate);
    if (start >= total) return res.status(400).json({ error: "That line isn't in the scene." });
    let base = new Int16Array(total);
    const old = r.takes[pid];
    if (old) {
      try {
        const prev = readPcm16(await fs.readFile(path.join(room.dir, old.file)));
        if (prev && prev.rate === piece.rate) base.set(prev.data.subarray(0, total));
      } catch {}
    }
    base = splicePcm(base, piece.data, start, piece.rate);
    const file = `${roundId}-${pid}-${crypto.randomBytes(6).toString('hex')}.wav`;
    try {
      await fs.writeFile(path.join(room.dir, file), wavBuffer(piece.rate, base));
    } catch {
      return res.status(500).json({ error: 'Could not save that line. Try again.' });
    }
    if (room.canAcceptPiece(pid, roundId, recId)) {
      fs.rm(path.join(room.dir, file), { force: true }).catch(() => {});
      return res.status(409).json({ error: 'That line moved on while uploading.' });
    }
    room.addPiece(pid, file, Math.round((total / piece.rate) * 100) / 100);
    res.json({ ok: true });
  },
);

app.get('/takes/:code/:file', (req, res) => {
  const room = rooms.get(req.params.code);
  const file = req.params.file;
  if (!room || !/^[a-f0-9]+-[a-f0-9]+-[a-f0-9]+\.wav$/.test(file)) return res.status(404).end();
  res.sendFile(path.join(room.dir, file), {
    maxAge: '1h',
    headers: { 'Content-Type': 'audio/wav' },
  }, (err) => {
    if (err && !res.headersSent) res.status(404).end();
  });
});

app.use(
  express.static(PUBLIC_DIR, {
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html') || filePath.endsWith('.webmanifest')) res.set('Cache-Control', 'no-cache');
      else if (/\.(woff2|png|svg)$/.test(filePath)) res.set('Cache-Control', 'public, max-age=604800');
      else res.set('Cache-Control', 'no-cache');
    },
  }),
);
app.get(/^\/(join|tv)(\/.*)?$/, (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));

// ---------- realtime ----------

function unbind(socket) {
  const { code } = socket.data || {};
  if (!code) return;
  const room = rooms.get(code);
  if (room) room.detach(socket);
  socket.data = {};
}

function bindPlayer(socket, room, player) {
  unbind(socket);
  socket.data = { code: room.code, playerId: player.id, kind: 'player' };
  room.attach(player, socket);
}

io.on('connection', (socket) => {
  socket.data = {};
  const ip = clientIp(socket.handshake.headers, socket.handshake.address);

  socket.on('time', (_payload, ack) => reply(ack, Date.now()));

  socket.on('create', (payload, ack) => {
    if (limited(`create:${ip}`, 12, 60 * 1000)) return reply(ack, { error: 'Too many rooms. Wait a minute.' });
    const name = cleanName(payload?.name);
    if (!name) return reply(ack, { error: 'Pick a name first.' });
    const room = rooms.create();
    if (!room) return reply(ack, { error: 'The server is full right now. Try again soon.' });
    const { player, error } = room.addPlayer(name);
    if (error) return reply(ack, { error });
    bindPlayer(socket, room, player);
    reply(ack, { ok: true, code: room.code, playerId: player.id, token: player.token });
  });

  socket.on('join', (payload, ack) => {
    if (limited(`join:${ip}`, 30, 60 * 1000)) return reply(ack, { error: 'Too many tries. Wait a minute.' });
    const room = rooms.get(payload?.code);
    if (!room) return reply(ack, { error: "Couldn't find that room code." });
    const { player, error } = room.addPlayer(payload?.name);
    if (error) return reply(ack, { error });
    bindPlayer(socket, room, player);
    reply(ack, { ok: true, code: room.code, playerId: player.id, token: player.token });
  });

  socket.on('resume', (payload, ack) => {
    const room = rooms.get(payload?.code);
    const player = room?.players.get(payload?.playerId);
    if (!room || !player || player.token !== payload?.token) return reply(ack, { error: 'That game has ended.' });
    bindPlayer(socket, room, player);
    reply(ack, { ok: true, code: room.code, playerId: player.id, token: player.token });
  });

  socket.on('screen', (payload, ack) => {
    const room = rooms.get(payload?.code);
    if (!room) return reply(ack, { error: "Couldn't find that room code." });
    unbind(socket);
    socket.data = { code: room.code, kind: 'screen' };
    room.attachScreen(socket);
    reply(ack, { ok: true, code: room.code });
  });

  socket.on('leave', (_payload, ack) => {
    const { code, playerId, kind } = socket.data || {};
    const room = rooms.get(code);
    if (room && kind === 'player' && playerId) {
      unbind(socket);
      room.removePlayer(playerId);
      if (!room.players.size && !room.screens.size) rooms.destroy(room);
    } else {
      unbind(socket);
    }
    reply(ack, { ok: true });
  });

  socket.on('sync', (_payload, ack) => {
    const room = rooms.get(socket.data?.code);
    if (!room) return reply(ack, { error: 'gone' });
    reply(ack, { ok: true });
    socket.emit('state', room.snapshot());
  });

  // The main screen shares where the preview is, so phones that aren't playing it
  // can still mark lines against the right moment of the scene.
  socket.on('clock', (p) => {
    const { code, playerId, kind } = socket.data || {};
    const room = rooms.get(code);
    if (!room || !room.round || room.phase !== 'preview' || p?.roundId !== room.round.id) return;
    if (!(kind === 'screen' || (kind === 'player' && playerId === room.hostId))) return;
    if (limited(`clock:${socket.id}`, 12, 1000)) return;
    const t = Number(p.t);
    const at = Number(p.at);
    if (!Number.isFinite(t) || !Number.isFinite(at)) return;
    socket.to(room.channel).emit('clock', { roundId: room.round.id, playing: !!p.playing, t, at });
  });

  // The main screen finished playing a line in "line by line, together".
  socket.on('gEnded', (p) => {
    const { code, playerId, kind } = socket.data || {};
    const room = rooms.get(code);
    if (!room || !room.round || p?.roundId !== room.round.id) return;
    if (!(kind === 'screen' || (kind === 'player' && playerId === room.hostId))) return;
    if (limited(`gEnded:${socket.id}`, 10, 1000)) return;
    room.groupEnded(Number(p.playId));
  });

  socket.on('act', (payload, ack) => {
    const { code, playerId, kind } = socket.data || {};
    const room = rooms.get(code);
    if (!room || kind !== 'player') return reply(ack, { error: 'You are not in a game.' });
    const error = room.act(playerId, payload);
    reply(ack, error ? { error } : { ok: true });
  });

  socket.on('disconnect', () => unbind(socket));
});

server.listen(PORT, () => {
  console.log(`Dubble Trouble is running on http://localhost:${PORT}`);
  console.log(searchEnabled() ? 'YouTube search: on' : 'YouTube search: off (set YOUTUBE_API_KEY to turn it on)');
});

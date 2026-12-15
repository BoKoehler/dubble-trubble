// Socket connection, server clock sync, and the saved session (so a phone that locks or
// reloads drops straight back into its game).

const SESSION_KEY = 'dt.session';
const NAME_KEY = 'dt.name';

// Default transports: starts on HTTP long-polling and upgrades to WebSocket, so it still
// connects on networks that block WebSockets.
export const socket = window.io();

let clockOffset = 0;
export const serverNow = () => Date.now() + clockOffset;
export const toLocalTime = (serverMs) => serverMs - clockOffset;

export function call(event, payload, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let done = false;
    const t = setTimeout(() => {
      if (!done) {
        done = true;
        resolve({ error: "Can't reach the game server. Check your connection.", timeout: true });
      }
    }, timeoutMs);
    socket.emit(event, payload, (res) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      resolve(res || {});
    });
  });
}

export async function syncClock() {
  const samples = [];
  for (let i = 0; i < 5; i++) {
    const t0 = Date.now();
    const res = await call('time', null, 3000);
    const t1 = Date.now();
    if (typeof res === 'number') samples.push({ rtt: t1 - t0, off: res - (t0 + t1) / 2 });
    await new Promise((r) => setTimeout(r, 60));
  }
  if (samples.length) {
    samples.sort((a, b) => a.rtt - b.rtt);
    clockOffset = samples[0].off;
  }
}

export function loadSession() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
  } catch {
    return null;
  }
}

export function saveSession(s) {
  try {
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  } catch {}
}

export function savedName() {
  try {
    return localStorage.getItem(NAME_KEY) || '';
  } catch {
    return '';
  }
}

export function saveName(n) {
  try {
    localStorage.setItem(NAME_KEY, n);
  } catch {}
}

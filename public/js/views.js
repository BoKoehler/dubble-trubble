// Pure HTML builders for every screen. app.js owns state and behavior.
import { IDEAS, QUICK_SEARCHES } from './ideas.js';

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function fmt(t, tenths = false) {
  if (!Number.isFinite(t) || t < 0) t = 0;
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  const ss = tenths ? s.toFixed(1).padStart(4, '0') : String(Math.floor(s)).padStart(2, '0');
  return `${m}:${ss}`;
}

const REACTIONS = ['😂', '🔥', '💀', '👏', '😭', '🤯', '❤️', '🍅'];

const STATUS = {
  waiting: { icon: '⏳', label: 'Not ready' },
  ready: { icon: '✋', label: 'Ready' },
  recording: { icon: '🔴', label: 'Recording' },
  review: { icon: '👂', label: 'Reviewing' },
  done: { icon: '✅', label: 'Take saved' },
  skipped: { icon: '⏭️', label: 'Skipped' },
};

export function avatar(p, size = '') {
  if (!p) return '';
  const initial = [...(p.name || '?')][0].toUpperCase();
  return `<span class="av ${size} ${p.connected === false ? 'away' : ''}" style="--c:${esc(p.color)}" aria-hidden="true">${esc(initial)}</span>`;
}

const playerById = (room, id) => room.players.find((p) => p.id === id);
const nameOf = (room, id) => playerById(room, id)?.name || 'Someone';

function rolesOf(round, pid) {
  return round.characters.filter((c) => c.playerIds.includes(pid)).map((c) => c.name);
}

export const REC_MODES = {
  lines: ['🎯 Line by line', 'Each of you does your own lines on your own phone: hear it, record it, redo it till it’s perfect.'],
  group: ['👥 Line by line, together', 'The scene goes one line at a time for everyone, and each line replays on the main screen.'],
  turns: ['🎙️ Whole scene, take turns', 'One at a time, hearing the earlier takes.'],
  together: ['👯 Whole scene, all at once', 'Everyone records at the same moment. Best remote or with earbuds.'],
};
const recLabel = (r) => (REC_MODES[r.settings.recording] || REC_MODES.lines)[0];

/** Who's on a line in "line by line, together": "Hero (Sam)" or "Everyone together (Sam & Jo)". */
export function partWho(room, round, p) {
  const names = p.pids.map((id) => nameOf(room, id));
  const who = names.length > 3 ? 'everyone' : names.join(' & ') || 'nobody';
  return p.c ? `${round.characters.find((c) => c.id === p.c)?.name || '?'} (${who})` : `Everyone together (${who})`;
}

function rolesText(round, pid) {
  const r = rolesOf(round, pid);
  return r.length ? r.join(' & ') : 'extras & sound effects';
}

function btn(label, act, { cls = '', arg = '', disabled = false, attrs = '' } = {}) {
  return `<button type="button" class="btn ${cls}" data-act="${act}"${arg !== '' ? ` data-arg="${esc(arg)}"` : ''}${disabled ? ' disabled' : ''} ${attrs}>${label}</button>`;
}

// ---------------------------------------------------------------- home

export function home(S) {
  const h = S.home;
  const tabs = [
    ['host', 'Host'],
    ['join', 'Join'],
    ['tv', 'TV screen'],
  ];
  let body = '';
  if (h.tab === 'host') {
    body = `
      <form data-submit="host" class="stack">
        <label class="field"><span>Your name</span>
          <input data-model="home.name" value="${esc(h.name)}" maxlength="16" autocomplete="nickname" placeholder="e.g. Sam" enterkeyhint="go"></label>
        <button class="btn primary big" type="submit" ${h.busy ? 'disabled' : ''}>🎬 Start a party</button>
        <p class="hint">You'll get a room code. Friends open this site on their phones and type it in.</p>
      </form>`;
  } else if (h.tab === 'join') {
    body = `
      <form data-submit="join" class="stack">
        <label class="field"><span>Room code</span>
          <input data-model="home.code" value="${esc(h.code)}" maxlength="4" autocapitalize="characters" autocomplete="off" spellcheck="false" class="code-input" placeholder="ABCD"></label>
        <label class="field"><span>Your name</span>
          <input data-model="home.name" value="${esc(h.name)}" maxlength="16" autocomplete="nickname" placeholder="e.g. Sam" enterkeyhint="go"></label>
        <button class="btn primary big" type="submit" ${h.busy ? 'disabled' : ''}>🎤 Join the party</button>
      </form>`;
  } else {
    body = `
      <form data-submit="tv" class="stack">
        <label class="field"><span>Room code</span>
          <input data-model="home.code" value="${esc(h.code)}" maxlength="4" autocapitalize="characters" autocomplete="off" spellcheck="false" class="code-input" placeholder="ABCD"></label>
        <button class="btn primary big" type="submit" ${h.busy ? 'disabled' : ''}>📺 Use this as the TV screen</button>
        <p class="hint">Optional. Open this on a TV, laptop or tablet so everyone in the room can watch on one big screen. Nobody plays on this device.</p>
      </form>`;
  }
  return `
    <div class="home">
      <div class="logo" aria-label="Dubble Trouble">
        <div class="onair">ON AIR</div>
        <h1><span>DUBBLE</span><span>TROUBLE</span></h1>
        <p class="tag">Mute a movie scene. Voice it with your friends. Watch the premiere.</p>
      </div>
      <div class="card">
        <div class="seg" role="tablist">
          ${tabs.map(([k, l]) => `<button role="tab" class="${h.tab === k ? 'on' : ''}" data-act="home-tab" data-arg="${k}">${l}</button>`).join('')}
        </div>
        ${h.error ? `<div class="error">${esc(h.error)}</div>` : ''}
        ${body}
      </div>
      <ol class="how">
        <li><b>Pick a scene</b> from YouTube.</li>
        <li><b>Watch it</b> once with the real sound.</li>
        <li><b>Grab a character</b> and record it, line by line.</li>
        <li><b>Premiere!</b> Watch everyone's voices together.</li>
      </ol>
    </div>`;
}

// ---------------------------------------------------------------- shared bits

function topbar(S, d) {
  const r = S.room;
  return `
    <div class="topbar">
      <div class="brand-mini">DUBBLE<b>TROUBLE</b></div>
      <div class="top-right">
        ${S.conn !== 'online' ? '<span class="pill warn">Reconnecting…</span>' : ''}
        <button class="code-chip" data-act="invite" aria-label="Invite friends">ROOM <b>${esc(r.code)}</b></button>
        <button class="icon-btn" data-act="menu" aria-label="Menu">⋯</button>
      </div>
    </div>
    ${S.ui.menu ? menu(S, d) : ''}`;
}

function menu(S, d) {
  return `
    <div class="menu card">
      ${btn('📤 Invite friends', 'invite', { cls: 'ghost' })}
      ${btn('🔄 Reload', 'reload', { cls: 'ghost' })}
      ${btn(d.isScreen ? '📺 Disconnect TV' : '🚪 Leave game', 'leave', { cls: 'ghost danger' })}
    </div>`;
}

function playersList(S, d, { statuses = null, manage = false } = {}) {
  const r = S.room;
  return `
    <ul class="players">
      ${r.players
        .map((p) => {
          const st = statuses ? STATUS[statuses[p.id]] : null;
          const host = p.id === r.hostId ? '<span class="crown" title="Host">👑</span>' : '';
          const you = p.id === d.pid ? '<span class="you">you</span>' : '';
          const tools =
            manage && d.isHost && p.id !== d.pid
              ? `<span class="tools">${btn('👑', 'make-host', { cls: 'mini ghost', arg: p.id, attrs: 'aria-label="Make host"' })}${btn('✕', 'kick', { cls: 'mini ghost', arg: p.id, attrs: 'aria-label="Remove"' })}</span>`
              : '';
          return `<li class="${p.connected ? '' : 'away'}">${avatar(p)}<span class="pname">${esc(p.name)}</span>${host}${you}
            ${st ? `<span class="status" title="${st.label}">${st.icon}</span>` : ''}${!p.connected ? '<span class="pill">away</span>' : ''}${tools}</li>`;
        })
        .join('')}
    </ul>`;
}

function characterChips(round, room) {
  return `<div class="chips">${round.characters
    .map((c) => {
      const who = c.playerIds.map((id) => playerById(room, id)).filter(Boolean);
      return `<span class="chip">${esc(c.name)}${who.length ? ` · ${who.map((p) => avatar(p, 'xs')).join('')}` : ''}</span>`;
    })
    .join('')}</div>`;
}

function history(S, d) {
  const r = S.room;
  if (!r.history.length) return '';
  return `
    <section>
      <h3>🎞️ Tonight's dubs</h3>
      <ul class="reel">
        ${r.history
          .map(
            (h) => `<li>
              ${h.thumb ? `<img src="${esc(h.thumb)}" alt="" loading="lazy">` : '<div class="thumb-ph">🎬</div>'}
              <div><b>${esc(h.title)}</b><small>${h.cast
                .map((c) => `${esc(c.name)}: ${c.playerIds.map((id) => esc(nameOf(r, id))).join(', ') || '—'}`)
                .join(' · ')}</small></div>
              ${d.isHost ? btn('▶', 'rewatch', { cls: 'mini', arg: h.id, attrs: 'aria-label="Watch again"' }) : ''}
            </li>`,
          )
          .join('')}
      </ul>
    </section>`;
}

function settingsCard(S, d) {
  const st = S.room.settings;
  const opt = (key, val, title, sub) =>
    `<button class="opt ${st[key] === val ? 'on' : ''}" data-act="set-${key}" data-arg="${val}" ${!d.isHost ? 'disabled' : ''}>
      <b>${title}</b><small>${sub}</small></button>`;
  return `
    <section class="card">
      <h3>Where do we watch?</h3>
      <div class="opts">
        ${opt('playback', 'screen', '📺 One main screen', S.room.screenCount ? 'The TV screen plays everything' : "The host's phone plays everything (or add a TV)")}
        ${opt('playback', 'all', '📱 Every phone', 'For playing remotely, like on a call')}
      </div>
      <h3>How do we record?</h3>
      <div class="opts">
        ${Object.entries(REC_MODES).map(([k, [title, sub]]) => opt('recording', k, title, sub)).join('')}
      </div>
    </section>`;
}

// ---------------------------------------------------------------- lobby

function lobby(S, d) {
  const r = S.room;
  const host = playerById(r, r.hostId);
  const joinUrl = `${location.host}`;
  return `
    <section class="lobby-hero">
      <div class="label">Room code</div>
      <div class="big-code">${esc(r.code)}</div>
      <p class="hint">Friends go to <b>${esc(joinUrl)}</b> and enter the code.</p>
      <div class="row center">
        ${btn('📤 Invite', 'invite', { cls: 'small' })}
        ${btn(S.ui.qr ? 'Hide QR' : '🔳 Show QR', 'toggle-qr', { cls: 'small ghost' })}
      </div>
      ${S.ui.qr ? `<img class="qr" alt="QR code to join" src="/api/qr?d=${encodeURIComponent(d.joinLink)}">` : ''}
    </section>
    <section>
      <h3>Players (${r.players.length})</h3>
      ${playersList(S, d, { manage: true })}
      ${r.screenCount ? `<p class="hint">📺 TV screen connected${r.screenCount > 1 ? ` (${r.screenCount})` : ''}.</p>` : ''}
    </section>
    ${d.isHost ? settingsCard(S, d) : ''}
    <div class="cta">
      ${
        d.isHost
          ? btn('🎬 Choose a scene', 'open-picker', { cls: 'primary big' })
          : `<div class="waiting">${r.picking ? `🎬 <b>${esc(host?.name)}</b> is picking a scene…` : `Waiting for <b>${esc(host?.name || 'the host')}</b> to pick a scene…`}</div>`
      }
    </div>
    ${!d.isHost ? `<p class="hint center">${r.settings.playback === 'all' ? '📱 Every phone plays the video' : '📺 One main screen plays the video'} · ${recLabel(r)}</p>` : ''}
    ${history(S, d)}
    ${d.isHost && !r.screenCount ? '<p class="tip">💡 Got a TV or laptop? Open this site on it, tap <b>TV screen</b> and enter the code. Everyone watches there.</p>' : ''}`;
}

// ---------------------------------------------------------------- picker (host)

function picker(S) {
  const p = S.picker;
  if (p.draft) return draftEditor(S);
  const tabs = [
    ['ideas', '💡 Ideas'],
    ['search', '🔎 Search'],
    ['link', '🔗 Paste link'],
  ];
  let body = '';
  if (p.tab === 'ideas') {
    body = `
      <p class="hint">Famous scenes that are great to dub. Tap one to find it${S.config.search ? '' : ' on YouTube'}.</p>
      <ul class="ideas">
        ${IDEAS.map(
          (idea, i) => `<li><button class="idea" data-act="idea" data-arg="${i}">
            <span class="em">${idea.emoji}</span><span><b>${esc(idea.title)}</b><small>${idea.characters.map(esc).join(' · ')}</small></span></button></li>`,
        ).join('')}
      </ul>`;
  } else if (p.tab === 'search') {
    if (!S.config.search) {
      body = `
        <div class="note">
          <p><b>In-game search isn't switched on yet.</b> Whoever runs the server can add a free YouTube key (see the setup guide).</p>
          <p>For now: find a clip on YouTube, tap <b>Share → Copy link</b>, then paste it in the <b>Paste link</b> tab.</p>
        </div>
        <form data-submit="open-yt" class="row">
          <input data-model="picker.query" value="${esc(p.query)}" placeholder="What scene?" enterkeyhint="search">
          <button class="btn" type="submit">Open YouTube ↗</button>
        </form>`;
    } else {
      body = `
        <form data-submit="search" class="row">
          <input data-model="picker.query" value="${esc(p.query)}" placeholder="Movie, show, scene…" enterkeyhint="search" type="search">
          <button class="btn primary" type="submit">Search</button>
        </form>
        ${p.idea ? `<p class="hint">Characters ready: ${p.idea.characters.map(esc).join(', ')}</p>` : ''}
        <p class="hint"><span class="cc-badge">CC</span> means the clip has subtitles, which show while you record so you know when to talk.</p>
        <div class="chips scroll">${QUICK_SEARCHES.map((q, i) => `<button class="chip btnish" data-act="quick" data-arg="${i}">${esc(q.label)}</button>`).join('')}</div>
        ${p.loading ? '<div class="loading">Searching…</div>' : ''}
        ${p.error ? `<div class="error">${esc(p.error)}</div>` : ''}
        <ul class="results">
          ${(p.results || [])
            .map(
              (v, i) => `<li><button class="result" data-act="pick-result" data-arg="${i}">
                <span class="thumb"><img src="${esc(v.thumb)}" alt="" loading="lazy"><i>${fmt(v.duration)}</i></span>
                <span class="meta"><b>${esc(v.title)}</b><small>${esc(v.channel)}</small>${v.cc ? '<span class="cc-badge" title="Has subtitles">CC</span>' : ''}</span></button></li>`,
            )
            .join('')}
        </ul>
        ${p.results && !p.results.length && !p.loading ? '<p class="hint">No clips found. Try other words.</p>' : ''}`;
    }
  } else {
    body = `
      <form data-submit="load-link" class="stack">
        <label class="field"><span>YouTube link</span>
          <input data-model="picker.link" value="${esc(p.link)}" placeholder="https://youtu.be/…" inputmode="url" autocomplete="off" enterkeyhint="go"></label>
        <button class="btn primary" type="submit">Load clip</button>
      </form>
      ${p.error ? `<div class="error">${esc(p.error)}</div>` : ''}
      ${p.idea ? `<p class="hint">Characters ready for <b>${esc(p.idea.title)}</b>: ${p.idea.characters.map(esc).join(', ')}</p>` : ''}
      <p class="hint">Works with normal videos and Shorts. In the YouTube app tap <b>Share → Copy link</b>. A direct .mp4 link works too.</p>
      ${btn('Find a clip on YouTube ↗', 'open-yt', { cls: 'ghost' })}`;
  }
  return `
    <div class="sheet-head"><h2>Choose a scene</h2>${btn('✕', 'close-picker', { cls: 'icon-btn', attrs: 'aria-label="Close"' })}</div>
    <div class="seg">${tabs.map(([k, l]) => `<button class="${p.tab === k ? 'on' : ''}" data-act="picker-tab" data-arg="${k}">${l}</button>`).join('')}</div>
    ${body}`;
}

function draftEditor(S) {
  const p = S.picker;
  const dr = p.draft;
  const c = dr.clip;
  const hasEnd = Number.isFinite(c.end);
  const len = hasEnd ? c.end - c.start : 0;
  const tooLong = len > 180;
  const tooShort = hasEnd && len < 3;
  return `
    <div class="sheet-head">${btn('← Back', 'draft-back', { cls: 'ghost small' })}<h2>Set up the scene</h2></div>
    ${dr.error ? `<div class="error">${esc(dr.error)}</div>` : '<p class="hint">Tap ▶ on the video to watch. Then use the buttons to mark where the scene starts and ends.</p>'}
    <label class="field"><span>Scene name</span><input data-model="draft.title" value="${esc(c.title)}" maxlength="120"></label>
    <div class="trim card">
      <div class="trim-row">
        <div><small>Start</small><b>${fmt(c.start, true)}</b></div>
        <div class="trim-len ${tooLong || tooShort ? 'bad' : ''}"><small>Length</small><b>${hasEnd ? `${Math.round(len)}s` : '—'}</b></div>
        <div><small>End</small><b>${hasEnd ? fmt(c.end, true) : '—'}</b></div>
      </div>
      <div class="now">Video is at <b id="pick-now">0:00.0</b></div>
      <div class="row">
        ${btn('⏮ Start here', 'draft-start', { cls: 'small grow' })}
        ${btn('End here ⏭', 'draft-end', { cls: 'small grow' })}
      </div>
      <div class="row nudges">
        <span>Start</span>${btn('−1s', 'nudge', { cls: 'mini', arg: 'start:-1' })}${btn('+1s', 'nudge', { cls: 'mini', arg: 'start:1' })}
        <span>End</span>${btn('−1s', 'nudge', { cls: 'mini', arg: 'end:-1' })}${btn('+1s', 'nudge', { cls: 'mini', arg: 'end:1' })}
      </div>
      <div class="row nudges"><span>Length</span>${[15, 30, 45, 60, 90].map((s) => btn(`${s}s`, 'draft-len', { cls: 'mini', arg: s })).join('')}</div>
      ${tooLong ? '<p class="error small">Keep scenes under 3 minutes. 30–90 seconds is the sweet spot.</p>' : ''}
    </div>
    <h3>Characters</h3>
    <ul class="char-edit">
      ${dr.characters
        .map(
          (name, i) => `<li><input data-model="draft.char.${i}" value="${esc(name)}" maxlength="24" placeholder="Character ${i + 1}">
          ${dr.characters.length > 1 ? btn('✕', 'char-remove', { cls: 'mini ghost', arg: i, attrs: 'aria-label="Remove character"' }) : ''}</li>`,
        )
        .join('')}
    </ul>
    ${dr.characters.length < 10 ? btn('+ Add character', 'char-add', { cls: 'ghost small' }) : ''}
    <p class="hint">Tip: "Narrator" or "Background voices" make good extra roles.</p>
    <div class="cta sticky">${btn('Use this scene ▶', 'choose', { cls: 'primary big', disabled: !hasEnd || tooLong || tooShort })}</div>`;
}

// ---------------------------------------------------------------- preview

function preview(S, d) {
  const r = S.room;
  const round = r.round;
  const others = r.players.filter((p) => p.id !== r.hostId);
  const watched = others.filter((p) => round.watched.includes(p.id)).length;
  const iWatched = round.watched.includes(d.pid);
  return `
    <div class="phase-head"><span class="step">1 / 4</span><h2>Watch the scene</h2></div>
    <p class="scene-title">${esc(round.clip.title)} <small>${Math.round(round.clip.end - round.clip.start)}s</small></p>
    ${
      d.playsHere
        ? `<p class="hint">${d.isMain && r.settings.playback === 'screen' ? 'Everyone watches this screen.' : 'Watch it with the sound on.'} Notice who says what. You'll be doing the voices next!</p>`
        : `<div class="look-up">📺<b>Watch it on the main screen</b><span>Listen to who says what.</span></div>
           ${btn('Watch on my phone instead', 'watch-here', { cls: 'ghost small' })}`
    }
    ${d.pid ? markPanel(S, d, round) : `<h3>Who's in it</h3>${characterChips(round, r)}`}
    <div class="cta">
      ${
        d.isHost
          ? `${r.settings.playback === 'screen' ? btn('🔁 Replay on main screen', 'replay-preview', { cls: 'ghost' }) : ''}
             ${btn('Next: pick roles →', 'to-cast', { cls: 'primary big' })}
             ${others.length ? `<p class="hint center">${watched}/${others.length} said they've got it</p>` : ''}
             ${btn('🔄 Pick a different scene', 'scrap-scene', { cls: 'link quiet' })}`
          : iWatched
            ? `<div class="waiting">✓ Got it. Waiting for <b>${esc(nameOf(r, r.hostId))}</b>…</div>`
            : btn('✓ Got it', 'watched', { cls: 'primary big' })
      }
    </div>`;
}

// ---------------------------------------------------------------- cue track

const strip = (mode) => `<canvas id="cue-strip" class="cue-strip" data-mode="${mode}" role="img" aria-label="Cue track: who talks when"></canvas>`;
const cueNext = (mode = 'live') => `<p id="cue-next" class="cue-next" data-live="1" data-mode="${mode}"></p>`;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** One big button per character: hold it down for as long as they talk. */
function holders(S, round) {
  const lanes = S.cue?.lanes || [];
  return `<div class="holders">${round.characters
    .map((c) => {
      const ln = lanes.find((l) => l.id === c.id);
      const n = ln ? ln.segs.length : 0;
      return `<button type="button" class="hold ${S.hold?.c === c.id ? 'holding' : ''}" data-hold="${esc(c.id)}" style="--c:${esc(ln?.color || '#8a7f74')}">
        <b>${esc(c.name)}</b><small>${n ? plural(n, 'line') : 'hold while they talk'}</small></button>`;
    })
    .join('')}</div>`;
}

function markPanel(S, d, round, { intro = true } = {}) {
  const mine = round.lines.filter((l) => l.by === d.pid).length;
  return `<div class="marking">
    ${
      intro
        ? `<h3>Mark who talks when <small>optional, but it really helps</small></h3>
           <p class="hint">While the scene plays, <b>hold a character's name for as long as they talk</b>. Everyone's marks add up into a cue track that counts you in while you record.</p>`
        : ''
    }
    ${strip('mark')}
    ${cueNext('mark')}
    ${holders(S, round)}
    ${mine ? btn(`Clear my ${plural(mine, 'mark')}`, 'clear-marks', { cls: 'link quiet' }) : ''}
  </div>`;
}

/** Before recording: how many of your lines are marked, and the whole track. */
function cueSummary(S, d, round) {
  const cue = S.cue;
  if (!cue || S.ui.practice) return '';
  const roles = esc(rolesText(round, d.pid));
  if (!cue.anyLines) {
    return `<p class="cue-sum">💡 No lines marked yet. Tap <b>Practice</b> and hold your character's name whenever they talk. You'll get a cue track that counts you in.</p>`;
  }
  const first = cue.myLines[0];
  const text = first
    ? `🎯 <b>${plural(cue.myLines.length, 'line')}</b> marked for ${roles}. Your first one is at <b>${fmt(Math.round(first[0] - round.clip.start))}</b>.`
    : `Nobody marked ${roles}'s lines yet, but you can see when everyone else talks.`;
  return `<p class="cue-sum">${text}</p>${strip('live')}`;
}

function scoreLine(S, round, d) {
  const sc = S.cue?.score;
  const take = S.rec.take;
  if (take?.silent) return `<p class="score warn">🔇 We barely heard you. Is your mic blocked? Tap <b>Listen back</b> to check.</p>`;
  if (!sc) return `<p class="score">Your voice is drawn under the track. Tap any spot to redo just that part.</p>`;
  const roles = esc(rolesText(round, d.pid));
  if (sc.hit === sc.total) return `<p class="score good">🎯 You hit <b>all ${sc.total}</b> of ${roles}'s lines. Nailed it!</p>`;
  return `<p class="score">🎯 You hit <b>${sc.hit} of ${sc.total}</b> lines for ${roles}. Missed ones are outlined in red. Tap one to redo just that part.</p>`;
}

function reviewCard(S, d, round) {
  const rec = S.rec;
  const start = round.clip.start;
  const sel = S.ui.sel;
  const listening = rec.state === 'listening';
  const missed = S.cue?.score?.missed || [];
  return `<div class="rec-card"><b>${rec.fixing ? 'Fix your take' : 'How was it?'}</b>
    ${scoreLine(S, round, d)}
    ${strip('review')}
    ${
      missed.length
        ? `<div class="missed"><span>Missed:</span>${missed
            .slice(0, 10)
            .map((m) => btn(`↺ ${fmt(Math.round(m.s - start))}`, 'sel-line', { cls: 'mini ghost', arg: `${m.s}:${m.e}` }))
            .join('')}</div>`
        : ''
    }
    ${
      sel
        ? `<div class="sel-bar"><span>Part <b>${fmt(sel.s - start, true)}–${fmt(sel.e - start, true)}</b></span>
            <div class="row">
              ${listening ? btn('■ Stop', 'rec-stop-listen', { cls: 'grow small' }) : btn('▶ Play part', 'rec-listen-part', { cls: 'grow small' })}
              ${btn('↺ Redo this part', 'rec-punch', { cls: 'primary grow small', disabled: listening })}
              ${btn('✕', 'sel-clear', { cls: 'mini ghost', attrs: 'aria-label="Clear selection"' })}
            </div></div>`
        : '<p class="hint small center">Tap the track to pick a part to redo.</p>'
    }
    <div class="row">
      ${listening && !sel ? btn('■ Stop', 'rec-stop-listen', { cls: 'grow' }) : btn('▶ Listen back', 'rec-listen', { cls: 'grow', disabled: listening })}
      ${btn('↺ Redo all', 'rec-redo', { cls: 'ghost grow' })}
    </div>
    ${btn(rec.fixing ? '✓ Save the fixed take' : '✓ Use this take', 'rec-keep', { cls: 'primary big' })}
    ${rec.lines ? btn('↩ Back to my lines', 'lines-back', { cls: 'link quiet', disabled: listening }) : ''}
    ${rec.fixing ? btn('Keep my saved take', 'rec-keep-saved', { cls: 'link quiet' }) : ''}</div>`;
}

/** In take-turns mode, someone else being mid-take means you can't reopen yours yet. */
function someoneElseRecording(S, d) {
  const r = S.room;
  const round = r.round;
  return r.settings.recording === 'turns' && round.cast.some((pid) => pid !== d.pid && ['ready', 'recording'].includes(round.status[pid]));
}

// ---------------------------------------------------------------- cast

function cast(S, d) {
  const r = S.room;
  const round = r.round;
  if (S.ui.editChars) {
    return `
      <div class="phase-head"><span class="step">2 / 4</span><h2>Edit characters</h2></div>
      <ul class="char-edit">
        ${S.ui.editChars.map((n, i) => `<li><input data-model="edit.char.${i}" value="${esc(n)}" maxlength="24">${S.ui.editChars.length > 1 ? btn('✕', 'edit-remove', { cls: 'mini ghost', arg: i }) : ''}</li>`).join('')}
      </ul>
      ${S.ui.editChars.length < 10 ? btn('+ Add character', 'edit-add', { cls: 'ghost small' }) : ''}
      <div class="row">${btn('Cancel', 'edit-cancel', { cls: 'ghost grow' })}${btn('Save', 'edit-save', { cls: 'primary grow' })}</div>`;
  }
  const mine = rolesOf(round, d.pid);
  return `
    <div class="phase-head"><span class="step">2 / 4</span><h2>Pick your role</h2></div>
    <p class="hint">Tap a character to voice them. You can take more than one, and two people can share one.</p>
    <ul class="roles">
      ${round.characters
        .map((c) => {
          const who = c.playerIds.map((id) => playerById(r, id)).filter(Boolean);
          const me = c.playerIds.includes(d.pid);
          return `<li><button class="role ${me ? 'mine' : ''} ${who.length ? '' : 'open'}" data-act="claim" data-arg="${esc(c.id)}">
            <b>${esc(c.name)}</b>
            <span class="who">${who.length ? who.map((p) => `${avatar(p, 'xs')}<span>${esc(p.name)}</span>`).join('') : '<em>Open</em>'}</span>
            <span class="tick">${me ? '✓ You' : 'Tap'}</span></button></li>`;
        })
        .join('')}
    </ul>
    <p class="hint">${mine.length ? `You're voicing <b>${mine.map(esc).join(' & ')}</b>.` : "No role? You're on <b>extras & sound effects</b>. Go wild."}</p>
    <div class="cta">
      ${
        d.isHost
          ? `<div class="row">${btn('🎲 Random', 'shuffle', { cls: 'ghost grow' })}${btn('✏️ Edit', 'edit-chars', { cls: 'ghost grow' })}${btn('↩ Rewatch', 'back-preview', { cls: 'ghost grow' })}</div>
             <div class="mode-line">Recording: <button class="link" data-act="toggle-recording">${recLabel(r)} (change)</button></div>
             ${btn('🎙️ Start recording', 'start-rec', { cls: 'primary big' })}
             ${btn('🔄 Pick a different scene', 'scrap-scene', { cls: 'link quiet' })}`
          : `<div class="waiting">Waiting for <b>${esc(nameOf(r, r.hostId))}</b> to start recording…</div>`
      }
    </div>`;
}

// ---------------------------------------------------------------- record

function statusBoard(S, d) {
  const r = S.room;
  const round = r.round;
  return `
    <ul class="board">
      ${round.cast
        .map((pid) => {
          const p = playerById(r, pid);
          const st = round.status[pid] || 'waiting';
          const isTurn = round.turn === pid;
          return `<li class="${isTurn ? 'turn' : ''} st-${st}">${avatar(p || { name: '?', color: '#777' }, 'sm')}
            <span class="pname">${esc(p?.name || 'Left')}<small>${esc(rolesText(round, pid))}</small></span>
            <span class="status">${STATUS[st]?.icon || ''}</span>
            ${
              d.isHost && st !== 'done'
                ? st === 'skipped'
                  ? btn('Undo', 'unskip', { cls: 'mini ghost', arg: pid })
                  : btn('Skip', 'skip', { cls: 'mini ghost', arg: pid })
                : ''
            }</li>`;
        })
        .join('')}
    </ul>`;
}

function subsToggle(S, round) {
  if (round.clip.source !== 'youtube') return '';
  return `<label class="toggle"><input type="checkbox" data-act="toggle-subs" ${S.prefs.subs ? 'checked' : ''}><span>Show the original subtitles on the video <small>(see when people talk, without the sound)</small></span></label>`;
}

function captionNote(S, round) {
  if (round.clip.source !== 'youtube' || !S.prefs.subs) return '';
  if (S.captions === 'on') return '<p class="cc-note">💬 Subtitles show when each line is said.</p>';
  if (S.captions === 'none') return "<p class=\"cc-note\">This clip doesn't have subtitles. Watch their mouths! 👄</p>";
  return '';
}

function practice(S, d, round) {
  if (S.ui.practice) {
    return `<div class="practice on">
      <div class="row">${btn('■ Stop practice', 'stop-practice', { cls: 'ghost small' })}<span class="hint">${S.ui.practiceSound ? '🎧 With sound' : '👀 Muted'}</span></div>
      ${captionNote(S, round)}
      <p class="hint">Hold a name while that character talks to add cues for everyone.</p>
      ${markPanel(S, d, round, { intro: false })}</div>`;
  }
  const subs = round.clip.source === 'youtube' && S.prefs.subs;
  return `<div class="practice"><span class="hint">Practice run:</span>
    <div class="row">${btn(subs ? '👀 Muted + subtitles' : '👀 Muted', 'practice', { cls: 'ghost small grow' })}${btn('🎧 With sound', 'practice', { cls: 'ghost small grow', arg: 'sound' })}</div></div>`;
}

function meter() {
  return '<div class="meter" aria-hidden="true"><i id="rec-level"></i></div>';
}

function recControls(S, d) {
  const r = S.room;
  const round = r.round;
  const rec = S.rec;
  const mode = r.settings.recording;
  const roles = rolesText(round, d.pid);
  const lineTake = rec.punch && (rec.punch.line != null || rec.punch.group);
  const othersDone = Object.keys(round.takes).filter((pid) => pid !== d.pid).length;
  const backingToggle =
    othersDone > 0
      ? `<label class="toggle"><input type="checkbox" data-act="toggle-backing" ${S.ui.backing ? 'checked' : ''}><span>Hear the ${othersDone} earlier take${othersDone > 1 ? 's' : ''} while I record <small>(earbuds stop echo)</small></span></label>`
      : '';
  const myStatus = round.status[d.pid];

  if (myStatus === 'skipped') return `<div class="waiting">⏭️ The host skipped you for this scene.</div>`;
  if (round.group && ['idle', 'done'].includes(rec.state)) return groupCard(S, d, round);
  if (rec.inLines && ['lines', 'hearing', 'replaying'].includes(rec.state)) return lineCard(S, d, round);

  switch (rec.state) {
    case 'arming':
      return `<div class="rec-card"><b>Starting your mic…</b><p class="hint">If your phone asks, tap <b>Allow</b>.</p>
        ${btn('Cancel', 'rec-cancel', { cls: 'ghost small' })}</div>`;
    case 'armed': {
      if (rec.punch?.group) {
        const p = round.group?.parts[round.group.i];
        const wait = (p?.pids || []).filter((pid) => pid !== d.pid && playerById(r, pid)?.connected && round.status[pid] !== 'ready' && round.status[pid] !== 'skipped');
        return `<div class="rec-card"><b>✋ You're ready!</b><p>${wait.length ? `Waiting for ${wait.map((id) => esc(nameOf(r, id))).join(' & ')}…` : 'Starting…'} Say something to test your mic:</p>${meter()}
          ${btn('Cancel', 'rec-cancel', { cls: 'ghost small' })}</div>`;
      }
      const live = round.cast.filter((pid) => playerById(r, pid)?.connected && !['done', 'skipped'].includes(round.status[pid]) && !round.takes[pid]);
      const ready = live.filter((pid) => round.status[pid] === 'ready').length;
      return `<div class="rec-card"><b>✋ You're ready!</b><p>Waiting for everyone (${ready}/${live.length} ready). Say something to test your mic:</p>${meter()}
        ${btn('Cancel', 'rec-cancel', { cls: 'ghost small' })}</div>`;
    }
    case 'countdown':
      return `<div class="rec-card"><b>${lineTake ? 'Your line. Get ready…' : rec.punch ? 'Redoing one part. Get ready…' : 'Get ready…'}</b><p>You're <b>${esc(roles)}</b>.</p>${strip('live')}${cueNext()}${meter()}</div>`;
    case 'recording':
      return `<div class="rec-card live"><b>🔴 ${lineTake ? 'Recording your line' : rec.punch ? 'Redoing one part' : 'Recording'}. You're ${esc(roles)}</b>
        ${strip('live')}${cueNext()}
        <div class="progress"><i id="rec-progress"></i></div>${meter()}${captionNote(S, round)}
        ${btn('Stop & cancel', 'rec-cancel', { cls: 'ghost small' })}</div>`;
    case 'processing':
      return `<div class="rec-card"><b>${lineTake ? 'Got it…' : rec.base ? 'Patching it in…' : 'Cutting your take…'}</b></div>`;
    case 'review':
    case 'listening':
      return reviewCard(S, d, round);
    case 'uploading':
      return `<div class="rec-card"><b>${rec.punch?.group ? 'Sending your line…' : 'Saving your take…'}</b></div>`;
    case 'error':
      return `<div class="rec-card"><div class="error">${esc(rec.error)}</div>${btn('Try again', round.group ? 'g-ready' : 'rec-arm', { cls: 'primary big' })}</div>`;
    case 'done':
    default:
      break;
  }

  if (myStatus === 'done') {
    const canFix = rec.state === 'done' && rec.saved && !someoneElseRecording(S, d);
    return `<div class="waiting">✅ Your take is saved. Waiting for the others…</div>
      ${canFix ? `<div class="cta">${btn('✏️ Fix part of my take', 'rec-fix', { cls: 'ghost small' })}</div>` : ''}`;
  }

  if (mode === 'lines') {
    const parts = S.cue?.parts;
    const n = parts?.parts.length || 0;
    return `<div class="rec-card yourturn"><b>🎯 You're ${esc(roles)}</b>
      <p>${parts?.auto ? `No lines are marked for you, so the scene is split into <b>${plural(n, 'part')}</b> of about 5 seconds.` : `You've got <b>${plural(n, 'line')}</b>.`}
        For each one: 👂 hear the original, 🎙️ record it, and it plays straight back with your voice. Go again till it's perfect!</p>
      ${cueSummary(S, d, round)}
      ${subsToggle(S, round)}
      ${backingToggle}
      ${btn('🎬 Start, line by line', 'lines-start', { cls: 'primary big' })}
      ${btn('Record the whole scene in one go instead', 'rec-arm', { cls: 'link quiet' })}
      ${practice(S, d, round)}</div>`;
  }

  if (mode === 'turns') {
    const turn = round.turn;
    if (turn !== d.pid) {
      const ahead = round.order.slice(0, round.order.indexOf(d.pid)).filter((pid) => !['done', 'skipped'].includes(round.status[pid])).length;
      const st = round.status[turn];
      return `<div class="on-deck">
        ${st === 'recording' ? `<div class="onair-badge">ON AIR</div><b>${esc(nameOf(r, turn))}</b> is recording as ${esc(rolesText(round, turn))}.<p>Shhh! 🤫</p>` : `<b>${esc(nameOf(r, turn))}</b> is up now (${esc(rolesText(round, turn))}).`}
        <p class="hint">You're voicing <b>${esc(roles)}</b>. ${ahead > 0 ? `You're up after ${ahead} more.` : ''}</p>
        ${cueSummary(S, d, round)}
        ${practice(S, d, round)}${subsToggle(S, round)}</div>`;
    }
    return `<div class="rec-card yourturn"><b>🎙️ Your turn! You're ${esc(roles)}</b>
      <p>${noSound(S, round)} Do your character's lines when they talk. Improvise as much as you like!</p>
      ${cueSummary(S, d, round)}
      ${subsToggle(S, round)}
      ${backingToggle}
      ${btn("I'm ready, start! 🎬", 'rec-arm', { cls: 'primary big' })}
      ${practice(S, d, round)}</div>`;
  }

  // Once the group take has been triggered, anyone not in it records their part solo.
  const missed = !!round.goAt;
  return `<div class="rec-card yourturn"><b>🎙️ You're ${esc(roles)}</b>
    <p>${missed ? 'The group take already started. Record yours on your own. It all gets mixed together!' : 'Everyone records at the same moment.'} ${noSound(S, round)} Do your character's lines when they talk.</p>
    ${cueSummary(S, d, round)}
    ${subsToggle(S, round)}
    ${backingToggle}
    ${btn(missed ? 'Record my part 🎬' : "I'm ready ✋", 'rec-arm', { cls: 'primary big' })}
    ${practice(S, d, round)}</div>`;
}

/** Numbered dots, one per line: green once recorded. */
function dots(got, cur, act, enabled) {
  if (got.length < 2 || got.length > 40) return '';
  return `<div class="dots">${got
    .map(
      (g, i) =>
        `<button type="button" class="dot ${g ? 'got' : ''} ${i === cur ? 'cur' : ''}" ${enabled ? `data-act="${act}" data-arg="${i}"` : 'disabled'} aria-label="Line ${i + 1}${g ? ', recorded' : ''}">${i + 1}</button>`,
    )
    .join('')}</div>`;
}

function lineCard(S, d, round) {
  const rec = S.rec;
  const L = rec.lines;
  const p = L.parts[L.i];
  const n = L.parts.length;
  const got = L.got[L.i];
  const last = L.i === n - 1;
  const busy = rec.state !== 'lines';
  const what = L.auto ? 'part' : 'line';
  const start = round.clip.start;
  const say =
    rec.state === 'hearing'
      ? '👂 This is how the original goes…'
      : rec.state === 'replaying'
        ? '▶ Your version…'
        : got
          ? 'Happy with it? If not, go again!'
          : `👂 Hear how it goes, then 🎙️ record it. The scene starts a couple of seconds early so you can get ready.`;
  return `<div class="rec-card line-card">
    <div class="line-head"><b>${what === 'part' ? 'Part' : 'Line'} ${L.i + 1} of ${n}</b><span>${fmt(Math.round(p.s - start))}–${fmt(Math.round(p.e - start))}</span></div>
    ${strip('lines')}
    ${dots(L.got, L.i, 'line-go', !busy)}
    <p class="hint center">${say}</p>
    ${
      busy
        ? btn('■ Stop', 'line-stop', { cls: 'big' })
        : got
          ? `<div class="row">${btn('▶ Play mine', 'line-play', { cls: 'grow' })}${btn('↺ Again', 'line-rec', { cls: 'grow' })}</div>
             ${btn(last ? '✓ Done! Hear the whole thing' : `✓ Next ${what} →`, 'line-next', { cls: 'primary big' })}`
          : `<div class="row">${btn('👂 Hear it', 'line-hear', { cls: 'grow' })}${btn('🎙️ Record it', 'line-rec', { cls: 'primary grow' })}</div>`
    }
    <div class="row center">
      ${got && !busy ? btn('👂 Hear the original', 'line-hear', { cls: 'link quiet' }) : ''}
      ${!got && !busy && (!last || L.got.some(Boolean)) ? btn(last ? 'Skip & finish' : `Skip this ${what}`, 'line-next', { cls: 'link quiet' }) : ''}
      ${L.got.some(Boolean) && (!last || got) ? btn('Finish & review', 'line-finish', { cls: 'link quiet', disabled: busy }) : ''}
    </div>
    ${!got ? '<p class="hint small center">🎧 Others recording near you? Use earbuds for <b>Hear it</b>.</p>' : ''}
  </div>`;
}

function groupCard(S, d, round) {
  const r = S.room;
  const g = round.group;
  const p = g.parts[g.i];
  const n = g.parts.length;
  const last = g.i === n - 1;
  const mine = p.pids.includes(d.pid);
  const live = p.pids.filter((pid) => playerById(r, pid)?.connected && round.status[pid] !== 'skipped');
  const ready = live.filter((pid) => round.status[pid] === 'ready');
  const notReady = live.filter((pid) => round.status[pid] !== 'ready');
  const names = (ids) => ids.map((id) => (id === d.pid ? 'you' : esc(nameOf(r, id)))).join(' & ');
  const where = d.playsHere ? '' : ' on the main screen';
  const done = g.done[g.i];
  const start = round.clip.start;
  let status;
  if (g.step === 'hear') status = `👂 Playing the original line${where}…`;
  else if (g.step === 'rec') status = `🔴 ${names(g.takers)} ${g.takers.length > 1 || g.takers[0] === d.pid ? 'are' : 'is'} recording…`;
  else if (g.step === 'replay') status = `▶ Playing it back${where}…`;
  else if (done) status = '✅ Got it! Go again, or move on to the next line.';
  else if (mine) status = `🎙️ Your line! Hear it first, then tap <b>I'm ready</b>.${ready.length ? ` (${names(ready)} ready)` : ''}`;
  else status = notReady.length ? `Waiting for ${names(notReady)} to get ready…` : 'Starting…';
  const playing = g.step === 'hear' || g.step === 'replay';
  const canCtl = d.isHost || round.cast.includes(d.pid);
  return `<div class="rec-card group-card ${mine ? 'yourturn' : ''}">
    <div class="line-head"><b>Line ${g.i + 1} of ${n}</b><span>${fmt(Math.round(p.s - start))}–${fmt(Math.round(p.e - start))}</span></div>
    <p class="part-who">${esc(partWho(r, round, p))}</p>
    ${strip('group')}
    ${dots(g.done, g.i, 'g-go', d.isHost && g.step !== 'rec')}
    <p class="hint center">${status}</p>
    ${mine && g.step !== 'rec' ? btn(done ? "↺ Again, I'm ready" : "🎙️ I'm ready", 'g-ready', { cls: 'primary big' }) : ''}
    ${
      canCtl && g.step !== 'rec'
        ? `<div class="row">${playing ? btn('■ Stop', 'g-stop', { cls: 'grow' }) : `${btn('👂 Hear it', 'g-hear', { cls: 'ghost grow' })}${btn('▶ Replay', 'g-replay', { cls: 'ghost grow', disabled: !done })}`}</div>`
        : ''
    }
    ${
      d.isHost
        ? `<div class="row">
            ${btn('← Back', 'g-go', { cls: 'ghost small', arg: g.i - 1, disabled: g.i === 0 || g.step === 'rec' })}
            ${btn(last ? '🎬 Finish & premiere' : done ? 'Next line →' : 'Skip this line →', 'g-next', { cls: `${done ? 'primary' : 'ghost'} grow`, disabled: g.step === 'rec' })}
          </div>
          ${ready.length && notReady.length && g.step !== 'rec' ? btn(`Start now with ${names(ready)}`, 'go-now', { cls: 'link quiet' }) : ''}`
        : ''
    }
    ${mine ? subsToggle(S, round) : ''}
  </div>`;
}

function noSound(S, round) {
  return round.clip.source === 'youtube' && S.prefs.subs
    ? "The scene plays with no sound, but the original subtitles show so you know when people talk."
    : 'The scene plays with no sound.';
}

function record(S, d) {
  const r = S.room;
  const round = r.round;
  const inCast = round.cast.includes(d.pid);
  const takes = Object.keys(round.takes).length;
  const together = r.settings.recording === 'together';
  const turns = r.settings.recording === 'turns';
  const anyReady = round.cast.some((pid) => round.status[pid] === 'ready');
  return `
    <div class="phase-head"><span class="step">3 / 4</span><h2>Record</h2></div>
    ${inCast ? recControls(S, d) : '<div class="waiting">You joined mid-scene, so you\'re in the audience for this one. You\'ll be in the next scene!</div>'}
    <h3>${turns ? 'Recording order' : 'Cast'}</h3>
    ${statusBoard(S, d)}
    ${
      d.isHost
        ? `<div class="cta host-tools">
            ${together && !round.goAt && anyReady ? btn('Start now with whoever is ready', 'go-now', { cls: 'ghost' }) : ''}
            ${takes ? btn(`🎬 Premiere now (${takes} take${takes > 1 ? 's' : ''})`, 'force-premiere', { cls: 'ghost' }) : ''}
            ${btn('🗑️ Scrap this scene', 'scrap-scene', { cls: 'link quiet' })}
          </div>`
        : ''
    }`;
}

// ---------------------------------------------------------------- premiere

function reactionsBar() {
  return `<div class="reactions">${REACTIONS.map((e) => `<button data-act="react" data-arg="${e}" aria-label="React ${e}">${e}</button>`).join('')}</div>`;
}

export function credits(round, room) {
  return `<ul class="credits">${round.characters
    .map((c) => `<li><span>${esc(c.name)}</span><b>${c.playerIds.map((id) => esc(nameOf(room, id))).join(' & ') || '<em>uncast</em>'}</b></li>`)
    .join('')}</ul>`;
}

function premiere(S, d) {
  const r = S.room;
  const pr = r.premiere;
  const round = pr.round;
  return `
    <div class="phase-head"><span class="step">4 / 4</span><h2>Premiere</h2></div>
    <p class="scene-title">${esc(round.clip.title)}</p>
    ${
      d.playsHere
        ? ''
        : `<div class="look-up">🍿<b>Eyes on the main screen!</b><span>React below. It shows up on screen.</span></div>`
    }
    ${reactionsBar()}
    <h3>Starring</h3>
    ${credits(round, r)}
    <div class="cta">
      ${d.isHost ? `<div class="row">${btn('▶ Watch again', 'replay', { cls: 'grow' })}${btn('Next scene →', 'next-scene', { cls: 'primary grow' })}</div>` : ''}
      ${!d.playsHere ? btn('▶ Play it on my phone', 'watch-here', { cls: 'ghost' }) : !d.isHost ? btn('▶ Replay just for me', 'local-replay', { cls: 'ghost small' }) : ''}
    </div>
    ${history(S, d)}`;
}

// ---------------------------------------------------------------- room router

export function room(S, d) {
  if (d.isScreen) return tvPanel(S, d);
  const r = S.room;
  let body = '';
  if (S.picker && d.isHost && r.phase === 'lobby') body = picker(S);
  else if (r.phase === 'lobby') body = lobby(S, d);
  else if (r.phase === 'preview' && r.round) body = preview(S, d);
  else if (r.phase === 'cast' && r.round) body = cast(S, d);
  else if (r.phase === 'record' && r.round) body = record(S, d);
  else if (r.phase === 'premiere' && r.premiere) body = premiere(S, d);
  else body = '<div class="waiting">Loading…</div>';
  return topbar(S, d) + `<div class="phase phase-${r.phase}">${body}</div>`;
}

// ---------------------------------------------------------------- TV screen

function tvPanel(S, d) {
  const r = S.room;
  const round = r.round;
  let info = '';
  if (r.phase === 'lobby') {
    info = `<h2>${r.picking ? '🎬 Picking a scene…' : 'Waiting for the host'}</h2>${playersList(S, d)}`;
  } else if (r.phase === 'preview') {
    info = `<h2>Watch the scene</h2><p class="scene-title">${esc(round.clip.title)}</p>${characterChips(round, r)}`;
  } else if (r.phase === 'cast') {
    info = `<h2>Pick your roles!</h2>${characterChips(round, r)}`;
  } else if (r.phase === 'record') {
    const g = round.group;
    info = g
      ? `<h2>Line ${g.i + 1} of ${g.parts.length}</h2><p class="scene-title">${esc(partWho(r, round, g.parts[g.i]))}</p>${statusBoard(S, { ...d, isHost: false })}`
      : `<h2>Recording</h2>${statusBoard(S, { ...d, isHost: false })}`;
  } else if (r.phase === 'premiere' && r.premiere) {
    info = `<h2>Premiere</h2><p class="scene-title">${esc(r.premiere.round.clip.title)}</p>${credits(r.premiere.round, r)}`;
  }
  return `
    <aside class="tv-side">
      <div class="brand-mini">DUBBLE<b>TROUBLE</b></div>
      <div class="tv-join">
        <div><div class="label">Join at ${esc(location.host)}</div><div class="big-code">${esc(r.code)}</div></div>
        <img class="qr" alt="" src="/api/qr?d=${encodeURIComponent(d.joinLink)}">
      </div>
      ${S.conn !== 'online' ? '<span class="pill warn">Reconnecting…</span>' : ''}
      <div class="tv-info">${info}</div>
      <button class="link quiet" data-act="leave">Disconnect TV</button>
    </aside>`;
}

// ---------------------------------------------------------------- stage overlays

export const overlay = {
  msg: (text) => `<div class="ov-msg">${esc(text)}</div>`,
  hint: (text) => `<div class="ov-hint">${esc(text)}</div>`,
  countdown: (n) => `<div class="ov-count" data-n="${n}">${n}</div>`,
  onAir: () => '<div class="ov-onair">ON AIR</div>',
  tapToStart: () => `<button class="ov-tap" data-act="tap-start"><span>🔊</span>Tap to start the premiere</button>`,
  tapToHear: () => `<button class="ov-tap" data-act="tap-start"><span>🔊</span>Tap to hear it</button>`,
  tapToPlay: () => `<button class="ov-tap" data-act="tap-play"><span>▶</span>Tap to play</button>`,
  error: (text) => `<div class="ov-msg err">${esc(text)}</div>`,
  titleCard: (round, room) => `
    <div class="ov-title">
      <small>Now premiering</small>
      <h2>${esc(round.clip.title)}</h2>
      <p>starring ${round.characters
        .filter((c) => c.playerIds.length)
        .map((c) => `<b>${c.playerIds.map((id) => esc(nameOf(room, id))).join(' & ')}</b> as ${esc(c.name)}`)
        .join(', ') || 'the cast'}</p>
    </div>`,
  credits: (round, room, canReplay) => `
    <div class="ov-credits">
      <h2>THE END</h2>
      ${credits(round, room)}
      ${canReplay ? `<button class="btn small" data-act="local-replay">▶ Watch again</button>` : ''}
    </div>`,
  poster: (room, joinLink) => `
    <div class="ov-poster">
      <div class="onair">ON AIR</div>
      <h1><span>DUBBLE</span><span>TROUBLE</span></h1>
      <p>Join on your phone at <b>${esc(location.host)}</b> with code</p>
      <div class="big-code">${esc(room.code)}</div>
    </div>`,
  tvRecording: (text) => `<div class="ov-onair">ON AIR</div><div class="ov-hint">${esc(text)}</div>`,
};

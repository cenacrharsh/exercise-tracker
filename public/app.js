// Taps are applied on screen immediately and saved in one batch after a short pause,
// so a burst of + taps costs a single write to storage.
const SAVE_DELAY_MS = 1500;
const RETRY_DELAY_MS = 5000;

const $ = (sel) => document.querySelector(sel);
const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local time

const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
};

let server = { exercises: [], players: [], counts: {} }; // last state confirmed by the API
let pending = [];    // ops not sent yet
let inflight = null; // ops being sent right now
let timer = null;
let date = today();
let exerciseId = store.get('exercise');

// ---------- data ----------

function current() {
  const d = structuredClone(server);
  for (const op of [...(inflight ?? []), ...pending]) {
    if (op.type !== 'add') continue;
    const ex = ((d.counts[op.date] ??= {})[op.exerciseId] ??= {});
    ex[op.playerId] = Math.max(0, (ex[op.playerId] ?? 0) + op.delta);
  }
  return d;
}

function queue(op, { now = false } = {}) {
  pending.push(op);
  render();
  schedule(now ? 0 : SAVE_DELAY_MS);
}

function schedule(ms) {
  clearTimeout(timer);
  timer = setTimeout(flush, ms);
  setStatus('Unsaved…');
}

// keepalive lets the request finish even if the tab is being closed.
async function flush({ keepalive = false } = {}) {
  timer = null;
  if (inflight || pending.length === 0) return;
  inflight = pending;
  pending = [];
  setStatus('Saving…');
  try {
    const res = await fetch('/api/data', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ops: inflight }),
      keepalive,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    server = body.data;
    inflight = null;
    if (body.errors.length) alert(body.errors.join('\n'));
    setStatus('Saved');
  } catch (e) {
    console.error(e);
    pending = [...inflight, ...pending];
    inflight = null;
    setStatus(`Not saved (${e.message}), retrying…`, true);
    clearTimeout(timer);
    timer = setTimeout(flush, RETRY_DELAY_MS);
  }
  render();
  if (pending.length && !timer) schedule(SAVE_DELAY_MS);
}

async function refresh() {
  if (inflight || pending.length) return flush();
  try {
    const res = await fetch('/api/data', { cache: 'no-store' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    server = body;
    setStatus('Up to date');
  } catch (e) {
    console.error(e);
    setStatus(`Could not load (${e.message})`, true);
  }
  render();
}

// ---------- view ----------

function h(tag, props = {}, ...children) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}

function setStatus(text, isError = false) {
  const el = $('#status');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

let renderDeferred = false;

function render() {
  // Don't rebuild the table while someone is typing a set size into it.
  if (document.activeElement?.matches('#board input')) {
    renderDeferred = true;
    return;
  }
  renderDeferred = false;
  const d = current();
  renderManage(d);
  const exercises = d.exercises.filter((x) => !x.deleted);
  const players = d.players.filter((x) => !x.deleted);
  if (!exercises.some((e) => e.id === exerciseId)) exerciseId = exercises[0]?.id ?? null;

  $('#exercises').replaceChildren(
    ...exercises.map((e) =>
      h('button', {
        type: 'button',
        className: e.id === exerciseId ? 'tab active' : 'tab',
        textContent: e.name,
        onclick: () => { exerciseId = e.id; store.set('exercise', e.id); render(); },
      }),
    ),
  );
  $('#date').value = date;
  $('#date').max = today();

  const board = $('#board');
  if (!exerciseId) {
    board.replaceChildren(h('p', { className: 'empty', textContent: 'Add your first exercise above to get started.' }));
    return;
  }
  if (players.length === 0) {
    board.replaceChildren(h('p', { className: 'empty', textContent: 'Add players below. You only need to add each person once.' }));
    return;
  }

  const dayCounts = d.counts[date]?.[exerciseId] ?? {};
  const totals = {};
  for (const day of Object.values(d.counts)) {
    for (const [pid, n] of Object.entries(day[exerciseId] ?? {})) totals[pid] = (totals[pid] ?? 0) + n;
  }
  const rows = players
    .map((p) => ({ ...p, count: dayCounts[p.id] ?? 0, total: totals[p.id] ?? 0 }))
    .sort((a, b) => b.count - a.count || b.total - a.total || a.name.localeCompare(b.name));
  const dayTotal = rows.reduce((s, r) => s + r.count, 0);
  const allTimeTotal = rows.reduce((s, r) => s + r.total, 0);

  const boardKey = `${exerciseId}|${date}`;
  const before = boardKey === lastBoardKey ? snapshotRows(board) : null;
  lastBoardKey = boardKey;

  board.replaceChildren(
    h('table', {},
      h('thead', {}, h('tr', {},
        h('th', { textContent: '#' }),
        h('th', { textContent: 'Player' }),
        h('th', { className: 'num', textContent: date === today() ? 'Today' : date }),
        h('th', { className: 'num', textContent: 'All time' }),
        h('th', { className: 'act', textContent: 'Add a set' }),
      )),
      h('tbody', {}, rows.map((r, i) => playerRow(r, i, rows))),
      h('tfoot', {}, h('tr', {},
        h('td', {}), h('td', { textContent: 'Team' }),
        h('td', { className: 'num', textContent: dayTotal }),
        h('td', { className: 'num', textContent: allTimeTotal }),
        h('td', {}),
      )),
    ),
  );
  if (before) animateRows(board, before);
}

// ---------- rank-change animation ----------
// Rows are rebuilt on every render, so we remember where each one was and
// slide it from there to its new place (FLIP). Climbers get a glow and a ▲ tag.

const RISE_TAG_MS = 2500;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const rises = new Map(); // playerId -> { by: places gained, at: time }
let lastBoardKey = null;

function snapshotRows(board) {
  const rows = new Map();
  board.querySelectorAll('tbody tr').forEach((tr, index) => {
    rows.set(tr.dataset.id, { top: tr.getBoundingClientRect().top, index, count: Number(tr.dataset.count) });
  });
  return rows;
}

// The ▲ tag outlives re-renders: a negative delay resumes its fade where it left off.
function riseTag(playerId) {
  const rise = rises.get(playerId);
  const age = rise && performance.now() - rise.at;
  if (!rise || age > RISE_TAG_MS) return null;
  return h('span', { className: 'rise', textContent: `▲${rise.by}`, style: `animation-delay: -${age}ms` });
}

function animateRows(board, before) {
  if (reduceMotion.matches) return;
  board.querySelectorAll('tbody tr').forEach((tr, index) => {
    const prev = before.get(tr.dataset.id);
    if (!prev) return;
    const dy = prev.top - tr.getBoundingClientRect().top;
    if (dy) {
      tr.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], {
        duration: 550,
        easing: 'cubic-bezier(.2,.8,.2,1)',
      });
    }
    if (index < prev.index) {
      // Climbs in quick succession add up into one tag (▲1 then ▲1 shows ▲2).
      const shown = riseTag(tr.dataset.id) ? rises.get(tr.dataset.id).by : 0;
      rises.set(tr.dataset.id, { by: shown + prev.index - index, at: performance.now() });
      tr.classList.add('rising');
      tr.querySelector('.rise')?.remove();
      tr.querySelector('.name').append(riseTag(tr.dataset.id));
    }
    if (Number(tr.dataset.count) > prev.count) tr.querySelector('.count').classList.add('bumped');
  });
}

function playerRow(r, i, rows) {
  const setKey = `set:${exerciseId}:${r.id}`;
  const reps = () => Math.min(1000, Math.max(1, Math.round(Number(size.value)) || 0));
  const add = (sign) => queue({ type: 'add', date, exerciseId, playerId: r.id, delta: sign * reps() });
  const minus = h('button', { type: 'button', className: 'minus', title: 'Undo one set', onclick: () => add(-1) });
  const plus = h('button', { type: 'button', className: 'plus', title: 'Add one set', onclick: () => add(1) });
  const label = () => { minus.textContent = `−${reps()}`; plus.textContent = `+${reps()}`; };
  const size = h('input', {
    type: 'number', min: 1, max: 1000, inputMode: 'numeric',
    value: store.get(setKey) ?? 10,
    ariaLabel: `Reps per set for ${r.name}`,
    title: 'Reps per set: type a number',
    onfocus: () => size.select(),
    oninput: label,
    onchange: () => store.set(setKey, size.value),
  });
  label();

  // Tap the count to type the exact total; sent as a difference so it merges with others' taps.
  const editTotal = () => {
    const when = date === today() ? 'today' : `on ${date}`;
    const input = prompt(`${r.name}'s total ${when}:`, r.count);
    if (input === null) return;
    const total = Number(input.trim());
    if (input.trim() === '' || !Number.isInteger(total) || total < 0 || total > 10000) {
      alert('Please enter a whole number from 0 to 10000.');
      return;
    }
    if (total !== r.count) queue({ type: 'add', date, exerciseId, playerId: r.id, delta: total - r.count });
  };
  // Rank is shared on ties; nobody gets a medal for zero.
  const rank = r.count > 0 ? rows.findIndex((x) => x.count === r.count) + 1 : null;
  const medal = { 1: '🥇', 2: '🥈', 3: '🥉' }[rank];

  const tr = h('tr', { className: r.count === 0 ? 'zero' : '' },
    h('td', { className: 'rank', textContent: medal ?? rank ?? '–' }),
    h('td', { className: 'name' }, r.name, riseTag(r.id)),
    h('td', { className: 'num count' },
      h('button', { type: 'button', className: 'count-edit', title: 'Tap to type the exact total', onclick: editTotal },
        h('span', { textContent: r.count }),
      ),
    ),
    h('td', { className: 'num muted', textContent: r.total }),
    h('td', { className: 'act' }, h('div', { className: 'stepper' }, minus, size, plus)),
  );
  tr.dataset.id = r.id;
  tr.dataset.count = r.count;
  return tr;
}

// Rename / delete / restore. Delete only hides the item; its counts are kept.
function renderManage(d) {
  const section = (kind, title) => {
    const items = d[kind].filter((x) => !x.deleted);
    return h('div', { className: 'manage-group' },
      h('h3', { textContent: title }),
      items.length ? null : h('p', { className: 'muted', textContent: 'None yet.' }),
      items.map((x) => h('div', { className: 'manage-row' },
        h('span', { textContent: x.name }),
        h('button', {
          type: 'button', className: 'ghost', textContent: 'Rename',
          onclick: () => {
            const name = prompt(`Rename "${x.name}" to:`, x.name)?.trim();
            if (name && name !== x.name) queue({ type: 'rename', kind, id: x.id, name }, { now: true });
          },
        }),
        h('button', {
          type: 'button', className: 'ghost danger', textContent: 'Delete',
          onclick: () => {
            if (confirm(`Delete "${x.name}"? Their counts are kept, and you can restore it below.`)) {
              queue({ type: 'remove', kind, id: x.id }, { now: true });
            }
          },
        }),
      )),
    );
  };
  const deleted = [
    ...d.exercises.filter((x) => x.deleted).map((x) => ({ ...x, kind: 'exercises', label: 'exercise' })),
    ...d.players.filter((x) => x.deleted).map((x) => ({ ...x, kind: 'players', label: 'player' })),
  ];
  $('#manage-body').replaceChildren(
    section('exercises', 'Exercises'),
    section('players', 'Players'),
    deleted.length ? h('div', { className: 'manage-group' },
      h('h3', { textContent: 'Deleted' }),
      deleted.map((x) => h('div', { className: 'manage-row' },
        h('span', {}, x.name, h('small', { className: 'muted', textContent: ` ${x.label}` })),
        h('button', {
          type: 'button', className: 'ghost', textContent: 'Restore',
          onclick: () => queue({ type: 'restore', kind: x.kind, id: x.id }, { now: true }),
        }),
      )),
    ) : null,
  );
}

async function downloadBackup() {
  try {
    const res = await fetch('/api/data', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = new Blob([JSON.stringify(await res.json(), null, 2)], { type: 'application/json' });
    const a = h('a', { href: URL.createObjectURL(blob), download: `leaderboard-backup-${today()}.json` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } catch (e) {
    console.error(e);
    alert('Could not download the backup. Check your connection and try again.');
  }
}

// ---------- wiring ----------

function nameForm(sel, type) {
  $(sel).addEventListener('submit', (e) => {
    e.preventDefault();
    const input = e.target.elements.name;
    const name = input.value.trim();
    if (!name) return;
    input.value = '';
    queue({ type, name }, { now: true });
  });
}
nameForm('#add-exercise', 'addExercise');
nameForm('#add-player', 'addPlayer');

$('#date').addEventListener('change', (e) => { date = e.target.value || today(); render(); });
$('#today').addEventListener('click', () => { date = today(); render(); });
$('#refresh').addEventListener('click', refresh);
$('#download').addEventListener('click', downloadBackup);
$('#board').addEventListener('focusout', () => setTimeout(() => renderDeferred && render()));

// Pick up other people's sets when coming back to the tab; save before leaving it.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') return refresh();
  clearTimeout(timer);
  flush({ keepalive: true });
});

refresh();

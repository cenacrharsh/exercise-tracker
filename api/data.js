// GET  /api/data             -> whole leaderboard JSON
// POST /api/data {ops: [...]} -> applies ops, returns {data, errors}
//
// Ops: addExercise/addPlayer {name}, add {date, exerciseId, playerId, delta},
//      rename {kind, id, name}, remove {kind, id}, restore {kind, id}
//      (kind is "exercises" or "players"). remove is a soft delete: counts are kept.
import { BlobPreconditionFailedError } from '@vercel/blob';
import { load, save } from '../lib/store.js';

class BadRequest extends Error {}

const LABEL = { exercises: 'Exercise', players: 'Player' };

function cleanName(list, name, kind, exceptId) {
  name = typeof name === 'string' ? name.trim() : '';
  if (!name || name.length > 40) throw new BadRequest(`${LABEL[kind]} name must be 1-40 characters`);
  const clash = list.find((x) => x.id !== exceptId && x.name.toLowerCase() === name.toLowerCase());
  if (clash?.deleted) throw new BadRequest(`${LABEL[kind]} "${clash.name}" was deleted; restore it from Manage`);
  if (clash) throw new BadRequest(`${LABEL[kind]} "${clash.name}" already exists`);
  return name;
}

function find(data, kind, id) {
  if (!LABEL[kind]) throw new BadRequest('Unknown kind');
  const item = data[kind].find((x) => x.id === id);
  if (!item) throw new BadRequest(`Unknown ${LABEL[kind].toLowerCase()}`);
  return item;
}

function applyOp(data, op) {
  switch (op?.type) {
    case 'addExercise':
    case 'addPlayer': {
      const kind = op.type === 'addExercise' ? 'exercises' : 'players';
      data[kind].push({ id: crypto.randomUUID(), name: cleanName(data[kind], op.name, kind) });
      return;
    }
    case 'rename': {
      const item = find(data, op.kind, op.id);
      item.name = cleanName(data[op.kind], op.name, op.kind, item.id);
      return;
    }
    case 'remove':
      find(data, op.kind, op.id).deleted = true;
      return;
    case 'restore': {
      const item = find(data, op.kind, op.id);
      cleanName(data[op.kind], item.name, op.kind, item.id); // a new one may have taken the name
      delete item.deleted;
      return;
    }
    case 'add': {
      const { date, exerciseId, playerId, delta } = op;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadRequest('Bad date');
      if (find(data, 'exercises', exerciseId).deleted) throw new BadRequest('That exercise was deleted');
      if (find(data, 'players', playerId).deleted) throw new BadRequest('That player was deleted');
      if (!Number.isInteger(delta) || Math.abs(delta) > 10000) throw new BadRequest('Bad count');
      const ex = ((data.counts[date] ??= {})[exerciseId] ??= {});
      ex[playerId] = Math.max(0, (ex[playerId] ?? 0) + delta);
      return;
    }
    default:
      throw new BadRequest('Unknown op');
  }
}

// Applies valid ops, skips invalid ones; returns the error messages of skipped ops.
function applyOps(data, ops) {
  const errors = [];
  for (const op of ops) {
    try {
      applyOp(data, op);
    } catch (e) {
      if (!(e instanceof BadRequest)) throw e;
      errors.push(e.message);
    }
  }
  return errors;
}

const json = (body, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

// Unexpected failures (e.g. storage misconfigured) come back as JSON with the real
// message, so the page can show it, and are logged for Vercel's Logs tab.
const reportErrors = (handler) => async (request) => {
  try {
    return await handler(request);
  } catch (e) {
    console.error(e);
    return json({ error: `${e.name}: ${e.message}` }, 500);
  }
};

export const GET = reportErrors(async () => json((await load()).data));

export const POST = reportErrors(async (request) => {
  let ops;
  try {
    ({ ops } = await request.json());
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }
  if (!Array.isArray(ops) || ops.length === 0 || ops.length > 500) {
    return json({ error: 'ops must be a non-empty array' }, 400);
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const prev = await load();
    const data = prev.data;
    const errors = applyOps(data, ops);
    if (errors.length === ops.length) return json({ data, errors });
    try {
      await save(data, prev);
      return json({ data, errors });
    } catch (e) {
      if (!(e instanceof BlobPreconditionFailedError)) throw e;
      // Someone saved in between: reload and re-apply.
    }
  }
  return json({ error: 'Too many simultaneous updates, try again' }, 409);
});

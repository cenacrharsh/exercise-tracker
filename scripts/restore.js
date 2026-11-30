// Restore the leaderboard from a backup. The current data is backed up first.
//
//   npm run restore                         -> list backups
//   npm run restore -- 2026-11-30           -> restore that daily backup
//   npm run restore -- ~/Downloads/x.json   -> restore a downloaded file
//
// Production: run `vercel env pull .env.local` first (gives access to the Blob store).
// Without it this works on the local .data/ folder.
import { readFile } from 'node:fs/promises';
import { listBackups, readBackup, restore, useBlob } from '../lib/store.js';

const arg = process.argv[2];
console.log(`Target: ${useBlob ? 'Vercel Blob' : 'local .data/'}`);

if (!arg) {
  const names = await listBackups();
  console.log(names.length ? `Backups:\n  ${names.join('\n  ')}` : 'No backups yet.');
  process.exit(0);
}

const data = arg.endsWith('.json') ? JSON.parse(await readFile(arg, 'utf8')) : await readBackup(arg);
await restore(data);
const active = (list) => list.filter((x) => !x.deleted).length;
console.log(
  `Restored ${arg}: ${active(data.exercises)} exercises, ${active(data.players)} players, ` +
  `${Object.keys(data.counts).length} days of counts.`,
);

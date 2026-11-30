# Rubick Exercise Leaderboard

Static page (`public/`) plus one API function (`api/data.js`). All data is a single JSON file:
`leaderboard/data.json` in Vercel Blob in production, `.data/data.json` locally.

## Run locally

```sh
npm install
npm run dev   # http://localhost:3000, data saved to .data/data.json
```

## Deploy on Vercel

1. Push this folder to a Git repo and import it in Vercel (Framework preset: **Other**, leave build settings empty).
2. In the project: **Storage → Create → Blob**, choose **Private** access, and connect it to the project.
   This sets `BLOB_STORE_ID`; no read-write token is needed.
3. Redeploy so the function picks up the store.

Until a store is connected, the deployed page shows "Could not load" (the API refuses to run without one).

## Keeping the data safe

- **Delete is reversible.** Deleting a player or exercise (under "Manage players & exercises") only hides it;
  its counts stay in the file, and it can be restored from the "Deleted" list.
- **Daily backups.** The first save each day (UTC) first copies the current file to
  `leaderboard/backups/YYYY-MM-DD.json`. Backups are never deleted automatically.
- **Guarded saves.** A save is refused if the data is malformed or would drop a player/exercise.
  If the live file is ever unreadable, the app shows an error instead of starting over with empty data.
- **Download backup** button saves a full copy to your device anytime.

### Restoring

```sh
vercel env pull .env.local        # once, gives the script access to the Blob store
npm run restore                   # list backups
npm run restore -- 2026-11-30     # restore a daily backup
npm run restore -- ~/Downloads/leaderboard-backup-2026-11-30.json   # or a downloaded file
```

Every restore first saves the current data as `backups/before-restore-<time>.json`, so a restore can be undone.
Without `.env.local` the script works on the local `.data/` folder.

## Notes

- Anyone with the URL can add, rename and delete; there is no login.
- Rapid `+` taps are batched into one save after 1.5 s to stay well inside Blob's free tier
  (Hobby: 2,000 writes and 10,000 reads per month).
- Simultaneous saves don't overwrite each other: writes use the file's ETag and retry on conflict.
- To back up or hand-edit the data, download `leaderboard/data.json` from the Blob store in the Vercel dashboard.

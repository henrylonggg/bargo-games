# Bargo server

One Node.js app (no dependencies) that serves the game **and** runs the backend:
accounts (username + 6-digit passcode), friends, private/public profiles, rooms joined by
4-character access code, and the Deathbox rules (so nobody can cheat from their phone).

    public/index.html   the game (mobile web app)
    server.js           API + static hosting
    engine.js           the Deathbox rules (server-authoritative)

## Run it on your computer
    node server.js          # then open http://localhost:3000   (needs Node 18+)

## Put it online (about 10 minutes, free)

### 1. Put the code on GitHub
1. github.com -> **New repository** -> name it `bargo` (private is fine) -> Create.
2. On the repo page click **uploading an existing file**, drag in everything from this folder
   (`public`, `server.js`, `engine.js`, `package.json`, `render.yaml`, `.gitignore`, `README.md`), and **Commit**.

### 2. Create the server on Render
1. render.com -> sign up with GitHub -> **New +** -> **Web Service** -> pick your `bargo` repo.
2. Settings: **Runtime** Node - **Build command** `echo ok` - **Start command** `node server.js` - **Instance type** Free.
3. Click **Create Web Service**. After ~2 minutes you get a link like `https://bargo.onrender.com`.
   That one link is the whole app: open it on any phone.

### 3. Keep accounts when the server restarts (important)
Render's free plan wipes its disk on every restart/redeploy, which would delete all accounts.
Fix it for free with Supabase:
1. supabase.com -> sign up -> **New project** (free plan, any region). Wait for it to finish setting up.
2. Left menu -> **SQL Editor** -> New query -> paste this and press Run:
   ```sql
   create table if not exists bargo_kv (key text primary key, value text not null, updated_at timestamptz default now());
   alter table bargo_kv enable row level security;
   ```
   (Row level security with no policies means only the server's secret key can touch it; the public key can't.)
3. **Project Settings -> API**: copy the **Project URL** and the **service_role** secret key (NOT the anon key).
4. In Render -> your service -> **Environment** -> add `SUPABASE_URL` (the Project URL) and `SUPABASE_SERVICE_KEY` (the service_role key) -> Save.
   The service restarts and the logs say `supabase storage`. Never put the service_role key in the app or on GitHub.
(Upstash Redis still works too: `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`. Supabase wins if both are set.)
(Alternative: Render paid plan + a Disk mounted at `/var/data`, and set `DATA_DIR=/var/data`.)

### Good to know
- Free Render services sleep after ~15 min idle; the first visit afterwards takes ~30-60 s to wake.
- Updating the game: replace `public/index.html` (or any file) in GitHub; Render redeploys itself.
- Other hosts that run Node work too (Railway, Fly.io, a VPS): `node server.js`, set `PORT`.
- Health check: `/health`.


## Keeping your data when you edit the game
Every push to GitHub makes Render redeploy, which wipes the server's disk. Accounts, passcodes, stats, friends and
badges are only kept across edits if the database is connected (`SUPABASE_URL` and `SUPABASE_SERVICE_KEY` in Render).
Check `https://YOUR-SITE.onrender.com/health` — it must say `"storage":"supabase"` and `"persistent":true`.
- The server refuses to start (instead of starting empty) if it can't read the database.
- A copy of the data as it was at boot is kept under the key `bargo:backup` (a second row in the same table).
- When changing the code, only ever ADD fields to saved user data — never rename or remove them.

## Tipsy Tower (3D)
The browser bundle `public/tower.bundle.js` (three.js + Rapier physics + `src/`) is committed. After editing `src/`, rebuild with `scripts/build-tower.sh` (needs `npm i three @dimforge/rapier3d-compat esbuild` in a scratch folder, default `/tmp/vend`). `node scripts/sim-test.mjs` is the physics tuning harness.

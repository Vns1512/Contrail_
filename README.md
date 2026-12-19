# Contrail – Story Mode Narrative Edition

This edition expands the ten-chapter campaign with illustrated, interactive scenes before and after every flight, additional in-flight radio exchanges, and a character-focused storyline. The existing missions and save formats are retained.

From a chapter briefing, choose **View Scene** to preview the opening or **Launch Mission** to watch it before flying. Use Next, Previous, or Skip Scene to navigate. The closing scene opens after a successful flight. Escape skips the current scene.

Run `npm install` and `npm start` with Node.js 18 or newer. Open the server address shown in the terminal. Existing Supabase configuration and setup instructions are below.

---

# Contrail 2.3 – Story Mode

Files in this zip: everything from 2.2 plus the new **Story Mode** module, `supabase/story_saves.sql` and the `/api/story` endpoints in `server.js`. Replace your old files, keep your existing `supabase/` folder and your existing Supabase project. Run `npm install` then `npm start` (Node 18+).

## Story Mode (new)
Play -> **Story Mode**. A ten-chapter campaign about a civilian pilot who gets pulled into an aviation incident involving unidentified aircraft: *First Light, Priority Cargo, Ridge Race, Ghost Signal, Storm Front, Blackwake, The Mole, Silent Fleet, Three Cities, Last Light*. Each chapter has its own title, briefing, objectives, radio dialogue, environment and aircraft, and a debrief screen; chapters unlock in order, completed chapters can be replayed, and campaign completion is shown as a percentage on the mode card and in the hub.

- **Progress system.** Chapters unlock sequentially, completed chapters stay marked, locked chapters cannot be opened. The hub (chapter-select map) shows the next objective.
- **Saving.** Three save slots, each with a name. Auto-save after every chapter, manual save from the pause menu or the hub, **Continue Story**, **Load Game**, and mid-chapter checkpoint resume (if you fail a mission you restart from the last checkpoint, not the campaign).
- **Cloud saves (Supabase).** Logged-in players save to your existing Supabase project through `/api/story`; guests save to `localStorage` and the UI says cloud saving needs an account. Saves are private per account, enforced with a row-level-security policy on the `story_saves` table.

### One-time Supabase setup for cloud saves (2 minutes)
1. Supabase -> **SQL Editor -> New query**, paste the whole of `supabase/story_saves.sql` and press **Run**. This creates `public.story_saves` with RLS enabled and a policy so a user can only read and write their own rows (`auth.uid() = user_id`).
2. Nothing else to add: the server already uses your existing `SUPABASE_URL` and `SUPABASE_SERVICE_KEY` environment variables on Render. Redeploy if you had not set them.
3. Without this SQL the game still works - cloud saving just returns an error and the game falls back to browser saves, which is stated on screen.

**Keep `SUPABASE_SERVICE_KEY` server-side only.** The service-role key is used exclusively by `server.js`; the browser never receives it, and every story API call is authenticated with the player's normal session token.

## Removed
**Endless Run**, **Weekly Gauntlet** and **Ghost Chase** have been removed: their mode cards, screens, descriptions, buttons, client logic and their server endpoints and routes are gone. Everything else (Missions, Free Flight, Daily Challenge, Draw Race, Obstacle Courses, Race, Trial, Sprint, PvP arena, Dogfight) is unchanged. Ghost *replays* inside Daily Challenge and player-made courses are kept, because they are part of those modes rather than the Ghost Chase screen, and the "Supersonic Gauntlet" mission inside Missions is kept - it is a mission, not the removed mode.

# Contrail 2.2 – what changed

Files in this zip (replace your old ones): `index.html`, `server.js`, `package.json`.
Run: `npm install` then `npm start` (Node 18+). Open the game from the server address (not by double-clicking the file) – accounts, daily challenge, shared courses and online rooms all need the server.

## New features
1. **Buildings & mountains are solid.** Terrain, every building (incl. antennas/landmarks) and every mountain now has a collision envelope. If you head into one, AUTO PULL-UP lifts you over it – you can no longer crash into them or pass through them. Runways stay clear for landing. (Also removed a bug that built every city twice.)
2. **Draw Race.** Play → Draw Race → New Course. Draw a path with your finger/mouse; it becomes gates (closing the loop makes a lap circuit). Race 0-5 smart AI (Rookie / Pro / Ace) or friends online.
3. **Smart AI.** Racing line, corner braking, afterburner on straights, weaves round pylons, hops walls, keeps clear of other planes, follows gate altitude, avoids buildings/mountains, light rubber-banding.
4. **Accounts.** Home → Log in / Sign up. Passwords are hashed (scrypt). Developer accounts: tick "developer" and enter the developer password at sign-up and at every login to unlock developer perks. Without it a developer account logs in as a normal player.
5. **Daily Challenge.** New challenge every day (automatic if no developer set one), leaderboard, streak. **Developers:** Daily Challenge → "Set daily challenge" – build the course (gates, pylons, walls, targets), set rules (time limit, max hits, aircraft lock, instructions), pick a date and publish. Can also revert a day to automatic.
6. **Obstacle Courses.** Players build courses (gates at any altitude, boost rings, pylons, walls, targets), save them, publish for a share code, and play solo, vs AI or online with friends. Course leaderboards for published courses.
7. **Online rooms** (races and obstacle courses): host from a course page, friends join with the 5-letter room code.

## Settings (environment variables on your host)
- `DEV_PASSWORD` – developer password (default `1574`). It is only ever checked on the server. It is a short code, so wrong guesses are rate-limited (5 tries, then 15 min lockout). Change it on your host if you share the game widely.
- `DATA_DIR` – where accounts/courses/scores are stored (default `./data`). **On Render's free tier the disk is wiped on every redeploy/restart, which would delete accounts.** Attach a Render Disk and set `DATA_DIR` to its mount path (e.g. `/var/data`).
- `SESSION_SECRET` – optional; otherwise one is generated and kept in `DATA_DIR`.

## Notes
- Only `index.html` is public now; `server.js` and the data folder are no longer exposed by the static server.
- Daily/course scores are reported by the player's browser (no anti-cheat).
- Online CTF server code is unchanged (the game page still uses the existing PeerJS PvP for the PvP arena).


## Legal pages and daily-challenge publishing fix

- Added `legal.html`, served at `/legal` and shortcuts `/privacy`, `/terms`, `/cookies`, and `/community-guidelines`.
- Added a link to the legal section on the home screen.
- Daily-challenge publishing now refreshes the account from the server first. If developer privileges are missing or locked, it opens the account screen and explains how to unlock the correct account. API errors retain their HTTP status for clearer handling.
- The legal text is a starter template, not legal advice. Complete all square-bracket placeholders and have a parent/guardian or UK legal/privacy adviser review it before public launch. Verify the live deployment and every third-party provider.


## 2.1: new game modes that bring players back (Endless Run, Weekly Gauntlet and Ghost Chase were removed in 2.3)
Play menu → **Endless Run**, **Weekly Gauntlet**, **Ghost Chase**. Cards and screens show live countdowns to the next daily/weekly reset.

1. **Endless Run.** Gates never stop; a clock counts down and every gate adds time. Chain gates within ~5 s for combo points (up to ×8), boost gates give a bonus, pylons and walls appear as you go (a hit costs 2.5 s and your combo). *Today's Run* is the same seeded course for everyone (Falcon only) with a daily leaderboard and an all-time Hall of Fame; *Practice* is a random course in your hangar aircraft.
2. **Weekly Gauntlet.** One long, hard course (about 18-24 gates, pylons, walls, targets) generated from the ISO week, with a weekly leaderboard. Resets Monday 00:00 UTC.
3. **Ghost Chase.** Every finished run is recorded. Race a see-through ghost of your best run, or of the *champion* (fastest run on the daily challenge, weekly gauntlet or a published course). Ghost choices also appear on the Daily, Weekly and course screens; the Ghost Chase screen lists everything in one place.
4. Smaller extras: daily/weekly reset countdowns; the legal page now mentions ghost replays and the new scores.

New server endpoints: `GET/POST /api/endless`, `/api/endless/score`, `/api/weekly`, `/api/weekly/score`, `GET /api/ghost/:key`, `POST /api/ghost`. Ghost data lives in the same `DATA_DIR` database (old daily/weekly ghosts are pruned automatically). Scores and ghosts are reported by the player's browser, so there is no anti-cheat. Reminder: set `DATA_DIR` to a persistent disk on Render or this data is lost on restart.


## 2.2: Supabase accounts, traffic numbers, username safety

### One-time Supabase setup (about 10 minutes)
1. Go to supabase.com, create a free project (pick a region near your players, e.g. London).
2. In the project open **SQL Editor → New query**, paste the whole of `supabase/schema.sql` and press **Run**. This creates the tables `accounts` and `page_views` plus ready-made views `traffic_daily`, `traffic_referrers` and `signups_daily`, and locks them so only your game server can read them.
3. Open **Project Settings → API**. Copy the **Project URL** and the **service_role** key (the secret one, NOT the anon/public key).
4. On Render open your service → **Environment** and add `SUPABASE_URL` and `SUPABASE_SERVICE_KEY` (keep `DEV_PASSWORD` too if you set one). Redeploy.
5. Check the Render logs for `[supabase] accounts ready: N` (or open `/health`: it should say `"accounts":"supabase"`).

**Keep the service_role key secret.** It can read every account. Only put it in Render's environment settings, never in the game page or in GitHub.

### What lives where
- **accounts table:** usernames, password hashes (never plain passwords), developer flag, streak, XP, best Endless score. The server loads accounts into memory at start-up and writes every change back, so accounts now survive Render restarts and redeploys. Accounts that still exist in an old local `db.json` are copied into Supabase automatically the first time the server starts with Supabase turned on.
- **Traffic (table Editor → `traffic_daily`):** each time someone loads the game page (or the legal page) one row is added to `page_views` (day, page, mobile/desktop, referring site, anonymous daily visitor code, country if your host supplies it). One visit per person per page per 30 minutes is counted; bots and health checks are ignored; no IP address is stored. Rows older than 90 days are deleted automatically. Open `traffic_daily` for visits and unique visitors per day, `traffic_referrers` for where people come from, `signups_daily` for new accounts per day.
- Traffic counting only runs when Supabase is configured.
- **Still in the local file (`DATA_DIR`):** courses, daily/weekly challenges, scores, leaderboards and ghosts. Keep a persistent disk for those, or ask for them to be moved to Supabase next.

### Username / name safety
- New usernames are checked on the server (`moderation.js`, using the `obscenity` list plus extra hate/self-harm/child-safety terms, leetspeak and `f_u_c_k`-style tricks): rude words, reserved names like *admin* or *Contrail staff*, and phone numbers are refused with a friendly message. Normal words such as *cockpit*, *Scunthorpe*, *skyscraper* or *Sussex* are allowed.
- The same filter replaces rude/personal **guest callsigns** in online rooms with "Pilot N" and rejects published **course names, descriptions and daily-challenge text** that are rude or contain phone numbers, e-mail addresses or links.
- Add your own blocked words on Render with `BLOCKED_WORDS=word1,word2`.
- No filter is perfect, so keep an eye on the leaderboards. On start-up the server logs any *existing* usernames that would not pass the filter.
- Not covered: the callsign in the peer-to-peer **PvP arena** (it never touches the server).

### Legal
`legal.html` now describes Supabase, the anonymous visit counting (no cookies), the 90-day retention and name screening. New placeholder to fill in: **[Insert Supabase project region]**. Still a starter template, not legal advice.

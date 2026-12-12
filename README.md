# Contrail 2.0 – what changed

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

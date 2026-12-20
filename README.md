# Contrail

Contrail is a non-commercial browser flight game personal project. It includes Story Mode, free flight, daily challenges, a course builder, shared courses, realtime race rooms and online Capture the Flag.

## Run locally

Requires Node.js 18 or later.

```bash
npm install
npm start
```

Then open `http://localhost:3000`.

## Developer features

Set the `DEV_PASSWORD` environment variable on the server before starting it. The default password in the source is intended only for local development and should be changed before deployment.

Story Mode and the Daily Challenge editor use the developer unlock flow. A successful unlock is represented by a signed token valid for up to 30 days and stored in that browser's localStorage.

## Storage and privacy

- There are no user accounts, passwords, cloud saves, Supabase integration, analytics, advertising trackers or server-side website traffic counting.
- Story Mode saves and locally created courses are stored in the player's browser. The Copy Save Code / Import feature can move Story Mode progress between devices.
- Shared courses and daily challenge definitions are stored in a local JSON file on the game server (under `DATA_DIR`, or `./data` by default).
- Live multiplayer room state and developer-password rate-limit information are held in server memory and are cleared when the server restarts. Empty rooms are removed when their players leave.
- Guest callsigns and published course titles/descriptions are screened by `moderation.js`.

The former `supabase/` schema files have been removed because Supabase is no longer used. Existing legacy account and save data in an old `data/db.json` file is ignored and is not loaded into the game.

## Main files

- `index.html` — browser game and client-side features
- `server.js` — HTTP API, developer unlock, shared courses, daily challenges and multiplayer rooms
- `moderation.js` — callsign and published-content screening
- `legal.html` — privacy notice, terms, cookies/storage and community rules

## Deployment notes

Configure `DEV_PASSWORD` and, if desired, `DATA_DIR` in the hosting environment. The server needs writable storage for shared course and daily challenge data. Hosting providers may have ephemeral filesystems, so server-stored shared content can be lost if the host replaces its filesystem. Browser-local saves remain on the player's device unless browser data is cleared.

CONTRAIL ONLINE CAPTURE THE FLAG — PRIVATE ROOM CODES

FILES
- index.html: Contrail game and private-room lobby interface
- server.js: Node.js multiplayer server (room codes, lobbies, teams, shots, flags, scores and respawns)
- package.json: Node.js dependencies and start command

ROOM SYSTEM
- Create Room makes a six-character invite code.
- Friends choose Join Room and enter that code.
- Rooms hold up to 8 pilots, split as evenly as possible between Blue and Red.
- The room creator is the host. Only the host can start the match.
- At least 2 pilots are required to start.
- First team to 3 flag captures wins.

RUN LOCALLY
1. Install Node.js.
2. Open Terminal in this folder.
3. Run: npm install
4. Run: npm start
5. Open http://localhost:3000 in your browser.
6. Open the same address in a second browser/device to test with another player.

UPDATE AN EXISTING RENDER WEB SERVICE
1. Replace the existing repository's game HTML with this index.html, and add/replace server.js and package.json in the repository root.
2. In the existing Render service, set Root Directory to blank if these files are in the repository root.
3. Set Build Command to: npm install
4. Set Start Command to: npm start
5. Save changes and deploy the latest commit.
6. Open the Render website URL (not a file:// copy).

HOW TO PLAY
1. Choose Online Capture the Flag.
2. Create a room, or enter a friend's six-character code.
3. Share the code shown in the lobby.
4. Choose aircraft in the Hangar before joining if desired.
5. Once at least two pilots are present, the host clicks Start Match.
6. Fly to the opposing base and get close to its flag to pick it up.
7. Return to your own base to score. First team to 3 captures wins.
8. Press Space or FIRE to shoot. A hit deals 25 hull damage; aircraft respawn after being shot down.

NOTE
The game needs the Node server and Socket.IO; opening index.html directly using file:// will not provide online play. Syntax checks pass, but a live two-browser test is still required after deployment.

CONTRAIL ONLINE CAPTURE THE FLAG

FILES
- index.html: your Contrail game with Online Capture the Flag mode
- server.js: multiplayer server (players, teams, shots, flags, score and respawns)
- package.json: Node.js dependencies and start command

RUN LOCALLY
1. Install Node.js on your computer.
2. Open Terminal in this folder.
3. Run: npm install
4. Run: npm start
5. Open http://localhost:3000 in your browser.
6. Open the same address in another browser/device on the same network to test multiplayer.

DEPLOY ON RENDER
1. Upload this folder's three files to a new GitHub repository.
2. In Render, create a new Web Service and connect that repository.
3. Runtime: Node.
4. Build command: npm install
5. Start command: npm start
6. Deploy. Open the Render URL (not the file:// version).

HOW TO PLAY
- Choose Online Capture the Flag from the mode menu.
- Players are automatically assigned to the smaller team: Blue or Red.
- Fly to the opposing base and get close to its flag to pick it up.
- Return to your own base to score. First team to 3 captures wins.
- Press Space or FIRE to shoot. A hit deals 25 hull damage; aircraft respawn after being shot down.
- If your own flag is dropped, fly close to it to return it before scoring.

NOTE
This is an initial multiplayer implementation. It requires the Node server; opening index.html directly with file:// will not connect to online play. The game is syntax-checked, but still needs a live two-browser test after deployment.

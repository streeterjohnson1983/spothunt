# Spot Hunt

Multiplayer GPS game. One person hosts, others join with a 4-digit code.

## Run it on a computer
    node server.js        # then open http://localhost:3000
(No installs needed. Test mode on the home screen fakes GPS so you can try it at a desk.)

## Put it online so phones can play (needs https for GPS)
1. Create a free GitHub account and upload this folder as a new repository.
2. On render.com: New > Web Service > connect the repository.
3. Runtime: Node. Build command: leave empty. Start command: `node server.js`. Pick the free plan.
4. Open the https:// link Render gives you on your phone. Share it with players.

Free plans sleep when idle, so the first load can take about a minute.
Games are kept in memory and disappear if the server restarts.

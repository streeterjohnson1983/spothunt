// Spot Hunt multiplayer server. No dependencies: just run `node server.js`.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const DEBUG = process.env.DEBUG === '1';
const FT = 0.3048;
const TEAM_NAMES = ['Red', 'Blue', 'Green', 'Orange'];
const games = new Map();

const rnd = n => Math.floor(Math.random() * n);
const clamp = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
const clean = s => String(s || '').replace(/[<>&"']/g, '').trim().slice(0, 16);
const uid = () => Math.random().toString(36).slice(2, 10);

function distFt(a, b) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h)) / FT;
}
function offset(p, eastFt, northFt) {
  const mLat = 111320, mLon = 111320 * Math.cos(p.lat * Math.PI / 180);
  return { lat: p.lat + northFt * FT / mLat, lon: p.lon + eastFt * FT / mLon };
}
function randomSpot(g) {
  const rad = g.settings.fieldFt * Math.sqrt(Math.random()), ang = Math.random() * Math.PI * 2;
  return offset(g.center, rad * Math.cos(ang), rad * Math.sin(ang));
}

function newCode() {
  let c;
  do { c = String(1000 + rnd(9000)); } while (games.has(c));
  return c;
}

function teamScores(g) {
  const n = g.settings.teams;
  if (!n) return null;
  const t = TEAM_NAMES.slice(0, n).map(name => ({ name, score: 0, members: 0 }));
  for (const p of g.players.values()) { t[p.team].score += p.score; t[p.team].members++; }
  return t;
}

function snapshot(g) {
  return {
    code: g.code, phase: g.phase, settings: g.settings, endsAt: g.endsAt, now: Date.now(),
    players: [...g.players.values()].map(p => ({ id: p.id, name: p.name, team: p.team, score: p.score })),
    teams: teamScores(g), winner: g.winner, log: g.log.slice(-6)
  };
}
function broadcast(g) {
  const msg = 'data: ' + JSON.stringify(snapshot(g)) + '\n\n';
  for (const res of g.clients) res.write(msg);
}

function endGame(g) {
  if (g.phase === 'ended') return;
  g.phase = 'ended';
  const teams = teamScores(g);
  const list = teams ? teams.map(t => ({ name: t.name + ' team', score: t.score }))
                     : [...g.players.values()].map(p => ({ name: p.name, score: p.score }));
  list.sort((a, b) => b.score - a.score);
  if (!list.length || list[0].score === 0) g.winner = 'No winner';
  else if (list[1] && list[1].score === list[0].score) g.winner = 'Tie';
  else g.winner = list[0].name;
  broadcast(g);
}

function handlePos(g, p, body) {
  const lat = Number(body.lat), lon = Number(body.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return { error: 'bad position' };
  p.pos = { lat, lon }; p.acc = Number(body.acc) || null; p.seen = Date.now();
  if (g.phase !== 'playing') return { dist: null };

  let best = null, bd = Infinity;
  for (const s of g.spots) { const d = distFt(p.pos, s); if (d < bd) { bd = d; best = s; } }
  if (best && bd <= g.settings.claimFt) {
    g.spots[g.spots.indexOf(best)] = randomSpot(g);          // a fresh spot replaces the found one
    p.score++;
    g.log.push(p.name + ' found a spot!');
    const teams = teamScores(g);
    const target = g.settings.targetPoints;
    if (g.settings.mode === 'race') {
      const hit = teams ? teams.find(t => t.score >= target) : (p.score >= target ? { name: p.name } : null);
      if (hit) { g.winner = teams ? hit.name + ' team' : hit.name; g.phase = 'ended'; }
    }
    broadcast(g);
    return { claimed: true, dist: null };
  }
  return { dist: best ? Math.round(bd) : null };
}

const routes = {
  'POST /api/create'(b) {
    const s = {
      mode: b.mode === 'race' ? 'race' : 'timed',
      minutes: clamp(b.minutes, 1, 120, 10),
      targetPoints: clamp(b.targetPoints, 1, 500, 10),
      teams: [0, 2, 3, 4].includes(Number(b.teams)) ? Number(b.teams) : 0,
      fieldFt: clamp(b.fieldFt, 60, 1500, 200),
      claimFt: clamp(b.claimFt, 5, 60, 15),
      spotCount: clamp(b.spotCount, 1, 30, 10)
    };
    const g = { code: newCode(), hostKey: uid() + uid(), settings: s, phase: 'lobby', players: new Map(),
                spots: [], clients: new Set(), endsAt: null, winner: null, log: [], created: Date.now(), center: null };
    games.set(g.code, g);
    return { code: g.code, hostKey: g.hostKey };
  },
  'POST /api/join'(b) {
    const g = games.get(String(b.code));
    if (!g) return { error: 'Game not found. Check the code.' };
    if (g.phase === 'ended') return { error: 'That game has ended.' };
    if (g.players.size >= 30) return { error: 'Game is full.' };
    const name = clean(b.name) || 'Player';
    const counts = new Array(Math.max(g.settings.teams, 1)).fill(0);
    for (const p of g.players.values()) counts[p.team]++;
    const team = g.settings.teams ? counts.indexOf(Math.min(...counts)) : 0;
    const p = { id: uid(), name, team, score: 0, pos: null, acc: null, seen: 0 };
    g.players.set(p.id, p);
    broadcast(g);
    return { pid: p.id, team };
  },
  'POST /api/pos'(b) {
    const g = games.get(String(b.code)); const p = g && g.players.get(b.pid);
    if (!p) return { error: 'gone' };
    return handlePos(g, p, b);
  },
  'POST /api/start'(b) {
    const g = games.get(String(b.code));
    if (!g || g.hostKey !== b.hostKey) return { error: 'Not allowed' };
    if (g.phase !== 'lobby') return { error: 'Already started' };
    const known = [...g.players.values()].filter(p => p.pos);
    if (!known.length) return { error: 'No player locations yet. Wait for GPS to lock.' };
    g.center = { lat: known.reduce((a, p) => a + p.pos.lat, 0) / known.length,
                 lon: known.reduce((a, p) => a + p.pos.lon, 0) / known.length };
    g.spots = Array.from({ length: g.settings.spotCount }, () => randomSpot(g));
    g.phase = 'playing';
    if (g.settings.mode === 'timed') g.endsAt = Date.now() + g.settings.minutes * 60000;
    broadcast(g);
    return { ok: true };
  },
  'POST /api/end'(b) {
    const g = games.get(String(b.code));
    if (!g || g.hostKey !== b.hostKey) return { error: 'Not allowed' };
    endGame(g);
    return { ok: true };
  }
};

function readBody(req) {
  return new Promise(resolve => {
    let d = '';
    req.on('data', c => { d += c; if (d.length > 10000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch { resolve({}); } });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const key = req.method + ' ' + url.pathname;

  if (key === 'GET /' || key === 'GET /index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(__dirname, 'public', 'index.html')));
  }
  if (key === 'GET /api/events') {
    const g = games.get(url.searchParams.get('code'));
    if (!g) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    g.clients.add(res);
    res.write('data: ' + JSON.stringify(snapshot(g)) + '\n\n');
    req.on('close', () => g.clients.delete(res));
    return;
  }
  if (DEBUG && key === 'GET /api/debug') {
    const g = games.get(url.searchParams.get('code'));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(g ? g.spots : []));
  }
  if (routes[key]) {
    const out = routes[key](await readBody(req));
    res.writeHead(out.error ? 400 : 200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(out));
  }
  res.writeHead(404); res.end('Not found');
});

setInterval(() => {
  const now = Date.now();
  for (const [code, g] of games) {
    if (g.phase === 'playing' && g.endsAt && now >= g.endsAt) endGame(g);
    for (const c of g.clients) c.write(': ping\n\n');           // keep connections alive
    if (now - g.created > 8 * 3600e3) { for (const c of g.clients) c.end(); games.delete(code); }
  }
}, 1000);

server.listen(PORT, () => console.log('Spot Hunt running on port ' + PORT));

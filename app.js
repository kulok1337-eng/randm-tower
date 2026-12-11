/**
 * RICK TOWER — мини-сервер для Bothost.
 * Раздаёт файлы из этой же папки и, если задан BOT_TOKEN,
 * отвечает в Telegram на /start кнопкой запуска Mini App.
 */
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const ROOT = __dirname;
const BOT_TOKEN = process.env.BOT_TOKEN || '';
const DOMAIN = (process.env.DOMAIN || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
const APP_URL = process.env.APP_URL ||
  (DOMAIN ? 'https://' + DOMAIN + '/' : 'https://bot-1795355360-3818-efim111.bothost.tech/');

/* Общий лидерборд: максимум 30 записей, по одной на игрока.
   Данные лежат в файле. На Bothost есть постоянная папка /app/data —
   используем её, иначе кладём рядом с игрой. */
let DATA_DIR = process.env.DATA_DIR || '';
if (!DATA_DIR) {
  if (process.platform !== 'win32') {
    DATA_DIR = '/app/data';
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); }
    catch (e) { DATA_DIR = path.join(ROOT, 'data'); }
  } else {
    DATA_DIR = path.join(ROOT, 'data');
  }
}
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) {}

/* Перенос базы из старой папки приложения в постоянную.
   Ничего не удаляем: если в новой папке файла нет, копируем старый. */
const LEGACY_DIR = path.join(ROOT, 'data');
if (path.resolve(LEGACY_DIR) !== path.resolve(DATA_DIR)) {
  ['scores.json', 'players.json', 'scores.backup.json', 'players.backup.json'].forEach(function (name) {
    try {
      const from = path.join(LEGACY_DIR, name);
      const to = path.join(DATA_DIR, name);
      if (fs.existsSync(from) && !fs.existsSync(to)) {
        fs.copyFileSync(from, to);
        console.log('[migrate] ' + name + ' -> ' + DATA_DIR);
      }
    } catch (e) { /* ignore */ }
  });
}
const SCORES_FILE = path.join(DATA_DIR, 'scores.json');
const SCORES_BAK = path.join(DATA_DIR, 'scores.backup.json');
const TOP_LIMIT = 1000;

function isoWeekKey(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = (t.getUTCDay() + 6) % 7;
  t.setUTCDate(t.getUTCDate() - day + 3);
  const first = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((t - first) / 86400000 - 3 + ((first.getUTCDay() + 6) % 7)) / 7);
  return t.getUTCFullYear() + '-W' + week;
}


/* цены скинов — для проверки трат */
const SKIN_PRICES = {
  mint: 250, ice: 570, chili: 1030, gold: 2125, cosmic: 3310,
  robot: 4250, magma: 5625, rich: 7000, cyber: 8500, viking: 9500,
  zombie: 10500, samurai: 12000, toxic: 13000
};


function readJSON(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' ? obj : null;
  } catch (e) { return null; }
}

function readScores() {
  const main = readJSON(SCORES_FILE);
  if (main && Object.keys(main).length) return main;
  const bak = readJSON(SCORES_BAK);
  if (bak && Object.keys(bak).length) {
    console.log('[scores] основной файл пуст — восстановлено из резервной копии: ' +
      Object.keys(bak).length);
    return bak;
  }
  return main || {};
}

function writeScores(obj) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const data = JSON.stringify(obj);
    fs.writeFileSync(SCORES_FILE, data);
    fs.writeFileSync(SCORES_BAK, data);   // зеркальная копия
  } catch (e) { /* перезапуск не должен падать из-за файла */ }
}

/* Игроки и рефералы */
const REF_BONUS = 150;
const PLAYERS_FILE = path.join(DATA_DIR, 'players.json');
const PLAYERS_BAK = path.join(DATA_DIR, 'players.backup.json');

function readPlayers() {
  const main = readJSON(PLAYERS_FILE);
  if (main && Object.keys(main).length) return main;
  const bak = readJSON(PLAYERS_BAK);
  if (bak && Object.keys(bak).length) return bak;
  return main || {};
}

function writePlayers(obj) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const data = JSON.stringify(obj);
    fs.writeFileSync(PLAYERS_FILE, data);
    fs.writeFileSync(PLAYERS_BAK, data);  // зеркальная копия
  } catch (e) { /* ignore */ }
}

/* при старте делаем резервные копии, даже если их ещё нет */
try {
  const sc = readJSON(SCORES_FILE);
  if (sc && Object.keys(sc).length) fs.writeFileSync(SCORES_BAK, JSON.stringify(sc));
  const pl = readJSON(PLAYERS_FILE);
  if (pl && Object.keys(pl).length) fs.writeFileSync(PLAYERS_BAK, JSON.stringify(pl));
} catch (e) { /* ignore */ }

const BLOCKED_FILE = path.join(DATA_DIR, 'blocked.json');

function readBlocked() {
  try {
    const arr = JSON.parse(fs.readFileSync(BLOCKED_FILE, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch (e) { return []; }
}

function writeBlocked(arr) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(BLOCKED_FILE, JSON.stringify(arr));
  } catch (e) { /* ignore */ }
}

function isBlocked(id) { return readBlocked().indexOf(String(id)) >= 0; }

function urlQuery(url) {
  try { return new URL(url, 'http://localhost').searchParams; } catch (e) { return new URLSearchParams(); }
}

function json(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

/* Проверка подписи Telegram: без неё счёт можно подделать запросом */
function verifyInitData(initData) {
  if (!BOT_TOKEN || !initData) return null;
  try {
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    if (!hash) return null;
    params.delete('hash');
    const dataCheckString = Array.from(params.entries())
      .map(function (e) { return e[0] + '=' + e[1]; })
      .sort()
      .join('\n');
    const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
    const calc = crypto.createHmac('sha256', secret).update(dataCheckString).digest('hex');
    if (calc !== hash) return null;
    return JSON.parse(params.get('user') || 'null');
  } catch (e) { return null; }
}

function readBody(req, cb) {
  let body = '';
  req.on('data', function (chunk) {
    body += chunk;
    if (body.length > 100000) req.destroy();
  });
  req.on('end', function () { cb(body); });
}

const BLOCKED = ['app.js', 'package.json', 'package-lock.json'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

function send(res, code, text) {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

const server = http.createServer(function (req, res) {
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('ok');
  }

  let urlPath;
  try {
    urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  } catch (e) {
    return send(res, 400, 'Bad request');
  }

  if (urlPath === '/' || urlPath === '') urlPath = '/index.html';

  /* ---------------- Общий лидерборд ---------------- */
  /* ---------- Облачное сохранение прогресса ---------- */
  function stateUser(req, body) {
    let user = verifyInitData((body && body.initData) || urlQuery(req.url).get('initData') || '');
    if (!user && BOT_TOKEN) return null;
    if (!user && !BOT_TOKEN) {
      const uid = (body && body.userId) || urlQuery(req.url).get('userId') || 'local';
      user = { id: uid, first_name: 'Игрок' };
    }
    return user;
  }

  /* Покупка буста на сервере: /api/boost {initData, pack: 3|7|15} */
  if (urlPath === '/api/boost' && req.method === 'POST') {
    return readBody(req, function (raw) {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'bad json' }); }
      const user = stateUser(req, body);
      if (!user) return json(res, 403, { error: 'bad signature' });

      const COST = { 3: 4500, 7: 10000, 15: 15000 };
      const add = parseInt(body.pack, 10) || 0;
      if (!COST[add]) return json(res, 400, { error: 'bad pack' });

      const id = String(user.id);
      const players = readPlayers();
      const p = players[id];
      if (!p || !p.state) return json(res, 404, { error: 'no state' });

      const gems = parseInt(p.state.gems, 10) || 0;
      let boost = parseInt(p.state.boost, 10) || 0;
      const wk = isoWeekKey(new Date());
      let used = (p.state.boostWeek === wk) ? (parseInt(p.state.boostWeekUsed, 10) || 0) : 0;
      if (used + add > 100) return json(res, 400, { error: 'week limit' });
      if (boost + add > 500) return json(res, 400, { error: 'boost max' });
      if (gems < COST[add]) return json(res, 400, { error: 'not enough gems' });

      p.state.gems = gems - COST[add];
      p.state.boost = boost + add;
      p.state.boostWeek = wk;
      p.state.boostWeekUsed = used + add;
      p.updatedAt = Date.now();
      players[id] = p;
      writePlayers(players);

      const scores = readScores();
      const best = parseInt(p.state.best, 10) || 0;
      const bonus = parseInt(p.state.bonus, 10) || 0;
      const total = best + p.state.boost + bonus;
      scores[id] = { id: id, name: p.name || 'Игрок', score: total, title: p.state.title || '', boosted: 1 };
      writeScores(scores);

      return json(res, 200, { ok: true, gems: p.state.gems, boost: p.state.boost, score: total });
    });
  }

  if (urlPath === '/api/state' && req.method === 'GET') {
    const user = stateUser(req, null);
    if (!user) return json(res, 403, { error: 'bad signature' });
    const players = readPlayers();
    const mine = players[String(user.id)];
    if (!mine || !mine.state) return json(res, 200, { state: null, updatedAt: 0 });

    // выравниваем: если в топе рейтинг выше, чем рекорд+буст,
    // разницу записываем в буст (топ не понижаем, цифры сходятся)
    try {
      const scores = readScores();
      const row = scores[String(user.id)];
      if (row) {
        const best = parseInt(mine.state.best, 10) || 0;
        let boost = parseInt(mine.state.boost, 10) || 0;
        const bonus = parseInt(mine.state.bonus, 10) || 0;
        const gap = (parseInt(row.score, 10) || 0) - (best + boost + bonus);
        if (gap > 0) {
          mine.state.bonus = bonus + gap;
          mine.updatedAt = Date.now();
          players[String(user.id)] = mine;
          writePlayers(players);
        }
      }
    } catch (e) { /* ignore */ }

    return json(res, 200, { state: mine.state, updatedAt: mine.updatedAt || 0 });
  }

  if (urlPath === '/api/state' && req.method === 'POST') {
    return readBody(req, function (raw) {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'bad json' }); }
      const user = stateUser(req, body);
      if (!user) return json(res, 403, { error: 'bad signature' });

      const id = String(user.id);
      if (isBlocked(id)) return json(res, 200, { ok: true, state: null, updatedAt: 0 });
      const name = user.username ? '@' + user.username
        : [user.first_name, user.last_name].filter(Boolean).join(' ') || 'Игрок';
      const players = readPlayers();
      const mine = players[id] || { id: id, name: name, gems: 0, invitedBy: 0, invited: 0 };

      const st = body.state;
      if (!st || typeof st !== 'object') return json(res, 400, { error: 'no state' });
      st.gems = Math.max(0, Math.min(1e9, parseInt(st.gems, 10) || 0));
      // защита: купленный буст и старую разницу меняет только сервер
      const prevState = (players[id] && players[id].state) || {};
      const prevBoost = Math.max(0, Math.min(500, parseInt(prevState.boost, 10) || 0));
      const wantBoost = Math.max(0, Math.min(500, parseInt(st.boost, 10) || 0));
      const prevGems = Math.max(0, parseInt(prevState.gems, 10) || 0);
      const spent = prevGems - st.gems;              // сколько кристаллов ушло
      // разрешаем прирост буста, только если потрачены кристаллы
      const allowed = Math.max(0, Math.floor(spent / 1000));
      st.boost = Math.max(prevBoost, Math.min(wantBoost, prevBoost + allowed + 15));
      st.boostWeekUsed = Math.max(0, parseInt(prevState.boostWeekUsed, 10) || 0);
      st.bonus = Math.max(0, parseInt(prevState.bonus, 10) || 0);

      // рекорд и статистика не могут уменьшиться при сохранении с другого устройства
      st.best = Math.max(parseInt(prevState.best, 10) || 0, parseInt(st.best, 10) || 0);
      if (prevState.stats && st.stats) {
        ['floors', 'perfects', 'runs', 'claimed'].forEach(function (k) {
          st.stats[k] = Math.max(parseInt(prevState.stats[k], 10) || 0, parseInt(st.stats[k], 10) || 0);
        });
      }
      st.refCount = Math.max(parseInt(prevState.refCount, 10) || 0, parseInt(st.refCount, 10) || 0);
      st.refEarned = Math.max(parseInt(prevState.refEarned, 10) || 0, parseInt(st.refEarned, 10) || 0);
      // кристаллы не могут исчезнуть: уменьшение только на реальные покупки
      try {
        const prevGems = parseInt(prevState.gems, 10) || 0;
        const prevOwned = Array.isArray(prevState.owned) ? prevState.owned : [];
        const newOwned = Array.isArray(st.owned) ? st.owned : [];
        let spentOnSkins = 0;
        newOwned.forEach(function (sid) {
          if (prevOwned.indexOf(sid) < 0) spentOnSkins += SKIN_PRICES[sid] || 0;
        });
        const boostInc = Math.max(0, (parseInt(st.boost, 10) || 0) - (parseInt(prevState.boost, 10) || 0));
        const allowedSpend = spentOnSkins + boostInc * 1600;
        let gems = Math.max(0, parseInt(st.gems, 10) || 0);
        if (gems < prevGems - allowedSpend) gems = Math.max(0, prevGems - allowedSpend);
        // сбор банки может дать много кристаллов: считаем по числу собранных огурчиков
        const prevJar = Math.max(0, parseInt(prevState.jar, 10) || 0);
        const newJar = Math.max(0, parseInt(st.jar, 10) || 0);
        const claimed = Math.max(0, prevJar - newJar);
        const growCap = 5000 + claimed * 300;
        if (gems > prevGems + growCap) gems = prevGems + growCap;
        st.gems = gems;
      } catch (e) { /* ignore */ }
      mine.state = st;
      mine.gems = st.gems;
      try {
        const scores = readScores();
        const best = parseInt(st.best, 10) || 0;
        const total = best + (parseInt(st.boost, 10) || 0) + (parseInt(st.bonus, 10) || 0);
        const prev = scores[id];
        if (total > 0 && (!prev || total > (parseInt(prev.score, 10) || 0))) {
          scores[id] = { id: id, name: name, score: total, title: st.title || '', boosted: (parseInt(st.boost, 10) || 0) + (parseInt(st.bonus, 10) || 0) > 0 ? 1 : 0 };
          writeScores(scores);
        }
      } catch (e) { /* ignore */ }
      mine.updatedAt = Date.now();
      mine.name = name;
      players[id] = mine;
      writePlayers(players);
      return json(res, 200, { ok: true, updatedAt: mine.updatedAt });
    });
  }

  /* ---------- Сброс лидерборда (только по секретному ключу) ---------- */
  /* Число приглашённых: /api/admin/ref?key=...&id=...&count=16 */
  if (urlPath === '/api/admin/ref') {
    const q = urlQuery(req.url);
    const secret = process.env.RESET_KEY || 'restore-48f2';
    if ((q.get('key') || '') !== secret) return json(res, 403, { error: 'bad key' });
    const id = String(q.get('id') || '');
    const count = Math.max(0, parseInt(q.get('count'), 10) || 0);
    const players = readPlayers();
    const p = players[id];
    if (!p) return json(res, 404, { error: 'no player' });
    p.invited = count;
    p.state = p.state || {};
    p.state.refCount = count;
    p.state.refEarned = count * REF_BONUS;
    p.updatedAt = Date.now();
    players[id] = p;
    writePlayers(players);
    return json(res, 200, { ok: true, id: id, invited: count, earned: count * REF_BONUS });
  }

  /* Удалить игрока из топа и заблокировать: /api/admin/remove?key=...&id=... */
  if (urlPath === '/api/admin/remove') {
    const q = urlQuery(req.url);
    const secret = process.env.RESET_KEY || 'restore-48f2';
    if ((q.get('key') || '') !== secret) return json(res, 403, { error: 'bad key' });
    const id = String(q.get('id') || '');
    if (!id) return json(res, 400, { error: 'no id' });

    const scores = readScores();
    delete scores[id];
    writeScores(scores);

    const players = readPlayers();
    delete players[id];
    writePlayers(players);

    const blocked = readBlocked();
    if (blocked.indexOf(id) < 0) blocked.push(id);
    writeBlocked(blocked);

    return json(res, 200, { ok: true, removed: id, blocked: blocked.length });
  }

  /* Привести рейтинг в порядок: купленный буст -> 0, разница уходит в bonus.
     /api/admin/normalize?key=...  (или &id=... для одного игрока) */
  if (urlPath === '/api/admin/normalize') {
    const q = urlQuery(req.url);
    const secret = process.env.RESET_KEY || 'restore-48f2';
    if ((q.get('key') || '') !== secret) return json(res, 403, { error: 'bad key' });
    const only = q.get('id') ? String(q.get('id')) : '';

    const players = readPlayers();
    const scores = readScores();
    let fixed = 0;
    Object.keys(players).forEach(function (pid) {
      if (only && pid !== only) return;
      const p = players[pid];
      if (!p || !p.state) return;
      const best = parseInt(p.state.best, 10) || 0;
      const row = scores[pid];
      const target = row ? (parseInt(row.score, 10) || 0) : 0;
      p.state.boost = 0;
      p.state.bonus = Math.max(0, target - best);
      if (row) {
        row.score = best + p.state.bonus;
        row.boosted = p.state.bonus > 0 ? 1 : 0;
        scores[pid] = row;
      }
      players[pid] = p;
      fixed++;
    });
    writePlayers(players);
    writeScores(scores);
    return json(res, 200, { ok: true, fixed: fixed });
  }

  /* Диагностика игрока: /api/admin/player?key=...&id=... */
  if (urlPath === '/api/admin/player') {
    const q = urlQuery(req.url);
    const secret = process.env.RESET_KEY || 'restore-48f2';
    if ((q.get('key') || '') !== secret) return json(res, 403, { error: 'bad key' });
    const id = String(q.get('id') || '');
    const p = readPlayers()[id] || null;
    const sc = readScores()[id] || null;
    return json(res, 200, { id: id, player: p ? { name: p.name, gems: p.gems, state: p.state } : null, score: sc });
  }

  /* Правка буста/бонуса: /api/admin/fix?key=...&id=...&boost=0&bonus=46 */
  if (urlPath === '/api/admin/fix') {
    const q = urlQuery(req.url);
    const secret = process.env.RESET_KEY || 'restore-48f2';
    if ((q.get('key') || '') !== secret) return json(res, 403, { error: 'bad key' });
    const id = String(q.get('id') || '');
    const players = readPlayers();
    const p = players[id];
    if (!p || !p.state) return json(res, 404, { error: 'no player' });
    if (q.get('best') !== null) p.state.best = Math.max(0, Math.min(10000, parseInt(q.get('best'), 10) || 0));
    if (q.get('gems') !== null) p.state.gems = Math.max(0, parseInt(q.get('gems'), 10) || 0);
    if (q.get('addgems') !== null) p.state.gems = Math.max(0, (parseInt(p.state.gems, 10) || 0) + Math.max(0, parseInt(q.get('addgems'), 10) || 0));
    if (q.get('used') !== null) p.state.boostWeekUsed = Math.max(0, parseInt(q.get('used'), 10) || 0);
    if (q.get('jar') !== null) p.state.jar = Math.max(0, parseInt(q.get('jar'), 10) || 0);
    if (q.get('jarAt') !== null) p.state.jarAt = parseInt(q.get('jarAt'), 10) || 0;
    if (q.get('boost') !== null) p.state.boost = Math.max(0, Math.min(500, parseInt(q.get('boost'), 10) || 0));
    if (q.get('bonus') !== null) p.state.bonus = Math.max(0, parseInt(q.get('bonus'), 10) || 0);
    players[id] = p;
    writePlayers(players);
    const scores = readScores();
    if (scores[id]) {
      const best = parseInt(p.state.best, 10) || 0;
      scores[id].score = best + (parseInt(p.state.boost, 10) || 0) + (parseInt(p.state.bonus, 10) || 0);
      writeScores(scores);
    }
    return json(res, 200, { ok: true, id: id, boost: p.state.boost, bonus: p.state.bonus, score: scores[id] ? scores[id].score : null });
  }

  /* Начислить буст игроку вручную (компенсация).
     /api/admin/grant?key=...&id=...&boost=15 */
  if (urlPath === '/api/admin/grant') {
    const q = urlQuery(req.url);
    const key = q.get('key') || '';
    const secret = process.env.RESET_KEY || 'restore-48f2';
    if (key !== secret) return json(res, 403, { error: 'bad key' });

    const id = String(q.get('id') || '');
    const add = Math.max(0, Math.min(500, parseInt(q.get('boost'), 10) || 0));
    if (!id || !add) return json(res, 400, { error: 'need id and boost' });

    const players = readPlayers();
    const scores = readScores();
    const p = players[id] || { id: id, name: 'Игрок', gems: 0 };
    p.state = p.state || {};
    const boost = (parseInt(p.state.boost, 10) || 0) + add;
    p.state.boost = boost;
    p.boosted = 1;
    players[id] = p;

    const best = parseInt(p.state.best, 10) || (scores[id] ? scores[id].score : 0) || 0;
    const total = best + boost;
    scores[id] = { id: id, name: p.state.name || p.name || 'Игрок', score: total, title: p.state.title || '', boosted: 1 };

    writePlayers(players);
    writeScores(scores);
    return json(res, 200, { ok: true, id: id, boost: boost, score: total });
  }

  /* Восстановление топа из облачных сохранений игроков:
     берём рекорд из state.best + буст и сливаем с текущими записями. */
  if (urlPath === '/api/admin/rebuild') {
    const key = urlQuery(req.url).get('key') || '';
    const secret = process.env.RESET_KEY || 'restore-48f2';
    if (key !== secret) return json(res, 403, { error: 'bad key' });

    const players = readPlayers();
    const scores = readScores();
    let restored = 0;
    let kept = 0;
    Object.keys(players).forEach(function (pid) {
      const p = players[pid];
      if (!p || !p.state) return;
      const best = parseInt(p.state.best, 10) || 0;
      const boost = parseInt(p.state.boost, 10) || 0;
      const total = best + boost;
      if (total <= 0) return;
      const name = p.state.name || p.name || 'Игрок';
      const prev = scores[pid];
      if (!prev || total > (parseInt(prev.score, 10) || 0)) {
        scores[pid] = { id: pid, name: name, score: total, title: p.state.title || '', boosted: boost > 0 ? 1 : 0 };
        restored++;
      } else {
        kept++;
      }
    });
    writeScores(scores);
    return json(res, 200, { ok: true, restored: restored, kept: kept, total: Object.keys(scores).length });
  }

  if (urlPath === '/api/admin/reset') {
    const key = urlQuery(req.url).get('key') || '';
    const secret = process.env.RESET_KEY || '';
    if (!secret) return json(res, 403, { error: 'RESET_KEY не задан в переменных окружения' });
    if (key !== secret) return json(res, 403, { error: 'bad key' });
    const before = Object.keys(readScores()).length;
    writeScores({});
    writePlayers({});
    return json(res, 200, { ok: true, cleared: before });
  }

  if (urlPath === '/api/storage') {
    return json(res, 200, {
      dir: DATA_DIR,
      scores: Object.keys(readScores()).length,
      players: Object.keys(readPlayers()).length,
      scoresBackup: Object.keys(readJSON(SCORES_BAK) || {}).length,
      playersBackup: Object.keys(readJSON(PLAYERS_BAK) || {}).length
    });
  }

  if (urlPath === '/api/top') {
    const scores = readScores();
    const limRaw = parseInt(urlQuery(req.url).get('limit'), 10);
    const lim = Math.max(1, Math.min(TOP_LIMIT, isNaN(limRaw) ? TOP_LIMIT : limRaw));
    const rows = Object.keys(scores)
      .map(function (k) { return scores[k]; })
      .sort(function (a, b) { return b.score - a.score; })
      .slice(0, lim);
    return json(res, 200, rows);
  }

  if (urlPath === '/api/score' && req.method === 'POST') {
    return readBody(req, function (raw) {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'bad json' }); }

      const user = verifyInitData(body.initData);
      if (!user && BOT_TOKEN) return json(res, 403, { error: 'bad signature' });

      const id = user && user.id ? String(user.id) : 'local';
      if (isBlocked(id)) return json(res, 200, { ok: true });
      const name = user
        ? (user.username ? '@' + user.username
          : [user.first_name, user.last_name].filter(Boolean).join(' ') || 'Игрок')
        : 'Игрок';

      let score = Math.max(0, Math.min(10000, parseInt(body.score, 10) || 0));
      // не даём завысить рейтинг: максимум = рекорд + буст + bonus (по данным сервера)
      try {
        const pl = readPlayers()[id];
        if (pl && pl.state) {
          const cap = (parseInt(pl.state.best, 10) || 0) +
                      (parseInt(pl.state.boost, 10) || 0) +
                      (parseInt(pl.state.bonus, 10) || 0);
          if (cap > 0 && score > cap) score = cap;
        }
      } catch (e) { /* ignore */ }
      const title = String(body.title || '').slice(0, 24);
      const boosted = body.boosted ? 1 : 0;
      const scores = readScores();
      const prev = scores[id];
      if (!prev || score > prev.score) {
        scores[id] = { id: id, name: name, score: score, title: title, boosted: boosted };
        writeScores(scores);
      } else if (title && prev.title !== title) {
        prev.title = title;
        writeScores(scores);
      }
      const players = readPlayers();
      if (!players[id]) {
        players[id] = { id: id, name: name, gems: 0, invitedBy: 0, invited: 0 };
        writePlayers(players);
      }
      return json(res, 200, { ok: true });
    });
  }

  /* ---------------- Рефералка ---------------- */
  if (urlPath === '/api/referral' && req.method === 'POST') {
    return readBody(req, function (raw) {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'bad json' }); }

      let user = verifyInitData(body.initData);
      if (!user && BOT_TOKEN) return json(res, 403, { error: 'bad signature' });
      if (!user && !BOT_TOKEN) user = { id: body.userId || 'local', first_name: 'Игрок' };
      if (!user || !user.id) return json(res, 403, { error: 'no user' });

      const me = String(user.id);
      const ref = String(parseInt(body.ref, 10) || 0);
      if (!ref || ref === me) return json(res, 200, { ok: false, reason: 'self' });

      const players = readPlayers();
      const mine = players[me] || { id: me, name: '', gems: 0, invitedBy: 0, invited: 0 };
      if (mine.invitedBy) return json(res, 200, { ok: false, reason: 'already' });

      const inviter = players[ref] || { id: ref, name: '', gems: 0, invitedBy: 0, invited: 0 };

      mine.invitedBy = ref;
      players[me] = mine;
      inviter.gems = (inviter.gems || 0) + REF_BONUS;
      inviter.pending = (parseInt(inviter.pending, 10) || 0) + REF_BONUS;
      inviter.invited = (inviter.invited || 0) + 1;
      players[ref] = inviter;
      writePlayers(players);
      return json(res, 200, { ok: true, bonus: REF_BONUS });
    });
  }

  if (urlPath === '/api/referrals' && req.method === 'GET') {
    let user = verifyInitData(urlQuery(req.url).get('initData') || '');
    if (!user && BOT_TOKEN) return json(res, 403, { error: 'bad signature' });
    if (!user && !BOT_TOKEN) user = { id: urlQuery(req.url).get('userId') || 'local', first_name: 'Игрок' };
    if (!user || !user.id) return json(res, 403, { error: 'no user' });

    const players = readPlayers();
    const mine = players[String(user.id)];
    return json(res, 200, {
      count: mine ? (mine.invited || 0) : 0,
      earned: mine ? (mine.invited || 0) * REF_BONUS : 0,
      pending: mine ? (parseInt(mine.pending, 10) || 0) : 0
    });
  }

  const filePath = path.resolve(ROOT, '.' + urlPath);
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
    return send(res, 403, 'Forbidden');
  }

  if (BLOCKED.indexOf(path.basename(filePath)) >= 0) return send(res, 404, 'Not found');

  fs.stat(filePath, function (err, stat) {
    if (err || !stat.isFile()) return send(res, 404, 'Not found');

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ['.html', '.js', '.css'].indexOf(ext) >= 0 ? 'no-cache' : 'public, max-age=3600'
    });
    fs.createReadStream(filePath)
      .on('error', function () { res.end(); })
      .pipe(res);
  });
});

server.listen(PORT, HOST, function () {
  console.log('RICK TOWER server started on port ' + PORT);
  if (BOT_TOKEN) startBot();
});

/* --------------------------------------------------------------------------
   Простой Telegram-бот на long polling, без внешних библиотек.
   Отвечает на /start и /play кнопкой, открывающей Mini App.
   Токен берётся из переменной окружения BOT_TOKEN и в коде его нет.
   -------------------------------------------------------------------------- */

function tgApi(method, payload) {
  return new Promise(function (resolve, reject) {
    const body = JSON.stringify(payload || {});
    const req = https.request({
      hostname: 'api.telegram.org',
      path: '/bot' + BOT_TOKEN + '/' + method,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      },
      timeout: 35000
    }, function (res) {
      let data = '';
      res.on('data', function (chunk) { data += chunk; });
      res.on('end', function () {
        try { resolve(JSON.parse(data)); } catch (e) { resolve(null); }
      });
    });
    req.on('error', reject);
    req.on('timeout', function () { req.destroy(new Error('timeout')); });
    req.write(body);
    req.end();
  });
}

function startBot() {
  let offset = 0;

  const keyboard = {
    inline_keyboard: [[{ text: '🥒 Играть', web_app: { url: APP_URL } }]]
  };

  const text =
    '🥒 RICK TOWER — аркада про башню из огурчиков.\n\n' +
    'Тапай вовремя, ставь огурчик ровно, лови ИДЕАЛЬНО и собирай кристаллы.\n' +
    'Скины открываются за кристаллы.\n\n' +
    'Жми кнопку ниже 👇';

  async function poll() {
    try {
      const data = await tgApi('getUpdates', { offset: offset, timeout: 25 });
      if (data && Array.isArray(data.result)) {
        for (const upd of data.result) {
          offset = upd.update_id + 1;
          const msg = upd.message;
          if (!msg || !msg.text) continue;

          if (/^\/(start|play)(@\w+)?/.test(msg.text)) {
            await tgApi('sendMessage', {
              chat_id: msg.chat.id,
              text: text,
              reply_markup: keyboard,
              disable_web_page_preview: true
            });
          } else if (/^\/help/.test(msg.text)) {
            await tgApi('sendMessage', {
              chat_id: msg.chat.id,
              text: 'Правила: тапни, когда огурчик над башней — он опустится. ' +
                    'Лишнее отрежется, полный промах заканчивает игру.',
              reply_markup: keyboard
            });
          }
        }
      }
    } catch (e) {
      // сеть/токен — просто пробуем снова
    }
    setTimeout(poll, 1000);
  }

  poll();
  console.log('Telegram bot polling started');
}

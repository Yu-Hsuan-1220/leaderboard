import http from 'node:http';
import { normalizeGame, normalizeName } from './store.js';

const MAX_BODY_BYTES = 16 * 1024;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 1000;

class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const badRequest = (message) => new HttpError(400, 'bad_request', message);

function send(res, status, body) {
  if (body === undefined) {
    res.writeHead(status).end();
    return;
  }
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(json);
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'payload_too_large', 'Request body too large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
  } catch {
    throw badRequest('Body must be valid JSON');
  }
}

function requireName(raw) {
  const n = normalizeName(raw);
  if (!n) throw badRequest('name must be 1-20 characters');
  return n;
}

function requireGame(raw) {
  const game = normalizeGame(raw);
  if (!game) throw badRequest('game id must match [a-z0-9][a-z0-9_-]{0,63}');
  return game;
}

function parseLimit(value) {
  if (value === null) return DEFAULT_LIMIT;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw badRequest('limit must be a positive integer');
  return Math.min(n, MAX_LIMIT);
}

function decodeSegment(seg) {
  try {
    return decodeURIComponent(seg);
  } catch {
    throw badRequest('Malformed URL');
  }
}

/**
 * Routes (all JSON):
 *   GET  /healthz
 *   GET  /api/players                      -> ["Amy", ...]          all registered names
 *   POST /api/players          {name}      -> 201 {name, createdAt} | 409 name_taken
 *   GET  /api/players/:name                -> {name, createdAt, scores:[{game, score, updatedAt}]}
 *   GET  /api/games/:game/leaderboard?limit=100 -> [{rank, name, score}, ...]
 *   GET  /api/games/:game/top              -> {name, score} | null
 *   GET  /api/games/:game/players          -> ["Amy", ...]          names that played this game
 *   POST /api/games/:game/scores {name, score} -> {name, game, score, best, updated, rank, isTop}
 */
async function route(store, req, res, url) {
  const method = req.method;
  const seg = url.pathname.split('/').filter(Boolean).map(decodeSegment);
  const allow = (...methods) => {
    if (!methods.includes(method)) {
      throw new HttpError(405, 'method_not_allowed', `Use ${methods.join(', ')}`);
    }
  };

  if (seg.length === 1 && seg[0] === 'healthz') {
    allow('GET', 'HEAD');
    store.ping();
    return send(res, 200, { ok: true });
  }

  if (seg[0] !== 'api') throw new HttpError(404, 'not_found', 'Not found');

  // /api/players
  if (seg[1] === 'players' && seg.length === 2) {
    allow('GET', 'POST');
    if (method === 'GET') return send(res, 200, store.listPlayers());
    const body = await readJson(req);
    const n = requireName(body?.name);
    const { created, player } = store.createPlayer(n);
    if (!created) {
      throw new HttpError(409, 'name_taken', 'This name is already registered', { name: player.name });
    }
    return send(res, 201, player);
  }

  // /api/players/:name
  if (seg[1] === 'players' && seg.length === 3) {
    allow('GET');
    const n = requireName(seg[2]);
    const player = store.getPlayer(n.key);
    if (!player) throw new HttpError(404, 'player_not_found', 'Player is not registered');
    return send(res, 200, { ...player, scores: store.playerScores(n.key) });
  }

  // /api/games/:game/...
  if (seg[1] === 'games' && seg.length === 4) {
    const game = requireGame(seg[2]);
    switch (seg[3]) {
      case 'leaderboard':
        allow('GET');
        return send(res, 200, store.leaderboard(game, parseLimit(url.searchParams.get('limit'))));
      case 'top':
        allow('GET');
        return send(res, 200, store.top(game));
      case 'players':
        allow('GET');
        return send(res, 200, store.gamePlayers(game));
      case 'scores': {
        allow('POST');
        const body = await readJson(req);
        const n = requireName(body?.name);
        const score = body?.score;
        if (typeof score !== 'number' || !Number.isFinite(score)) {
          throw badRequest('score must be a finite number');
        }
        if (!store.getPlayer(n.key)) {
          throw new HttpError(404, 'player_not_found', 'Register the player first (POST /api/players)');
        }
        return send(res, 200, store.submitScore(game, n.key, score));
      }
    }
  }

  throw new HttpError(404, 'not_found', 'Not found');
}

export function createApp(store, { allowedOrigins = '*', log = true } = {}) {
  const origins = allowedOrigins
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const allowAll = origins.includes('*');

  return http.createServer(async (req, res) => {
    const started = Date.now();
    const origin = req.headers.origin;
    if (allowAll) {
      res.setHeader('Access-Control-Allow-Origin', '*');
    } else {
      res.setHeader('Vary', 'Origin');
      if (origin && origins.includes(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
    }

    try {
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        res.setHeader('Access-Control-Max-Age', '86400');
        send(res, 204);
      } else {
        const url = new URL(req.url, 'http://localhost');
        await route(store, req, res, url);
      }
    } catch (err) {
      if (err instanceof HttpError) {
        send(res, err.status, { error: err.code, message: err.message, ...err.extra });
      } else {
        console.error(err);
        send(res, 500, { error: 'internal', message: 'Internal server error' });
      }
    } finally {
      if (log && req.url !== '/healthz') {
        console.log(`${req.method} ${req.url} ${res.statusCode} ${Date.now() - started}ms`);
      }
    }
  });
}

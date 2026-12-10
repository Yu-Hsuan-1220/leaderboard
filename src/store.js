import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS players (
  key        TEXT PRIMARY KEY,          -- normalized, lower-cased name (case-insensitive identity)
  name       TEXT NOT NULL,             -- display name as first registered
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scores (
  game       TEXT NOT NULL,
  player_key TEXT NOT NULL REFERENCES players(key),
  score      REAL NOT NULL,             -- personal best for this game
  updated_at TEXT NOT NULL,             -- when the personal best was achieved (tie-break)
  PRIMARY KEY (game, player_key)
);

CREATE INDEX IF NOT EXISTS idx_scores_game_rank ON scores (game, score DESC, updated_at ASC);
`;

const NAME_MAX = 20;
const GAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** Returns { name, key } or null when the name is invalid. */
export function normalizeName(raw) {
  if (typeof raw !== 'string') return null;
  const name = raw.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const length = [...name].length;
  if (length < 1 || length > NAME_MAX) return null;
  if (/[\p{Cc}\p{Cf}]/u.test(name)) return null; // control / zero-width characters
  return { name, key: name.toLowerCase() };
}

/** Returns the lower-cased game id or null when invalid. */
export function normalizeGame(raw) {
  if (typeof raw !== 'string') return null;
  const game = raw.trim().toLowerCase();
  return GAME_RE.test(game) ? game : null;
}

export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);

  const q = {
    ping: db.prepare('SELECT 1 AS ok'),
    getPlayer: db.prepare('SELECT name, created_at AS createdAt FROM players WHERE key = ?'),
    insertPlayer: db.prepare(
      'INSERT INTO players (key, name, created_at) VALUES (?, ?, ?) ON CONFLICT (key) DO NOTHING',
    ),
    listPlayers: db.prepare('SELECT name FROM players ORDER BY name COLLATE NOCASE'),
    playerScores: db.prepare(
      'SELECT game, score, updated_at AS updatedAt FROM scores WHERE player_key = ? ORDER BY game',
    ),
    upsertScore: db.prepare(`
      INSERT INTO scores (game, player_key, score, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (game, player_key) DO UPDATE
        SET score = excluded.score, updated_at = excluded.updated_at
        WHERE excluded.score > scores.score`),
    getBest: db.prepare('SELECT score FROM scores WHERE game = ? AND player_key = ?'),
    rankOf: db.prepare('SELECT COUNT(*) + 1 AS rank FROM scores WHERE game = ? AND score > ?'),
    top: db.prepare(`
      SELECT p.name, s.score FROM scores s JOIN players p ON p.key = s.player_key
      WHERE s.game = ? ORDER BY s.score DESC, s.updated_at ASC LIMIT 1`),
    leaderboard: db.prepare(`
      SELECT RANK() OVER (ORDER BY s.score DESC) AS rank, p.name, s.score
      FROM scores s JOIN players p ON p.key = s.player_key
      WHERE s.game = ? ORDER BY s.score DESC, s.updated_at ASC LIMIT ?`),
    gamePlayers: db.prepare(`
      SELECT p.name FROM scores s JOIN players p ON p.key = s.player_key
      WHERE s.game = ? ORDER BY p.name COLLATE NOCASE`),
  };

  const now = () => new Date().toISOString();

  return {
    ping: () => q.ping.get().ok === 1,

    /** { created: true, player } or { created: false, player: existing } */
    createPlayer({ name, key }) {
      const { changes } = q.insertPlayer.run(key, name, now());
      return { created: changes > 0, player: q.getPlayer.get(key) };
    },

    getPlayer: (key) => q.getPlayer.get(key) ?? null,

    listPlayers: () => q.listPlayers.all().map((r) => r.name),

    playerScores: (key) => q.playerScores.all(key),

    /** Keeps the higher score. Caller must ensure the player exists. */
    submitScore(game, key, score) {
      const { changes } = q.upsertScore.run(game, key, score, now());
      const best = q.getBest.get(game, key).score;
      const { rank } = q.rankOf.get(game, best);
      const top = q.top.get(game);
      const name = q.getPlayer.get(key).name;
      return { name, game, score, best, updated: changes > 0, rank, isTop: top.name === name };
    },

    top: (game) => q.top.get(game) ?? null,

    leaderboard: (game, limit) => q.leaderboard.all(game, limit),

    gamePlayers: (game) => q.gamePlayers.all(game).map((r) => r.name),

    close: () => db.close(),
  };
}

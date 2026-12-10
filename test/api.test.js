import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { openStore } from '../src/store.js';

let server;
let base;

before(async () => {
  server = createApp(openStore(':memory:'), { log: false });
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

async function call(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined, headers: res.headers };
}

test('healthz', async () => {
  const r = await call('GET', '/healthz');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true });
});

test('register players, case-insensitive uniqueness', async () => {
  let r = await call('POST', '/api/players', { name: '  Amy  ' });
  assert.equal(r.status, 201);
  assert.equal(r.body.name, 'Amy');

  r = await call('POST', '/api/players', { name: 'aMY' });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'name_taken');
  assert.equal(r.body.name, 'Amy');

  r = await call('POST', '/api/players', { name: '小明' });
  assert.equal(r.status, 201);
  r = await call('POST', '/api/players', { name: 'bob' });
  assert.equal(r.status, 201);

  r = await call('POST', '/api/players', { name: '' });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/players', { name: 'x'.repeat(21) });
  assert.equal(r.status, 400);

  r = await call('GET', '/api/players');
  assert.deepEqual(r.body, ['Amy', 'bob', '小明']);
});

test('score requires registered player and valid number', async () => {
  let r = await call('POST', '/api/games/snake/scores', { name: 'nobody', score: 1 });
  assert.equal(r.status, 404);
  assert.equal(r.body.error, 'player_not_found');

  r = await call('POST', '/api/games/snake/scores', { name: 'Amy', score: '10' });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/games/bad game!/scores', { name: 'Amy', score: 1 });
  assert.equal(r.status, 400);
});

test('only keeps the personal best; top / leaderboard / players', async () => {
  const empty = await call('GET', '/api/games/snake/top');
  assert.equal(empty.status, 200);
  assert.equal(empty.body, null);

  let r = await call('POST', '/api/games/snake/scores', { name: 'amy', score: 10.5 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { name: 'Amy', game: 'snake', score: 10.5, best: 10.5, updated: true, rank: 1, isTop: true });

  r = await call('POST', '/api/games/snake/scores', { name: 'Amy', score: 3 });
  assert.equal(r.body.updated, false);
  assert.equal(r.body.best, 10.5);

  r = await call('POST', '/api/games/snake/scores', { name: 'bob', score: 20 });
  assert.equal(r.body.isTop, true);

  r = await call('POST', '/api/games/snake/scores', { name: '小明', score: 10.5 });
  assert.equal(r.body.rank, 2);
  assert.equal(r.body.isTop, false);

  r = await call('GET', '/api/games/snake/top');
  assert.deepEqual(r.body, { name: 'bob', score: 20 });

  r = await call('GET', '/api/games/SNAKE/leaderboard');
  assert.deepEqual(r.body, [
    { rank: 1, name: 'bob', score: 20 },
    { rank: 2, name: 'Amy', score: 10.5 }, // tie: Amy got 10.5 first
    { rank: 2, name: '小明', score: 10.5 },
  ]);

  r = await call('GET', '/api/games/snake/leaderboard?limit=1');
  assert.equal(r.body.length, 1);

  r = await call('GET', '/api/games/snake/players');
  assert.deepEqual(r.body, ['Amy', 'bob', '小明']);

  r = await call('GET', '/api/games/other/players');
  assert.deepEqual(r.body, []);

  r = await call('GET', `/api/players/${encodeURIComponent('AMY')}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.name, 'Amy');
  assert.deepEqual(r.body.scores.map(({ game, score }) => ({ game, score })), [{ game: 'snake', score: 10.5 }]);
});

test('CORS preflight and unknown routes', async () => {
  const pre = await fetch(`${base}/api/games/snake/scores`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://games.example.com', 'Access-Control-Request-Method': 'POST' },
  });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), '*');
  assert.match(pre.headers.get('access-control-allow-methods'), /POST/);

  assert.equal((await call('GET', '/nope')).status, 404);
  assert.equal((await call('DELETE', '/api/players')).status, 405);
});

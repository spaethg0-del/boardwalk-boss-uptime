// node --test     local fake servers only; sends no email
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {probe, advance, settle, send, settings, fresh} from './check.mjs';

const commit = 'a'.repeat(40), cfg1 = {release: 'v1', commit, from: 'a'}, T = n => new Date(Date.UTC(2026, 11, 20, 12 + n)).toISOString();
// Runs a series of checks (true = passed) and lists the emails. refused: which email attempts the provider turns down.
function play(series, refused = []) {
  let s = fresh(), tries = 0; const sent = [];
  series.forEach((ok, i) => { s = advance(s, ok ? [] : ['down'], T(i), cfg1); if (s.pending && !refused.includes(tries++)) { sent.push(`${i}:${s.pending}`); s = settle(s); } });
  return sent;
}
test('one failure sends nothing', () => assert.deepEqual(play([true, false, true, false, true]), []));
test('two in a row send one email, then one on recovery, for each outage', () => assert.deepEqual(play([false, false, false, true, true, false, false, true]), ['1:down', '3:up', '6:down', '7:up']));
test('a refused email is tried again at the next check', () => assert.deepEqual(play([false, false, false, true, true], [0, 2]), ['2:down', '4:up']));

test('pages: only a 200 with the expected commit passes', async () => {
  const good = JSON.stringify({commit}), hits = [];
  let home, version; const srv = http.createServer((q, r) => { hits.push(`${q.method} ${q.url}`); const [code, body] = q.url === '/' ? home : version; if (code) { r.writeHead(code); r.end(body); } });
  await new Promise(ok => srv.listen(0, '127.0.0.1', ok));
  const u = `http://127.0.0.1:${srv.address().port}/`, cfg = {home: u, version: u + 'v', release: 'v1', commit};
  const run = (h, v) => { home = h; version = v; return probe(cfg, fetch, 300); };
  try {
    assert.deepEqual(await run([200, ''], [200, good]), []);
    assert.deepEqual(hits, ['GET /', 'GET /v']);
    assert.match((await run([503, ''], [200, good]))[0], /Home page: HTTP 503/);
    assert.match((await run([302, ''], [200, good]))[0], /HTTP 302/);
    assert.match((await run([0], [200, good]))[0], /timed out/);
    assert.match((await run([200, ''], [200, JSON.stringify({commit: 'b'.repeat(40)})]))[0], /live commit is bbbbbbbb, expected aaaaaaaa \(v1\)/);
    assert.match((await run([200, ''], [200, '<html>']))[0], /not valid JSON/);
  } finally { srv.closeAllConnections(); srv.close(); }
});
test('a missing or mistyped expected version stops the job', () => {
  assert.equal(settings({EXPECTED_VERSION: `v308 ${commit}`}).commit, commit);
  for (const v of [undefined, '', 'v308', 'v308 994f9c04']) assert.throws(() => settings({EXPECTED_VERSION: v}), /EXPECTED_VERSION/);
});
// Fake Resend: answers in order. A number is an HTTP status; 'lost' means no answer came back.
const who = {key: 'SECRET', to: 'me@example.test'}, outage = n => { let s = fresh(); for (let i = 0; i < n; i++) s = advance(s, ['down'], T(i), cfg1); return s; };
const resend = (answers, calls) => async (_, o) => { calls.push({id: o.headers['Idempotency-Key'], body: o.body}); const c = answers.shift(); if (c === 'lost') throw Error('lost'); return {ok: c < 300, status: c}; };
test('email: only a success counts as sent; a 409 is tried again and then left for the next check', async () => {
  const calls = [];
  await send(outage(2), who, resend(['lost', 409, 200], calls), 0);
  assert.equal(calls.length, 3); assert.deepEqual(JSON.parse(calls[0].body).to, [who.to]);
  await assert.rejects(send(outage(2), who, resend(['lost', 409, 409], []), 0), /HTTP 409/);
});
test('email: the next check repeats the same message and key; another message gets another key', async () => {
  const calls = [], first = outage(2), next = advance(first, ['something else'], T(2), cfg1);
  for (const s of [first, next, outage(3)]) await send(s, who, resend([200], calls), 0);
  assert.deepEqual(calls[0], calls[1]);
  const other = {...first, email: {...first.email, text: 'changed'}}; await send(other, who, resend([200], calls), 0);
  assert.notEqual(calls[0].id, calls[3].id);
});
test('email: errors never show the key or the address', () => assert.rejects(send(outage(2), who, resend([403, 403, 403], []), 0), e => /HTTP 403/.test(e.message) && !/SECRET|example/.test(e.message)));

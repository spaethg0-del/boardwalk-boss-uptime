// Boardwalk Boss uptime check. Sends two public GET requests and emails only when the site goes down or comes back.
//   node check.mjs --check    checks both pages and saves the result in state.json
//   node check.mjs --notify   sends the email that the check asked for, if any
// Settings come from the environment: EXPECTED_VERSION (repository variable), ALERT_EMAIL and RESEND_KEY (repository secrets).
// State: failures (in a row), since (first failure), alerted (a "down" email was accepted), pending ("down", "up" or null), email (its exact text, kept until accepted).
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const THRESHOLD = 2;
const SITE = {home: 'https://boardwalkboss.com/', version: 'https://boardwalkboss.com/client-version.json', from: 'Boardwalk Boss Reports <reports@notify.boardwalkboss.com>'};
// EXPECTED_VERSION holds the release name and the full commit, for example: v308 994f9c0415523fc0fb76c034849cf3fe0861ee19
// A missing or mistyped setting stops the job. It is never reported as an outage.
export function settings(env) {
  const m = /^(v\d+) ([0-9a-f]{40})$/.exec((env.EXPECTED_VERSION ?? '').trim());
  if (!m) throw Error('EXPECTED_VERSION must be the release and the full 40-character commit, for example: v308 994f9c04...');
  return {...SITE, release: m[1], commit: m[2]};
}
export const fresh = () => ({failures: 0, since: null, alerted: false, pending: null, problems: []});

export async function probe(cfg, request = fetch, timeoutMs = 20000) {
  const problems = [];
  const get = async (label, url, read) => {
    try {
      const r = await request(url, {method: 'GET', redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs), headers: {'User-Agent': 'BoardwalkBoss-Uptime', 'Cache-Control': 'no-cache'}});
      const body = await r.text();
      if (r.status !== 200) problems.push(`${label}: HTTP ${r.status}, expected 200`);
      else if (read) read(body);
    } catch (e) { problems.push(`${label}: no answer (${e.name === 'TimeoutError' ? `timed out after ${timeoutMs / 1000} seconds` : e.cause?.code ?? e.name})`); }
  };
  await get('Home page', cfg.home);
  await get('Version file', cfg.version, body => {
    let v; try { v = JSON.parse(body); } catch { problems.push('Version file: not valid JSON'); return; }
    if (v?.commit !== cfg.commit) problems.push(`Version file: live commit is ${/^[0-9a-f]{7,40}$/.test(v?.commit) ? v.commit.slice(0, 8) : 'missing or invalid'}, expected ${cfg.commit.slice(0, 8)} (${cfg.release})`);
  });
  return problems;
}
// Works out the next state. An email is requested, never assumed sent: see settle().
export function advance(prev, problems, now, cfg) {
  const p = {...fresh(), ...prev};
  let s;
  if (problems.length) {
    const failures = p.failures + 1;
    s = {failures, since: p.failures ? p.since : now, alerted: p.alerted, problems, pending: !p.alerted && failures >= THRESHOLD ? 'down' : null};
  } else if (p.alerted) s = {...p, failures: 0, pending: 'up'};
  else return fresh();
  // An email that was not accepted is repeated word for word, so that Resend can recognise it.
  s.email = s.pending ? (p.pending === s.pending && p.email) || compose(s, cfg, now) : null;
  return s;
}
// Called only after the provider accepted the email. If it did not, the request stays and the next check tries again.
export const settle = s => s.pending === 'down' ? {...s, alerted: true, pending: null, email: null} : s.pending === 'up' ? fresh() : s;

const when = iso => new Intl.DateTimeFormat('en-US', {timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short'}).format(new Date(iso)) + ' Eastern';
function compose(s, cfg, now) {
  const down = s.pending === 'down', wrong = down && s.problems.every(x => x.startsWith('Version file: live commit'));
  const subject = down ? (wrong ? 'Boardwalk Boss is up, but the version is not the expected one' : 'Boardwalk Boss uptime check is failing') : 'Boardwalk Boss has recovered';
  const text = down
    ? `The last ${s.failures} checks in a row failed. First failure: ${when(s.since)}.\n\n${s.problems.map(x => '- ' + x).join('\n')}\n\n${wrong ? 'If you just released a new version, update the EXPECTED_VERSION variable (see the README).\n\n' : ''}You will get one more email when both pages pass again.`
    : `Both pages passed at ${when(now)}. First failure: ${when(s.since)}.\n\nExpected version: ${cfg.release}.`;
  return {from: cfg.from, subject, text: text + '\n\nAutomated check. It only reads two public pages.'};
}
export async function send(s, {key, to}, request = fetch, waitMs = 10000) {
  // The key covers the event and the exact message. Resend ignores a repeat of both within 24 hours, so a lost answer causes no second email.
  const body = JSON.stringify({...s.email, to: [to]}), id = `bb-uptime/${s.pending}/${s.since}/${createHash('sha256').update(body).digest('hex').slice(0, 16)}`;
  let last;
  for (let n = 1; n <= 3; n++) {
    try {
      const r = await request('https://api.resend.com/emails', {method: 'POST', signal: AbortSignal.timeout(30000), headers: {Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'Idempotency-Key': id}, body});
      // Only a success counts as sent. A 409 can mean that an earlier attempt is still in progress, so it is tried again.
      if (r.ok) return;
      last = 'HTTP ' + r.status;
    } catch (e) { last = e.name; }
    if (n < 3) await new Promise(ok => setTimeout(ok, waitMs));
  }
  throw Error(`email not accepted (${last})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfg = settings(process.env), file = path.join(HERE, 'state.json'), dry = !!process.env.UPTIME_DRY_RUN;
  const load = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fresh(); } };
  const save = s => fs.writeFileSync(file, JSON.stringify(s));
  if (process.argv.includes('--check')) {
    const problems = await probe(cfg), s = advance(load(), problems, new Date().toISOString(), cfg);
    if (!dry) save(s);
    const line = problems.length ? `FAILED (${s.failures} in a row): ${problems.join('; ')}` : `PASSED: both pages answered, version is ${cfg.release}`;
    console.log(line + (dry ? ' [dry run]' : ''));
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + '\n');
  } else if (process.argv.includes('--notify')) {
    // Checked on every run, so a missing secret shows up before an outage does.
    const key = process.env.RESEND_KEY, to = process.env.ALERT_EMAIL;
    if (!key || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[a-z]{2,}$/i.test(to ?? '')) throw Error('RESEND_KEY or ALERT_EMAIL is missing or invalid');
    const s = load();
    if (dry || !s.pending) console.log(dry ? 'Dry run: no email' : 'No email needed');
    else { await send(s, {key, to}); save(settle(s)); console.log(`Email accepted: ${s.pending}`); }
  } else throw Error('usage: node check.mjs --check | --notify');
}

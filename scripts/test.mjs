// API smoke test against a throwaway Postgres database (it wipes the tables first).
//   TEST_DATABASE_URL=postgres://... npm test
import pg from 'pg';
import assert from 'node:assert/strict';
import { handle, xpFor, SCHEMA } from '../server/app.mjs';

const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
const db = { q: async (t, p = []) => (await pool.query(t, p)).rows };
const env = { SESSION_SECRET: 'test-secret-test-secret-123', ADMIN_EMAILS: 'admin@x.com', SIGNUP_CODE: 'CODE1' };
await pool.query('DROP TABLE IF EXISTS badges, flags, daily, attempts, questions, sets, folders, users CASCADE');

function client() {
  let ck = '';
  return async (method, path, body) => {
    const r = await handle(new Request('http://t/api' + path, { method, headers: { 'content-type': 'application/json', cookie: ck }, body: body ? JSON.stringify(body) : undefined }), db, env);
    const sc = r.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0];
    return { s: r.status, j: await r.json() };
  };
}
const A = client(), S = client();
let r;
r = await A('POST', '/auth/signup', { email: 'Admin@x.com', password: 'longpassword', name: 'Admin' }); assert.equal(r.s, 200, JSON.stringify(r.j));
r = await S('POST', '/auth/signup', { email: 's@x.com', password: 'longpassword' }); assert.equal(r.s, 403);
r = await S('POST', '/auth/signup', { email: 's@x.com', password: 'longpassword', code: 'CODE1' }); assert.equal(r.s, 200);
r = await A('GET', '/me'); assert.equal(r.j.me.role, 'admin');
r = await S('GET', '/me'); assert.equal(r.j.me.role, 'student');

// tree: Part-3 > Ch-1 > set
const p3 = (await A('POST', '/folders', { name: 'Part-3' })).j.folder;
const ch1 = (await A('POST', '/folders', { name: 'Ch-1', parent_id: p3.id })).j.folder;
r = await A('PATCH', '/folders/' + p3.id, { parent_id: ch1.id }); assert.equal(r.s, 400, 'cycle refused');
r = await S('POST', '/folders', { name: 'x' }); assert.equal(r.s, 403);
const set = (await A('POST', '/sets', { folder_id: ch1.id, title: 'Unit-1 Tax Return Preparer', shuffle_q: false })).j.set;
r = await A('POST', `/sets/${set.id}/import`, { mode: 'append', questions: [
  { q: 'Q1', o: ['a', 'b', 'c'], a: 0, e: 'because' },
  { q: 'Q2', o: ['a', 'b'], a: 1 },
  { q: 'Q3', o: ['a', 'b', 'c', 'd'], a: 3 }] });
assert.equal(r.j.added, 3);
r = await A('POST', `/sets/${set.id}/import`, { mode: 'append', questions: [{ q: 'bad', o: ['a'], a: 0 }] }); assert.equal(r.s, 400);

// unpublished: student sees nothing
r = await S('GET', '/tree'); assert.equal(r.j.sets.length, 0);
r = await S('GET', `/practice?set=${set.id}`); assert.equal(r.j.items.length, 0);
await A('PATCH', '/sets/' + set.id, { published: true });
r = await S('GET', '/tree'); assert.equal(r.j.sets[0].total, 3);
r = await S('GET', `/practice?set=${set.id}&pick=new&size=10`); assert.deepEqual(r.j.items.map((i) => i.q), ['Q1', 'Q2', 'Q3'], 'kept order');
const [q1, q2] = r.j.items;
r = await S('POST', '/answer', { question_id: q1.id, choice: 0, day: new Date().toISOString().slice(0, 10) }); assert.equal(r.j.correct, true);
r = await S('POST', '/answer', { question_id: q2.id, choice: 0 }); assert.equal(r.j.correct, false);
r = await S('GET', '/tree'); assert.equal(r.j.sets[0].attempted, 2); assert.equal(r.j.sets[0].correct, 1);
assert.equal(Object.values(r.j.daily)[0], 2);
r = await S('GET', `/practice?folder=${p3.id}&pick=wrong`); assert.deepEqual(r.j.items.map((i) => i.q), ['Q2']);
r = await S('GET', `/practice?folder=${p3.id}&pick=new&size=1`); assert.deepEqual(r.j.items.map((i) => i.q), ['Q3']);

// points: 10 for a new right answer, 2 for a wrong one; quick repeats earn little, spaced ones more
const ago = (h) => new Date(Date.now() - h * 36e5);
assert.deepEqual([xpFor(true, null), xpFor(false, null), xpFor(true, { last_correct: false, updated_at: ago(1) }), xpFor(true, { last_correct: false, updated_at: ago(13) }), xpFor(true, { last_correct: true, updated_at: ago(1) }), xpFor(true, { last_correct: true, updated_at: ago(80) })], [10, 2, 5, 15, 2, 8]);
r = await S('GET', '/tree'); assert.deepEqual(r.j.days.map((d) => [d.n, d.ok, d.xp, d.goal]), [[2, 1, 12, 20]]);
r = await S('POST', '/badges', { keys: ['q100', 'nope', 'q100'] }); assert.deepEqual(r.j.added.map((b) => b.key), ['q100']);
r = await S('POST', '/badges', { keys: ['q100'] }); assert.equal(r.j.added.length, 0);
r = await S('GET', '/tree'); assert.ok(r.j.badges.q100);

// days saved before points existed: goal and estimated points are filled in once, accuracy stays unknown
const uidS = (await S('GET', '/me')).j.me.id;
await pool.query("INSERT INTO daily(user_id,day,n) VALUES($1,'2026-01-05',10)", [uidS]);
for (let i = 0; i < 2; i++) for (const st of SCHEMA.split(';').map((x) => x.trim()).filter(Boolean)) await db.q(st);
r = await S('GET', '/tree'); assert.deepEqual(r.j.days[0], { day: '2026-01-05', n: 10, ok: null, xp: 80, goal: 20 }); assert.equal(r.j.days[1].xp, 12);

// flags, review, fixed mistakes
r = await S('POST', '/flag', { question_id: q1.id, flagged: true }); assert.equal(r.j.flagged, true);
r = await S('GET', '/tree'); assert.equal(r.j.sets[0].flagged, 1);
r = await S('GET', `/practice?set=${set.id}&pick=flagged`); assert.deepEqual(r.j.items.map((i) => i.q), ['Q1']); assert.equal(r.j.items[0].flagged, true);
r = await S('GET', `/review?folder=${p3.id}&kind=wrong`); assert.equal(r.j.total, 1); assert.equal(r.j.items[0].q, 'Q2'); assert.equal(r.j.items[0].choice, 0);
r = await S('GET', `/review?kind=flagged`); assert.equal(r.j.items[0].q, 'Q1');
r = await S('POST', '/answer', { question_id: q2.id, choice: 1 }); assert.equal(r.j.correct, true);
r = await S('GET', `/review?set=${set.id}&kind=fixed`); assert.deepEqual(r.j.items.map((i) => i.q), ['Q2']);
r = await S('GET', `/review?set=${set.id}&kind=wrong`); assert.equal(r.j.total, 0);
r = await S('GET', '/tree'); assert.equal(r.j.sets[0].fixed, 1); assert.equal(r.j.sets[0].correct, 2);
r = await S('GET', `/practice?set=${set.id}&pick=fixed`); assert.deepEqual(r.j.items.map((i) => i.q), ['Q2']);
await S('POST', '/answer', { question_id: q2.id, choice: 0 }); // wrong again, for the edit test below
r = await S('POST', '/flag', { question_id: q1.id, flagged: false }); assert.equal(r.j.flagged, false);
r = await S('GET', '/tree'); assert.equal(r.j.sets[0].flagged, 0);

// edit question: answer change resets attempts on it
r = await A('PATCH', '/questions/' + q2.id, { q: 'Q2 edited', o: ['a', 'b'], a: 0 }); assert.equal(r.s, 200);
r = await S('GET', '/tree'); assert.equal(r.j.sets[0].attempted, 1);

// replace import
r = await A('POST', `/sets/${set.id}/import`, { mode: 'replace', questions: [{ q: 'N1', o: ['x', 'y'], a: 1 }] });
r = await A('GET', `/sets/${set.id}/questions`); assert.deepEqual(r.j.questions.map((q) => q.q), ['N1']);

// admin users + reset
r = await A('GET', '/admin/users'); assert.equal(r.j.users.length, 2);
const sid = r.j.users.find((u) => u.role === 'student').id;
const tmp = (await A('POST', `/admin/users/${sid}/reset`, {})).j.password;
const S2 = client();
r = await S2('POST', '/auth/login', { email: 's@x.com', password: tmp }); assert.equal(r.s, 200);
await A('PATCH', `/admin/users/${sid}`, { active: false });
r = await S2('GET', '/me'); assert.equal(r.s, 401);
r = await S2('POST', '/auth/login', { email: 's@x.com', password: tmp }); assert.equal(r.s, 403);

// settings + cascade delete
r = await A('PATCH', '/me', { goal: 30, mastery: 90 }); assert.equal(r.j.me.goal, 30);
r = await A('PATCH', '/me', { exam_date: '2027-03-15' }); assert.equal(r.j.me.exam_date, '2027-03-15');
r = await A('PATCH', '/me', { goal: 30 }); assert.equal(r.j.me.exam_date, '2027-03-15', 'kept');
r = await A('PATCH', '/me', { exam_date: '2027-02-31' }); assert.equal(r.s, 400);
r = await A('PATCH', '/me', { exam_date: '' }); assert.equal(r.j.me.exam_date, null);
r = await A('PATCH', '/me', { goal: 0 }); assert.equal(r.s, 400);
await A('DELETE', '/folders/' + p3.id);
r = await A('GET', '/tree'); assert.equal(r.j.folders.length + r.j.sets.length, 0);
r = await client()('GET', '/tree'); assert.equal(r.s, 401);
console.log('All API tests passed');
await pool.end();

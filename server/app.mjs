// Core API for the MCQ practice LMS.
// `handle(req, db, env)` takes a standard Request and returns a Response.
// `db.q(text, params)` must return an array of row objects (Neon in production, pg locally).
import crypto from 'node:crypto';

// Days answered before points existed get this many points per question (an estimate).
const OLD_XP = 8;

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  pass TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'student',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  goal INT NOT NULL DEFAULT 20,
  mastery INT NOT NULL DEFAULT 80,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS folders (
  id SERIAL PRIMARY KEY,
  parent_id INT REFERENCES folders(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sort INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sets (
  id SERIAL PRIMARY KEY,
  folder_id INT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  shuffle_q BOOLEAN NOT NULL DEFAULT TRUE,
  shuffle_o BOOLEAN NOT NULL DEFAULT FALSE,
  published BOOLEAN NOT NULL DEFAULT FALSE,
  sort INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS questions (
  id SERIAL PRIMARY KEY,
  set_id INT NOT NULL REFERENCES sets(id) ON DELETE CASCADE,
  sort INT NOT NULL DEFAULT 0,
  q TEXT NOT NULL,
  options JSONB NOT NULL,
  answer INT NOT NULL,
  explanation TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS questions_set ON questions(set_id);
CREATE TABLE IF NOT EXISTS attempts (
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_id INT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  tries INT NOT NULL DEFAULT 0,
  right_count INT NOT NULL DEFAULT 0,
  last_correct BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, question_id)
);
CREATE INDEX IF NOT EXISTS attempts_q ON attempts(question_id);
CREATE TABLE IF NOT EXISTS flags (
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_id INT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, question_id)
);
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS last_choice INT;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS wrong_ever BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS last_wrong_at TIMESTAMPTZ;
UPDATE attempts SET wrong_ever=TRUE, last_wrong_at=COALESCE(last_wrong_at, updated_at) WHERE NOT wrong_ever AND right_count < tries;
CREATE TABLE IF NOT EXISTS daily (
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  n INT NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
ALTER TABLE daily ADD COLUMN IF NOT EXISTS ok INT;
ALTER TABLE daily ADD COLUMN IF NOT EXISTS xp INT;
ALTER TABLE daily ADD COLUMN IF NOT EXISTS goal INT;
UPDATE daily d SET goal=u.goal, xp=COALESCE(d.xp, d.n*${OLD_XP}) FROM users u WHERE u.id=d.user_id AND d.goal IS NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS exam_date DATE;
CREATE TABLE IF NOT EXISTS badges (
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  earned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);
`;

// Points for one answer. `prev` is the learner's attempt on this question before it (null if new).
// Quick repeats earn little, so re-answering the same questions over and over isn't worth it.
export function xpFor(correct, prev, now = Date.now()) {
  if (!correct) return 2;
  if (!prev) return 10;
  const hours = (now - new Date(prev.updated_at)) / 36e5;
  if (!prev.last_correct) return hours >= 12 ? 15 : 5; // fixed a mistake, best after a gap
  return hours >= 72 ? 8 : 2; // spaced revision
}
const BADGE_KEYS = new Set(['q100', 'q500', 'q1000', 'q2500', 'st3', 'st7', 'st30', 'st100', 'day100', 'fix10', 'fix50', 'set1', 'set10', 'set25', 'perfect', 'cover']);

/* ---------------- helpers ---------------- */
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

const b64u = (buf) => Buffer.from(buf).toString('base64url');
function sign(payload, secret) {
  const body = b64u(JSON.stringify(payload));
  const mac = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return body + '.' + mac;
}
function verify(token, secret) {
  if (!token || !token.includes('.')) return null;
  const [body, mac] = token.split('.');
  const want = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(mac), b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return p.exp > Date.now() ? p : null;
  } catch { return null; }
}
const ITER = 210000;
function hashPass(pw) {
  const salt = crypto.randomBytes(16).toString('base64url');
  const h = crypto.pbkdf2Sync(pw, salt, ITER, 32, 'sha256').toString('base64url');
  return `pbkdf2$${ITER}$${salt}$${h}`;
}
function checkPass(pw, stored) {
  const [, iter, salt, h] = String(stored).split('$');
  if (!h) return false;
  const got = crypto.pbkdf2Sync(pw, salt, +iter, 32, 'sha256');
  const want = Buffer.from(h, 'base64url');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
const tempPass = () => crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x');

function cookie(req, name) {
  const c = req.headers.get('cookie') || '';
  const m = c.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : null;
}
const SESSION_DAYS = 30;
function sessionCookie(req, value, maxAge) {
  const secure = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return `sess=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
}

const str = (v, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = (v) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isInteger(n) ? n : null; };
const bool = (v) => v === true || v === 'true' || v === 1;
const ME_COLS = "id,email,name,role,active,goal,mastery,to_char(exam_date,'YYYY-MM-DD') AS exam_date";
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
function clientDay(v) {
  // Use the learner's local date when it's plausible (within 2 days of the server's clock).
  if (typeof v === 'string' && DAY_RE.test(v)) {
    const diff = Math.abs(Date.parse(v + 'T12:00:00Z') - Date.now());
    if (diff < 2.5 * 864e5) return v;
  }
  return new Date().toISOString().slice(0, 10);
}
function cleanQuestion(x) {
  const q = str(x?.q, 5000);
  const o = Array.isArray(x?.o) ? x.o.map((s) => str(String(s ?? ''), 2000)).filter(Boolean).slice(0, 6) : [];
  const a = int(x?.a);
  const e = str(x?.e, 5000);
  if (!q) fail(400, 'Question text is empty');
  if (o.length < 2) fail(400, 'A question needs at least 2 options');
  if (a === null || a < 0 || a >= o.length) fail(400, 'The answer must be one of the options');
  return { q, o, a, e };
}

/* ---------------- main ---------------- */
let schemaReady = null;

export async function handle(req, db, env) {
  try {
    if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 16) fail(500, 'Server is missing SESSION_SECRET (16+ characters).');
    schemaReady ??= (async () => { for (const st of SCHEMA.split(';').map((x) => x.trim()).filter(Boolean)) await db.q(st); })().catch((e) => { schemaReady = null; throw e; });
    await schemaReady;
    return await route(req, db, env);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: 'Something went wrong on the server.' }, 500);
  }
}

async function route(req, db, env) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api/, '').replace(/\/+$/, '') || '/';
  const method = req.method;
  const parts = path.split('/').filter(Boolean);

  let body = {};
  if (method !== 'GET' && method !== 'DELETE') {
    // Requiring JSON blocks cross-site form posts (CSRF) on top of SameSite cookies.
    if (!(req.headers.get('content-type') || '').includes('application/json')) fail(415, 'Expected JSON');
    try { body = await req.json(); } catch { fail(400, 'Invalid JSON'); }
  }

  const admins = String(env.ADMIN_EMAILS || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  const secret = env.SESSION_SECRET;

  /* ---------- auth (no session needed) ---------- */
  if (path === '/auth/signup' && method === 'POST') {
    const email = str(body.email, 200).toLowerCase();
    const name = str(body.name, 100);
    const pw = typeof body.password === 'string' ? body.password : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Enter a valid email');
    if (pw.length < 8) fail(400, 'Password must be at least 8 characters');
    const isAdmin = admins.includes(email);
    if (!isAdmin && env.SIGNUP_CODE && str(body.code, 100) !== env.SIGNUP_CODE) fail(403, 'That sign-up code is not right. Ask your mentor for it.');
    const exists = await db.q('SELECT 1 FROM users WHERE email=$1', [email]);
    if (exists.length) fail(409, 'An account with this email already exists. Log in instead.');
    const [u] = await db.q('INSERT INTO users(email,name,pass,role) VALUES($1,$2,$3,$4) RETURNING id', [email, name || email.split('@')[0], hashPass(pw), isAdmin ? 'admin' : 'student']);
    const tok = sign({ uid: u.id, exp: Date.now() + SESSION_DAYS * 864e5 }, secret);
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie(req, tok, SESSION_DAYS * 86400) });
  }
  if (path === '/auth/login' && method === 'POST') {
    const email = str(body.email, 200).toLowerCase();
    const pw = typeof body.password === 'string' ? body.password : '';
    const [u] = await db.q('SELECT id,pass,active,role FROM users WHERE email=$1', [email]);
    if (!u || !checkPass(pw, u.pass)) fail(401, 'Email or password is not right');
    if (!u.active) fail(403, 'This account is turned off. Contact your mentor.');
    if (admins.includes(email) && u.role !== 'admin') await db.q("UPDATE users SET role='admin' WHERE id=$1", [u.id]);
    const tok = sign({ uid: u.id, exp: Date.now() + SESSION_DAYS * 864e5 }, secret);
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie(req, tok, SESSION_DAYS * 86400) });
  }
  if (path === '/auth/logout' && method === 'POST') {
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie(req, '', 0) });
  }
  if (path === '/config' && method === 'GET') {
    return json({ signupCode: !!env.SIGNUP_CODE, appName: env.APP_NAME || 'MCQ practice' });
  }

  /* ---------- session ---------- */
  const sess = verify(cookie(req, 'sess'), secret);
  if (!sess) fail(401, 'Please log in');
  const [me] = await db.q('SELECT ' + ME_COLS + ' FROM users WHERE id=$1', [sess.uid]);
  if (!me || !me.active) fail(401, 'Please log in');
  const admin = me.role === 'admin';
  const needAdmin = () => { if (!admin) fail(403, 'Only the admin can do this'); };

  /* ---------- me ---------- */
  if (path === '/me' && method === 'GET') return json({ me });
  if (path === '/me' && method === 'PATCH') {
    const goal = int(body.goal), mastery = int(body.mastery), name = str(body.name, 100);
    if (goal !== null && (goal < 1 || goal > 500)) fail(400, 'Daily goal must be 1–500');
    if (mastery !== null && (mastery < 50 || mastery > 100)) fail(400, 'Mastery must be 50–100%');
    if (body.exam_date !== undefined) {
      const ex = body.exam_date || null;
      if (ex !== null && !(typeof ex === 'string' && DAY_RE.test(ex) && !Number.isNaN(Date.parse(ex)) && new Date(ex).toISOString().startsWith(ex))) fail(400, 'Enter a valid exam date');
      await db.q('UPDATE users SET exam_date=$1::date WHERE id=$2', [ex, me.id]);
    }
    if (body.password !== undefined) {
      const [u] = await db.q('SELECT pass FROM users WHERE id=$1', [me.id]);
      if (!checkPass(String(body.current || ''), u.pass)) fail(400, 'Current password is not right');
      if (String(body.password).length < 8) fail(400, 'New password must be at least 8 characters');
      await db.q('UPDATE users SET pass=$1 WHERE id=$2', [hashPass(String(body.password)), me.id]);
    }
    await db.q('UPDATE users SET goal=COALESCE($1,goal), mastery=COALESCE($2,mastery), name=COALESCE(NULLIF($3,\'\'),name) WHERE id=$4', [goal, mastery, name, me.id]);
    const [u] = await db.q('SELECT ' + ME_COLS + ' FROM users WHERE id=$1', [me.id]);
    return json({ me: u });
  }
  if (path === '/me/progress' && method === 'DELETE') {
    await db.q('DELETE FROM attempts WHERE user_id=$1', [me.id]);
    await db.q('DELETE FROM flags WHERE user_id=$1', [me.id]);
    await db.q('DELETE FROM daily WHERE user_id=$1', [me.id]);
    await db.q('DELETE FROM badges WHERE user_id=$1', [me.id]);
    return json({ ok: true });
  }

  /* ---------- tree: folders + sets + my progress ---------- */
  if (path === '/tree' && method === 'GET') {
    const folders = await db.q('SELECT id,parent_id,name,sort FROM folders ORDER BY sort,id');
    const sets = await db.q(`
      SELECT s.id,s.folder_id,s.title,s.description,s.shuffle_q,s.shuffle_o,s.published,s.sort,
        COUNT(q.id)::int AS total,
        COUNT(a.question_id)::int AS attempted,
        (COUNT(*) FILTER (WHERE a.last_correct))::int AS correct,
        (COUNT(*) FILTER (WHERE a.last_correct AND a.wrong_ever))::int AS fixed,
        COUNT(fl.question_id)::int AS flagged
      FROM sets s
      LEFT JOIN questions q ON q.set_id=s.id
      LEFT JOIN attempts a ON a.question_id=q.id AND a.user_id=$1
      LEFT JOIN flags fl ON fl.question_id=q.id AND fl.user_id=$1
      WHERE $2 OR s.published
      GROUP BY s.id ORDER BY s.sort,s.id`, [me.id, admin]);
    const days = await db.q("SELECT to_char(day,'YYYY-MM-DD') AS day,n,ok,xp,goal FROM daily WHERE user_id=$1 ORDER BY 1", [me.id]);
    const daily = {}; days.forEach((d) => { daily[d.day] = d.n; });
    const badges = {}; (await db.q('SELECT key,earned_at FROM badges WHERE user_id=$1', [me.id])).forEach((b) => { badges[b.key] = b.earned_at; });
    return json({ me, folders, sets, daily, days, badges });
  }

  /* ---------- badges: the page works out what was earned, this keeps it for good ---------- */
  if (path === '/badges' && method === 'POST') {
    const keys = [...new Set(Array.isArray(body.keys) ? body.keys : [])].filter((k) => BADGE_KEYS.has(k));
    if (!keys.length) fail(400, 'No badges');
    const added = await db.q('INSERT INTO badges(user_id,key) SELECT $1, jsonb_array_elements_text($2::jsonb) ON CONFLICT DO NOTHING RETURNING key,earned_at', [me.id, JSON.stringify(keys)]);
    return json({ added });
  }

  /* ---------- folders (admin) ---------- */
  if (parts[0] === 'folders') {
    needAdmin();
    if (parts.length === 1 && method === 'POST') {
      const name = str(body.name, 200); if (!name) fail(400, 'Folder name is empty');
      const parent = body.parent_id == null ? null : int(body.parent_id);
      if (parent !== null && !(await db.q('SELECT 1 FROM folders WHERE id=$1', [parent])).length) fail(404, 'Parent folder not found');
      const [f] = await db.q('INSERT INTO folders(parent_id,name,sort) VALUES($1,$2,(SELECT COALESCE(MAX(sort),0)+1 FROM folders WHERE parent_id IS NOT DISTINCT FROM $1)) RETURNING *', [parent, name]);
      return json({ folder: f });
    }
    const id = int(parts[1]); if (id === null) fail(404, 'Not found');
    if (method === 'PATCH') {
      const name = body.name !== undefined ? str(body.name, 200) : null;
      if (body.name !== undefined && !name) fail(400, 'Folder name is empty');
      const sort = body.sort !== undefined ? int(body.sort) : null;
      let parentSet = false, parent = null;
      if (body.parent_id !== undefined) {
        parentSet = true; parent = body.parent_id == null ? null : int(body.parent_id);
        if (parent !== null) {
          // refuse moving a folder inside itself or its own subfolders
          const loop = await db.q(`WITH RECURSIVE d(id) AS (SELECT $1::int UNION SELECT f.id FROM folders f JOIN d ON f.parent_id=d.id) SELECT 1 FROM d WHERE id=$2`, [id, parent]);
          if (loop.length) fail(400, 'A folder can\'t go inside itself');
        }
      }
      const [f] = await db.q(`UPDATE folders SET name=COALESCE($2,name), sort=COALESCE($3,sort),
        parent_id=CASE WHEN $4 THEN $5::int ELSE parent_id END WHERE id=$1 RETURNING *`, [id, name, sort, parentSet, parent]);
      if (!f) fail(404, 'Folder not found');
      return json({ folder: f });
    }
    if (method === 'DELETE') { await db.q('DELETE FROM folders WHERE id=$1', [id]); return json({ ok: true }); }
  }

  /* ---------- sets ---------- */
  if (parts[0] === 'sets') {
    if (parts.length === 1 && method === 'POST') {
      needAdmin();
      const title = str(body.title, 200); if (!title) fail(400, 'Set title is empty');
      const folder = int(body.folder_id); if (folder === null) fail(400, 'Pick a folder');
      const [s] = await db.q(`INSERT INTO sets(folder_id,title,description,shuffle_q,shuffle_o,published,sort)
        VALUES($1,$2,$3,$4,$5,$6,(SELECT COALESCE(MAX(sort),0)+1 FROM sets WHERE folder_id=$1)) RETURNING *`,
        [folder, title, str(body.description, 2000), body.shuffle_q === undefined ? true : bool(body.shuffle_q), bool(body.shuffle_o), bool(body.published)]);
      return json({ set: s });
    }
    const id = int(parts[1]); if (id === null) fail(404, 'Not found');
    if (parts.length === 2 && method === 'PATCH') {
      needAdmin();
      const t = body.title !== undefined ? str(body.title, 200) : null;
      if (body.title !== undefined && !t) fail(400, 'Set title is empty');
      const b = (k) => (body[k] === undefined ? null : bool(body[k]));
      const [s] = await db.q(`UPDATE sets SET title=COALESCE($2,title), description=COALESCE($3,description),
        shuffle_q=COALESCE($4,shuffle_q), shuffle_o=COALESCE($5,shuffle_o), published=COALESCE($6,published),
        sort=COALESCE($7,sort), folder_id=COALESCE($8,folder_id) WHERE id=$1 RETURNING *`,
        [id, t, body.description !== undefined ? str(body.description, 2000) : null, b('shuffle_q'), b('shuffle_o'), b('published'),
          body.sort !== undefined ? int(body.sort) : null, body.folder_id !== undefined ? int(body.folder_id) : null]);
      if (!s) fail(404, 'Set not found');
      return json({ set: s });
    }
    if (parts.length === 2 && method === 'DELETE') { needAdmin(); await db.q('DELETE FROM sets WHERE id=$1', [id]); return json({ ok: true }); }
    if (parts[2] === 'questions' && method === 'GET') {
      needAdmin();
      const rows = await db.q('SELECT id,q,options AS o,answer AS a,explanation AS e,sort FROM questions WHERE set_id=$1 ORDER BY sort,id', [id]);
      return json({ questions: rows });
    }
    if (parts[2] === 'questions' && method === 'POST') {
      needAdmin();
      const x = cleanQuestion(body);
      const [r] = await db.q(`INSERT INTO questions(set_id,sort,q,options,answer,explanation)
        VALUES($1,(SELECT COALESCE(MAX(sort),0)+1 FROM questions WHERE set_id=$1),$2,$3::jsonb,$4,$5) RETURNING id`, [id, x.q, JSON.stringify(x.o), x.a, x.e]);
      return json({ id: r.id });
    }
    if (parts[2] === 'import' && method === 'POST') {
      needAdmin();
      if (!(await db.q('SELECT 1 FROM sets WHERE id=$1', [id])).length) fail(404, 'Set not found');
      const list = Array.isArray(body.questions) ? body.questions : [];
      if (!list.length) fail(400, 'No questions to import');
      if (list.length > 2000) fail(400, 'Up to 2,000 questions per upload');
      const clean = list.map((x, i) => { try { return cleanQuestion(x); } catch (e) { fail(400, `Question ${i + 1}: ${e.message}`); } });
      const replace = body.mode === 'replace';
      // One statement, so a replace either fully happens or not at all.
      const rows = await db.q(`
        WITH del AS (DELETE FROM questions WHERE set_id=$1 AND $3 RETURNING 1),
        base AS (SELECT CASE WHEN $3 THEN 0 ELSE (SELECT COALESCE(MAX(sort),0) FROM questions WHERE set_id=$1) END AS b)
        INSERT INTO questions(set_id,sort,q,options,answer,explanation)
        SELECT $1, (SELECT b FROM base)+x.ord, x.v->>'q', x.v->'o', (x.v->>'a')::int, COALESCE(x.v->>'e','')
        FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS x(v,ord)
        RETURNING id`, [id, JSON.stringify(clean), replace]);
      return json({ added: rows.length, replaced: replace });
    }
  }

  /* ---------- single question (admin) ---------- */
  if (parts[0] === 'questions') {
    needAdmin();
    const id = int(parts[1]); if (id === null) fail(404, 'Not found');
    if (method === 'PATCH') {
      const x = cleanQuestion(body);
      // Changing the correct answer resets everyone's result on this question.
      const [old] = await db.q('SELECT answer FROM questions WHERE id=$1', [id]);
      if (!old) fail(404, 'Question not found');
      await db.q('UPDATE questions SET q=$2,options=$3::jsonb,answer=$4,explanation=$5 WHERE id=$1', [id, x.q, JSON.stringify(x.o), x.a, x.e]);
      if (old.answer !== x.a) await db.q('DELETE FROM attempts WHERE question_id=$1', [id]);
      return json({ ok: true });
    }
    if (method === 'DELETE') { await db.q('DELETE FROM questions WHERE id=$1', [id]); return json({ ok: true }); }
  }

  /* ---------- practice + review ---------- */
  // Questions in a scope (one set, a folder with all its subfolders, or everything) with my attempt + flag.
  async function scoped(extraWhere = 'TRUE') {
    const setId = int(url.searchParams.get('set'));
    const folderId = int(url.searchParams.get('folder'));
    const cols = `q.id,q.set_id,q.q,q.options AS o,q.answer AS a,q.explanation AS e,q.sort,s.shuffle_q,s.shuffle_o,
      a.tries,a.right_count,a.last_correct,a.last_choice,a.wrong_ever,a.updated_at,a.last_wrong_at,
      (fl.question_id IS NOT NULL) AS flagged, fl.created_at AS flagged_at`;
    const from = `FROM questions q JOIN sets s ON s.id=q.set_id
      LEFT JOIN attempts a ON a.question_id=q.id AND a.user_id=$1
      LEFT JOIN flags fl ON fl.question_id=q.id AND fl.user_id=$1`;
    const vis = `($2 OR s.published) AND (${extraWhere})`;
    let rows;
    if (setId !== null) rows = await db.q(`SELECT ${cols} ${from} WHERE q.set_id=$3 AND ${vis} ORDER BY q.sort,q.id`, [me.id, admin, setId]);
    else if (folderId !== null) rows = await db.q(`WITH RECURSIVE d(id) AS (SELECT $3::int UNION SELECT f.id FROM folders f JOIN d ON f.parent_id=d.id)
        SELECT ${cols} ${from} WHERE s.folder_id IN (SELECT id FROM d) AND ${vis} ORDER BY s.sort,s.id,q.sort,q.id`, [me.id, admin, folderId]);
    else rows = await db.q(`SELECT ${cols} ${from} WHERE ${vis} ORDER BY s.sort,s.id,q.sort,q.id`, [me.id, admin]);
    return { rows, setId };
  }
  const isWrong = (r) => r.tries != null && !r.last_correct;
  const isFixed = (r) => r.tries != null && r.last_correct && r.wrong_ever;

  if (path === '/practice' && method === 'GET') {
    const pick = url.searchParams.get('pick') || 'new';
    const size = Math.max(0, Math.min(500, int(url.searchParams.get('size')) ?? 20));
    const { rows, setId } = await scoped();
    const shuffle = (arr) => { for (let i = arr.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };
    // A single set keeps its own order unless the admin turned on "shuffle questions"; folder sessions always mix.
    const mix = (arr) => (setId !== null && arr.length && !arr[0].shuffle_q ? arr : shuffle(arr));
    const fresh = rows.filter((r) => r.tries == null), wrong = rows.filter(isWrong), right = rows.filter((r) => r.tries != null && r.last_correct);
    let items =
      pick === 'wrong' ? mix(wrong)
      : pick === 'flagged' ? mix(rows.filter((r) => r.flagged))
      : pick === 'fixed' ? mix(rows.filter(isFixed))
      : pick === 'all' ? mix(rows.slice())
      : [...mix(fresh), ...mix(wrong), ...mix(right)];
    if (size > 0) items = items.slice(0, size);
    return json({
      items: items.map((r) => ({ id: r.id, set_id: r.set_id, q: r.q, o: r.o, a: r.a, e: r.e, shuffle_o: r.shuffle_o, seen: r.tries != null, last: r.last_correct, flagged: r.flagged })),
    });
  }

  if (path === '/review' && method === 'GET') {
    const kind = url.searchParams.get('kind') || 'wrong';
    const { rows } = await scoped(kind === 'flagged' ? 'fl.question_id IS NOT NULL' : 'a.tries IS NOT NULL');
    let list = kind === 'flagged' ? rows : rows.filter(kind === 'fixed' ? isFixed : isWrong);
    const key = (r) => +new Date(kind === 'flagged' ? r.flagged_at : r.updated_at);
    list.sort((x, y) => key(y) - key(x));
    const total = list.length;
    list = list.slice(0, 300);
    return json({
      total,
      items: list.map((r) => ({ id: r.id, set_id: r.set_id, q: r.q, o: r.o, a: r.a, e: r.e, choice: r.last_choice, tries: r.tries || 0, right: r.right_count || 0,
        last: r.last_correct, flagged: r.flagged, at: kind === 'flagged' ? r.flagged_at : r.updated_at })),
    });
  }

  if (path === '/flag' && method === 'POST') {
    const qid = int(body.question_id); if (qid === null) fail(400, 'Missing question');
    if (!(await db.q('SELECT 1 FROM questions q JOIN sets s ON s.id=q.set_id WHERE q.id=$1 AND ($2 OR s.published)', [qid, admin])).length) fail(404, 'Question not found');
    if (bool(body.flagged)) await db.q('INSERT INTO flags(user_id,question_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [me.id, qid]);
    else await db.q('DELETE FROM flags WHERE user_id=$1 AND question_id=$2', [me.id, qid]);
    return json({ flagged: bool(body.flagged) });
  }

  if (path === '/answer' && method === 'POST') {
    const qid = int(body.question_id), choice = int(body.choice);
    if (qid === null || choice === null) fail(400, 'Missing answer');
    const [q] = await db.q('SELECT q.answer,a.last_correct,a.updated_at FROM questions q JOIN sets s ON s.id=q.set_id LEFT JOIN attempts a ON a.question_id=q.id AND a.user_id=$3 WHERE q.id=$1 AND ($2 OR s.published)', [qid, admin, me.id]);
    if (!q) fail(404, 'Question not found');
    const correct = choice === q.answer;
    const xp = xpFor(correct, q.updated_at ? q : null);
    await db.q(`INSERT INTO attempts(user_id,question_id,tries,right_count,last_correct,last_choice,wrong_ever,last_wrong_at,updated_at)
      VALUES($1,$2,1,$3,$4,$5,NOT $4,CASE WHEN $4 THEN NULL ELSE now() END,now())
      ON CONFLICT (user_id,question_id) DO UPDATE SET tries=attempts.tries+1, right_count=attempts.right_count+$3, last_correct=$4,
        last_choice=$5, wrong_ever=attempts.wrong_ever OR NOT $4,
        last_wrong_at=CASE WHEN $4 THEN attempts.last_wrong_at ELSE now() END, updated_at=now()`,
      [me.id, qid, correct ? 1 : 0, correct, choice]);
    await db.q(`INSERT INTO daily(user_id,day,n,ok,xp,goal) VALUES($1,$2::date,1,$3,$4,$5) ON CONFLICT (user_id,day) DO UPDATE
      SET n=daily.n+1, ok=daily.ok+$3, xp=COALESCE(daily.xp,daily.n*${OLD_XP})+$4, goal=$5`, [me.id, clientDay(body.day), correct ? 1 : 0, xp, me.goal]);
    return json({ correct, answer: q.answer, xp });
  }

  /* ---------- admin: learners ---------- */
  if (parts[0] === 'admin' && parts[1] === 'users') {
    needAdmin();
    if (parts.length === 2 && method === 'GET') {
      const users = await db.q(`SELECT u.id,u.email,u.name,u.role,u.active,u.created_at,
          (SELECT COUNT(*) FROM attempts a WHERE a.user_id=u.id)::int AS attempted,
          (SELECT COUNT(*) FROM attempts a WHERE a.user_id=u.id AND a.last_correct)::int AS correct,
          (SELECT MAX(updated_at) FROM attempts a WHERE a.user_id=u.id) AS last_active,
          (SELECT COALESCE(SUM(n),0) FROM daily d WHERE d.user_id=u.id AND d.day > CURRENT_DATE - 7)::int AS week
        FROM users u ORDER BY u.role, u.created_at`);
      const [{ total }] = await db.q('SELECT COUNT(*)::int AS total FROM questions q JOIN sets s ON s.id=q.set_id WHERE s.published');
      return json({ users, total });
    }
    const uid = int(parts[2]); if (uid === null) fail(404, 'Not found');
    if (uid === me.id) fail(400, 'Use your own account page for this');
    if (parts[3] === 'reset' && method === 'POST') {
      const p = tempPass();
      await db.q('UPDATE users SET pass=$2 WHERE id=$1', [uid, hashPass(p)]);
      return json({ password: p });
    }
    if (parts.length === 3 && method === 'PATCH') {
      await db.q('UPDATE users SET active=COALESCE($2,active) WHERE id=$1', [uid, body.active === undefined ? null : bool(body.active)]);
      return json({ ok: true });
    }
    if (parts.length === 3 && method === 'DELETE') { await db.q('DELETE FROM users WHERE id=$1', [uid]); return json({ ok: true }); }
  }

  fail(404, 'Not found');
}

'use strict';
{
/* ================= helpers ================= */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ds = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const today = () => ds(new Date());
const nat = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const L = 'ABCDEF';
const LS = {
  get(k, d) { try { const v = localStorage.getItem('mcq.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('mcq.' + k, JSON.stringify(v)); } catch { /* ignore */ } },
};
const applyTheme = () => { document.documentElement.style.colorScheme = { light: 'light', dark: 'dark' }[LS.get('theme', '')] || ''; };
applyTheme();
let toastT;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 3500); }

async function api(method, path, body) {
  let r;
  try {
    r = await fetch('/api' + path, { method, credentials: 'same-origin', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  } catch { throw new Error('Can\'t reach the server. Check your connection.'); }
  let j = {};
  try { j = await r.json(); } catch { /* empty */ }
  if (r.status === 401 && !path.startsWith('/auth')) { showAuth(); throw new Error(j.error || 'Please log in'); }
  if (!r.ok) throw new Error(j.error || 'Request failed (' + r.status + ')');
  return j;
}

/* ================= state ================= */
let CFG = { appName: 'MCQ practice', signupCode: false };
let ME = null, FOLDERS = [], SETS = [], DAILY = {}, DAYS = {}, BADGES = {};
let MGR = false;
let OPEN = new Set(LS.get('open', []));
let KIDS = {}, SETS_IN = {}, FBY = {}, SBY = {};

function index() {
  KIDS = {}; SETS_IN = {}; FBY = {}; SBY = {};
  const ord = (a, b) => a.sort - b.sort || nat(a.name ?? a.title, b.name ?? b.title);
  FOLDERS.forEach((f) => { FBY[f.id] = f; (KIDS[f.parent_id ?? 0] ??= []).push(f); });
  SETS.forEach((s) => { SBY[s.id] = s; (SETS_IN[s.folder_id] ??= []).push(s); });
  Object.values(KIDS).forEach((a) => a.sort(ord));
  Object.values(SETS_IN).forEach((a) => a.sort(ord));
}
const isAdmin = () => ME?.role === 'admin';
const mgrOn = () => isAdmin() && MGR;

function sst(s) {
  const n = s.total, att = s.attempted, ok = s.correct;
  return { n, att, ok, wrong: att - ok, sets: 1, mast: n > 0 && att === n && (ok / n) * 100 >= ME.mastery ? 1 : 0, fl: s.flagged || 0, fx: s.fixed || 0 };
}
function agg(fid) {
  const r = { n: 0, att: 0, ok: 0, wrong: 0, sets: 0, mast: 0, fl: 0, fx: 0 };
  const add = (x) => { for (const k in r) r[k] += x[k]; };
  (SETS_IN[fid] || []).forEach((s) => add(sst(s)));
  (KIDS[fid] || []).forEach((f) => add(agg(f.id)));
  return r;
}
function allAgg() { const r = { n: 0, att: 0, ok: 0, wrong: 0, sets: 0, mast: 0, fl: 0, fx: 0 }; (KIDS[0] || []).forEach((f) => { const a = agg(f.id); for (const k in r) r[k] += a[k]; }); return r; }
const visibleFolder = (f) => mgrOn() || agg(f.id).sets > 0;
function pathOf(fid) { const p = []; let f = FBY[fid]; while (f) { p.unshift(f); f = FBY[f.parent_id]; } return p; }
/* ---------- streaks, points and badges ---------- */
const FREEZE_EVERY = 7, FREEZE_MAX = 2;
// Walks every day since the first answer. A day counts when it met the goal set at that time.
// Every 7 goal days in a row earn a freeze (2 at most); a freeze covers one missed day.
function streakInfo() {
  const keys = Object.keys(DAYS).sort(), t = today(), frozen = new Set();
  let run = 0, best = 0, bank = 0;
  if (keys.length) {
    const [y, m, dd] = keys[0].split('-').map(Number);
    for (const d = new Date(y, m - 1, dd, 12); ds(d) <= t; d.setDate(d.getDate() + 1)) {
      const k = ds(d);
      if ((DAYS[k]?.n || 0) >= goalOf(k)) { run++; best = Math.max(best, run); if (run % FREEZE_EVERY === 0 && bank < FREEZE_MAX) bank++; }
      else if (k === t) break; // today isn't over yet
      else if (run && bank) { bank--; frozen.add(k); }
      else run = 0;
    }
  }
  return { cur: run, best, bank, frozen };
}
const goalOf = (k) => (k === today() ? ME.goal : DAYS[k]?.goal || ME.goal);
const streak = () => streakInfo().cur;
const sumDays = (f) => Object.values(DAYS).reduce((t, d) => t + (f(d) || 0), 0);

const RANKS = [[1, 'Intern'], [4, 'Associate'], [8, 'Senior associate'], [12, 'Assistant manager'], [16, 'Manager'], [20, 'Senior manager'], [25, 'Director'], [30, 'Partner']];
function levelInfo(xp) {
  const need = (l) => 50 * l * (l - 1); // points needed to reach level l
  let lv = 1; while (xp >= need(lv + 1)) lv++;
  const i = RANKS.findLastIndex((r) => lv >= r[0]);
  return { lv, rank: RANKS[i][1], next: RANKS[i + 1], from: need(lv), to: need(lv + 1), xp };
}
const myLevel = () => levelInfo(sumDays((d) => d.xp));

function badgeList() {
  const a = allAgg(), n = sumDays((d) => d.n), best = streakInfo().best, top = Math.max(0, ...Object.values(DAYS).map((d) => d.n));
  return [
    ['q100', '100', 'First hundred', 'Answer 100 questions', n, 100], ['q500', '500', 'Five hundred', 'Answer 500 questions', n, 500],
    ['q1000', '1k', 'Thousand club', 'Answer 1,000 questions', n, 1000], ['q2500', '2.5k', 'Unstoppable', 'Answer 2,500 questions', n, 2500],
    ['st3', '3d', 'Warming up', '3-day streak', best, 3], ['st7', '7d', 'Full week', '7-day streak', best, 7],
    ['st30', '30d', 'Habit formed', '30-day streak', best, 30], ['st100', '100d', 'Centurion', '100-day streak', best, 100],
    ['day100', '100', 'Big day', '100 questions in one day', top, 100], ['perfect', '10/10', 'Clean sheet', 'Get a session of 10 or more all right', 0, 1],
    ['fix10', '10', 'Second chance', 'Fix 10 mistakes', a.fx, 10], ['fix50', '50', 'Error hunter', 'Fix 50 mistakes', a.fx, 50],
    ['set1', '1', 'First set down', 'Master a set', a.mast, 1], ['set10', '10', 'Ten down', 'Master 10 sets', a.mast, 10],
    ['set25', '25', 'Set collector', 'Master 25 sets', a.mast, 25], ['cover', '100%', 'Whole syllabus', 'Attempt every question', a.att, Math.max(1, a.n)],
  ].map(([key, mark, name, how, have, want]) => ({ key, mark, name, how, have: Math.min(have, want), want, at: BADGES[key] }));
}
async function syncBadges(extra = []) {
  const keys = badgeList().filter((b) => !b.at && (b.have >= b.want || extra.includes(b.key))).map((b) => b.key);
  if (!keys.length) return [];
  const { added } = await api('POST', '/badges', { keys });
  added.forEach((b) => { BADGES[b.key] = b.earned_at; });
  return badgeList().filter((b) => added.some((x) => x.key === b.key));
}

async function load() {
  await flushPending();
  const j = await api('GET', '/tree');
  ME = j.me; FOLDERS = j.folders; SETS = j.sets; DAILY = j.daily; BADGES = j.badges;
  DAYS = Object.fromEntries(j.days.map((d) => [d.day, d]));
  index();
}

/* ================= auth ================= */
let signup = false;
function setTab(s) {
  signup = s;
  $('tLogin').setAttribute('aria-selected', !s); $('tSign').setAttribute('aria-selected', s);
  $('lName').classList.toggle('hide', !s); $('lCode').classList.toggle('hide', !s || !CFG.signupCode);
  $('aGo').textContent = s ? 'Create account' : 'Log in';
  $('aPass').autocomplete = s ? 'new-password' : 'current-password';
  $('aErr').textContent = '';
}
function showAuth() { $('boot').classList.add('hide'); $('shell').inert = false; $('shell').classList.add('hide'); $('prac').classList.add('hide'); $('auth').classList.remove('hide'); }
$('tLogin').onclick = () => setTab(false);
$('tSign').onclick = () => setTab(true);
$('fAuth').onsubmit = async (e) => {
  e.preventDefault();
  $('aErr').textContent = ''; $('aGo').disabled = true;
  try {
    const b = { email: $('aEmail').value, password: $('aPass').value };
    if (signup) { b.name = $('aName').value; b.code = $('aCode').value; }
    await api('POST', signup ? '/auth/signup' : '/auth/login', b);
    $('aPass').value = '';
    await enter();
  } catch (err) { $('aErr').textContent = err.message; }
  $('aGo').disabled = false;
};

async function enter() {
  await load();
  $('boot').classList.add('hide'); $('auth').classList.add('hide'); $('shell').classList.remove('hide');
  $('mgrW').classList.toggle('hide', !isAdmin());
  if ((KIDS[0] || []).length === 1) OPEN.add(KIDS[0][0].id); // a single course is always open
  MGR = isAdmin() && LS.get('mgr', true);
  $('mgr').checked = MGR;
  render();
  syncBadges().then((b) => { if (b.length) { toast(b.length === 1 ? 'Badge earned: ' + b[0].name : b.length + ' badges earned. See Progress.'); if (location.hash === '#progress') viewProgress(); } }).catch(() => {});
}

/* ================= render: header + tree ================= */
function render() {
  $('bAddRoot').classList.toggle('hide', !mgrOn());
  const t = DAILY[today()] || 0, st = streak();
  $('today').innerHTML = '<span class="wide-only">Today </span>' + t + '/' + ME.goal + (st ? ' · ' + st + '-day streak' : '') + '<span class="wide-only"> · Level ' + myLevel().lv + '</span>';
  $('lStu').classList.toggle('hide', !mgrOn());
  renderTree(); route();
}

let TF = '';
function renderTree() {
  const cur = location.hash;
  const q = TF.toLowerCase();
  const match = (s) => !q || s.title.toLowerCase().includes(q);
  const branch = (pid, all) => {
    const fs = (KIDS[pid] || []).filter(visibleFolder);
    const ss = pid ? (SETS_IN[pid] || []).filter((x) => all || match(x)) : [];
    let h = '';
    for (const f of fs) {
      const inner = branch(f.id, all || q && f.name.toLowerCase().includes(q));
      if (q && !inner) continue;
      const open = q || OPEN.has(f.id);
      const a = agg(f.id);
      h += '<li><div class="tn' + (cur === '#f-' + f.id ? ' cur' : '') + '"><button type="button" class="car" data-tog="' + f.id + '" aria-expanded="' + !!open + '" aria-label="Open or close ' + esc(f.name) + '"></button>'
        + '<a href="#f-' + f.id + '" class="nm" style="color:inherit;text-decoration:none">' + esc(f.name) + '</a><span class="pct">' + (a.n ? pct(a.att, a.n) + '%' : '') + '</span></div>'
        + (open && inner ? '<ul>' + inner + '</ul>' : '') + '</li>';
    }
    for (const s of ss) {
      const x = sst(s);
      h += '<li><a href="#s-' + s.id + '" class="tn' + (cur === '#s-' + s.id ? ' cur' : '') + (s.published ? '' : ' draftSet') + '">'
        + '<span class="ring' + (x.mast ? ' done' : '') + '" style="--p:' + pct(x.att, x.n) + '" aria-hidden="true"></span><span class="nm">' + esc(s.title) + (s.published ? '' : ' (draft)') + '</span></a></li>';
    }
    return h;
  };
  const h = branch(0);
  $('tree').innerHTML = h ? '<ul>' + h + '</ul>' : '<p class="small mute" style="padding:8px">' + (q ? 'Nothing matches that search.' : mgrOn() ? 'No folders yet. Add one with + Folder.' : 'Nothing published yet.') + '</p>';
}
$('tree').onclick = (e) => {
  const t = e.target.closest('[data-tog]');
  if (t) { const id = +t.dataset.tog; OPEN.has(id) ? OPEN.delete(id) : OPEN.add(id); LS.set('open', [...OPEN]); renderTree(); return; }
  if (e.target.closest('a')) document.body.classList.remove('menu');
};
$('tf').oninput = (e) => { TF = e.target.value.trim(); renderTree(); };
$('scrim').onclick = () => document.body.classList.remove('menu');
$('bMenu').onclick = () => document.body.classList.toggle('menu');
$('mgr').onchange = (e) => { MGR = e.target.checked; LS.set('mgr', MGR); render(); };
$('bAddRoot').onclick = () => newFolder(null);

/* ================= routing ================= */
addEventListener('hashchange', () => { document.body.classList.remove('menu'); if (ME) { renderTree(); route(); } });
$('main').addEventListener('pointerdown', () => document.body.classList.remove('menu'));
function route() {
  const h = location.hash.slice(1);
  let m;
  const tab = /^mistakes/.test(h) ? 'mistakes' : ['progress', 'students', 'account'].includes(h) ? h : '';
  document.querySelectorAll('#nav a').forEach((a) => { if (a.hash.slice(1) === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  if ((m = h.match(/^f-(\d+)$/)) && FBY[m[1]]) { pathOf(+m[1]).forEach((f) => OPEN.add(f.id)); viewFolder(+m[1]); }
  else if ((m = h.match(/^s-(\d+)$/)) && SBY[m[1]]) { pathOf(SBY[m[1]].folder_id).forEach((f) => OPEN.add(f.id)); viewSet(+m[1]); }
  else if (h === 'students' && isAdmin()) viewStudents();
  else if (h === 'account') viewAccount();
  else if (h === 'progress') viewProgress();
  else if ((m = h.match(/^mistakes(?:-([fs])-(\d+))?$/))) viewMistakes(m[1] && ((m[1] === 'f' ? FBY : SBY)[m[2]]) ? m[1] + '-' + m[2] : '');
  else viewHome();
  $('main').scrollTop = 0;
  const h1 = $('main').querySelector('h1'); document.title = (h1 && tab + h ? h1.textContent + ' · ' : '') + CFG.appName;
}

/* ================= views ================= */
function statsHtml(a, what) {
  const st = (lab, num, bar, sub) => '<div class="st"><div class="lab">' + lab + '</div><div class="num">' + num + '</div>' + bar + '<div class="sub">' + sub + '</div></div>';
  const bar = (p, g) => '<div class="bar' + (g ? ' g' : '') + '"><i style="width:' + p + '%"></i></div>';
  return '<div class="stats three">'
    + st('Attempted', pct(a.att, a.n) + '%', bar(pct(a.att, a.n)), a.att.toLocaleString() + ' of ' + plural(a.n, 'question'))
    + st('Accuracy', a.att ? pct(a.ok, a.att) + '%' : '–', bar(pct(a.ok, a.att), 1), a.att ? 'on your latest tries' : 'Answer a few to see this')
    + (what === 'set' ? st('Mistakes to fix', a.wrong, bar(pct(a.wrong, a.att)).replace('bar"', 'bar b"'), a.wrong ? 'wrong on your latest try' : 'none open')
      : st('Sets mastered', a.mast, bar(pct(a.mast, a.sets), 1), 'of ' + plural(a.sets, 'set') + ', at ' + ME.mastery + '% or more')) + '</div>';
}
function goBar(kind, id, a) {
  const size = LS.get('size', '20'), pick = LS.get('pick', 'new');
  return '<div class="go"><button type="button" class="pri" id="gGo" data-kind="' + kind + '" data-id="' + id + '"' + (a.n ? '' : ' disabled') + '>Practise' + (kind === 'folder' ? ' this folder' : kind === 'all' ? ' everything' : ' this set') + '</button>'
    + '<label>Questions<select id="gSize">' + [['10', '10'], ['20', '20'], ['50', '50'], ['0', 'All']].map(([v, t]) => '<option value="' + v + '"' + (v === size ? ' selected' : '') + '>' + t + '</option>').join('') + '</select></label>'
    + '<label>Which ones<select id="gPick">' + [['new', 'New first'], ['wrong', 'Mistakes only'], ['flagged', 'Flagged only'], ['all', 'Any, mixed']].map(([v, t]) => '<option value="' + v + '"' + (v === pick ? ' selected' : '') + '>' + t + '</option>').join('') + '</select></label>'
    + '<span class="sp"></span>' + (a.wrong ? '<a href="#mistakes' + (kind === 'all' ? '' : '-' + kind[0] + '-' + id) + '">See ' + plural(a.wrong, 'mistake') + '</a>' : '') + '</div>';
}
// Admin tools stay folded away so they don't sit between a learner and the questions.
const mgrBox = (what, inner, open) => '<details class="mgr"' + (open || LS.get('mgOpen', false) ? ' open' : '') + '><summary>Manage this ' + what + '</summary><div class="mgrIn">' + inner + '</div></details>';
$('main').addEventListener('toggle', (e) => { if (e.target.matches('details.mgr')) LS.set('mgOpen', e.target.open); }, true);
function bindGo() {
  const g = $('gGo'); if (!g) return;
  $('gSize').onchange = (e) => LS.set('size', e.target.value);
  $('gPick').onchange = (e) => LS.set('pick', e.target.value);
  g.onclick = () => startPractice(g.dataset.kind, +g.dataset.id, $('gPick').value, +$('gSize').value, g);
}
function crumbs(fid) {
  const p = pathOf(fid);
  return '<div class="crumb"><a href="#">Home</a>' + p.map((f) => ' / <a href="#f-' + f.id + '">' + esc(f.name) + '</a>').join('') + '</div>';
}
function childCards(fid, still) {
  const fs = (KIDS[fid ?? 0] || []).filter(visibleFolder), ss = fid ? (SETS_IN[fid] || []).filter((s) => mgrOn() || s.published) : [];
  const mv = (kind, id, i, len) => mgrOn() && !still ? '<span class="mv"><button type="button" class="sm" data-mv="' + kind + ':' + id + ':-1"' + (i ? '' : ' disabled') + ' aria-label="Move up">↑</button><button type="button" class="sm" data-mv="' + kind + ':' + id + ':1"' + (i < len - 1 ? '' : ' disabled') + ' aria-label="Move down">↓</button></span>' : '';
  let h = '';
  if (fs.length) {
    h += '<div class="cards">' + fs.map((f, i) => {
      const a = agg(f.id);
      return '<div class="card"><a class="tt" href="#f-' + f.id + '">' + esc(f.name) + '</a>'
        + '<div class="bar' + (a.sets && a.mast === a.sets ? ' g' : '') + '"><i style="width:' + pct(a.att, a.n) + '%"></i></div>'
        + '<div class="meta"><span>' + (a.att ? a.att + ' of ' + plural(a.n, 'question') : plural(a.n, 'question')) + '</span><span>' + (a.att ? pct(a.ok, a.att) + '% right' : 'Not started') + '</span></div>' + mv('f', f.id, i, fs.length) + '</div>';
    }).join('') + '</div>';
  }
  if (ss.length) {
    h += (fs.length && fid ? '<h2 class="sec">Practice sets</h2>' : '') + '<div class="cards">' + ss.map((s, i) => {
      const x = sst(s);
      return '<div class="card"><a class="tt" href="#s-' + s.id + '">' + esc(s.title) + '</a>'
        + '<div class="bar' + (x.mast ? ' g' : '') + '"><i style="width:' + pct(x.att, x.n) + '%"></i></div>'
        + '<div class="meta"><span>' + (x.att ? x.att + ' of ' + plural(x.n, 'question') : plural(x.n, 'question')) + '</span><span>' + (x.att ? pct(x.ok, x.att) + '% right' : 'Not started') + '</span></div>'
        + (x.mast || !s.published ? '<div class="row">' + (x.mast ? '<span class="tag ok">✓ Mastered</span>' : '') + (s.published ? '' : '<span class="tag draft">Draft</span>') + '</div>' : '') + mv('s', s.id, i, ss.length) + '</div>';
    }).join('') + '</div>';
  }
  return h;
}
function bindMoves(fid) {
  $('main').querySelectorAll('[data-mv]').forEach((b) => b.onclick = async () => {
    const [k, id, d] = b.dataset.mv.split(':');
    const list = k === 'f' ? (KIDS[fid ?? 0] || []).filter(visibleFolder) : (SETS_IN[fid] || []).filter((s) => mgrOn() || s.published);
    const i = list.findIndex((x) => x.id === +id), j = i + +d;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    try {
      for (let n = 0; n < list.length; n++) if (list[n].sort !== n + 1) { await api('PATCH', (k === 'f' ? '/folders/' : '/sets/') + list[n].id, { sort: n + 1 }); list[n].sort = n + 1; }
      index(); render();
    } catch (e) { toast(e.message); }
  });
}

function viewHome() {
  const a = allAgg();
  let h = '<h1 class="sr">Home</h1>';
  const kids = (KIDS[0] || []).filter(visibleFolder);
  if (!kids.length) {
    h += '<div class="empty"><h2>' + (mgrOn() ? 'Build your course' : 'Nothing to practise yet') + '</h2><p class="mute">'
      + (mgrOn() ? 'Create a folder for each subject, add subfolders for modules or chapters as deep as you like, then add practice sets and upload their questions from Excel.' : isAdmin() ? 'Turn on Manager view to add folders and practice sets.' : 'Your mentor hasn\'t published any practice sets yet. Check back soon.')
      + '</p>' + (mgrOn() ? '<button type="button" class="pri" id="hNew">+ New folder</button>' : '') + '</div>';
    $('main').innerHTML = h;
    $('hNew') && ($('hNew').onclick = () => newFolder(null));
    return;
  }
  // One course: show its modules straight away instead of a lone folder card.
  const solo = kids.length === 1 && (KIDS[kids[0].id] || []).some(visibleFolder) ? kids[0].id : null;
  h += heroHtml(a)
    + '<details class="own"' + (LS.get('own', false) ? ' open' : '') + '><summary>Build your own session</summary>' + goBar('all', 0, a) + '</details>'
    + '<div class="secHead"><h2 class="sec">' + (solo ? esc(FBY[solo].name) : 'Your courses') + '</h2>' + (solo ? '<a href="#f-' + solo + '">Open course</a>' : '') + '</div>' + childCards(solo, !!solo)
    + '<h2 class="sec">Your practice</h2>' + weekHtml() + heatHtml(true) + statsHtml(a);
  $('main').innerHTML = h;
  bindGo(); bindMoves(solo); bindHeat();
  $('main').querySelector('.own').addEventListener('toggle', (e) => LS.set('own', e.target.open));
  $('main').querySelectorAll('[data-go]').forEach((b) => b.onclick = () => { const [k, id, p] = b.dataset.go.split(':'); startPractice(k, +id, p, +LS.get('size', '20') || 20, b); });
}
// The set to carry on with: the last one practised, else one already started, else the first untouched one.
function nextSet() {
  const open = scopeSets('').filter((x) => x.attempted < x.total);
  return open.find((x) => x.id === LS.get('last', 0)) || open.find((x) => x.attempted) || open[0];
}
function heroHtml(a) {
  const t = DAILY[today()] || 0, left = Math.max(0, ME.goal - t), si = streakInfo(), nx = nextSet();
  const act = (go, pri, small, big, sub) => '<button type="button" class="act' + (pri ? ' pri' : '') + '" data-go="' + go + '"><span class="al">' + small + '</span><strong>' + big + '</strong><span class="as">' + sub + '</span></button>';
  const cont = nx && act('set:' + nx.id + ':new', true, nx.attempted ? 'Continue' : 'Start next', esc(nx.title), esc(pathOf(nx.folder_id).slice(-1)[0].name) + ' · ' + plural(nx.total - nx.attempted, 'question') + ' left');
  const fix = a.wrong && act('all:0:wrong', !nx, 'Fix mistakes', plural(a.wrong, 'open mistake'), 'Fixing one earns up to 15 XP');
  const fl = a.fl && act('all:0:flagged', false, 'Revise', plural(a.fl, 'flagged question'), 'The ones you bookmarked');
  return '<section class="hero"><div class="goal"><div class="gring" style="--p:' + Math.min(100, pct(t, ME.goal)) + '" role="img" aria-label="' + t + ' of ' + ME.goal + ' questions today"><span><b>' + t + '</b>of ' + ME.goal + '</span></div><div><h2>'
    + (left ? (t ? left + ' to go today' : 'Ready for today, ' + esc((ME.name || '').split(' ')[0]) + '?') : 'Goal met today') + '</h2><p>'
    + (left ? (si.cur ? 'Answer ' + left + (t ? ' more' : '') + ' to keep your ' + si.cur + '-day streak.' : 'Answer ' + left + (t ? ' more' : '') + ' to start a streak.') : 'Your streak is ' + plural(si.cur, 'day') + '. Anything more is a bonus.') + '</p></div></div>'
    + '<div class="acts">' + [cont, fix, fl].filter(Boolean).join('') + '</div></section>';
}

function viewFolder(fid) {
  const f = FBY[fid], a = agg(fid);
  let h = crumbs(f.parent_id);
  h += '<div class="vh"><h1>' + esc(f.name) + '</h1></div>';
  h += statsHtml(a) + goBar('folder', fid, a);
  if (mgrOn()) h += mgrBox('folder', '<div class="row"><button type="button" id="mSub">+ Subfolder</button><button type="button" id="mSet">+ Practice set</button><button type="button" id="mRen">Rename</button><button type="button" id="mMove">Move</button><span class="sp"></span><button type="button" class="danger" id="mDel">Delete folder</button></div>', !a.sets);
  const kids = childCards(fid);
  h += kids || '<div class="empty"><p class="mute">' + (mgrOn() ? 'This folder is empty. Add a subfolder or a practice set above.' : 'Nothing published here yet.') + '</p></div>';
  $('main').innerHTML = h;
  bindGo(); bindMoves(fid);
  if (mgrOn()) {
    $('mSub').onclick = () => newFolder(fid);
    $('mSet').onclick = () => newSet(fid);
    $('mRen').onclick = () => form('Rename folder', [{ id: 'name', label: 'Folder name', value: f.name }], 'Save', async (v) => { await api('PATCH', '/folders/' + fid, { name: v.name }); });
    $('mMove').onclick = () => form('Move "' + f.name + '"', [{ id: 'to', label: 'Put it inside', type: 'select', options: [['', 'Top level'], ...folderOptions(fid)], value: String(f.parent_id ?? '') }], 'Move', async (v) => { await api('PATCH', '/folders/' + fid, { parent_id: v.to ? +v.to : null }); });
    $('mDel').onclick = () => confirmDo('Delete "' + f.name + '"?', 'This deletes the folder with all its subfolders, ' + a.sets + ' practice sets and ' + a.n + ' questions, plus everyone\'s progress on them. This can\'t be undone.', 'Delete folder', async () => { await api('DELETE', '/folders/' + fid); location.hash = f.parent_id ? '#f-' + f.parent_id : '#'; });
  }
}
function folderOptions(exclude) {
  const out = [];
  const walk = (pid, depth) => (KIDS[pid] || []).forEach((f) => { if (f.id === exclude) return; out.push([String(f.id), '\u00a0\u00a0'.repeat(depth) + f.name]); walk(f.id, depth + 1); });
  walk(0, 0); return out;
}

let QCACHE = {};
async function viewSet(sid) {
  const s = SBY[sid], x = sst(s);
  let h = crumbs(s.folder_id) + '<div class="vh"><h1>' + esc(s.title) + '</h1>' + (x.mast ? '<span class="tag ok">Mastered</span>' : '') + (s.published ? '' : '<span class="tag draft">Draft: students can\'t see this</span>') + '</div>';
  if (s.description) h += '<p class="desc">' + esc(s.description) + '</p>';
  h += statsHtml(x, 'set') + goBar('set', sid, x);
  if (mgrOn()) {
    h += mgrBox('set', '<div class="row"><label class="chk"><input type="checkbox" id="mPub"' + (s.published ? ' checked' : '') + '> Published (students can see it)</label></div>'
      + '<div class="row"><label class="chk"><input type="checkbox" id="mShQ"' + (s.shuffle_q ? ' checked' : '') + '> Shuffle questions</label><label class="chk"><input type="checkbox" id="mShO"' + (s.shuffle_o ? ' checked' : '') + '> Shuffle answer options</label></div>'
      + '<div class="row"><button type="button" class="pri" id="mUp">Upload Excel</button><button type="button" id="mAdd">+ Add question</button><button type="button" id="mEd">Edit title</button><button type="button" id="mMove">Move</button><span class="sp"></span><button type="button" class="danger" id="mDel">Delete set</button></div>', !s.total)
      + '<section class="qwrap"><h2 class="sec">Questions (' + s.total + ')</h2><div id="qlist" class="qlist"><p class="mute">Loading…</p></div></section>';
  }
  $('main').innerHTML = h;
  bindGo();
  if (!mgrOn()) return;
  const patch = async (b) => { try { Object.assign(s, (await api('PATCH', '/sets/' + sid, b)).set); index(); render(); } catch (e) { toast(e.message); } };
  $('mPub').onchange = (e) => patch({ published: e.target.checked });
  $('mShQ').onchange = (e) => patch({ shuffle_q: e.target.checked });
  $('mShO').onchange = (e) => patch({ shuffle_o: e.target.checked });
  $('mUp').onclick = () => uploadDlg(sid);
  $('mAdd').onclick = () => editQ(sid, null);
  $('mEd').onclick = () => form('Edit practice set', [{ id: 'title', label: 'Title', value: s.title }, { id: 'description', label: 'Description (optional)', type: 'textarea', value: s.description }], 'Save', async (v) => { await api('PATCH', '/sets/' + sid, v); });
  $('mMove').onclick = () => form('Move "' + s.title + '"', [{ id: 'to', label: 'Put it in folder', type: 'select', options: folderOptions(-1), value: String(s.folder_id) }], 'Move', async (v) => { await api('PATCH', '/sets/' + sid, { folder_id: +v.to }); });
  $('mDel').onclick = () => confirmDo('Delete "' + s.title + '"?', 'This deletes its ' + s.total + ' questions and everyone\'s progress on them. This can\'t be undone.', 'Delete set', async () => { await api('DELETE', '/sets/' + sid); location.hash = '#f-' + s.folder_id; });
  try {
    const { questions } = await api('GET', '/sets/' + sid + '/questions');
    QCACHE[sid] = questions;
    if (location.hash !== '#s-' + sid || !$('qlist')) return;
    $('qlist').innerHTML = questions.length ? questions.map((q, i) => '<div class="qi"><p><strong>' + (i + 1) + '.</strong> ' + esc(q.q) + '</p><ol>' + q.o.map((o, k) => '<li' + (k === q.a ? ' class="ans"' : '') + '>' + esc(o) + '</li>').join('') + '</ol>'
      + (q.e ? '<div class="ex">' + esc(q.e) + '</div>' : '') + '<div class="row"><button type="button" class="sm" data-eq="' + q.id + '">Edit</button><button type="button" class="sm danger" data-dq="' + q.id + '">Delete</button></div></div>').join('')
      : '<div class="empty"><p class="mute">No questions yet. Upload an Excel file or add them one by one.</p></div>';
    $('qlist').onclick = (e) => {
      const ed = e.target.closest('[data-eq]'), dq = e.target.closest('[data-dq]');
      if (ed) editQ(sid, questions.find((q) => q.id === +ed.dataset.eq));
      if (dq) confirmDo('Delete this question?', 'It will be removed with everyone\'s progress on it.', 'Delete', async () => { await api('DELETE', '/questions/' + dq.dataset.dq); });
    };
  } catch (e) { $('qlist').innerHTML = '<p class="err">' + esc(e.message) + '</p>'; }
}

async function viewStudents() {
  $('main').innerHTML = '<div class="vh"><h1>Learners</h1></div><p class="mute">Loading…</p>';
  try {
    const { users, total } = await api('GET', '/admin/users');
    const fmt = (t) => (t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '–');
    let h = '<div class="vh"><h1>Learners</h1></div><p class="mute">' + plural(users.filter((u) => u.role === 'student').length, 'student') + ', ' + plural(total, 'published question') + '. If someone forgets their password, use Reset to give them a temporary one.</p>'
      + '<div class="scroll"><table><thead><tr><th>Name</th><th>Email</th><th>Attempted</th><th>Accuracy</th><th>Last 7 days</th><th>Last active</th><th></th></tr></thead><tbody>'
      + users.map((u) => '<tr><td>' + esc(u.name) + (u.role === 'admin' ? ' <span class="tag ok">Admin</span>' : '') + (u.active ? '' : ' <span class="tag draft">Off</span>') + '</td><td>' + esc(u.email) + '</td><td>' + u.attempted + (total ? ' (' + pct(u.attempted, total) + '%)' : '') + '</td><td>' + (u.attempted ? pct(u.correct, u.attempted) + '%' : '–') + '</td><td>' + u.week + '</td><td>' + fmt(u.last_active) + '</td><td>'
        + (u.id === ME.id ? '' : '<div class="row" style="flex-wrap:nowrap"><button type="button" class="sm" data-rs="' + u.id + '">Reset password</button><button type="button" class="sm" data-ac="' + u.id + ':' + (u.active ? 0 : 1) + '">' + (u.active ? 'Turn off' : 'Turn on') + '</button><button type="button" class="sm danger" data-du="' + u.id + '">Delete</button></div>') + '</td></tr>').join('')
      + '</tbody></table></div>';
    $('main').innerHTML = h;
    $('main').querySelector('tbody').onclick = async (e) => {
      const rs = e.target.closest('[data-rs]'), ac = e.target.closest('[data-ac]'), du = e.target.closest('[data-du]');
      try {
        if (rs) { const u = users.find((x) => x.id === +rs.dataset.rs); confirmDo('Reset password for ' + u.email + '?', 'Their current password stops working. You\'ll see a temporary password to give them; they can change it on their Account page.', 'Reset', async () => { const r = await api('POST', '/admin/users/' + u.id + '/reset', {}); setTimeout(() => info('Temporary password', 'Give this to ' + u.email + ':', r.password), 50); }, true); }
        if (ac) { const [id, on] = ac.dataset.ac.split(':'); await api('PATCH', '/admin/users/' + id, { active: on === '1' }); viewStudents(); }
        if (du) { const u = users.find((x) => x.id === +du.dataset.du); confirmDo('Delete ' + u.email + '?', 'Their account and all their progress will be removed. This can\'t be undone.', 'Delete', async () => { await api('DELETE', '/admin/users/' + u.id); viewStudents(); }, true); }
      } catch (err) { toast(err.message); }
    };
  } catch (e) { $('main').innerHTML = '<p class="err">' + esc(e.message) + '</p>'; }
}

/* ---------- progress page ---------- */
const dayLabel = (k, o = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d, 12).toLocaleDateString(undefined, o); };
const plural = (n, w) => n.toLocaleString() + ' ' + w + (n === 1 ? '' : 's');
const noonOf = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d, 12); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const monday = (d) => addDays(d, -((d.getDay() + 6) % 7));
const weeksBetween = (a, b) => Math.round((b - a) / 6048e5);

// This week, one tile a day: the ring fills towards that day's goal.
function weekHtml() {
  const t = today(), m0 = monday(noonOf(t)), si = streakInfo();
  let tiles = '', met = 0, n = 0, prev = 0;
  for (let i = 0; i < 7; i++) {
    const d = addDays(m0, i), k = ds(d), x = DAYS[k]?.n || 0, g = goalOf(k), done = x >= g, fz = si.frozen.has(k);
    n += x; if (done) met++; prev += DAYS[ds(addDays(d, -7))]?.n || 0;
    tiles += '<li class="wd' + (done ? ' met' : '') + (k === t ? ' now' : '') + (k > t ? ' next' : '') + '"><span class="wl" aria-hidden="true">' + d.toLocaleDateString(undefined, { weekday: 'short' }) + '</span>'
      + '<span class="wr" style="--p:' + Math.min(100, pct(x, g)) + '" aria-hidden="true"><b>' + (k > t ? d.getDate() : x) + '</b></span><span class="ws" aria-hidden="true">' + (done ? '✓ Goal' : fz ? 'Freeze' : k === t ? 'Today' : '') + '</span>'
      + '<span class="sr">' + dayLabel(k, { weekday: 'long' }) + ': ' + (k > t ? 'still to come' : plural(x, 'question') + (done ? ', goal met' : fz ? ', freeze used' : '')) + '</span></li>';
  }
  const nb = badgeList().filter((b) => !b.at && b.key !== 'day100' && b.want > 1 && b.have < b.want).sort((p, q) => q.have / q.want - p.have / p.want)[0];
  return '<section class="panel week"><div class="ptop"><h2>This week</h2><span class="small mute">' + plural(n, 'question') + (prev ? ', ' + prev + ' last week' : '') + ' · ' + plural(met, 'goal day') + '</span></div><ol class="wk">' + tiles + '</ol>'
    + (nb ? '<a class="nextB" href="#progress"><span class="medal" aria-hidden="true">' + nb.mark + '</span><span class="nbt"><span><strong>Next badge: ' + nb.name + '</strong> <span class="mute">' + nb.how + '</span></span><span class="bar"><i style="width:' + pct(nb.have, nb.want) + '%"></i></span></span><span class="small mute">' + (nb.want - nb.have).toLocaleString() + ' to go</span></a>' : '') + '</section>';
}

// The road: from the week practice began to exam day. Without an exam date it covers 12 weeks.
const ROAD_MAX = 26;
function heatHtml(link) {
  const t = today(), now = noonOf(t), cur = monday(now), si = streakInfo(), first = Object.keys(DAYS).sort()[0] || t;
  const exam = ME.exam_date && ME.exam_date >= t ? ME.exam_date : '';
  let from = monday(noonOf(first)), cols;
  if (exam) {
    cols = weeksBetween(from, monday(noonOf(exam))) + 1;
    if (cols > ROAD_MAX) { // long road: drop the oldest weeks first, then the far end
      const back = Math.min(weeksBetween(from, cur), 12); from = addDays(cur, -7 * back);
      cols = Math.min(ROAD_MAX, weeksBetween(from, monday(noonOf(exam))) + 1);
    }
  } else { cols = 12; if (weeksBetween(from, cur) > 8) from = addDays(cur, -56); }
  let cells = '', months = [], lastM = -1, practised = 0, met = 0, ahead = 0;
  for (let i = 0; i < cols * 7; i++) {
    const d = addDays(from, i), k = ds(d), c = Math.floor(i / 7);
    if (i % 7 === 0 && d.getMonth() !== lastM) { lastM = d.getMonth(); if (c === 1) months.pop(); months.push('<span style="grid-column:' + (c + 1) + '">' + d.toLocaleDateString(undefined, { month: 'short' }) + '</span>'); }
    if (k < first || exam && k > exam) { cells += '<i class="off"></i>'; continue; }
    const n = DAYS[k]?.n || 0, g = goalOf(k);
    if (n) practised++; if (n && n >= g) met++; if (k > t) ahead++;
    cells += '<i data-d="' + k + '" class="' + (k === exam ? 'xd' : k > t ? 'fut' : 'h' + (!n ? 0 : n < g / 2 ? 1 : n < g ? 2 : n < g * 2 ? 3 : 4)) + (si.frozen.has(k) ? ' fz' : '') + (k === t ? ' now' : '') + '">' + (k === exam ? '★' : '') + '</i>';
  }
  const toExam = exam ? Math.round((noonOf(exam) - now) / 864e5) : 0;
  const title = exam ? (toExam ? plural(toExam, 'day') + ' to your exam' : 'Exam day') : 'Your 12-week road';
  const sum = plural(practised, 'day') + ' practised, ' + plural(met, 'goal') + ' met' + (ahead ? '. ' + plural(ahead, 'square') + ' left to fill.' : '.');
  return '<section class="panel heat"><div class="ptop"><div><h2>' + title + '</h2><p class="small mute">' + sum + '</p></div>' + (link ? '<a href="#progress">' + (exam ? 'All progress' : 'Set your exam date') + '</a>' : '') + '</div>'
    + '<div class="hscroll"><div class="hgrid" style="--c:' + cols + '"><div class="hmon" aria-hidden="true">' + months.join('') + '</div><div class="hday" aria-hidden="true"><span>Mon</span><span>Wed</span><span>Fri</span></div>'
    + '<div class="hcells" role="img" aria-label="' + esc(title + '. ' + sum) + '">' + cells + '</div></div></div>'
    + '<div class="hfoot"><span class="hinfo" aria-live="polite">Point at or tap a day for details</span><span class="hleg"><i class="h0"></i>Missed<i class="h1"></i><i class="h2"></i>Under goal<i class="h3"></i>Goal met<i class="h4"></i>Double<i class="fut"></i>To come' + (si.frozen.size ? '<i class="h0 fz"></i>Freeze' : '') + '</span></div></section>';
}
function bindHeat() {
  const h = $('main').querySelector('.heat'); if (!h) return;
  const sc = h.querySelector('.hscroll'), info = h.querySelector('.hinfo'), idle = info.textContent, nowC = sc.querySelector('.now');
  if (nowC) sc.scrollLeft = nowC.offsetLeft - sc.clientWidth / 2;
  const show = (e) => {
    const c = e.target.closest('[data-d]'); if (!c) return;
    const k = c.dataset.d, x = DAYS[k];
    info.textContent = dayLabel(k) + ': ' + (k === ME.exam_date ? 'exam day' : k > today() ? 'still to come' : k === today() && !x ? 'today, waiting for you' : x ? plural(x.n, 'question') + ' of ' + goalOf(k) + (x.ok != null ? ' · ' + pct(x.ok, x.n) + '% right' : '') + (x.xp ? ' · ' + x.xp + ' XP' : '') : c.classList.contains('fz') ? 'missed, a freeze kept your streak' : 'no practice');
  };
  sc.addEventListener('pointerover', show); sc.addEventListener('click', show);
  sc.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') info.textContent = idle; });
}
function lastDays(n, skip = 0) { let t = 0; const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - skip); for (let i = 0; i < n; i++) { t += DAYS[ds(d)]?.n || 0; d.setDate(d.getDate() - 1); } return t; }
function examHtml(a) {
  const left = a.n - a.att, noon = noonOf;
  const first = Object.keys(DAYS).sort()[0], now = noon(today());
  const span = first ? Math.min(14, Math.max(1, Math.round((now - noon(first)) / 864e5) + 1)) : 14, pace = Math.round(lastDays(span) / span);
  let msg = '', goal = 0;
  if (!ME.exam_date) msg = 'Set your exam date to see how many new questions a day will get you through the whole bank in time.';
  else {
    const days = Math.round((noon(ME.exam_date) - now) / 864e5);
    if (days < 0) msg = 'That date has passed. Set your next exam date.';
    else if (!days) msg = '<b>Exam day.</b> Good luck!';
    else if (!left) msg = '<b>' + plural(days, 'day') + ' to go.</b> You\'ve attempted every question. Use the time on mistakes and flagged questions.';
    else {
      const rev = days > 28 ? 14 : 0, need = Math.ceil(left / (days - rev));
      msg = '<b>' + plural(days, 'day') + ' to go.</b> ' + plural(left, 'question') + ' not tried yet: <b>' + need + ' new a day</b> covers them all' + (rev ? ' and leaves the last 14 days for revision' : '') + '. You\'ve averaged ' + pace + ' a day over the last ' + plural(span, 'day') + ', repeats included.';
      if (need > ME.goal && need <= 500) goal = need;
    }
  }
  return '<section class="panel"><div class="ptop"><h2>Exam countdown</h2></div><div class="exam"><label>Exam date<input type="date" id="xDate" value="' + esc(ME.exam_date || '') + '"></label><p>' + msg + '</p>' + (goal ? '<button type="button" id="xGoal" data-g="' + goal + '">Set daily goal to ' + goal + '</button>' : '') + '</div></section>';
}
function moduleRows() {
  const out = [];
  (KIDS[0] || []).filter(visibleFolder).forEach((f) => { const k = (KIDS[f.id] || []).filter(visibleFolder); (k.length ? k : [f]).forEach((x) => out.push([x, k.length ? f.name : '', agg(x.id)])); });
  return out;
}
function viewProgress() {
  const a = allAgg(), si = streakInfo(), lv = myLevel(), t = DAILY[today()] || 0, wk = lastDays(7), pw = lastDays(7, 7), left = lv.to - lv.xp;
  const st = (lab, num, sub, bar) => '<div class="st"><div class="lab">' + lab + '</div><div class="num">' + num + '</div>' + (bar ?? '') + '<div class="sub">' + sub + '</div></div>';
  const toFreeze = FREEZE_EVERY - si.cur % FREEZE_EVERY;
  let h = '<div class="vh"><h1>Progress</h1></div><div class="stats">'
    + st('Level ' + lv.lv, lv.rank, left.toLocaleString() + ' XP to level ' + (lv.lv + 1) + (lv.next ? '. ' + lv.next[1] + ' at level ' + lv.next[0] : ''), '<div class="bar"><i style="width:' + pct(lv.xp - lv.from, lv.to - lv.from) + '%"></i></div>').replace('class="num"', 'class="num rank"')
    + st('Current streak', plural(si.cur, 'day'), t >= ME.goal ? 'Today\'s goal is met' : (ME.goal - t) + ' more today to ' + (si.cur ? 'keep it going' : 'start one'))
    + st('Longest streak', plural(si.best, 'day'), 'Freezes saved: ' + si.bank + ' of ' + FREEZE_MAX + (si.bank < FREEZE_MAX ? '. Next in ' + plural(toFreeze, 'goal day') : ''))
    + st('Last 7 days', wk.toLocaleString(), 'questions, ' + pw.toLocaleString() + ' the week before') + '</div>'
    + heatHtml(false) + examHtml(a);
  const rows = moduleRows();
  if (rows.length) h += '<h2 class="sec">By module</h2><div class="scroll"><table class="weak"><thead><tr><th>Module</th><th>Attempted</th><th>Accuracy (latest try)</th><th>Mistakes</th><th>Sets mastered</th></tr></thead><tbody>'
    + rows.map(([f, p, x]) => '<tr><td><a href="#f-' + f.id + '">' + esc(f.name) + '</a>' + (p ? '<div class="small mute">' + esc(p) + '</div>' : '') + '</td><td>' + pct(x.att, x.n) + '%<div class="bar" style="max-width:140px"><i style="width:' + pct(x.att, x.n) + '%"></i></div></td><td>'
      + (x.att ? pct(x.ok, x.att) + '%<div class="bar g" style="max-width:140px"><i style="width:' + pct(x.ok, x.att) + '%"></i></div>' : '–') + '</td><td>' + (x.wrong ? '<a href="#mistakes-f-' + f.id + '">' + x.wrong + '</a>' : '0') + '</td><td>' + x.mast + ' of ' + x.sets + '</td></tr>').join('') + '</tbody></table></div>';
  const bs = badgeList();
  h += '<h2 class="sec">Badges (' + bs.filter((b) => b.at).length + ' of ' + bs.length + ')</h2><div class="badges">' + bs.map((b) => '<div class="bdg' + (b.at ? ' on' : '') + '"><span class="medal" aria-hidden="true">' + b.mark + '</span><div><b>' + b.name + '</b><div class="small mute">' + b.how + '</div>'
    + (b.at ? '<div class="small got">Earned ' + new Date(b.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) + '</div>' : b.want > 1 ? '<div class="small mute">' + b.have.toLocaleString() + ' of ' + b.want.toLocaleString() + '</div>' : '<div class="small mute">Not yet</div>') + '</div></div>').join('') + '</div>'
    + '<details class="how"><summary>How points and streaks work</summary><ul><li>New question right: 10 XP. Wrong: 2 XP.</li><li>Fixing a mistake: 15 XP after a gap of 12 hours or more, 5 XP sooner.</li><li>Getting a known question right again: 8 XP after 3 days or more, 2 XP sooner.</li><li>A day counts towards your streak when you meet your daily goal. Every 7 goal days in a row earn a freeze, which covers one missed day.</li><li>Days before points were added are estimated at 8 XP a question.</li></ul></details>';
  $('main').innerHTML = h;
  bindHeat();
  const save = async (b) => { try { ME = (await api('PATCH', '/me', b)).me; toast('Saved'); const y = $('main').scrollTop; render(); $('main').scrollTop = y; } catch (e) { toast(e.message); } };
  // Saved on leaving the box: typing a year by hand fires "change" on every digit.
  $('xDate').onblur = (e) => { if (e.target.validity.badInput) return; if (e.target.value !== (ME.exam_date || '')) save({ exam_date: e.target.value }); };
  $('xDate').onkeydown = (e) => { if (e.key === 'Enter') e.target.blur(); };
  $('xGoal') && ($('xGoal').onclick = (e) => save({ goal: +e.target.dataset.g }));
}

function viewAccount() {
  const th = LS.get('theme', '');
  $('main').innerHTML = '<div class="vh"><h1>Account</h1><button type="button" id="out">Log out</button></div><p class="mute">' + esc(ME.email) + (isAdmin() ? ' · Admin' : '') + '</p>'
    + '<div class="acct"><section class="panel"><h2>Name and goals</h2><form class="form" id="acc"><label>Name<input id="cName" maxlength="100" autocomplete="name" value="' + esc(ME.name) + '"></label>'
    + '<label>Daily goal (questions)<input id="cGoal" type="number" min="1" max="500" value="' + ME.goal + '"></label>'
    + '<label>Accuracy needed to master a set (%)<input id="cMas" type="number" min="50" max="100" value="' + ME.mastery + '" aria-describedby="masH"></label>'
    + '<p class="small mute" id="masH" style="margin:0">You master a set once you\'ve tried every question and your latest answers reach this.</p>'
    + '<p class="err" id="cErr" role="alert"></p><div class="row"><button class="pri" type="submit">Save changes</button></div></form></section>'
    + '<section class="panel"><h2>Appearance</h2><fieldset class="seg"><legend class="sr">Theme</legend>' + [['', 'Same as device'], ['light', 'Light'], ['dark', 'Dark']].map(([v, t]) => '<label><input type="radio" name="theme" value="' + v + '"' + (v === th ? ' checked' : '') + '><span>' + t + '</span></label>').join('') + '</fieldset></section>'
    + '<section class="panel"><h2>Change password</h2><form class="form" id="pw"><label>Current password<input id="pOld" type="password" autocomplete="current-password"></label><label>New password (8 or more characters)<input id="pNew" type="password" autocomplete="new-password" minlength="8"></label><p class="err" id="pErr" role="alert"></p><div class="row"><button type="submit">Change password</button></div></form></section>'
    + '<section class="panel"><h2>Start over</h2><p class="mute">Erases your answers, streak, points and badges. The questions stay.</p><button type="button" class="danger" id="wipe">Reset my progress</button></section></div>';
  $('main').querySelectorAll('[name=theme]').forEach((x) => x.onchange = () => { LS.set('theme', x.value); applyTheme(); });
  $('acc').onsubmit = async (e) => {
    e.preventDefault(); $('cErr').textContent = '';
    try { ME = (await api('PATCH', '/me', { name: $('cName').value, goal: +$('cGoal').value, mastery: +$('cMas').value })).me; toast('Saved'); render(); }
    catch (err) { $('cErr').textContent = err.message; }
  };
  $('pw').onsubmit = async (e) => {
    e.preventDefault(); $('pErr').textContent = '';
    try { await api('PATCH', '/me', { current: $('pOld').value, password: $('pNew').value }); $('pOld').value = $('pNew').value = ''; toast('Password changed'); }
    catch (err) { $('pErr').textContent = err.message; }
  };
  $('out').onclick = async () => { await api('POST', '/auth/logout', {}).catch(() => {}); ME = null; location.hash = ''; showAuth(); };
  $('wipe').onclick = () => confirmDo('Reset your progress?', 'All your answers, accuracy, flags, streak, points and badges will be erased. Questions stay. This can\'t be undone.', 'Reset progress', async () => { await api('DELETE', '/me/progress'); });
}

/* ================= mistakes / review ================= */
let MTAB = LS.get('mtab', 'wrong');
function scopeSets(scope) {
  if (scope.startsWith('s-')) return [SBY[scope.slice(2)]].filter(Boolean);
  const out = [];
  const walk = (fid) => { (SETS_IN[fid] || []).forEach((x) => { if (mgrOn() || x.published) out.push(x); }); (KIDS[fid] || []).forEach((f) => walk(f.id)); };
  if (scope.startsWith('f-')) walk(+scope.slice(2)); else (KIDS[0] || []).forEach((f) => walk(f.id));
  return out;
}
function scopeOptions(cur) {
  const out = ['<option value="">Everything</option>'];
  const walk = (pid, depth) => (KIDS[pid] || []).filter(visibleFolder).forEach((f) => {
    const pad = '\u00a0\u00a0\u00a0'.repeat(depth);
    out.push('<option value="f-' + f.id + '"' + (cur === 'f-' + f.id ? ' selected' : '') + '>' + pad + esc(f.name) + '</option>');
    walk(f.id, depth + 1);
    (SETS_IN[f.id] || []).filter((x) => mgrOn() || x.published).forEach((x) => out.push('<option value="s-' + x.id + '"' + (cur === 's-' + x.id ? ' selected' : '') + '>' + pad + '\u00a0\u00a0\u00a0· ' + esc(x.title) + '</option>'));
  });
  walk(0, 0);
  return out.join('');
}
async function viewMistakes(scope) {
  const sets = scopeSets(scope);
  const a = { n: 0, att: 0, ok: 0, wrong: 0, fl: 0, fx: 0 };
  sets.forEach((x) => { const t = sst(x); for (const k in a) a[k] += t[k]; });
  const tabs = [['wrong', 'Mistakes', a.wrong], ['fixed', 'Fixed', a.fx], ['flagged', 'Flagged', a.fl]];
  if (!tabs.some((t) => t[0] === MTAB)) MTAB = 'wrong';
  const cnt = tabs.find((t) => t[0] === MTAB)[2];
  const where = scope ? (scope[0] === 'f' ? pathOf(+scope.slice(2)).map((f) => f.name).join(' / ') : SBY[scope.slice(2)].title) : 'everything';
  const what = { wrong: 'mistakes', fixed: 'fixed questions', flagged: 'flagged questions' }[MTAB];
  let h = '<div class="vh"><h1>Mistakes</h1></div>'
    + '<div class="tabs2" role="tablist">' + tabs.map(([k, t, n]) => '<button type="button" role="tab" data-tab="' + k + '" aria-selected="' + (k === MTAB) + '">' + t + ' <span class="cnt">' + n + '</span></button>').join('') + '</div>'
    + '<div class="go"><button type="button" class="pri" id="mGo"' + (cnt ? '' : ' disabled') + '>Practise ' + what + '</button><label class="grow">From<select id="mScope">' + scopeOptions(scope) + '</select></label></div>';
  // weak areas: sets with the most open mistakes
  const weak = sets.map((x) => ({ x, t: sst(x) })).filter((r) => r.t.wrong > 0).sort((p, q) => q.t.wrong - p.t.wrong || p.t.ok / p.t.att - q.t.ok / q.t.att);
  if (sets.length > 1 && MTAB === 'wrong') {
    h += '<h2 class="sec">Weakest sets</h2>' + (weak.length
      ? '<div class="scroll"><table class="weak"><thead><tr><th>Practice set</th><th>Mistakes</th><th>Accuracy</th><th></th></tr></thead><tbody>'
        + weak.slice(0, LS.get('weakAll', false) ? 999 : 5).map(({ x, t }) => '<tr><td><a href="#mistakes-s-' + x.id + '">' + esc(x.title) + '</a><div class="small mute">' + esc(pathOf(x.folder_id).map((f) => f.name).join(' / ')) + '</div></td><td><b style="color:var(--bad)">' + t.wrong + '</b></td><td>'
          + pct(t.ok, t.att) + '%<div class="bar g" style="width:80px"><i style="width:' + pct(t.ok, t.att) + '%"></i></div></td><td><button type="button" class="sm" data-pw="' + x.id + '">Practise</button></td></tr>').join('')
        + '</tbody></table></div>' + (weak.length > 5 ? '<button type="button" class="sm" id="wAll" style="margin-top:8px">' + (LS.get('weakAll', false) ? 'Show top 5' : 'Show all ' + weak.length) + '</button>' : '')
      : '<p class="mute">No open mistakes here. Nice work.</p>');
  }
  h += '<h2 class="sec">' + { wrong: 'Questions to fix', fixed: 'Fixed', flagged: 'Flagged' }[MTAB] + '</h2>'
    + '<div id="rList" class="qlist"><p class="mute">Loading…</p></div>';
  $('main').innerHTML = h;
  const sc = scope ? scope.replace('-', '=').replace('f=', 'folder=').replace('s=', 'set=') : '';
  $('mScope').onchange = (e) => { location.hash = '#mistakes' + (e.target.value ? '-' + e.target.value : ''); };
  $('main').querySelectorAll('[data-tab]').forEach((b) => b.onclick = () => { MTAB = b.dataset.tab; LS.set('mtab', MTAB); viewMistakes(scope); });
  $('mGo').onclick = () => startPractice(scope ? (scope[0] === 'f' ? 'folder' : 'set') : 'all', scope ? +scope.slice(2) : 0, MTAB, +LS.get('size', '20'), $('mGo'));
  $('main').querySelectorAll('[data-pw]').forEach((b) => b.onclick = () => startPractice('set', +b.dataset.pw, 'wrong', +LS.get('size', '20'), b));
  $('wAll') && ($('wAll').onclick = () => { LS.set('weakAll', !LS.get('weakAll', false)); viewMistakes(scope); });
  try {
    const { items, total } = await api('GET', '/review?kind=' + MTAB + (sc ? '&' + sc : ''));
    if (location.hash.slice(1) !== 'mistakes' + (scope ? '-' + scope : '') || !$('rList')) return;
    const fmt = (t) => (t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '');
    const empty = { wrong: 'No open mistakes here.', fixed: 'Nothing fixed yet. Mistakes you later answer correctly show up here.', flagged: 'No flagged questions. Tap ☆ Flag while practising to bookmark one.' }[MTAB];
    let shown = 20;
    const draw = () => { $('rList').innerHTML = items.length ? items.slice(0, shown).map((it) => {
      const x = SBY[it.set_id];
      const opts = it.o.map((o, k) => {
        const yours = it.choice === k;
        const c = k === it.a ? ' class="ans"' : yours && !it.last ? ' class="bad"' : '';
        const tag = k === it.a ? ' <span class="small">✓ correct' + (yours ? ', your last answer' : '') + '</span>' : yours ? ' <span class="small">✗ your last answer</span>' : '';
        return '<li' + c + '>' + esc(o) + tag + '</li>';
      }).join('');
      return '<div class="qi" data-q="' + it.id + '"><div class="small mute" style="margin-bottom:6px">' + (x ? '<a href="#s-' + x.id + '">' + esc(x.title) + '</a> · ' : '')
        + (it.tries ? 'tried ' + it.tries + '×, right ' + it.right + '×' : 'not tried yet') + (it.at ? ' · ' + fmt(it.at) : '') + '</div>'
        + '<p>' + esc(it.q) + '</p><details class="rev"><summary>Show answer</summary><ol>' + opts + '</ol>'
        + (it.tries && it.choice == null && !it.last ? '<div class="small mute" style="margin-bottom:6px">Your answer wasn\'t recorded (answered before this update).</div>' : '')
        + (it.e ? '<div class="ex">' + esc(it.e) + '</div>' : '') + '</details>'
        + '<div class="row"><button type="button" class="sm flag' + (it.flagged ? ' on' : '') + '" data-fl="' + it.id + '" aria-pressed="' + !!it.flagged + '">' + (it.flagged ? '★ Flagged' : '☆ Flag') + '</button></div></div>';
    }).join('') + (shown < items.length ? '<button type="button" id="rMore">Show more (' + (items.length - shown) + ' left)</button>' : total > items.length ? '<p class="small mute">These are the latest ' + items.length + ' of ' + total + '.</p>' : '') : '<div class="empty"><p class="mute">' + empty + '</p></div>'; };
    draw();
    $('rList').onclick = (e) => { if (e.target.id === 'rMore') { const first = shown; shown += 20; const y = $('main').scrollTop; draw(); $('main').scrollTop = y; $('rList').children[first]?.querySelector('summary')?.focus({ preventScroll: true }); return; } const b = e.target.closest('[data-fl]'); if (b) { const it = items.find((q) => q.id === +b.dataset.fl); toggleFlag(it, b); } };
  } catch (e) { if ($('rList')) $('rList').innerHTML = '<p class="err">' + esc(e.message) + '</p>'; }
}

/* ================= dialogs ================= */
let dlgDone = null, dlgFrom = null;
function openDlg(title, html) { if ($('ov').classList.contains('hide')) dlgFrom = document.activeElement; $('shell').inert = true; $('dlgH').textContent = title; $('dlgB').innerHTML = html; $('ov').classList.remove('hide'); setTimeout(() => $('dlgB').querySelector('input,textarea,select,button')?.focus(), 30); }
function closeDlg() { $('ov').classList.add('hide'); $('dlgB').innerHTML = ''; dlgDone = null; $('shell').inert = !$('prac').classList.contains('hide'); if (dlgFrom?.isConnected) dlgFrom.focus(); }
$('ov').addEventListener('mousedown', (e) => { if (e.target === $('ov')) closeDlg(); });

// Generic form. fields: [{id,label,type,value,options}]; onSubmit(values) then reload + rerender.
function form(title, fields, submit, onSubmit) {
  const f = fields.map((x) => {
    const v = esc(x.value ?? '');
    if (x.type === 'textarea') return '<label>' + esc(x.label) + '<textarea id="d_' + x.id + '">' + v + '</textarea></label>';
    if (x.type === 'select') return '<label>' + esc(x.label) + '<select id="d_' + x.id + '">' + x.options.map(([ov, ot]) => '<option value="' + esc(ov) + '"' + (ov === x.value ? ' selected' : '') + '>' + esc(ot) + '</option>').join('') + '</select></label>';
    if (x.type === 'check') return '<label class="chk"><input type="checkbox" id="d_' + x.id + '"' + (x.value ? ' checked' : '') + '> ' + esc(x.label) + '</label>';
    return '<label>' + esc(x.label) + '<input id="d_' + x.id + '" value="' + v + '" maxlength="200"></label>';
  }).join('');
  openDlg(title, '<form id="dF" class="form" style="max-width:none">' + f + '<p class="err" id="dErr"></p><div class="row end"><button type="button" id="dX">Cancel</button><button class="pri" type="submit" id="dOk">' + esc(submit) + '</button></div></form>');
  $('dX').onclick = closeDlg;
  $('dF').onsubmit = async (e) => {
    e.preventDefault();
    const v = {}; fields.forEach((x) => { const el = $('d_' + x.id); v[x.id] = x.type === 'check' ? el.checked : el.value; });
    $('dOk').disabled = true; $('dErr').textContent = '';
    try { const r = await onSubmit(v); closeDlg(); await load(); render(); if (typeof r === 'string') location.hash = r; }
    catch (err) { $('dErr').textContent = err.message; $('dOk').disabled = false; }
  };
}
function confirmDo(title, msg, btn, fn, keepView) {
  openDlg(title, '<p>' + esc(msg) + '</p><p class="err" id="dErr"></p><div class="row end"><button type="button" id="dX">Cancel</button><button type="button" class="pri" id="dOk" style="background:var(--bad);border-color:var(--bad)">' + esc(btn) + '</button></div>');
  $('dX').onclick = closeDlg;
  $('dOk').onclick = async () => {
    $('dOk').disabled = true;
    try { await fn(); closeDlg(); if (!keepView) { await load(); render(); } }
    catch (err) { $('dErr').textContent = err.message; $('dOk').disabled = false; }
  };
}
function info(title, msg, code) {
  openDlg(title, '<p>' + esc(msg) + '</p><p style="font:600 24px Space Grotesk,monospace;letter-spacing:1px;user-select:all">' + esc(code) + '</p><div class="row end"><button type="button" id="dCp">Copy</button><button type="button" class="pri" id="dX">Done</button></div>');
  $('dX').onclick = closeDlg;
  $('dCp').onclick = () => navigator.clipboard?.writeText(code).then(() => toast('Copied'), () => toast('Select the text and copy it'));
}
function newFolder(pid) {
  form(pid ? 'New subfolder in "' + FBY[pid].name + '"' : 'New top-level folder', [{ id: 'name', label: 'Folder name, e.g. REG, Part-3 or Ch-1' }], 'Create', async (v) => {
    const { folder } = await api('POST', '/folders', { name: v.name, parent_id: pid });
    if (pid) OPEN.add(pid); LS.set('open', [...OPEN]);
    return '#f-' + folder.id;
  });
}
function newSet(fid) {
  form('New practice set in "' + FBY[fid].name + '"', [
    { id: 'title', label: 'Title, e.g. Unit-1 Tax Return Preparer' },
    { id: 'description', label: 'Description (optional)', type: 'textarea' },
    { id: 'shuffle_q', label: 'Shuffle questions', type: 'check', value: true },
    { id: 'shuffle_o', label: 'Shuffle answer options', type: 'check', value: false },
  ], 'Create', async (v) => {
    const { set } = await api('POST', '/sets', { ...v, folder_id: fid, published: false });
    OPEN.add(fid); LS.set('open', [...OPEN]);
    return '#s-' + set.id;
  });
}
function editQ(sid, q) {
  const o = q ? q.o.slice() : ['', '', '', ''];
  while (o.length < 6) o.push('');
  openDlg(q ? 'Edit question' : 'Add question', '<form id="qF" class="form" style="max-width:none">'
    + '<label>Question<textarea id="qQ" required>' + esc(q?.q || '') + '</textarea></label>'
    + o.map((v, i) => '<label>Option ' + L[i] + (i < 2 ? '' : ' (optional)') + '<input id="qO' + i + '" value="' + esc(v) + '"></label>').join('')
    + '<label>Correct answer<select id="qA">' + o.map((v, i) => '<option value="' + i + '"' + (q && q.a === i ? ' selected' : '') + '>' + L[i] + '</option>').join('') + '</select></label>'
    + '<label>Explanation (shown after answering)<textarea id="qE">' + esc(q?.e || '') + '</textarea></label>'
    + (q ? '<p class="small mute" style="margin:0">Changing the correct answer clears everyone\'s result on this question.</p>' : '')
    + '<p class="err" id="dErr"></p><div class="row end"><button type="button" id="dX">Cancel</button><button class="pri" type="submit" id="dOk">Save</button></div></form>');
  $('dX').onclick = closeDlg;
  $('qF').onsubmit = async (e) => {
    e.preventDefault();
    // Drop blank options but keep the chosen answer pointing at the same text.
    const raw = o.map((_, i) => $('qO' + i).value.trim()), ai = +$('qA').value;
    if (!raw[ai]) { $('dErr').textContent = 'The correct answer\'s option is empty.'; return; }
    const opts = [], map = {}; raw.forEach((t, i) => { if (t) { map[i] = opts.length; opts.push(t); } });
    const body = { q: $('qQ').value, o: opts, a: map[ai], e: $('qE').value };
    $('dOk').disabled = true;
    try { await api(q ? 'PATCH' : 'POST', q ? '/questions/' + q.id : '/sets/' + sid + '/questions', body); closeDlg(); await load(); render(); toast('Saved'); }
    catch (err) { $('dErr').textContent = err.message; $('dOk').disabled = false; }
  };
}

/* ================= Excel upload ================= */
const norm = (h) => String(h).toLowerCase().replace(/[^a-z0-9]/g, '');
const COLS = { q: ['question', 'questiontext', 'q', 'stem'], a: ['answer', 'correct', 'correctanswer', 'key', 'ans', 'correctoption'], e: ['explanation', 'rationale', 'reason', 'solution', 'explain'] };
const OPTS = [['optiona', 'a', 'opta', 'choicea', 'option1'], ['optionb', 'b', 'optb', 'choiceb', 'option2'], ['optionc', 'c', 'optc', 'choicec', 'option3'], ['optiond', 'd', 'optd', 'choiced', 'option4'], ['optione', 'e', 'opte', 'choicee', 'option5'], ['optionf', 'f', 'optf', 'choicef', 'option6']];
function parseBook(wb) {
  const qs = [], bad = [];
  wb.SheetNames.forEach((sn) => {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { defval: '', raw: false });
    if (!rows.length) return;
    const col = {};
    for (const h of Object.keys(rows[0])) {
      const n = norm(h);
      for (const k in COLS) if (!col[k] && COLS[k].includes(n)) col[k] = h;
      OPTS.forEach((al, i) => { if (!col['o' + i] && al.includes(n)) col['o' + i] = h; });
    }
    if (!col.q) return;
    rows.forEach((r, ix) => {
      const g = (k) => (col[k] ? String(r[col[k]]).trim() : '');
      const q = g('q'); if (!q) return;
      const where = sn + ' row ' + (ix + 2);
      const o = []; for (let i = 0; i < 6; i++) { const v = g('o' + i); if (v) o.push(v); }
      if (o.length < 2) { bad.push(where + ': fewer than 2 options'); return; }
      const av = g('a'); let a = -1;
      const lm = av.toUpperCase().match(/^(?:OPTION\s*)?\(?([A-F])\)?[.):]?$/);
      if (lm) a = L.indexOf(lm[1]); else if (/^[1-6]$/.test(av)) a = +av - 1; else a = o.findIndex((x) => x.toLowerCase() === av.toLowerCase());
      if (a < 0 || a >= o.length) { bad.push(where + ': answer "' + av + '" doesn\'t match an option'); return; }
      qs.push({ q, o, a, e: g('e') });
    });
  });
  return { qs, bad };
}
function uploadDlg(sid) {
  const s = SBY[sid];
  let P = null;
  openDlg('Upload questions to "' + s.title + '"', '<label class="drop" id="drop"><strong>Drop an .xlsx, .xls or .csv file here</strong><br><span class="small mute">or tap to choose</span><input type="file" id="file" accept=".xlsx,.xls,.csv" class="hide"></label>'
    + '<p class="small mute">Columns: <b>Question</b>, <b>Option A</b>, <b>Option B</b> (C–F optional), <b>Answer</b> (letter or the option text), <b>Explanation</b>. Every sheet is read. <a href="template.xlsx" download>Download the template</a>.</p>'
    + '<div id="upMsg"></div>'
    + (s.total ? '<div class="row" style="margin-top:10px"><label class="chk"><input type="radio" name="mode" value="append" checked> Add to the ' + s.total + ' existing questions</label><label class="chk"><input type="radio" name="mode" value="replace"> Replace them (clears progress on them)</label></div>' : '')
    + '<p class="err" id="dErr"></p><div class="row end"><button type="button" id="dX">Cancel</button><button type="button" class="pri" id="dOk" disabled>Import</button></div>');
  $('dX').onclick = closeDlg;
  const read = async (f) => {
    if (!f) return;
    if (!window.XLSX) { $('dErr').textContent = 'The Excel reader didn\'t load. Check your connection and reload.'; return; }
    try {
      P = parseBook(XLSX.read(await f.arrayBuffer(), { type: 'array' }));
      $('upMsg').innerHTML = (P.qs.length ? '<p><strong>' + P.qs.length + ' questions</strong> ready from ' + esc(f.name) + '.</p>' : '<p class="err">No questions found. Check the sheet has Question, Option A, Option B and Answer columns.</p>')
        + (P.bad.length ? '<p class="err">' + P.bad.length + ' row(s) skipped:\n' + esc(P.bad.slice(0, 8).join('\n')) + (P.bad.length > 8 ? '\n…and ' + (P.bad.length - 8) + ' more' : '') + '</p>' : '');
      $('dOk').disabled = !P.qs.length;
    } catch { $('dErr').textContent = 'Couldn\'t read that file. Save it as .xlsx and try again.'; }
  };
  $('file').onchange = (e) => read(e.target.files[0]);
  const dr = $('drop');
  dr.addEventListener('dragover', (e) => { e.preventDefault(); dr.classList.add('on'); });
  dr.addEventListener('dragleave', () => dr.classList.remove('on'));
  dr.addEventListener('drop', (e) => { e.preventDefault(); dr.classList.remove('on'); read(e.dataTransfer.files[0]); });
  $('dOk').onclick = async () => {
    const mode = document.querySelector('input[name=mode]:checked')?.value || 'append';
    $('dOk').disabled = true; $('dOk').textContent = 'Importing…';
    try { const r = await api('POST', '/sets/' + sid + '/import', { mode, questions: P.qs }); closeDlg(); await load(); render(); toast('Imported ' + r.added + ' questions' + (s.published ? '' : '. Tick Published when the set is ready.')); }
    catch (err) { $('dErr').textContent = err.message; $('dOk').disabled = false; $('dOk').textContent = 'Import'; }
  };
}

/* ================= practice ================= */
let S = null;
function shuffled(n) { const a = [...Array(n).keys()]; for (let i = n - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
async function startPractice(kind, id, pick, size, btn) {
  const qs = kind === 'set' ? 'set=' + id : kind === 'folder' ? 'folder=' + id : 'all=1';
  if (btn) { btn.disabled = true; btn.setAttribute('aria-busy', 'true'); }
  try {
    const { items } = await api('GET', '/practice?' + qs + '&pick=' + pick + '&size=' + size);
    if (!items.length) { toast({ wrong: 'No mistakes to retry here.', flagged: 'No flagged questions here.', fixed: 'No fixed mistakes here.' }[pick] || 'No questions here yet.'); return; }
    const title = kind === 'set' ? SBY[id].title : kind === 'folder' ? pathOf(id).map((f) => f.name).join(' / ') : 'Everything';
    if (kind === 'set') LS.set('last', id);
    begin(title, items, { kind, id, pick, size });
  } catch (e) { toast(e.message); } finally { if (btn) { btn.disabled = false; btn.removeAttribute('aria-busy'); } }
}
function begin(title, items, again) {
  items.forEach((it) => { it.ord = it.shuffle_o ? shuffled(it.o.length) : [...it.o.keys()]; });
  if ($('prac').classList.contains('hide')) history.pushState({ prac: 1 }, ''); // so the phone's Back button ends the session
  S = { title, items, again, i: 0, pick: items.map(() => null), t0: Date.now(), xp: 0, run: 0, xp0: sumDays((d) => d.xp), met0: (DAILY[today()] || 0) >= ME.goal, saves: [] };
  $('prac').classList.remove('hide'); $('shell').inert = true; $('prac').scrollTop = 0;
  showQ();
}
function showQ() {
  $('pCard').classList.remove('hide'); $('pDone').classList.add('hide');
  const it = S.items[S.i], ch = S.pick[S.i];
  const done = S.pick.filter((p) => p != null).length, right = S.items.filter((x, i) => S.pick[i] === x.a).length;
  $('pPath').textContent = S.title;
  $('pScore').textContent = !done ? '' : right + ' / ' + done + ' right' + (S.run >= 3 ? ' · ' + S.run + ' in a row' : '');
  $('pBar').style.width = (done / S.items.length) * 100 + '%';
  const set = SBY[it.set_id];
  $('pIdx').textContent = 'Question ' + (S.i + 1) + ' of ' + S.items.length + (set && S.title !== set.title ? ' · ' + set.title : '') + (it.skips && ch == null ? ' · skipped earlier' : '');
  const fb = $('pFlag'); fb.textContent = it.flagged ? '★ Flagged' : '☆ Flag'; fb.setAttribute('aria-pressed', !!it.flagged); fb.classList.toggle('on', !!it.flagged);
  $('pSkip').classList.toggle('hide', ch != null || S.i >= S.items.length - 1 && !S.items.slice(0, S.i).some((x, i) => S.pick[i] == null));
  $('pRec').textContent = ch == null && it.seen ? (it.last ? 'Last time: right' : 'Last time: missed') : '';
  $('pQ').textContent = it.q;
  // it.ord maps display position -> original option index
  $('pOpts').innerHTML = it.ord.map((oi, pos) => {
    let c = ''; if (ch != null) { if (oi === it.a) c = ' ok'; else if (oi === ch) c = ' bad'; }
    return '<button type="button" class="opt' + c + '" data-i="' + oi + '"' + (ch != null ? ' disabled' : '') + '><b>' + L[pos] + '</b><span>' + esc(it.o[oi]) + '</span>' + (ch == null ? '' : oi === it.a ? '<em>✓ ' + (oi === ch ? 'Your answer' : 'Correct') + '</em>' : oi === ch ? '<em>✗ Your answer</em>' : '') + '</button>';
  }).join('');
  const ex = $('pEx');
  if (ch != null) {
    const ok = ch === it.a; ex.className = ok ? 'ok' : 'bad';
    ex.innerHTML = '<strong>' + (ok ? 'Correct' : 'Not quite. The answer is ' + L[it.ord.indexOf(it.a)]) + '</strong>' + esc(it.e || 'No explanation given for this question.');
    $('pNext').classList.remove('hide'); $('pNext').textContent = S.i < S.items.length - 1 ? 'Next question' : 'See results';
    $('pNext').focus({ preventScroll: true });
    ex.scrollIntoView({ block: 'nearest' });
  } else { ex.className = 'hide'; $('pNext').classList.add('hide'); }
}
function answer(oi) {
  if (!S || S.pick[S.i] != null) return;
  const it = S.items[S.i];
  if (oi < 0 || oi >= it.o.length) return;
  S.pick[S.i] = oi;
  const ok = oi === it.a;
  // update local progress right away; the server is the record
  const s = SBY[it.set_id];
  if (s) { if (!it.seen) { s.attempted++; if (ok) s.correct++; } else if (it.last !== ok) s.correct += ok ? 1 : -1; }
  it.seen = true; it.last = ok;
  const k = today(), sess = S, dd = (DAYS[k] ??= { day: k, n: 0, ok: 0, xp: 0, goal: ME.goal });
  DAILY[k] = (DAILY[k] || 0) + 1;
  dd.n = DAILY[k]; dd.goal = ME.goal; if (dd.ok != null && ok) dd.ok++;
  S.run = ok ? S.run + 1 : 0;
  showQ();
  sess.saves.push(saveAnswer({ question_id: it.id, choice: oi, day: k }).then((r) => { if (r?.xp) { sess.xp += r.xp; dd.xp = (dd.xp || 0) + r.xp; } }));
}
// Answers that couldn't reach the server are kept in this browser and sent again later.
function saveAnswer(a) {
  return api('POST', '/answer', a).then((r) => { flushPending(); return r; }).catch((e) => {
    if (/not found/i.test(e.message)) return;
    const q = LS.get('pending', []); q.push(a); LS.set('pending', q.slice(-500));
    toast('Offline? Your answer is kept and will be saved when the connection is back.');
  });
}
let flushing = false;
async function flushPending() {
  if (flushing) return; flushing = true;
  try {
    let q = LS.get('pending', []);
    while (q.length) {
      try { await api('POST', '/answer', q[0]); } catch (e) { if (!/not found/i.test(e.message)) break; }
      q = q.slice(1); LS.set('pending', q);
    }
  } finally { flushing = false; }
}
function skip() {
  if (!S || S.pick[S.i] != null) return;
  // move this question to the end of the session; it comes back after the rest
  const [it] = S.items.splice(S.i, 1), [p] = S.pick.splice(S.i, 1);
  it.skips = (it.skips || 0) + 1; S.items.push(it); S.pick.push(p);
  showQ(); $('prac').scrollTop = 0;
}
async function toggleFlag(it, btn) {
  const on = !it.flagged;
  it.flagged = on;
  const s = SBY[it.set_id]; if (s) s.flagged = Math.max(0, (s.flagged || 0) + (on ? 1 : -1));
  if (btn) { btn.textContent = on ? '★ Flagged' : '☆ Flag'; btn.setAttribute('aria-pressed', on); btn.classList.toggle('on', on); }
  try { await api('POST', '/flag', { question_id: it.id, flagged: on }); toast(on ? 'Flagged for revision' : 'Flag removed'); }
  catch (e) { it.flagged = !on; if (s) s.flagged += on ? -1 : 1; if (btn) { btn.textContent = !on ? '★ Flagged' : '☆ Flag'; btn.classList.toggle('on', !on); } toast(e.message); }
}
function next() { if (S.i < S.items.length - 1) { S.i++; showQ(); $('prac').scrollTop = 0; } else finish(); }
function finish() {
  const done = S.items.map((it, i) => ({ it, p: S.pick[i] })).filter((x) => x.p != null);
  const right = done.filter((x) => x.p === x.it.a).length;
  $('pCard').classList.add('hide'); $('pDone').classList.remove('hide'); $('pBar').style.width = '100%';
  $('dPct').textContent = done.length ? pct(right, done.length) + '%' : '–';
  const min = Math.max(1, Math.round((Date.now() - S.t0) / 60000));
  const left = S.pick.filter((p) => p == null).length, flagged = S.items.filter((x) => x.flagged).length;
  $('dTxt').textContent = right + ' of ' + done.length + ' right in about ' + min + ' min.' + (left ? ' ' + left + ' not answered.' : '') + (flagged ? ' ' + flagged + ' flagged.' : '') + ' Today: ' + (DAILY[today()] || 0) + ' of ' + ME.goal + ' questions.';
  S.miss = done.filter((x) => x.p !== x.it.a).map((x) => x.it);
  $('dRetry').classList.toggle('hide', !S.miss.length); $('dRetry').textContent = 'Retry ' + plural(S.miss.length, 'missed question');
  $('dMore').classList.toggle('pri', !S.miss.length);
  $('dMiss').innerHTML = S.miss.length ? '<h3>What you missed</h3>' + S.miss.map((it) => '<details class="qi"><summary>' + esc(it.q) + '</summary><p class="right">✓ ' + esc(it.o[it.a]) + '</p>' + (it.e ? '<div class="ex">' + esc(it.e) + '</div>' : '') + '</details>').join('') : '';
  $('prac').scrollTop = 0;
  $('dGame').innerHTML = '';
  rewards(S, done.length >= 10 && right === done.length && !left);
}
// Points come back with each saved answer, so wait for those before showing the total.
async function rewards(sess, perfect) {
  await Promise.allSettled(sess.saves);
  let won = []; try { won = await syncBadges(perfect ? ['perfect'] : []); } catch { /* picked up next time the app opens */ }
  if (S !== sess) { if (won.length) toast('Badge earned: ' + won.map((b) => b.name).join(', ')); return; }
  const was = levelInfo(sess.xp0), lv = levelInfo(sess.xp0 + sess.xp), si = streakInfo(), out = [];
  if (!sess.met0 && (DAILY[today()] || 0) >= ME.goal) out.push('Daily goal met. Your streak is ' + plural(si.cur, 'day') + '.');
  if (lv.lv > was.lv) out.push('Level up: you\'re now level ' + lv.lv + ', ' + lv.rank + '.');
  won.forEach((b) => out.push('Badge earned: ' + b.name + '.'));
  $('dGame').innerHTML = (sess.xp ? '<div class="xp"><b>+' + sess.xp + ' XP</b><div class="bar"><i style="width:' + pct(lv.xp - lv.from, lv.to - lv.from) + '%"></i></div><span class="small mute">Level ' + lv.lv + ' · ' + (lv.to - lv.xp).toLocaleString() + ' XP to level ' + (lv.lv + 1) + '</span></div>' : '')
    + out.map((x) => '<p class="win">' + esc(x) + '</p>').join('');
}
// First press ends the session and shows the result; the next one leaves. Both go through browser history.
const midway = () => S && S.pick.some((p) => p != null) && $('pDone').classList.contains('hide');
function exitPractice() { if (midway()) finish(); else history.back(); }
addEventListener('popstate', () => {
  if ($('prac').classList.contains('hide')) return;
  if (midway()) { history.pushState({ prac: 1 }, ''); finish(); return; }
  S = null; $('prac').classList.add('hide'); $('shell').inert = false; render();
  load().then(render).catch(() => {});
});
$('dMore').onclick = async (e) => { const { again, saves } = S, b = e.target; b.disabled = true; await Promise.allSettled(saves); b.disabled = false; startPractice(again.kind, again.id, again.pick, again.size, b); };
$('pOpts').onclick = (e) => { const b = e.target.closest('[data-i]'); if (b) answer(+b.dataset.i); };
$('pNext').onclick = next; $('pSkip').onclick = skip; $('pFlag').onclick = () => S && toggleFlag(S.items[S.i], $('pFlag')); $('pExit').onclick = exitPractice; $('dBack').onclick = exitPractice;
$('dRetry').onclick = () => { const items = S.miss.map((x) => ({ ...x })); for (let i = items.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [items[i], items[j]] = [items[j], items[i]]; } begin(S.title.replace(/ · retry$/, '') + ' · retry', items, S.again); };
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { if (!$('ov').classList.contains('hide')) closeDlg(); else document.body.classList.remove('menu'); return; }
  if (!S || $('prac').classList.contains('hide') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
  if ($('pCard').classList.contains('hide')) return;
  const k = e.key.toUpperCase(), it = S.items[S.i];
  let pos = -1;
  if (k.length === 1 && L.includes(k)) pos = L.indexOf(k); else if (/^[1-6]$/.test(k)) pos = +k - 1;
  if (pos >= 0 && S.pick[S.i] == null) { if (pos < it.ord.length) { e.preventDefault(); answer(it.ord[pos]); } }
  else if ((e.key === 'Enter' || e.key === 'ArrowRight') && S.pick[S.i] != null && e.target.id !== 'pNext') { e.preventDefault(); next(); }
  else if (k === 'S' && S.pick[S.i] == null && !$('pSkip').classList.contains('hide')) { e.preventDefault(); skip(); }
});

/* ================= boot ================= */
(async () => {
  setTab(false);
  try { CFG = Object.assign(CFG, await api('GET', '/config')); } catch { /* use defaults */ }
  document.title = CFG.appName;
  document.querySelectorAll('.appName').forEach((el) => { el.textContent = CFG.appName; });
  const slow = setTimeout(() => { $('bootT').textContent = 'Waking up the server. This can take a few seconds.'; }, 2500);
  const start = async () => {
    try { await enter(); }
    catch (e) {
      if (!$('auth').classList.contains('hide')) { setTab(false); return; } // not logged in
      $('bootT').textContent = e.message; $('bootR').classList.remove('hide');
    } finally { clearTimeout(slow); }
  };
  $('bootR').onclick = () => { $('bootR').classList.add('hide'); $('bootT').textContent = 'Loading your course…'; start(); };
  start();
})();
}

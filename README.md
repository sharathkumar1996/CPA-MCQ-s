# MCQ practice LMS

A free, self-hosted MCQ practice site:

- **Manager view (admin):** create folders inside folders as deep as you like (e.g. *Enrolled Agent › Part-3 › Ch-1*), add practice sets, upload questions from Excel, add/edit/delete single questions, shuffle questions/options per set, keep a set as a **draft** until you publish it, and see every learner's progress on the **Learners** page (reset passwords, turn accounts off).
- **Learners:** sign up with email + password, practise a set, a whole folder or everything, get the answer and explanation instantly, **skip** a question (it comes back at the end of the session), **flag** questions for revision, and track progress: questions attempted, accuracy, sets mastered, daily goal and streak.
- **Progress page:** a week strip and a GitHub-style road to your exam date (12 weeks if no date is set), streaks with freezes, XP and levels, an exam countdown with the daily pace you need, results by module, and badges. The point rules are at the bottom of that page.
- **Mistakes page:** filter by any folder or set; tabs for open mistakes (with your last answer, the correct one and the explanation), **fixed** mistakes and **flagged** questions; a weak-areas table ranking sets by mistakes; one click to practise exactly those questions.

Hosting: **Netlify** (free plan, commercial use allowed) + **Neon Postgres** (free plan). No build step.

---

## 1. Create the database (Neon, ~3 min)

1. Sign in at <https://console.neon.tech> → **New project** (pick the region closest to your learners, e.g. *AWS Asia Pacific (Singapore)*).
2. On the project dashboard click **Connect**, and copy the connection string. It looks like
   `postgresql://neondb_owner:xxxx@ep-xxxx-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`

You don't need to create tables: the app creates them on its first request.

## 2. Deploy the site (Netlify, ~5 min)

1. Sign in at <https://app.netlify.com> with GitHub → **Add new project → Import an existing project → GitHub** → pick this repo.
2. Leave the build settings as they are (they come from `netlify.toml`) and click **Deploy**.
3. Open **Project configuration → Environment variables** and add:

| Key | Value |
|---|---|
| `DATABASE_URL` | the Neon connection string from step 1 |
| `SESSION_SECRET` | any long random text, 32+ characters (e.g. from <https://1password.com/password-generator>) |
| `ADMIN_EMAILS` | your email, e.g. `you@gmail.com` (comma-separate several admins) |
| `SIGNUP_CODE` | *optional*: a code students must type to sign up, e.g. `SIM2027`. Leave it out to let anyone with the link sign up. |
| `APP_NAME` | *optional*: name in the header, e.g. `CPA MCQ practice` |

4. **Deploys → Trigger deploy → Deploy project** so the variables take effect.
5. Open your site (`https://<name>.netlify.app`), click **Create account** with the email you put in `ADMIN_EMAILS`. That account is the admin. You can rename the site under **Project configuration → Change project name**.

## 3. Build your course

1. Turn on **Manager view** (bottom of the left sidebar; on a phone, tap the menu icon first). Rename, move, delete and reorder are under **Manage this folder** or **Manage this set**.
2. **+ Folder** → e.g. `Enrolled Agent`. Inside it, **+ Subfolder** → `Part-3` → `Ch-1` …
3. In a folder, **+ Practice set** → e.g. `Unit-1 Tax Return Preparer`.
4. In the set, **Upload Excel** (use `public/template.xlsx`, also downloadable from the upload dialog) or **+ Add question**.
5. Tick **Published** when it's ready. Drafts are only visible to admins.
6. Share the site link (and the sign-up code) with your students.

### Excel format

One row per question; every sheet is read and sheets without a *Question* column are skipped.

| Question | Option A | Option B | Option C | Option D | Answer | Explanation |
|---|---|---|---|---|---|---|
| … | … | … | … | … | `B` | … |

- Options C–F are optional (add *Option E*, *Option F* columns if you need them).
- *Answer* is the letter (A–F) or the exact option text.
- Uploading again lets you **add** to or **replace** the set's questions.

## Free-plan limits (as of late 2026)

- **Netlify Free:** 300 credits/month. Each production deploy costs 15 credits, so avoid pushing many small commits; page views and API calls cost very little. Check usage under **Team → Usage & billing**.
- **Neon Free:** 0.5 GB storage per project (hundreds of thousands of questions and answers). The database sleeps after a few idle minutes; the first request after that takes a second or two.

## Run it on your computer (optional)

```bash
npm install
DATABASE_URL="<neon or local postgres url>" SESSION_SECRET="some-long-random-text-1234" ADMIN_EMAILS="you@gmail.com" npm run local
# open http://localhost:8888
```

API smoke test (wipes the tables in the database you point it at, so use a throwaway one):

```bash
TEST_DATABASE_URL="postgres://..." npm test
```

## How it's built

- `public/`: the site (plain HTML/CSS/JS, SheetJS from cdnjs for reading Excel in the browser).
- `netlify/functions/api.mjs`: one Netlify Function that serves every `/api/*` route through Neon's serverless driver.
- `server/app.mjs`: all API logic and the database schema.
- Passwords are hashed with PBKDF2 (210,000 rounds); sessions are signed, HttpOnly cookies that last 30 days.

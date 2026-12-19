// Netlify Function: every /api/* request lands here.
import { neon } from '@neondatabase/serverless';
import { handle } from '../../server/app.mjs';

let sql;
const db = {
  q: (text, params = []) => {
    sql ??= neon(process.env.DATABASE_URL);
    return sql.query(text, params);
  },
};

export default async (req) => {
  if (!process.env.DATABASE_URL) {
    return new Response(JSON.stringify({ error: 'Server is missing DATABASE_URL.' }), { status: 500, headers: { 'content-type': 'application/json' } });
  }
  return handle(req, db, process.env);
};

export const config = { path: '/api/*' };

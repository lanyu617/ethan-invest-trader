// Creates only the AI expense table/RPCs; never changes investment records.
import fs from 'node:fs/promises';
import { Client } from 'pg';
import { loadDatabaseEnvironment } from './lib/database-environment.mjs';
loadDatabaseEnvironment();
const project = new URL(process.env.SUPABASE_URL).hostname.split('.')[0];
const host = process.env.SUPABASE_DB_HOST || `db.${project}.supabase.co`;
if (!/^(?:db\.[a-z0-9]+\.supabase\.co|aws-[a-z0-9-]+\.pooler\.supabase\.com)$/.test(host)) throw Error('Unrecognized Supabase database host');
const ca = process.env.SUPABASE_DB_CA_FILE ? await fs.readFile(process.env.SUPABASE_DB_CA_FILE, 'utf8') : undefined;
const client = new Client({ host, port: Number(process.env.SUPABASE_DB_PORT || 5432), database: 'postgres', user: host.includes('.pooler.') ? `postgres.${project}` : 'postgres', password: process.env.SUPABASE_DATABASE_PASSWORD, ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) }, connectionTimeoutMillis: 15000 });
try {
  await client.connect();
  const before = await client.query('select version,md5(state::text) digest from public.ethan_state where id=true');
  await client.query(await fs.readFile(new URL('../supabase/ai.sql', import.meta.url), 'utf8'));
  const after = await client.query('select version,md5(state::text) digest from public.ethan_state where id=true');
  if (JSON.stringify(before.rows) !== JSON.stringify(after.rows)) throw Error('Ledger changed concurrently; verify separately');
  const status = await client.query('select public.ethan_ai_status() result');
  console.log(JSON.stringify({ migration: 'applied', ledgerUnchanged: true, budget: status.rows[0].result }));
  await client.query("notify pgrst, 'reload schema'");
} catch (error) { console.error('AI migration failed: ' + (error.code || error.name)); process.exitCode = 1; }
finally { await client.end(); }

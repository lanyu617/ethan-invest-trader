import { Client } from 'pg';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { loadDatabaseEnvironment } from './lib/database-environment.mjs';
import { cloudSchwab } from '../src/server/schwab.ts';

loadDatabaseEnvironment();
const project = new URL(process.env.SUPABASE_URL).hostname.split('.')[0];
const host = process.env.SUPABASE_DB_HOST || 'db.' + project + '.supabase.co';
if (!/^(?:db\.[a-z0-9]+\.supabase\.co|aws-[a-z0-9-]+\.pooler\.supabase\.com)$/.test(host)) throw Error('Unexpected database host');
const ca = process.env.SUPABASE_DB_CA_FILE ? await readFile(process.env.SUPABASE_DB_CA_FILE, 'utf8') : undefined;
const db = new Client({
  host, port: Number(process.env.SUPABASE_DB_PORT || 5432), database: 'postgres',
  user: host.includes('.pooler.') ? 'postgres.' + project : 'postgres',
  password: process.env.SUPABASE_DATABASE_PASSWORD,
  ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) }, connectionTimeoutMillis: 15000,
});
const job = 'ethan-schwab-read-v1';
const { owner } = cloudSchwab();
async function check() {
  const result = await db.query(`select
    has_function_privilege('anon','public.ethan_schwab(text,text,uuid,jsonb)','execute') as exposed,
    has_function_privilege('authenticated','public.ethan_schwab(text,text,uuid,jsonb)','execute') as direct,
    has_function_privilege('service_role','public.ethan_schwab(text,text,uuid,jsonb)','execute') as backend,
    has_table_privilege('authenticated','ethan_schwab.connections','select') as visible`);
  const {exposed, direct, backend, visible} = result.rows[0];
  if (exposed || direct || visible || !backend) throw Error('Permissions');
  await db.query('savepoint fixture');
  const test = randomBytes(32).toString('hex');
  await db.query('insert into ethan_schwab.connections(account) values($1)', [test]);
  const token = (await db.query('insert into ethan_schwab.tickets(probe) values(true) returning ticket')).rows[0].ticket;
  const rpc = async (op, payload = {}) =>
    (await db.query('select public.ethan_schwab($1,$2,$3,$4) as value', [op,test,token,payload])).rows[0].value;
  const dummy = { active: true, sealed: 'x'.repeat(64) };
  if (!(await rpc('claim'))?.probe || await rpc('claim') || !await rpc('lock') || await rpc('lock') ||
      !await rpc('save', dummy) || (await rpc('read')).sealed !== dummy.sealed || !await rpc('disconnect') ||
      await rpc('save',dummy) || (await rpc('read')).sealed !== null) throw Error('Lease test');
  await db.query('rollback to fixture');
}

async function probe() {
  const rid = (await db.query('select ethan_schwab.dispatch(true) as id')).rows[0].id;
  for (let i = 0; i < 30; i++) {
    await delay(2000);
    const result = (await db.query(`select claimed_by=$2 as matched, n.status_code, n.timed_out
      from ethan_schwab.tickets t left join net._http_response n on n.id=t.request_id
      where t.request_id=$1 and probe`, [rid,owner])).rows[0];
    if (result?.status_code || result?.timed_out) {
      console.log('Vercel callback', result);
      if (!result.matched || result.status_code !== 200) throw Error('Production callback failed');
      return;
    }
  }
  throw Error('Probe timeout');
}

try {
  const cmd = process.argv[2] || '--status';
  await db.connect();
  if (['--validate','--install'].includes(cmd)) {
    await db.query('begin');
    await db.query(await readFile(new URL('../supabase/schwab.sql', import.meta.url), 'utf8'));
    await check();
    await db.query(cmd === '--install' ? 'commit' : 'rollback');
    console.log('Schema, privileges, replay prevention, lease and disconnect checks passed', cmd);
  } else if (cmd === '--probe' || cmd === '--enable') {
    await probe();
    if (cmd === '--enable') {
      await db.query('begin');
      await db.query('insert into ethan_schwab.connections(account) values($1) on conflict do nothing',[owner]);
      await db.query("select cron.schedule($1,'*/5 * * * *','select ethan_schwab.dispatch(false)')",[job]);
      await db.query('commit');
    }
  } else if (cmd !== '--status') throw Error('Unknown option');
  if (!['--validate','--install'].includes(cmd)) {
    console.log('Schedule', (await db.query('select schedule,active from cron.job where jobname=$1',[job])).rows);
    console.log('Cloud connection', (await db.query('select active, last_save from ethan_schwab.connections where account=$1',[owner])).rows);
    console.log('Latest callback', (await db.query(`select issued,n.status_code,n.timed_out from ethan_schwab.tickets t
      left join net._http_response n on n.id=t.request_id where not probe order by issued desc limit 1`)).rows);
  }
} catch (error) {
  await db.query('rollback').catch(() => {});
  console.error('Cloud operation failed', error.code || error.name, error.position || '', error.routine || '');
  process.exitCode = 1;
} finally { await db.end(); }

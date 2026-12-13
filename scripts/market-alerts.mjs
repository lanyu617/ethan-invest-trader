// Additive, isolated market-alert storage. Register only after the production route is available.
import fs from 'node:fs/promises';
import { Client } from 'pg';
import { loadDatabaseEnvironment } from './lib/database-environment.mjs';
loadDatabaseEnvironment();
const project = new URL(process.env.SUPABASE_URL).hostname.split('.')[0];
const host = process.env.SUPABASE_DB_HOST || `db.${project}.supabase.co`;
if (!/^(?:db\.[a-z0-9]+\.supabase\.co|aws-[a-z0-9-]+\.pooler\.supabase\.com)$/.test(host)) throw Error('Unrecognized Supabase database host');
const ca = process.env.SUPABASE_DB_CA_FILE ? await fs.readFile(process.env.SUPABASE_DB_CA_FILE, 'utf8') : undefined;
const client = new Client({ host, port: Number(process.env.SUPABASE_DB_PORT || 5432), database: 'postgres', user: host.includes('.pooler.') ? `postgres.${project}` : 'postgres', password: process.env.SUPABASE_DATABASE_PASSWORD, ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) }, connectionTimeoutMillis: 15000 });

const name='ethan-market-watch-v1';
// The UTC envelope covers standard and daylight time. The SQL function filters in New York.
const schedule='0,2,4,30,32,34,36 13-21 * * 1-5';
async function checkDeployment() {
  const id=(await client.query('select ethan_alert.dispatch(true) id')).rows[0].id;
  for(let i=0;i<27;i++) {
    await new Promise(resolve=>setTimeout(resolve,2000));
    const {rows}=await client.query(`select r.status,r.delivery,n.status_code,n.timed_out
      from ethan_alert.runs r left join net._http_response n on n.id=r.request_id
      where r.request_id=$1 and r.slot like 'probe-%'`,[id]);
    const probe=rows[0];
    if(probe?.status==='verified' && probe.status_code===200 && probe.delivery?.preview===true) {
      console.log('Verified production callback (no push, no model)',probe.delivery);
      return;
    }
    if(probe?.status_code || probe?.timed_out) {
      console.log('Callback',probe);
      throw Error('Callback failed');
    }
  }
  throw Error('Verification timed out');
}
try {
  await client.connect();
  const command=process.argv[2]||'--status';
  if (command==='--install' || command==='--validate') {
    await client.query('begin');
    const sql=await fs.readFile(new URL('../supabase/market-alerts.sql',import.meta.url),'utf8');
    await client.query(sql);
    const {rows}=await client.query(`select public.ethan_push('ready','check','', '{}'::jsonb) ready,
      has_function_privilege('anon','public.ethan_market_work(text,text,uuid,jsonb)','execute') exposed,
      has_function_privilege('authenticated','public.ethan_push(text,text,text,jsonb)','execute') direct,
      has_function_privilege('service_role','public.ethan_market_work(text,text,uuid,jsonb)','execute') backend`);
    if(!rows[0].ready||rows[0].exposed||rows[0].direct||!rows[0].backend) throw Error('Permissions');
    // Test the pg_net queue inside a rollback-only savepoint. No network request leaves it.
    await client.query('savepoint dryrun');
    await client.query('select ethan_alert.dispatch(true)');
    const slot=(await client.query(`select ticket from ethan_alert.runs where slot like 'probe-%' order by dispatched desc limit 1`)).rows[0].ticket;
    const job=async op=>(await client.query("select public.ethan_market_work($1,'test',$2,'{}'::jsonb) result",[op,slot])).rows[0].result;
    if(!(await job('claim'))?.slot || await job('claim')!==null || !Array.isArray(await job('record')) || await job('record')!==null || !await job('done')) throw Error('Deduplication');
    const sample={day:'2026-12-14',asOf:'2026-12-14T15:00:00Z',holdBuys:true,ai:true,handledIds:['buy-4150']};
    const update=async value=>client.query("select public.ethan_market_work('preferences','test',null,$1)",[value]);
    await update(sample);
    const second={...sample,asOf:'2026-12-14T15:30:00Z',holdBuys:false,ai:false,handledIds:['sell-5300']};
    await update(second);
    const prefs=async()=>(await client.query("select settings from ethan_alert.preferences where account='test'")).rows[0].settings;
    const merged=await prefs();
    if(!merged.holdBuys || merged.handledIds.sort().join(',')!=='buy-4150,sell-5300') throw Error('Multi-device merge');
    await update({...second,removed:['buy-4150']});
    if((await prefs()).handledIds.join(',')!=='sell-5300') throw Error('Explicit unmark');
    await update({...second,day:'2026-12-15',asOf:'2026-12-15T15:00:00Z',handledIds:[]});
    const reset=await prefs();
    if(reset.holdBuys || reset.handledIds.length) throw Error('Next market day');
    const sub=async op=>(await client.query("select public.ethan_push($1,'test','https://push.invalid/fixture',$2) ok",[op,{endpoint:'https://push.invalid/fixture'}])).rows[0].ok;
    if(!await sub('subscribe')||!await sub('check')||!await sub('remove')||await sub('check')) throw Error('Subscription');
    const timezone=(await client.query("select current_setting('cron.timezone',true) tz")).rows[0].tz;
    if(timezone && !['GMT','UTC','Etc/UTC'].includes(timezone)) throw Error('Non UTC scheduler');
    console.log('Scheduler timezone',timezone??'default UTC');
    await client.query('rollback to savepoint dryrun');
    await client.query(command==='--install'?'commit':'rollback');
    console.log(command,rows[0],'atomic delivery verified');
  } else if(command==='--enable'||command==='--probe') {
    await checkDeployment();
    if(command==='--enable') await client.query('select cron.schedule($1,$2,$3)',[name,schedule,'select ethan_alert.dispatch()']);
  } else if(command!=='--status') throw Error('Unexpected mode');
  if(command!=='--validate') {
    console.log('Schedule',(await client.query('select jobname,schedule,active from cron.job where jobname=$1',[name])).rows);
    console.log('Recent',(await client.query("select slot,status,delivery from ethan_alert.runs order by dispatched desc limit 4")).rows);
  }
} catch(error) {
  console.error('Alert setup failed',error.code||error.name,error.position||'',error.routine||'',error.code?String(error.message).slice(0,160):'');
  process.exitCode=1;
} finally { await client.end(); }

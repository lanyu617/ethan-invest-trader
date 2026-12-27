import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const migration = new URL('../supabase/research-v2.sql', import.meta.url);
const names = ['ethan_research_probe_v2', 'ethan_research_publish_v2', 'ethan_research_latest_v2'];
function fail(code) {
  throw Object.assign(new Error(code), { code });
}
function modeOf(args) {
  if (args.length === 0) return '--check';
  if (args.length !== 1 || !['--check', '--apply', '--verify'].includes(args[0])) fail('RESEARCH_V2_MODE');
  return args[0];
}
async function checks(client, sql, keys, code, params = []) {
  const { rows } = await client.query(sql, params);
  if (rows.length !== 1 || !keys.every(key => rows[0][key] === true)) fail(code);
  return Object.fromEntries(keys.map(key => [key, true]));
}

// A fresh install never takes ownership of a pre-existing namespace or RPC.
async function preflight(client) {
  return checks(client, `
    select to_regnamespace('research_private_v2') is null as schema_free,
      not exists (select 1 from pg_proc where pronamespace='public'::regnamespace
        and proname=any($1::name[])) as names_free,
      (select count(*)=3 from pg_roles where rolname in ('anon','authenticated','service_role')) as roles_present,
      has_database_privilege(current_database(),'CREATE') and has_schema_privilege('public','CREATE') as can_create,
      has_language_privilege('sql','USAGE') and has_language_privilege('plpgsql','USAGE') as languages,
      current_setting('server_version_num')::integer >= 120000 as jsonpath_supported`,
    ['schema_free','names_free','roles_present','can_create','languages','jsonpath_supported'],
    'RESEARCH_V2_PREFLIGHT', [names]);
}

async function verify(client) {
  const permissions = await checks(client, `
    with roles(role_name) as (values ('anon'::name),('authenticated'),('service_role')),
    functions(sig,args) as (values
      ('public.ethan_research_probe_v2(text,bigint)',array['p_nonce','p_sent_at']),
      ('public.ethan_research_publish_v2(text,bigint,text,text,jsonb)',array['p_nonce','p_sent_at','p_owner','p_hash','p_snapshot']),
      ('public.ethan_research_latest_v2(text,text,integer,integer)',array['p_owner','p_symbol','p_capital','p_window']))
    select
      (select count(*)=3 from pg_proc where pronamespace='public'::regnamespace
        and proname=any($1::name[])) as no_overloads,
      (select count(*)=3 from functions f join pg_proc p on p.oid=to_regprocedure(f.sig)
        where p.prosecdef and p.proowner=current_user::regrole and p.proargnames=f.args
          and p.prorettype='jsonb'::regtype and p.proconfig && array['search_path=""','search_path=']) as fixed_functions,
      (select bool_and(has_function_privilege(r.role_name,f.sig,'EXECUTE')=(r.role_name='service_role'))
        from roles r cross join functions f) as rpc_access,
      not exists (select 1 from functions f join pg_proc p on p.oid=to_regprocedure(f.sig)
        cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        where a.grantee<>p.proowner and (a.grantee<>'service_role'::regrole or a.is_grantable)) as only_service,
      has_schema_privilege('service_role','public','USAGE') as rpc_visible,
      (select bool_and(not has_schema_privilege(r.role_name,'research_private_v2','USAGE,CREATE')
        and not has_function_privilege(r.role_name,'research_private_v2.claim_v2(text,bigint)','EXECUTE')
        and not has_table_privilege(r.role_name,'research_private_v2.request_nonce','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        and not has_table_privilege(r.role_name,'research_private_v2.snapshot','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
        from roles r) as private_objects,
      (select count(*)=2 from pg_class where relnamespace='research_private_v2'::regnamespace
        and relname in ('request_nonce','snapshot') and relrowsecurity) as rls`,
    ['no_overloads','fixed_functions','rpc_access','only_service','rpc_visible','private_objects','rls'],
    'RESEARCH_V2_PRIVILEGES', [names]);
  const empty = await checks(client, `
    select public.ethan_research_latest_v2($1,'TQQQ',2000,21)='{"snapshot":null}'::jsonb as empty_latest`,
    ['empty_latest'], 'RESEARCH_V2_LATEST', [randomBytes(32).toString('hex')]);
  return { ...permissions, ...empty };
}

// Probes only during --apply. Never insert a sample publication. Even the
// temporary probe nonce is rolled back and verified absent before commit.
async function probe(client) {
  await client.query('savepoint probe_v2');
  const nonce = randomBytes(16).toString('hex');
  const sql = `select public.ethan_research_probe_v2($1,floor(extract(epoch from clock_timestamp()))::bigint)
    = jsonb_build_object('status',$2::text) as accepted`;
  for (const expected of ['ok','replay']) {
    await checks(client, sql, ['accepted'], 'RESEARCH_V2_PROBE', [nonce,expected]);
  }
  await client.query('rollback to savepoint probe_v2');
  await client.query('release savepoint probe_v2');
  return checks(client, `
    select not exists(select 1 from research_private_v2.request_nonce) as no_nonce,
      not exists(select 1 from research_private_v2.snapshot) as no_snapshot`,
    ['no_nonce','no_snapshot'], 'RESEARCH_V2_NOT_EMPTY');
}

// Accept an already connected client for offline transaction tests. The CLI
// alone loads the project's existing restricted, TLS-verified database client.
export async function migrateResearchV2(client, args = []) {
  const mode = modeOf(args);
  const apply = mode === '--apply';
  const ddl = apply ? await readFile(migration, 'utf8') : null;
  await client.query(apply ? 'begin' : 'begin read only');
  try {
    await client.query("set local lock_timeout='5s'");
    await client.query("set local statement_timeout='20s'");
    await client.query('set local search_path=pg_catalog');
    if (apply) await client.query('select pg_advisory_xact_lock(174295715,2)');
    const result = mode === '--verify' ? {} : await preflight(client);
    if (apply) await client.query(ddl);
    if (mode !== '--check') Object.assign(result, await verify(client));
    if (apply) Object.assign(result, await probe(client));
    await client.query(apply ? 'commit' : 'rollback');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  }
}

async function main(args) {
  modeOf(args);
  const { databaseClient } = await import('./lib/database-client.mjs');
  const client = await databaseClient();
  try {
    await client.connect();
    console.log(JSON.stringify(await migrateResearchV2(client, args)));
  } finally {
    await client.end().catch(() => {});
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).catch(error => {
    const code = /^(?:[A-Z0-9]{5}|RESEARCH_V2_[A-Z_]{1,30})$/.test(error?.code ?? '') ? error.code : 'RESEARCH_V2_FAILED';
    console.error(JSON.stringify({ code }));
    process.exitCode = 1;
  });
}

import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { databaseClient } from './lib/database-client.mjs';

// databaseClient uses loadDatabaseEnvironment and the project-specific
// Supabase host / pooler allowlist, with certificate validation required.
const migration = new URL('../supabase/research.sql', import.meta.url);
const names = ['ethan_research_probe_v1', 'ethan_research_publish_v1', 'ethan_research_latest_v1'];
const fail = code => { throw Object.assign(new Error(code), { code }); };

async function preflight(client) {
  const { rows: [checks] } = await client.query(`
    select to_regnamespace('research_private') is null as schema_free,
      not exists (select 1 from pg_proc where pronamespace='public'::regnamespace
        and proname=any($1::name[])) as names_free,
      (select count(*)=3 from pg_roles where rolname in ('anon','authenticated','service_role')) as roles_present,
      has_database_privilege(current_database(),'CREATE')
        and has_schema_privilege('public','CREATE') as can_create,
      has_language_privilege('sql','USAGE') and has_language_privilege('plpgsql','USAGE') as languages`,
    [names]);
  return checks;
}

async function verify(client) {
  const { rows: [checks] } = await client.query(`
    with roles(role_name) as (values ('anon'::name),('authenticated'),('service_role')),
    functions(sig) as (values ('public.ethan_research_probe_v1(text,bigint)'),
       ('public.ethan_research_publish_v1(text,text,bigint,text,jsonb)'),
       ('public.ethan_research_latest_v1(text,integer)'))
    select
      (select count(*)=3 from pg_proc where pronamespace='public'::regnamespace
        and proname=any($1::name[])) as no_overloads,
      (select count(*)=3 from functions f join pg_proc p on p.oid=to_regprocedure(f.sig)
        where p.prosecdef and p.proowner=current_user::regrole
          and p.proconfig && array['search_path=""','search_path=']) as fixed_functions,
      (select bool_and(has_function_privilege(r.role_name,f.sig,'EXECUTE')=(r.role_name='service_role'))
        from roles r cross join functions f) as rpc_access,
      has_schema_privilege('service_role','public','USAGE') as rpc_visible,
      (select bool_and(not has_schema_privilege(r.role_name,'research_private','USAGE,CREATE')
        and not has_function_privilege(r.role_name,'research_private.claim_v1(text,bigint)','EXECUTE')
        and not has_table_privilege(r.role_name,'research_private.request_nonce','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        and not has_table_privilege(r.role_name,'research_private.snapshot','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
        from roles r) as private_objects,
      (select count(*)=2 from pg_class where relnamespace='research_private'::regnamespace
        and relname in ('request_nonce','snapshot') and relrowsecurity) as rls`, [names]);
  if (!Object.values(checks).every(value => value === true)) fail('RESEARCH_PRIVILEGES');
  // Unrelated random namespace. Never load a real account, ledger or payload.
  const { rows: [empty] } = await client.query(
    `select public.ethan_research_latest_v1($1,21)='{"snapshot":null}'::jsonb as empty_latest`,
    [randomBytes(32).toString('hex')]);
  if (!empty.empty_latest) fail('RESEARCH_NOT_EMPTY');
  return { ...checks, ...empty };
}

async function main(args) {
  const [mode] = args;
  if (args.length !== 1 || !['--check', '--apply', '--verify'].includes(mode)) fail('RESEARCH_MODE');
  const client = await databaseClient();
  try {
    await client.connect();
    await client.query(mode === '--apply' ? 'begin' : 'begin read only');
    await client.query("set local lock_timeout='5s'");
    await client.query("set local statement_timeout='20s'");
    await client.query("set local search_path=pg_catalog");
    if (mode === '--apply') await client.query('select pg_advisory_xact_lock(174295715,1)');
    const checks = mode === '--verify' ? {} : await preflight(client);
    if (!Object.values(checks).every(value => value === true)) {
      console.log(JSON.stringify(checks));
      fail('RESEARCH_PREFLIGHT');
    }
    if (mode === '--apply') {
      // An unexpected concurrent schema creation must abort this transaction.
      await client.query('create schema research_private');
      await client.query(await readFile(migration, 'utf8'));
    }
    const verified = mode === '--check' ? {} : await verify(client);
    await client.query(mode === '--apply' ? 'commit' : 'rollback');
    console.log(JSON.stringify({ ...checks, ...verified }));
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    await client.end().catch(() => {});
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).catch(error => {
    const code = /^(?:[A-Z0-9]{5}|[A-Z_]{3,40})$/.test(error?.code ?? '') ? error.code : 'RESEARCH_FAILED';
    console.error(JSON.stringify({ code }));
    process.exitCode = 1;
  });
}

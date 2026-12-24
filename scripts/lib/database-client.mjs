import fs from 'node:fs/promises';
import { Client } from 'pg';
import { loadDatabaseEnvironment } from './database-environment.mjs';

export async function databaseClient() {
  loadDatabaseEnvironment();
  const project=new URL(process.env.SUPABASE_URL).hostname.split('.')[0];
  const host=process.env.SUPABASE_DB_HOST || 'db.'+project+'.supabase.co';
  const pooler=/^aws-[a-z0-9-]+\.pooler\.supabase\.com$/.test(host);
  if(!/^[a-z0-9]+$/.test(project) || (!pooler && host!=='db.'+project+'.supabase.co')) throw Error('Unrecognized Supabase database host');
  const ca=process.env.SUPABASE_DB_CA_FILE ? await fs.readFile(process.env.SUPABASE_DB_CA_FILE,'utf8') : undefined;
  return new Client({
    host, port:Number(process.env.SUPABASE_DB_PORT || 5432), database:'postgres',
    user:pooler?'postgres.'+project:'postgres', password:process.env.SUPABASE_DATABASE_PASSWORD,
    ssl:{rejectUnauthorized:true,...(ca?{ca}:{})}, connectionTimeoutMillis:15000
  });
}

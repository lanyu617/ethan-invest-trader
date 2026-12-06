// Private source files and generated reports stay in .local-data; --apply performs a CAS write.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {loadDatabaseEnvironment} from './lib/database-environment.mjs';
import {parseSchwab} from '../server/schwab-import.mjs';
import {store} from '../server/store.mjs';
import {writeApplicationBackup} from '../server/backup.mjs';
import {freshState,decodeState} from '../src/core.ts';
import {book,validateEntries,symbolOf,isCash} from '../src/portfolio.ts';

try{
 const args=process.argv.slice(2);const option=name=>args.find(a=>a.startsWith(`--${name}=`))?.slice(name.length+3);
 const sourcePath=option('file');if(!sourcePath)throw Error('Missing --file');
 const network=loadDatabaseEnvironment();const source=await fs.readFile(sourcePath,'utf8');
 const imported=parseSchwab(JSON.parse(source.replace(/^\uFEFF/,'')));
 const supplement=option('supplement');const extra=supplement?validateEntries(JSON.parse(await fs.readFile(supplement,'utf8'))):[];
 const snapshot=await store('state_get');if(!snapshot||!Number.isSafeInteger(snapshot.version))throw Error('Invalid database snapshot');
 const current=snapshot.state?decodeState(JSON.stringify(snapshot.state)):freshState();
 const existing=current.ledger??[];const byId=new Map(existing.map(e=>[e.id,e]));const additions=[];
 for(const entry of [...imported,...extra]){
  const previous=byId.get(entry.id);
  if(previous){if(JSON.stringify(previous)!==JSON.stringify(entry))throw Error('Previously imported record was edited; review manually');continue;}
  const duplicates=existing.filter(e=>e.kind===entry.kind&&(isCash(e.kind)||symbolOf(e)===symbolOf(entry))&&e.price===entry.price&&e.shares===entry.shares);
  if(duplicates.length)throw Error('Possible existing manual duplicate; review before importing');
  byId.set(entry.id,entry);additions.push(entry);
 }
 const proposed=decodeState(JSON.stringify({...current,schema:2,ledger:validateEntries([...existing,...additions])}));
 const balance=book(proposed.ledger);
 const digest=createHash('sha256').update(source).digest('hex');
 const directory=path.resolve('.local-data/imports',digest.slice(0,16));await fs.mkdir(directory,{recursive:true});
 await fs.writeFile(path.join(directory,'schwab-source.json'),source,{mode:0o600});
 await fs.writeFile(path.join(directory,'proposed.backup.json'),JSON.stringify(proposed,null,2),{mode:0o600});
 const report={sourceRows:imported.length,supplementalRows:extra.length,added:additions.length,alreadyImported:imported.length+extra.length-additions.length,cashUSD:Math.round(balance.cash*100)/100,positions:balance.positions.map(p=>({symbol:p.symbol,shares:p.shares,costUSD:p.cost,averageUSD:p.average})),directory,applied:false};
 if(args.includes('--apply')&&additions.length){
  // Old clients strip symbol metadata. Never publish a v2 ledger before compatible code is live.
  const origin=new URL(option('origin')??process.env.APP_ORIGIN);
  if(origin.protocol!=='https:')throw Error('Provide the production HTTPS --origin before applying');
  const deployed=await fetch(new URL('/api/auth',origin),{redirect:'error',signal:AbortSignal.timeout(15000)});
  if(deployed.headers.get('x-ethan-ledger-version')!=='2')throw Error('Deploy multi-asset code before importing; cloud ledger unchanged');
  const schema=await fs.readFile('supabase/schema.sql','utf8');
  const backup=await writeApplicationBackup({snapshot,portfolio:current,schema,root:path.resolve('.local-data/backups'),sourceHost:network.host});
  const saved=await store('state_save',{expected_version:snapshot.version,new_state:proposed});
  if(!saved)throw Error('State changed; import stopped without overwriting');
  const reread=await store('state_get');if(reread.version!==saved.version||JSON.stringify(reread.state)!==JSON.stringify(saved.state))throw Error('Post-write verification failed');
  await writeApplicationBackup({snapshot:reread,portfolio:decodeState(JSON.stringify(reread.state)),schema,root:path.resolve('.local-data/backups'),sourceHost:network.host});
  report.applied=true;report.databaseVersion=reread.version;report.beforeBackup=backup.directory;
 }
 await fs.writeFile(path.join(directory,'report.json'),JSON.stringify(report,null,2),{mode:0o600});
 console.log(JSON.stringify(report,null,2));
}catch(error){console.error(JSON.stringify({ok:false,error:error.message}));process.exitCode=1;}

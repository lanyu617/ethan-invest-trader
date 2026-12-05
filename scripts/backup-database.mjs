// npm run backup:db -- [--initialize-empty] [--supabase-ip=trusted-current-IPv4]
import fs from 'node:fs/promises';
import path from 'node:path';
import { loadDatabaseEnvironment } from './lib/database-environment.mjs';
import { store } from '../server/store.mjs';
import { writeApplicationBackup } from '../server/backup.mjs';
import { decodeState, freshState } from '../src/core.ts';

try {
  const network = loadDatabaseEnvironment();
  const root = path.resolve('.local-data/backups');
  const schema = await fs.readFile('supabase/schema.sql', 'utf8');
  let snapshot = await store('state_get');
  if (!snapshot || !Number.isSafeInteger(snapshot.version)) throw new Error('云端账本表尚未初始化，请先执行 schema.sql。');
  const backup = state => writeApplicationBackup({ snapshot: state, portfolio: state.state === null ? freshState() : decodeState(JSON.stringify(state.state)), schema, root, sourceHost: network.host });
  let before;
  let initialized = false;
  if (process.argv.includes('--initialize-empty') && snapshot.state === null) {
    before = await backup(snapshot);
    const saved = await store('state_save', { expected_version: snapshot.version, new_state: freshState() });
    if (!saved) throw new Error('其他窗口已修改记录，已停止初始化，未覆盖新数据。');
    snapshot = saved; initialized = true;
  }
  const result = await backup(snapshot);
  console.log(JSON.stringify({ ok: true, initializedEmptyLedger: initialized, ...(before ? { beforeInitializationBackup: before.directory } : {}), backupDirectory: result.directory, databaseVersion: snapshot.version, ledgerEntries: result.manifest.ledgerEntries, legacyTrades: result.manifest.legacyTrades, valuationMarks: result.manifest.valuationMarks, checksumVerified: true, credentialsIncluded: false }, null, 2));
} catch (error) { console.error(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : '备份失败。' })); process.exitCode = 1; }

// Local application backup only. Never imported by a browser component or API.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest('hex');
export async function writeApplicationBackup({ snapshot, portfolio, schema, root, sourceHost, now = new Date() }) {
  if (!Number.isSafeInteger(snapshot?.version) || snapshot.version < 0 || !Object.hasOwn(snapshot, 'state')) throw new Error('云端快照格式无效。');
  const directory = path.resolve(root);
  await fs.mkdir(directory, { recursive: true });
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const suffix = randomBytes(4).toString('hex');
  const temporary = path.join(directory, `.pending-${stamp}-${suffix}`);
  const target = path.join(directory, `${stamp}-${suffix}`);
  await fs.mkdir(temporary, { mode: 0o700 });
  // Explicit fields: never include cookies, sessions, passwords or service-role keys.
  const raw = JSON.stringify({ state: snapshot.state, version: snapshot.version }, null, 2) + '\n';
  const portable = JSON.stringify(portfolio, null, 2) + '\n';
  const files = {
    'database-state.json': raw,
    'portfolio.backup.json': portable,
    'schema.sql': schema,
    'RESTORE.txt': [
      'ETHAN application backup',
      '1. Resume the existing Supabase project first; pausing does not delete its data.',
      '2. For a new/empty project, run schema.sql in the Supabase SQL Editor.',
      '3. Configure the server environment, sign in, and use Settings > Restore backup to import portfolio.backup.json.',
      '4. Restore overwrites the current application ledger. Export the current ledger first.',
      'database-state.json preserves the exact cloud state and version at export time.',
      'manifest.json contains SHA-256 hashes. Validate the files before restoring.',
      'This is an application data backup, not a complete PostgreSQL dump.',
      'Sessions, authentication secrets, login counters, Storage and other project data are not included.',
      'An uninitialized cloud state is explicitly recorded in manifest.json; its portable file is an empty ledger.',
      '',
    ].join('\n'),
  };
  const manifest = {
    format: 'ethan-application-backup-v1',
    createdAt: now.toISOString(),
    createdAtBeijing: now.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }),
    sourceHost, databaseVersion: snapshot.version, cloudInitialized: snapshot.state !== null,
    ledgerEntries: portfolio.ledger?.length ?? 0,
    legacyTrades: portfolio.trades?.length ?? 0,
    valuationMarks: portfolio.valuationMarks?.length ?? 0,
    sha256: Object.fromEntries(Object.entries(files).map(([name, content]) => [name, digest(content)])),
  };
  for (const [name, content] of Object.entries({ ...files, 'manifest.json': JSON.stringify(manifest, null, 2) + '\n' })) {
    await fs.writeFile(path.join(temporary, name), content, { flag: 'wx', mode: 0o600 });
  }
  await verifyApplicationBackup(temporary);
  await fs.rename(temporary, target);
  return { directory: target, manifest };
}

export async function verifyApplicationBackup(directory) {
  const manifest = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8'));
  if (manifest.format !== 'ethan-application-backup-v1') throw new Error('备份格式不支持。');
  const required = ['database-state.json', 'portfolio.backup.json', 'schema.sql', 'RESTORE.txt'];
  for (const name of required) {
    const actual = digest(await fs.readFile(path.join(directory, name)));
    if (actual !== manifest.sha256?.[name]) throw new Error(`备份校验失败：${name}`);
  }
  return manifest;
}

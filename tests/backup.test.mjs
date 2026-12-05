import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { writeApplicationBackup, verifyApplicationBackup } from '../server/backup.mjs';
import { decodeState, freshState } from '../src/core.ts';

test('cloud backup restores exact application state and verifies corruption without credentials', async () => {
  const root = path.resolve('.local-data', `backup-test-${randomBytes(8).toString('hex')}`);
  const state = freshState(); state.reviewNote = 'Private note <script>text</script> and quotation \' 中文';
  state.ledger = [{ id: 'test-entry', kind: 'buy', at: '2026-01-02T15:00:00Z', price: 50, shares: 2, fee: 1, note: 'test' }];
  try {
    const { directory } = await writeApplicationBackup({ snapshot: { state, version: 8, secret: 'must-not-copy', sessions: ['must-not-copy'] }, portfolio: state, schema: 'begin; commit;\n', root, sourceHost: 'test.example' });
    const portable = await fs.readFile(path.join(directory, 'portfolio.backup.json'), 'utf8');
    assert.deepEqual(decodeState(portable), state);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory, 'database-state.json'), 'utf8')), { state, version: 8 });
    assert.equal((await verifyApplicationBackup(directory)).ledgerEntries, 1);
    for (const file of await fs.readdir(directory)) assert(!(await fs.readFile(path.join(directory, file), 'utf8')).includes('must-not-copy'));
    await fs.appendFile(path.join(directory, 'portfolio.backup.json'), ' ');
    await assert.rejects(verifyApplicationBackup(directory), /校验失败/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('uninitialized cloud snapshot is explicit and cannot be mistaken for backed-up user trades', async () => {
  const root = path.resolve('.local-data', `backup-test-${randomBytes(8).toString('hex')}`);
  try {
    const result = await writeApplicationBackup({ snapshot: { state: null, version: 0 }, portfolio: freshState(), schema: '-- schema', root, sourceHost: 'test.example' });
    assert.equal(result.manifest.cloudInitialized, false);
    assert.equal(result.manifest.ledgerEntries, 0);
    assert.equal(JSON.parse(await fs.readFile(path.join(result.directory, 'database-state.json'), 'utf8')).state, null);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

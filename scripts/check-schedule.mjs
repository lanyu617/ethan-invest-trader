// Calls the same cron handler locally; no schedule is created or deployed by this script.
import { loadDatabaseEnvironment } from './lib/database-environment.mjs';
import { scheduledCheck } from '../src/server/scheduled-check.ts';

try {
  loadDatabaseEnvironment();
  if (!process.env.CRON_SECRET) throw new Error('请先配置 CRON_SECRET。');
  const response = await scheduledCheck(new Request('https://local-diagnostic.invalid/api/cron/check/morning', { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }), 'morning');
  console.log(JSON.stringify({ status: response.status, ...(await response.json()) }, null, 2));
  if (!response.ok) process.exitCode = 1;
} catch (error) { console.error(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : '检查失败。' })); process.exitCode = 1; }

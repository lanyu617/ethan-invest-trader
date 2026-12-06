// Optional workstation archive. No API charges and no Supabase writes.
import nextEnv from '@next/env';
import fs from 'node:fs/promises';
import path from 'node:path';
import { market } from '../server/market.mjs';
import { indicators } from '../src/ai/metrics.ts';
nextEnv.loadEnvConfig(process.cwd(), true, { info() {}, error() {} });
const symbols = process.argv.slice(2).length ? process.argv.slice(2) : ['TQQQ', 'QQQ', 'SPYU', 'GOOGL'];
if (symbols.length > 22 || symbols.some(s => !/^[A-Z][A-Z0-9.-]{0,9}$/.test(s))) throw Error('证券代码无效，最多 22 只。');
const root = path.resolve('.local-data/ai/market'); await fs.mkdir(root, { recursive: true });
let failures = 0;
for (const symbol of symbols) {
  try {
    const quote = await market({ symbol, force: true });
    const data = { symbol, fetchedAt: new Date().toISOString(), quote, indicators: indicators(quote) };
    const filename = path.join(root, symbol + '.json');
    await fs.writeFile(filename + '.tmp', JSON.stringify(data), { mode: 0o600 }); await fs.rename(filename + '.tmp', filename);
    console.log(symbol + ': saved ' + quote.marks.length + ' daily closes');
  } catch { failures++; console.error(symbol + ': unavailable; existing archive preserved'); }
}
if (failures) process.exitCode = 1;

import { verifyApplicationBackup } from '../server/backup.mjs';
const directory = process.argv[2];
if (!directory) throw new Error('请提供备份目录。');
const manifest = await verifyApplicationBackup(directory);
console.log(JSON.stringify({ ok: true, createdAtBeijing: manifest.createdAtBeijing, databaseVersion: manifest.databaseVersion, ledgerEntries: manifest.ledgerEntries }));

import type { AnalysisReport } from './types';

const DB = 'ethan-ai-reports-v1';
async function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('reports', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(Error('本机存储不可用，请下载报告保存。'));
  });
}
export async function localReports(owner: string, brokerOnly = false): Promise<AnalysisReport[]> {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('reports', brokerOnly ? 'readwrite' : 'readonly');
      const store = tx.objectStore('reports');
      const req = store.getAll();
      const kept: AnalysisReport[] = [];
      req.onsuccess = () => {
        for (const row of req.result) {
          if (row.owner !== owner) continue;
          if (brokerOnly && row.dataSource !== 'schwab') store.delete(row.id);
          else kept.push(row);
        }
      };
      tx.oncomplete = () => resolve(kept.sort((a,b) => b.createdAt.localeCompare(a.createdAt)));
      tx.onabort = tx.onerror = () => reject(Error('无法读取本机报告。'));
    });
  } finally { db.close(); }
}
export async function saveLocalReport(owner: string, report: AnalysisReport) {
  const previous = await localReports(owner); const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('reports', 'readwrite'); const store = tx.objectStore('reports');
      store.put({ ...report, owner });
      for (const old of previous.filter(r => r.id !== report.id).slice(29)) store.delete(old.id);
      tx.oncomplete = () => resolve(); tx.onerror = () => reject(Error('本机保存失败，请下载报告。')); tx.onabort = tx.onerror;
    });
  } finally { db.close(); }
}
export async function clearLocalReports(owner: string) {
  const rows = await localReports(owner); const db = await open();
  try { await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('reports', 'readwrite'); for (const row of rows) tx.objectStore('reports').delete(row.id);
    tx.oncomplete = () => resolve(); tx.onerror = () => reject(Error('清除失败。')); tx.onabort = tx.onerror;
  }); } finally { db.close(); }
}
export function downloadReport(report: AnalysisReport) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = `ETHAN_AI_${report.createdAt.slice(0, 10)}_${report.id.slice(0, 8)}.json`; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

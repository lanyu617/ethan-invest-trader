import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import type { AnalysisReport } from '../ai/types';

// The independent budget ledger also rejects a second reservation on the same day.
export function dailyRequestId(day:string) {
  const hex=createHash('sha256').update('ethan:daily-review:'+day).digest('hex');
  return [hex.slice(0,8),hex.slice(8,12),'4'+hex.slice(13,16),'8'+hex.slice(17,20),hex.slice(20,32)].join('-');
}

function key(owner:string,scope:string) {
  return createHmac('sha256',process.env.APP_SESSION_SECRET!).update('ethan:'+scope+':v1:'+owner).digest();
}

export function sealPrivate(owner:string,scope:string,data:unknown) {
  const nonce=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key(owner,scope),nonce);
  const ciphertext=Buffer.concat([cipher.update(JSON.stringify(data),'utf8'),cipher.final()]);
  return Buffer.concat([nonce,cipher.getAuthTag(),ciphertext]).toString('base64');
}

export function openPrivate(owner:string,scope:string,sealed:unknown):unknown {
  if(typeof sealed!=='string') return null;
  try {
    const bytes=Buffer.from(sealed,'base64');
    const cipher=createDecipheriv('aes-256-gcm',key(owner,scope),bytes.subarray(0,12));
    cipher.setAuthTag(bytes.subarray(12,28));
    return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString('utf8'));
  } catch { return null; }
}

// The login-only sync copy is separate from public-price digests and push payloads.
export function sealReview(owner:string,report:AnalysisReport) {
  return sealPrivate(owner,'review',report);
}

export function openReview(owner:string,day:string,sealed:unknown):AnalysisReport|null {
  const report=openPrivate(owner,'review',sealed) as AnalysisReport|null;
  return report?.dayPlan?.day===day && report.id===dailyRequestId(day)?report:null;
}

import {createHmac} from 'node:crypto';
export class HttpError extends Error {
  constructor(status,message){super(message);this.status=status;}
}
export function config(env=process.env){
  const local=env.LOCAL_DEV==='1'&&!env.VERCEL&&env.NODE_ENV!=='production';
  const username=env.APP_USERNAME;
  // .env.local escapes dollar signs; dashboard values may retain those escapes.
  // Normalize only the encoded hash, never the user's password or session secret.
  let passwordHash=(env.APP_PASSWORD_HASH||'').trim();
  if ((passwordHash.startsWith('"')&&passwordHash.endsWith('"'))||(passwordHash.startsWith("'")&&passwordHash.endsWith("'"))) passwordHash=passwordHash.slice(1,-1).trim();
  passwordHash=passwordHash.replaceAll('\\$', '$');
  const secret=env.APP_SESSION_SECRET;
  const days=Number(env.APP_SESSION_DAYS||30);
  let origin;try{origin=new URL(env.APP_ORIGIN).origin;}catch{}
  const issues=[];
  if(!username)issues.push('APP_USERNAME（未填写）');
  if(!/^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/.test(passwordHash))issues.push('APP_PASSWORD_HASH（需完整 scrypt 哈希，不是登录密码）');
  if(!secret||secret.length<64)issues.push('APP_SESSION_SECRET（至少 64 个字符）');
  if(!origin||(!local&&!origin.startsWith('https://')))issues.push('APP_ORIGIN（需完整 HTTPS 网站地址）');
  if(!Number.isInteger(days)||days<1||days>30)issues.push('APP_SESSION_DAYS（需 1–30 的整数）');
  // Fixed descriptions only: never include supplied values, hashes, or URL errors.
  if(issues.length)throw new HttpError(503,`登录配置有误：${issues.join('；')}。请修改后重新部署。`);
  return {local,username,passwordHash,days,origin,secure:!local,
    accountKey:createHmac('sha256',secret).update(username+'\0'+passwordHash).digest('hex')};
}

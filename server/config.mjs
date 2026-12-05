import {createHmac} from 'node:crypto';
export class HttpError extends Error {
  constructor(status,message){super(message);this.status=status;}
}
export function config(){
  const local=process.env.LOCAL_DEV==='1'&&!process.env.VERCEL&&process.env.NODE_ENV!=='production';
  const username=process.env.APP_USERNAME;
  const passwordHash=process.env.APP_PASSWORD_HASH;
  const secret=process.env.APP_SESSION_SECRET;
  const days=Number(process.env.APP_SESSION_DAYS||30);
  let origin;try{origin=new URL(process.env.APP_ORIGIN).origin;}catch{}
  if(!username||!/^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/.test(passwordHash||'')||!secret||secret.length<64||!origin||(!local&&!origin.startsWith('https://'))||!Number.isInteger(days)||days<1||days>30)throw new HttpError(503,'登录服务尚未配置。');
  return {local,username,passwordHash,days,origin,secure:!local,
    accountKey:createHmac('sha256',secret).update(username+'\0'+passwordHash).digest('hex')};
}

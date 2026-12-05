import {randomBytes,createHash,scrypt as scryptCallback,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {config,HttpError} from './config.mjs';
import {store} from './store.mjs';
const scrypt=promisify(scryptCallback);
export const tokenHash=token=>createHash('sha256').update(token).digest('hex');
export async function hashPassword(password){const salt=randomBytes(16).toString('hex');const hash=await scrypt(password,salt,64);return `scrypt$${salt}$${hash.toString('hex')}`;}
export async function passwordMatches(password,encoded){const [,salt,hash]=encoded.split('$');const actual=await scrypt(password,salt,64);return timingSafeEqual(actual,Buffer.from(hash,'hex'));}
function cookieName(){return config().secure?'__Host-ethan_session':'ethan_session';}
function readToken(req){const prefix=cookieName()+'=';const token=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(prefix))?.slice(prefix.length);return /^[a-f0-9]{64}$/.test(token||'')?token:null;}
function cookie(res,value,seconds){res.setHeader('Set-Cookie',`${cookieName()}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${config().secure?'; Secure':''}`);}
export async function login(username,password,res){
  const c=config();
  if(!await store('login_attempt'))throw new HttpError(429,'尝试次数过多，请在 15 分钟后重试。');
  const valid=await passwordMatches(password,c.passwordHash);
  if(username!==c.username||!valid)throw new HttpError(401,'账号或密码不正确。');
  const token=randomBytes(32).toString('hex');const seconds=c.days*86400;const expiresAt=Date.now()+seconds*1000;
  await store('session_create',{token_hash:tokenHash(token),account_key:c.accountKey,expires_at:expiresAt});
  cookie(res,token,seconds);return {username:c.username,expiresAt};
}
export async function session(req){
  const c=config();const token=readToken(req);if(!token)throw new HttpError(401,'请登录。');
  const s=await store('session_get',{token_hash:tokenHash(token)});
  if(!s||s.account_key!==c.accountKey||s.expires_at<=Date.now())throw new HttpError(401,'登录已过期，请重新登录。');
  return {username:c.username,expiresAt:s.expires_at};
}
export async function logout(req,res){const token=readToken(req);if(token)await store('session_delete',{token_hash:tokenHash(token)});cookie(res,'',0);}

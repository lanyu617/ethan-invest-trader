import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {config, HttpError} from '../server/config.mjs';
import {hashPassword, passwordMatches} from '../server/auth.mjs';

const password=randomBytes(24).toString('hex');
const hash=await hashPassword(password);
const env={NODE_ENV:'production',VERCEL:'1',APP_USERNAME:'config-test-owner',APP_PASSWORD_HASH:hash,APP_SESSION_SECRET:randomBytes(48).toString('hex'),APP_SESSION_DAYS:'30',APP_ORIGIN:'https://app.example'};

test('copied dotenv hashes authenticate identically without changing existing sessions',async()=>{
  const original=config(env);
  for(const copied of [hash, hash.replaceAll('$','\\$'), ` "${hash.replaceAll('$','\\$')}"\r\n`, `'${hash}'`]){
    const result=config({...env,APP_PASSWORD_HASH:copied});
    assert.equal(result.accountKey,original.accountKey);
    assert.equal(result.passwordHash,hash);
    assert.equal(await passwordMatches(password,result.passwordHash),true);
    assert.equal(await passwordMatches('incorrect',result.passwordHash),false);
    assert.equal(result.secure,true);
  }
});

test('invalid configuration identifies only offending names and never echoes supplied values',()=>{
  const invalid={APP_USERNAME:'',APP_PASSWORD_HASH:password,APP_SESSION_SECRET:'short-private-value',APP_ORIGIN:'http://private-host.example',APP_SESSION_DAYS:'31'};
  for(const [key,value] of Object.entries(invalid)){
    assert.throws(()=>config({...env,[key]:value}),error=>{
      assert(error instanceof HttpError);assert.equal(error.status,503);
      assert.deepEqual(error.message.match(/APP_[A-Z_]+/g),[key]);
      for(const secret of [password,hash,env.APP_SESSION_SECRET,env.APP_USERNAME,'short-private-value','private-host.example']) assert(!error.message.includes(secret));
      return true;
    });
  }
  assert.throws(()=>config({...env,...invalid}),error=>Object.keys(invalid).every(key=>error.message.includes(key)));
});

test('malformed hashes and production HTTP origin still fail closed after normalization',()=>{
  for(const bad of [password,hash.replaceAll('$',''),hash+'garbage',hash.slice(0,-1),'scrypt$broken',`"${hash}`]){
    assert.throws(()=>config({...env,APP_PASSWORD_HASH:bad}),/APP_PASSWORD_HASH/);
  }
  assert.throws(()=>config({...env,LOCAL_DEV:'1',APP_ORIGIN:'http://localhost:4173'}),/APP_ORIGIN/);
  assert.equal(config({...env,NODE_ENV:'development',VERCEL:'',LOCAL_DEV:'1',APP_ORIGIN:'http://localhost:4173'}).secure,false);
});

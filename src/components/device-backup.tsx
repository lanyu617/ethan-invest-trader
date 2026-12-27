import {useState} from 'react';
import {api,errorMessage} from '../lib/client-api';
import {beijingTime} from '../lib/format';
import {openDevice,readDevice,restoreDevice,sealDevice,type DeviceCopy} from '../lib/device-copy';
import css from './device-backup.module.css';

type Info={at?:string;revision?:string;envelope?:string};

export function DeviceBackup({account,owner}:{account:string;owner:string}){
  const [info,setInfo]=useState<Info>();
  const [mode,select]=useState<'save'|'read'|'remove'>();
  const [busy,setBusy]=useState(false);
  const [message,say]=useState('');
  const [preview,show]=useState<DeviceCopy>();
  const [layout,useLayout]=useState(true);
  const close=()=>{select(undefined);show(undefined);};
  const request=(action:string,envelope?:string)=>api<Info>('device-backup','POST',{action,account,revision:info?.revision,envelope});
  async function run(action:()=>Promise<void>){
    if(busy)return;
    setBusy(true);say('');
    try{await action();}
    catch(error){say(errorMessage(error));}
    finally{setBusy(false);}
  }
  const submit=(data:FormData)=>run(async()=>{
    const password=String(data.get('password')??'');
    if(mode==='save'){
      if(password!==data.get('repeat'))throw Error('两次密码不一致。');
      const sealed=await sealDevice(readDevice(owner,account),password,account);
      setInfo(await request('save',sealed));close();say('已备份。换机后登录同一账户，使用备份密码恢复。');
    }else if(mode==='read'&&!preview){
      const copy=await request('read');
      if(!copy.envelope)throw Error('找不到备份，请重新检查。');
      const result=await openDevice(copy.envelope,password,account);
      setInfo({at:copy.at,revision:copy.revision});show(result);useLayout(true);
    }else if(mode==='read'&&preview){
      restoreDevice(owner,account,preview,layout);
      window.dispatchEvent(new Event('device-restored'));
      close();say('本机资料已恢复，相同记录已合并。');
    }else if(mode==='remove'){
      setInfo(await request('remove'));close();say('已删除云端备份，本机资料保留。');
    }
  });
  return <section className={'card '+css.card} aria-label="换机备份">
    <div className="between"><h2>换机备份</h2>
      <button type="button" className="text-button" disabled={busy} onClick={()=>void run(async()=>{
        close();setInfo(await request('info'));
      })}>{info?'重新检查':'检查备份'}</button>
    </div>
    <p>可手动备份首页布局、执行档案和复盘摘要。仅在此设备加密和解密，云端保留当前账户的一份密文。不会改动嘉信流水或云端笔记。</p>
    {info&&<p>{info.at?'上次备份 · 北京 '+beijingTime(info.at):'尚无云端备份'}</p>}
    {info&&!mode&&<div className={css.actions}>
      <button type="button" className="button secondary" disabled={busy} onClick={()=>{select('save');say('');}}>备份本机</button>
      {info.revision&&<>
        <button type="button" className="button secondary" disabled={busy} onClick={()=>{select('read');say('');}}>恢复到本机</button>
        <button type="button" className="text-button" disabled={busy} onClick={()=>{select('remove');say('');}}>删除备份</button>
      </>}
    </div>}
    {mode&&<form onSubmit={e=>{e.preventDefault();void submit(new FormData(e.currentTarget));}}>
      {mode==='remove'?<p>确认删除当前账户的云端备份？删除后无法恢复。</p>:preview?<>
        <p>包含 {preview.plans.length} 条执行档案和 {preview.decisions.length} 条复盘摘要。按编号合并，保留较新的核对结果。</p>
        <label className={css.check}><input type="checkbox" checked={layout} onChange={e=>useLayout(e.currentTarget.checked)}/>同时使用备份中的首页布局</label>
      </>:<>
        <p>{mode==='save'?'请单独设置至少 10 位备份密码，遗失后无法找回。'+(info?.revision?'确认后将替换上次备份。':''):'输入上次备份时使用的密码，先预览再确认。'}</p>
        <label>备份密码<input type="password" autoComplete="new-password" name="password" required minLength={10} maxLength={256}/></label>
        {mode==='save'&&<label>再次输入备份密码<input type="password" autoComplete="new-password" name="repeat" required minLength={10} maxLength={256}/></label>}
      </>}
      <div className={css.actions}>
        <button type="submit" disabled={busy} className="button secondary">{mode==='save'?'确认加密备份':mode==='remove'?'确认删除备份':preview?'确认合并':'解密预览'}</button>
        <button type="button" disabled={busy} className="text-button" onClick={()=>{close();say('');}}>取消</button>
      </div>
    </form>}
    <p role="status">{busy?'处理中…':message}</p>
  </section>;
}

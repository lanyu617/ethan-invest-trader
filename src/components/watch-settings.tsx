'use client';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {WorkspaceModel} from '../hooks/use-workspace';
import {api,errorMessage} from '../lib/client-api';
import {localBeijing} from '../lib/format';
import {validSymbol} from '../portfolio';
import {MAX_WATCH,parseWatch,watchesPrice,watchesAccount,type AlertHistory,type AlertEvent,type WatchSettings} from '../lib/watch-alerts';
import {Field} from './ui';
import css from './watch-settings.module.css';

const amount=(data:FormData,name:string)=>data.get(name)===''?null:Number(data.get(name));
const stamp=(at:number)=>localBeijing(new Date(at)).slice(0,16).replace('T',' ');
const labels={watch:'自选与账户',minute:'分钟触价',scheduled:'定时行情',authorization:'嘉信授权'};

function delivery(item:AlertEvent) {
  const parts=[item.sent?'已受理 '+item.sent:'',item.failed?'失败 '+item.failed:'',
    item.expired?'订阅过期 '+item.expired:''].filter(Boolean);
  return parts.join(' · ')||'未订阅推送';
}
function Inbox({data,failed,busy,reload,id,masked}:{
  data?:AlertHistory;failed:boolean;busy:boolean;reload:()=>void;id:string;masked:boolean;
}) {
  const [count,show]=useState(6);
  const event=data?.events.find(item=>item.id===id);
  const events=(data?.events??[]).filter(item=>item.id!==id);
  return <section className={'card '+css.box} id="alert-history" aria-label="提醒记录">
    <div className="between"><h2>提醒记录</h2>
      {!masked&&<button type="button" className="text-button" disabled={busy} onClick={reload}>{busy?'读取中':'刷新记录'}</button>}
    </div>
    {masked?<p>显示金额后可查看提醒记录。</p>:<>
      {failed&&<p role="alert">暂时无法读取提醒记录，请稍后重试。</p>}
      {data&&!data.available&&<p>当前环境未接入云端提醒记录。</p>}
      {data?.available&&<>
        <p>最近 30 天内的 100 条记录 · 北京时间。已受理表示推送服务接受了请求，手机可能仍未收到。</p>
        {id&&!event&&!busy&&<p className={css.notice}>暂未找到该提醒，稍后可刷新记录。</p>}
        {!events.length&&!event&&<p>暂无提醒记录。</p>}
        <div className={css.list}>{[...(event?[event]:[]),...events.slice(0,count)].map(item=>
          <details key={item.id} open={item===event} className={item===event?css.focus:undefined}>
            <summary>
              <span>{labels[item.source]} · {stamp(item.at)}</span>
              <strong>{item.title}</strong>
              <small className={item.failed?css.notice:undefined}>{delivery(item)}</small>
            </summary>
            <p className={css.body}>{item.body}</p>
          </details>)}</div>
        {events.length>count&&<button type="button" className="text-button" onClick={()=>show(n=>n+10)}>查看更多记录</button>}
      </>}
    </>}
  </section>;
}

function Limits({model,held,data,failed}:{model:WorkspaceModel;held:string[];data?:AlertHistory;failed:boolean}) {
  const watch=parseWatch(model.state.preferences.watch);
  const {items,account}=watch;
  const [edit,select]=useState('');
  const [message,set]=useState('');
  const [confirm,request]=useState('');
  const [group,filter]=useState('');
  const editor=useRef<HTMLFormElement>(null);
  useEffect(()=>{
    if(edit)editor.current?.scrollIntoView({block:'nearest'});
  },[edit]);
  const groups=Array.from(new Set(items.map(item=>item.group).filter(Boolean)));
  const choices=Array.from(new Set(held.filter(symbol=>validSymbol(symbol)&&!items.some(i=>i.symbol===symbol))));
  const current=items.find(i=>i.symbol===edit);
  const pending=model.saving;
  const enabled=items.some(watchesPrice)||watchesAccount(watch);
  function choose(symbol:string) {
    select(symbol);request('');set('');
  }
  async function save(next:WatchSettings,success:string) {
    set('');
    try {
      const rules=parseWatch(next);
      await model.save(draft=>{draft.preferences.watch=rules;});
      choose('');filter('');set(success);
    } catch(e) {set(errorMessage(e));}
  }
  function move(index:number,dir:number) {
    const next=items.slice();
    const other=index+dir;
    if(other<0||other>=next.length)return;
    [next[index],next[other]]=[next[other],next[index]];
    void save({...watch,items:next},'自选顺序已更新。');
  }
  function saveItem(data:FormData) {
    const item={symbol:current?.symbol??String(data.get('symbol')),group:String(data.get('group')),
      above:amount(data,'above'),below:amount(data,'below'),move:amount(data,'move'),
      profit:amount(data,'profit'),loss:amount(data,'loss')};
    const next=current?items.map(row=>row===current?item:row):[...items,item];
    void save({...watch,items:next},current?'已更新自选及提醒条件。':'已加入自选，返回总览查看行情。');
  }
  function saveAccount(data:FormData) {
    void save({...watch,account:{high:amount(data,'high'),low:amount(data,'low'),drawdown:amount(data,'drawdown')}},
      '账户提醒已更新。');
  }
  return <section className={'card '+css.box} id="watch-alerts" aria-label="自选与账户提醒">
    <div className="between"><h2>自选与账户提醒</h2><small>{items.length} / {MAX_WATCH}</small></div>
    {model.state.preferences.mask?<p>显示金额后可查看和修改自选及账户提醒。</p>:<>
      <p>自选按分组显示在总览。仅填写代码即可关注，留空的条件不会触发提醒。</p>
      {enabled&&<p className={data?.enabled?'':css.notice} role="status">
        {failed?'未能确认云端巡检状态。':!data?'正在检查云端巡检…':!data.available||!data.enabled?
          '云端巡检尚不可用，当前仅保存配置。':data.lastSlot?
          '云端巡检已启用 · 上次处理 '+stamp(data.lastSlot*60000)+' 北京':'云端巡检已启用，等待常规交易时段采样。'}
      </p>}
      {groups.length>1&&<select disabled={!!edit} aria-label="筛选自选分组" className={css.select} value={group} onChange={e=>filter(e.target.value)}>
        <option value="">所有分组</option>
        {groups.map(name=><option key={name}>{name}</option>)}
      </select>}
      {items.map((item,index)=>group&&group!==item.group?null:
        <div className={css.row} key={item.symbol}>
          <button type="button" disabled={pending} aria-label={'编辑 '+item.symbol} className={css.edit} onClick={()=>choose(item.symbol)}>
            <strong>{item.symbol}</strong>
            <small>{item.group||'我的自选'} · {watchesPrice(item)?'已设提醒':'仅关注'}</small>
          </button>
          {!group&&<>
            <button type="button" aria-label={'上移 '+item.symbol} disabled={!!edit||pending||!index} onClick={()=>move(index,-1)}>↑</button>
            <button type="button" aria-label={'下移 '+item.symbol} disabled={!!edit||pending||index===items.length-1} onClick={()=>move(index,1)}>↓</button>
          </>}
          <button type="button" className="text-button" disabled={pending} onClick={()=>choose(edit===item.symbol?'':item.symbol)}>{edit===item.symbol?'收起':'编辑'}</button>
        </div>)}
      {!edit&&items.length<MAX_WATCH&&<div className={css.actions}>
        <button type="button" className="text-button" disabled={pending} onClick={()=>choose('+')}>＋ 添加自选</button>
        {!!choices.length&&<button type="button" className="text-button" disabled={pending} onClick={()=>{
          const additions=choices.slice(0,MAX_WATCH-items.length).map(symbol=>({symbol,group:'持仓'}));
          void save(parseWatch({...watch,items:[...items,...additions]}),'已加入 '+additions.length+' 只持仓证券。');
        }}>加入持仓证券</button>}
      </div>}
      {edit&&(edit==='+'||current)&&<form ref={editor} key={edit} className={css.form} onChange={()=>{set('');request('');}} onSubmit={e=>{
        e.preventDefault();void saveItem(new FormData(e.currentTarget));
      }}>
        {current?<h3>{current.symbol} · 编辑自选</h3>:
          <Field label="证券代码" name="symbol" type="text" required autoComplete="off" autoCapitalize="characters" maxLength={10} placeholder="例如 TSLA"/>}
        <Field label="自选分组" name="group" type="text" maxLength={16} placeholder="我的自选" list="watch-groups" defaultValue={current?.group??group}/>
        <datalist id="watch-groups">{groups.map(name=><option key={name} value={name}/>)}</datalist>
        <div className={css.grid}>
          <Field label="价格上限（美元）" name="above" min={.01} step=".01" defaultValue={current?.above??''} placeholder="不限"/>
          <Field label="价格下限（美元）" name="below" min={.01} step=".01" defaultValue={current?.below??''} placeholder="不限"/>
          <Field label="持仓浮盈（美元）" name="profit" min={.01} step=".01" defaultValue={current?.profit??''} placeholder="不限"/>
          <Field label="持仓浮亏（美元）" name="loss" min={.01} step=".01" defaultValue={current?.loss??''} placeholder="不限"/>
        </div>
        <Field label="较昨收涨跌幅绝对值（%）" name="move" min={.01} step=".01" defaultValue={current?.move??''} placeholder="不限"/>
        <div className={css.actions}>
          <button type="submit" className="button secondary" disabled={pending}>保存自选</button>
          <button type="button" className="text-button" disabled={pending} onClick={()=>choose('')}>取消</button>
          {current&&<button type="button" className={'text-button '+css.notice} disabled={pending} onClick={()=>{
            if(confirm!==edit)request(edit);
            else void save({...watch,items:items.filter(row=>row!==current)},edit+' 已移出自选。');
          }}>{confirm===edit?'确认移除及取消提醒':'移除自选'}</button>}
        </div>
      </form>}
      <details className={css.account}>
        <summary>账户净值与回撤 · {watchesAccount(watch)?'已设提醒':'未设置'}</summary>
        <form className={css.form} key={JSON.stringify(account)} onChange={()=>set('')} onSubmit={e=>{
          e.preventDefault();saveAccount(new FormData(e.currentTarget));
        }}>
          <div className={css.grid}>
            <Field label="净值上限（美元）" name="high" min={.01} step=".01" defaultValue={account.high??''} placeholder="不限"/>
            <Field label="净值下限（美元）" name="low" min={.01} step=".01" defaultValue={account.low??''} placeholder="不限"/>
          </div>
          <Field label="日内净值回撤（%）" name="drawdown" min={.01} max={100} step=".01" defaultValue={account.drawdown??''} placeholder="不限"/>
          <p>按当日常规盘内已采集的嘉信净值快照检查，约 5 分钟更新。回撤从当日首次有效采样后累计，按剔除出入金影响的净值高点计算。</p>
          <button type="submit" className="button secondary full" disabled={pending||!!edit}>保存账户提醒</button>
          {edit&&<small>请先保存或取消正在编辑的自选。</small>}
        </form>
      </details>
      {message&&<p role="status" className={css.notice}>{message}</p>}
      <details className={css.info}><summary>提醒频率与口径</summary>
        <p>每个美股常规交易日按分钟采样最新实时报价。价格触及上限、下限，或涨跌幅、浮盈、浮亏达到填写值时触发。浮盈和浮亏按已对账的持仓均价与有效报价估算，均填正数。</p>
        <p>持续达标不重复，回到范围内且距上次提醒至少 15 分钟后，再次达标才提醒。两次采样间触价、报价延迟或快照缺失时可能漏报。此处与 TQQQ 定时、分钟触价提醒独立。</p>
        <p>开启本设备推送后才会收到系统通知。关闭推送仍可查看自选与账户触发记录。</p>
      </details>
    </>}
  </section>;
}

export function WatchSettingsCards({model,held=[],active,children}:{
  model:WorkspaceModel;held?:string[];active:boolean;children:React.ReactNode;
}) {
  const [data,update]=useState<AlertHistory>();
  const [failed,fail]=useState(false);
  const [busy,loading]=useState(false);
  const [counter,reload]=useState(0);
  const [id,focus]=useState('');
  const retried=useRef('');
  const masked=model.state.preferences.mask;
  useLayoutEffect(()=>{
    const open=(name:string)=>{
      if(typeof name==='string'&&/^[a-z0-9-]{3,80}$/.test(name)){focus(name);reload(n=>n+1);}
    };
    if(window.location.hash.startsWith('#event-'))open(window.location.hash.slice(7));
    const receive=(event:Event)=>open((event as CustomEvent<string>).detail);
    window.addEventListener('trader-alert',receive);
    return ()=>window.removeEventListener('trader-alert',receive);
  },[]);
  useEffect(()=>{
    if(!active||masked){update(undefined);return;}
    let ignore=false;
    loading(true);fail(false);
    void api<AlertHistory>('alert-history').then(result=>{if(!ignore)update(result);})
      .catch(()=>{if(!ignore){fail(true);update(undefined);}})
      .finally(()=>{if(!ignore)loading(false);});
    return ()=>{ignore=true;};
  },[active,masked,counter]);
  useEffect(()=>{
    // The phone can open the notification while another device is still being contacted.
    if(!active||masked||busy||!data?.available||!id||retried.current===id||data.events.some(item=>item.id===id))return;
    const timer=setTimeout(()=>{retried.current=id;reload(n=>n+1);},7000);
    return ()=>clearTimeout(timer);
  },[active,masked,busy,data,id]);
  return <div>
    <Limits model={model} held={held} data={data} failed={failed}/>
    <Inbox data={data} failed={failed} busy={busy} reload={()=>reload(n=>n+1)} id={id} masked={masked}/>
    {children}
  </div>;
}

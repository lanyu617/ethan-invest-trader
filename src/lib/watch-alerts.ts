import {validSymbol} from '../portfolio';

export const MAX_WATCH=24;
export interface WatchItem {
  symbol:string;
  group:string;
  above:number|null;
  below:number|null;
  move:number|null;
  profit:number|null;
  loss:number|null;
}
export interface WatchAccount { high:number|null; low:number|null; drawdown:number|null }
export interface WatchSettings {items:WatchItem[];account:WatchAccount}
export interface AlertEvent {
  id:string;
  at:number;
  source:'watch'|'minute'|'scheduled'|'authorization';
  title:string;
  body:string;
  sent:number;
  failed:number;
  expired:number;
}
export interface AlertHistory {events:AlertEvent[];enabled:boolean;lastSlot:number|null;available:boolean}

function threshold(value:unknown,max=1e9) {
  if(value===undefined||value===null)return null;
  if(typeof value!=='number'||!Number.isFinite(value)||value<.01||value>max)
    throw Error('请填写 0.01 至 '+max.toLocaleString('zh-CN')+' 之间的数值，或留空。');
  return value;
}
function object(value:unknown):value is Record<string,unknown> {
  return !!value&&typeof value==='object'&&!Array.isArray(value);
}
export function parseWatch(value:unknown):WatchSettings {
  if(value===undefined)value={items:[]};
  if(!object(value)||!Array.isArray(value.items))throw Error('自选设置格式无效。');
  if(value.items.length>MAX_WATCH)throw Error('最多添加 '+MAX_WATCH+' 只自选证券。');
  const seen=new Set<string>();
  const items=value.items.map((raw:unknown)=>{
    if(!object(raw)||typeof raw.symbol!=='string')throw Error('自选证券代码无效。');
    const symbol=raw.symbol.trim().toUpperCase();
    if(!validSymbol(symbol))throw Error('代码须以英文字母开头，最多 10 位，支持数字、点和短横线。');
    if(seen.has(symbol))throw Error(symbol+' 已在自选列表中。');
    seen.add(symbol);
    const label=raw.group===undefined?'':raw.group;
    if(typeof label!=='string'||label.trim().length>16||/[\x00-\x1f\x7f]/.test(label))throw Error('分组名称最多 16 字。');
    const above=threshold(raw.above),below=threshold(raw.below);
    if(above!==null&&below!==null&&above<=below)throw Error(symbol+' 的上方价格应高于下方价格。');
    return {symbol,group:label.trim(),above,below,move:threshold(raw.move),
      profit:threshold(raw.profit),loss:threshold(raw.loss)};
  });
  const raw=value.account===undefined?{}:value.account;
  if(!object(raw))throw Error('账户提醒设置无效。');
  const high=threshold(raw.high),low=threshold(raw.low);
  if(high!==null&&low!==null&&high<=low)throw Error('净值上限应高于下限。');
  return {items,account:{high,low,drawdown:threshold(raw.drawdown,100)}};
}
export function watchesPrice(item:WatchItem) {
  return [item.above,item.below,item.move,item.profit,item.loss].some(n=>n!==null);
}
export function watchesAccount(rules:WatchSettings) {
  return Object.values(rules.account).some(n=>n!==null);
}

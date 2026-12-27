import {useState,useEffect} from 'react';
import css from './workbench.module.css';

const names={summary:'账户概况',holdings:'当前持仓',market:'实时行情',returns:'收益表现'};
type Key=keyof typeof names;
const keys=Object.keys(names) as Key[];
type Layout={cards:Key[];hidden:Key[]};
function read(key:string):Layout{
  try{
    const {cards,hidden}=JSON.parse(localStorage.getItem(key)??'{}');
    if(Array.isArray(cards)&&keys.length===cards.length&&keys.every(k=>cards.includes(k))&&Array.isArray(hidden)){
      return {cards,hidden:keys.filter(k=>k!=='summary'&&hidden.includes(k))};
    }
  }catch{/* Use the built-in order when storage is unavailable. */}
  return {cards:keys,hidden:[]};
}

export function useHomeLayout(user:string){
  const key='ethan-home-v1:'+user;
  const [choice,choose]=useState(()=>read(key));
  useEffect(()=>{
    const restore=()=>choose(read(key));
    window.addEventListener('device-restored',restore);
    return ()=>window.removeEventListener('device-restored',restore);
  },[key]);
  const [failed,fail]=useState(false);
  const save=(value:Layout)=>{
    choose(value);
    try{localStorage.setItem(key,JSON.stringify(value));fail(false);}catch{fail(true);}
  };
  const {cards,hidden}=choice;
  function move(from:number,to:number){
    const next=cards.slice();
    next.splice(to,0,...next.splice(from,1));
    save({cards:next,hidden});
  }
  const order=Object.fromEntries(cards.map((k,i)=>[k,i]));
  const custom=hidden.length||cards.some((k,i)=>k!==keys[i]);
  const editor=<section className={'card '+css.box} aria-label="自定义首页">
    <div className={css.title}><h2>自定义首页</h2>
      <button type="button" className="text-button" onClick={()=>save({cards:keys,hidden:[]})}>恢复默认</button>
    </div>
    <p>勾选要显示的卡片，用上下箭头排序。账户概况始终显示。</p>
    {cards.map((k,i)=><div className={css.line} key={k}>
      <label className={css.check}><input type="checkbox" checked={!hidden.includes(k)} disabled={k==='summary'}
        onChange={()=>save({cards,hidden:hidden.includes(k)?hidden.filter(x=>x!==k):[...hidden,k]})}/>{names[k]}</label>
      <div className={css.arrows}>
        <button type="button" aria-label={'上移'+names[k]} disabled={i===0} onClick={()=>move(i,i-1)}>↑</button>
        <button type="button" aria-label={'下移'+names[k]} disabled={i===cards.length-1} onClick={()=>move(i,i+1)}>↓</button>
      </div>
    </div>)}
    <small role="status">{failed?'当前设备存储不可用，本次打开期间有效。':'布局自动保存在此设备。'}</small>
  </section>;
  return {editor,layout:custom?{order,hidden}:undefined};
}

import {useRef, type KeyboardEvent} from 'react';
import css from './section-nav.module.css';

type Props={
  label:string;
  items:ReadonlyArray<readonly [string,string]>;
  value:string;
  onChange:(next:string)=>void;
};

// A group of native buttons so the chosen section is announced even in
// views where the controls and the content do not share a common parent.
export function SectionNav({label,items,value,onChange}:Props){
  const group=useRef<HTMLDivElement>(null);
  function select(key:string){
    const bar=group.current;
    if(bar) {
      const top=parseFloat(getComputedStyle(bar).top);
      if(Number.isFinite(top)&&bar.getBoundingClientRect().top<=top+1)
        window.scrollTo({top:0,behavior:'instant'});
    }
    if(key!==value)onChange(key);
  }
  function move(event:KeyboardEvent<HTMLButtonElement>,index:number){
    if(event.altKey||event.ctrlKey||event.metaKey)return;
    const n=items.length;
    const target=event.key==='ArrowRight'?(index+1)%n:event.key==='ArrowLeft'?(index+n-1)%n:
      event.key==='Home'?0:event.key==='End'?n-1:-1;
    if(target<0)return;
    event.preventDefault();
    group.current?.querySelectorAll('button')[target]?.focus({preventScroll:true});
    select(items[target][0]);
  }
  return <div ref={group} className={css.bar} role="group" aria-label={label} data-section-nav="">
    {items.map(([key,text],index)=><button type="button" key={key} aria-pressed={key===value}
      data-section={key} onKeyDown={e=>move(e,index)} onClick={()=>select(key)}>{text}</button>)}
  </div>;
}

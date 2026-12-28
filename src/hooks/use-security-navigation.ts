import {useEffect, useLayoutEffect, useRef, useState} from 'react';

type Source = 'decision' | 'holdings';
type Visit = {
  source:Source;
  symbol:string;
  top:number;
  trigger?:string;
  id:string;
};

// Keep the actual selection and scroll position inside this account's workspace.
// Browser history only needs an opaque marker for the phone's back gesture.
export function useSecurityNavigation(memory:Map<string,unknown>, changePage:(page:Source)=>void) {
  const [selection,select]=useState<Visit|null>(null);
  const last=useRef<Visit|null>(null);
  const restore=useRef<Visit|null>(null);

  // This workspace already restores its tabs. A browser scroll restore after
  // popstate would also apply the old tab's offset to an explicit new jump.
  useLayoutEffect(()=>{
    if(!('scrollRestoration' in history))return;
    const original=history.scrollRestoration;
    history.scrollRestoration='manual';
    return ()=>{history.scrollRestoration=original;};
  },[]);

  function show(visit:Visit) {
    restore.current=null;
    select(visit);
    changePage('holdings');
  }
  function returnToSource(visit:Visit) {
    restore.current=visit;
    select(null);
    changePage(visit.source);
  }
  function open(source:Source,symbol:string) {
    const trigger=document.activeElement instanceof HTMLElement?document.activeElement.dataset.inspect:undefined;
    const visit={source,symbol,top:window.scrollY,trigger,id:''};
    memory.set('scroll.'+source,visit.top);
    try {
      visit.id=crypto.randomUUID();
      history.pushState({traderDetail:visit.id},'');
    } catch {
      // A restricted browser can still navigate with the in-app button.
      visit.id='';
    }
    last.current=visit;
    show(visit);
  }
  function back() {
    if(!selection)return;
    if(selection.id && history.state?.traderDetail===selection.id)history.back();
    else returnToSource(selection);
  }
  // A direct jump (e.g. “查看流水”) replaces the detail instead of reopening
  // its source. Consume our extra entry without overriding the new destination.
  function leave() {
    const visit=last.current;
    last.current=null;
    restore.current=null;
    if(!visit)return;
    select(null);
    if(visit.id && history.state?.traderDetail===visit.id)history.back();
  }
  useLayoutEffect(()=>{
    if(selection){
      window.scrollTo({top:0,behavior:'instant'});
      document.getElementById('security-back')?.focus({preventScroll:true});
      return;
    }
    const visit=restore.current;
    if(!visit)return;
    restore.current=null;
    const trigger=visit.trigger && document.querySelector<HTMLElement>('[data-inspect="'+CSS.escape(visit.trigger)+'"]');
    if(trigger)trigger.focus({preventScroll:true});
    window.scrollTo({top:visit.top,behavior:'instant'});
  },[selection]);
  useEffect(()=>{
    const onPop=(event:PopStateEvent)=>{
      const visit=last.current;
      if(!visit?.id)return;
      if(event.state?.traderDetail===visit.id)show(visit);
      else if(selection)returnToSource(visit);
    };
    window.addEventListener('popstate',onPop);
    return ()=>window.removeEventListener('popstate',onPop);
  },[selection,changePage]);
  useLayoutEffect(()=>{
    last.current=null;
    restore.current=null;
    select(null);
  },[memory]);
  return {selection,open,back,leave};
}

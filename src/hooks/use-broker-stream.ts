import {useEffect,useRef,useState} from 'react';
import type {StreamEvent} from '../server/schwab-stream';
import type {Prices} from '../lib/broker-portfolio';
import type {useSchwab} from './use-schwab';

const offline={quotes:false,orders:false,prices:{} as Prices};
type Stream=typeof offline & {owner?:string;activity?:{label:string;at:number}};

export function useBrokerStream(enabled:boolean,sync:ReturnType<typeof useSchwab>['sync'],owner='',symbols='') {
  const [state,set]=useState<Stream>(offline);
  // Changing the held symbols must reconnect the quote subscription without
  // cancelling the second account read after a fill.
  const refresh=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const check=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  useEffect(()=>{
    set({...offline,owner});
    return ()=>{
      clearTimeout(refresh.current);clearTimeout(check.current);
      refresh.current=check.current=undefined;
    };
  },[enabled,owner]);
  useEffect(()=>{
    set(s=>({...offline,owner,activity:s.owner===owner?s.activity:undefined}));
    if(!enabled) return;
    let current:AbortController|undefined,failures=0;
    let buffered:Prices={},flush:ReturnType<typeof setTimeout>|undefined;
    function clearQuotes() {
      clearTimeout(flush);
      flush=undefined;
      buffered={};
    }
    let retry:ReturnType<typeof setTimeout>,watch:ReturnType<typeof setTimeout>;
    function update(e:StreamEvent) {
      if(e.type==='connected') {
        if(e.quotes && e.orders) failures=0;
        set(s=>({...s,quotes:e.quotes,orders:e.orders}));
      } else if(e.type==='quote') {
        // Coalesce bursts of quote ticks only. Order events bypass the buffer.
        if(!buffered[e.symbol] || e.quote.at>=buffered[e.symbol].at) buffered[e.symbol]=e.quote;
        if(!flush) flush=setTimeout(()=>{
          const batch=buffered;
          buffered={};flush=undefined;
          set(s=>({...s,prices:advanceStream(s.prices,batch)}));
        },200);
      } else if(e.type==='activity'){
        const activity={label:e.label,at:Date.now()};
        set(s=>({...s,activity}));
        if(!refresh.current) refresh.current=setTimeout(()=>{refresh.current=undefined;void sync('refresh');},900);
        // A second read covers rapid fills inside the broker snapshot cooldown.
        clearTimeout(check.current);
        check.current=setTimeout(()=>void sync('refresh'),13000);
      }
    }
    async function start(){
      if(document.hidden || !navigator.onLine || current) return;
      clearTimeout(retry);
      const c=current=new AbortController();
      let renew=false;
      try {
        watch=setTimeout(()=>c.abort(),30000);
        const res=await fetch('/api/schwab/stream',{method:'POST',cache:'no-store',credentials:'same-origin',signal:c.signal});
        if(!res.ok || !res.body || !res.headers.get('content-type')?.startsWith('application/x-ndjson')) return;
        const reader=res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer='';
        while(current===c) {
          const {done,value}=await reader.read();
          if(done || current!==c) break;
          clearTimeout(watch);watch=setTimeout(()=>c.abort(),30000);
          const lines=(buffer+value).split('\n');
          buffer=lines.pop()!;
          for(const line of lines) {
            const event=JSON.parse(line) as StreamEvent;
            if(event.type==='renew') renew=true;
            else update(event);
          }
        }
      } catch { /* Snapshot polling continues independently. */ }
      finally {
        c.abort();
        if(current===c) {
          current=undefined;clearTimeout(watch);clearQuotes();
          set(s=>({...offline,owner,activity:s.activity}));
          retry=setTimeout(start,renew?250:Math.min(60000,3000*2**Math.min(failures++,5)));
        }
      }
    }
    function stop(){
      clearTimeout(retry);clearTimeout(watch);clearQuotes();
      current?.abort();current=undefined;
    }
    function visible(){
      if(document.hidden||!navigator.onLine) {stop();set(s=>({...offline,owner,activity:s.activity}));}
      else void start();
    }
    visible();
    document.addEventListener('visibilitychange',visible);
    window.addEventListener('online',visible);window.addEventListener('offline',visible);
    return ()=>{
      stop();
      document.removeEventListener('visibilitychange',visible);
      window.removeEventListener('online',visible);window.removeEventListener('offline',visible);
    };
  },[enabled,sync,owner,symbols]);
  // Effects only disconnect the old socket after rendering the new account.
  return enabled && state.owner===owner?state:offline as Stream;
}

export function advanceStream(previous:Prices,batch:Prices) {
  const prices={...previous};
  for(const [key,q] of Object.entries(batch)) {
    if(!prices[key] || q.at>=prices[key].at) prices[key]=q;
  }
  return prices;
}

export function mergedPrices(poll:Prices,stream:Prices) {
  const prices={...poll};
  for(const [key,q] of Object.entries(stream)) {
    const previous=prices[key];
    if(!previous || (q.at>=previous.at && (q.realtime || !previous.realtime))) prices[key]=q;
  }
  return prices;
}

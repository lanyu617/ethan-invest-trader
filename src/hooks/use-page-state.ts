import {createContext,useContext,useEffect,useState} from 'react';

// Values live only for this signed-in workspace, including filter text.
// Do not put trade searches or selected dates in URLs or persistent storage.
export const PageMemory=createContext<Map<string,unknown>|null>(null);
export function usePageState<T>(key:string,initial:T){
  const memory=useContext(PageMemory);
  const state=useState<T>(()=>memory?.has(key)?memory.get(key) as T:initial);
  const [value]=state;
  useEffect(()=>{memory?.set(key,value);},[key,value,memory]);
  return state;
}

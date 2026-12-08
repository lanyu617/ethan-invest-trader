import type { Source } from './types';
export interface MarketEvent { title:string;url:string;publishedAt:string|null;eventAt:string|null }
export function sourcedEvents(input:unknown,sources:Source[],now=Date.now()):MarketEvent[]{
  if(!Array.isArray(input))return [];
  const date=(x:unknown)=>x===null||typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(x)&&Number.isFinite(Date.parse(x));
  return input.filter((e):e is MarketEvent=>!!e&&typeof e.title==='string'&&e.title.length>0&&e.title.length<=300&&sources.some(s=>s.url===e.url)&&date(e.publishedAt)&&date(e.eventAt)&&(e.publishedAt===null||Date.parse(e.publishedAt)<=now)).slice(0,5);
}

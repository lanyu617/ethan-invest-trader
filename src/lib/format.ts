export const beijingTime = (at: string | number) => new Date(at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
// An ordering anchor for date-only broker records, never displayed as an execution time.
export function newYorkDayAnchor(day:string,hour=16){
 const probe=new Date(day+'T12:00:00Z');
 const zone=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',timeZoneName:'shortOffset'}).formatToParts(probe).find(p=>p.type==='timeZoneName')?.value;
 return new Date(`${day}T${String(hour).padStart(2,'0')}:00:00${zone==='GMT-4'?'-04:00':'-05:00'}`).toISOString();
}
export const localBeijing = (date = new Date()) => new Date(date.getTime() + 28800000).toISOString().slice(0, 19);
export const parseBeijing = (input: string) => new Date(`${input.length === 16 ? input + ':00' : input}+08:00`).toISOString();
export function formatters(masked: boolean) {
  return {
    usd: (n: number | null | undefined) => n == null ? '—' : masked ? '••••' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n),
    pct: (n: number | null | undefined) => n == null ? '—' : masked ? '••' : `${n.toFixed(2)}%`,
    qty: (n: number) => masked ? '••' : new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 }).format(n),
  };
}

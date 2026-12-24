import { openPrivate, sealPrivate } from './scheduled-review';

type Store=(op:string,payload?:object)=>Promise<unknown>;
type Envelope={day:string;sealed:string};
type Row={day:string;point:unknown;detail:unknown;bars:unknown[]};

export const snapshotOwner=(owner:string)=>'snapshot-v1:'+owner;

// The original simulations contain synthetic balances. The new family also
// contains personal financial data, including in the per-day audit trail.
// Keep only the day (needed by the SQL upsert) and revision in clear text.
export function protectedStore(owner:string,db:Store):Store {
  if(!owner.split(':').includes('snapshot-v1')) return db;
  const pack=(kind:string,day:string,value:unknown)=>({
    day,sealed:sealPrivate(owner,'simulation-'+kind+'-'+day,value)
  });
  function unpack(kind:string,envelope:Envelope,day=envelope.day) {
    const value=openPrivate(owner,'simulation-'+kind+'-'+day,envelope.sealed);
    if(!value || envelope.day!==day) throw Error('Unreadable private simulation');
    return value;
  }
  return async (op,payload={})=>{
    if(op==='save'){
      const {revision,state,days}=payload as {revision:number;state:object;days:Row[]};
      return db(op,{revision,state:pack('state',String(revision+1),state),
        days:days.map(({day,point,detail,bars})=>({day,point:pack('point',day,point),
          detail:pack('detail',day,detail),bars:[pack('bars',day,bars)]}))});
    }
    const result=await db(op,payload);
    if(op==='read'){
      const {revision,state}=result as {revision:number;state:Envelope|null};
      return {revision,state:revision===0 && state===null?null:unpack('state',state!,String(revision))};
    }
    if(op==='history'){
      const {points,details}=result as {points:Envelope[];details:Envelope[]};
      return {points:points.map(p=>unpack('point',p)),details:details.map(d=>unpack('detail',d))};
    }
    if(op==='detail' && result){
      const {day}=payload as {day:string};
      const {detail,bars}=result as {detail:Envelope;bars:Envelope[]};
      return {detail:unpack('detail',detail,day),bars:unpack('bars',bars[0],day)};
    }
    return result;
  };
}

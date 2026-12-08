import type { Bar } from '../portfolio';
// Research-only price-return simulation. Signals use completed prior bars;
// execution is next open, gaps through stops fill at the worse open.
export function backtest(bars:Bar[],benchmark:Bar[],start=200){
  const closes=benchmark.map(b=>b.close);const index=new Map(benchmark.map((b,i)=>[b.at.slice(0,10),i]));
  const trend=(xs:number[])=>xs.length>=50&&xs.at(-1)!>xs.slice(-20).reduce((a,b)=>a+b,0)/20&&xs.slice(-20).reduce((a,b)=>a+b,0)/20>xs.slice(-50).reduce((a,b)=>a+b,0)/50;
  let cash=10000,qty=0,stop=0,age=0,paid=0,peak=10000,drawdown=0;const trades:{at:string;pnl:number;reason:string}[]=[];const curve:{at:string;equity:number}[]=[];
  const exit=(b:Bar,price:number,reason:string)=>{const proceeds=qty*price*.999;cash+=proceeds;trades.push({at:b.at,pnl:proceeds-paid,reason});qty=0;};
  for(let i=Math.max(50,start);i<bars.length;i++){
    const b=bars[i];let exited=false;
    if(qty&&b.low<=stop){exit(b,Math.min(b.open,stop),'stop');exited=true;}
    if(!qty&&!exited){const prev=bars[i-1];const j=index.get(prev.at.slice(0,10));const history=bars.slice(0,i);
      const ranges=history.slice(-14).map((x,k)=>Math.max(x.high-x.low,Math.abs(x.high-bars[i-15+k].close),Math.abs(x.low-bars[i-15+k].close)));
      const atr=ranges.reduce((a,b)=>a+b,0)/14;
      if(j!==undefined&&trend(history.map(x=>x.close))&&trend(closes.slice(0,j+1))&&atr>0&&b.open>2*atr){
        stop=b.open-2*atr;qty=Math.floor(Math.min(cash*.3/(b.open*1.001),cash*.02/(2*atr+b.open*.002)));paid=qty*b.open*1.001;cash-=paid;age=0;
        if(qty&&b.low<=stop)exit(b,stop,'entry-day-stop');
      }
    }
    if(qty&&++age>=3)exit(b,b.close,'time');
    if(qty&&i===bars.length-1)exit(b,b.close,'end');
    const equity=cash+qty*b.close;peak=Math.max(peak,equity);drawdown=Math.min(drawdown,equity/peak-1);curve.push({at:b.at,equity});
  }
  const first=bars[Math.max(50,start)];const last=bars.at(-1);
  const allocatedBuyHoldReturnPct=first&&last?((7000+3000/(first.open*1.001)*last.close*.999)/10000-1)*100:null;
  return {initial:10000,final:cash,returnPct:(cash/10000-1)*100,maxDrawdownPct:drawdown*100,trades:trades.length,winRate:trades.length?trades.filter(t=>t.pnl>0).length/trades.length:null,worstTrade:trades.length?Math.min(...trades.map(t=>t.pnl)):null,benchmarks:{cashReturnPct:0,allocatedBuyHoldReturnPct},curve,fills:trades,
    assumptions:['单标的研究，非个人账户模拟；仅执行收盘价>SMA20>SMA50，QQQ同方向的固定规则。','次日开盘入场、2ATR止损、持有最多3根日线；单边0.1%成本。','仅价格回报，未计分红/税费；日线不能刻画真实滑点和盘中路径。','无参数寻优；历史结果不证明未来收益。']};
}

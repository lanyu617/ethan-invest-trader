import type {ResearchSeriesV2} from '../research-contract-v2';

export type StudyChoice=Exclude<ResearchSeriesV2['id'],'passive'>;
export type StudyMode='returns'|'drawdown';

// The first equity is the first close after execution. The starting cash is a
// separate anchor, never an invented closing price on an earlier trading date.
export function studyPath(line:ResearchSeriesV2,capital:number){
  const points=[{day:'起点',equity:capital,returns:0,drawdown:0}];
  let high=capital,recentHigh=0,peak=0,trough=0;
  let recovered:number|null=null;
  for(const [day,equity] of line.values){
    const index=points.length;
    if(equity>=high){high=equity;recentHigh=index;}
    const drawdown=100*(equity/high-1);
    if(drawdown<points[trough].drawdown){
      peak=recentHigh;trough=index;recovered=null;
    }else if(trough>0&&recovered===null&&equity>=points[peak].equity){
      recovered=index;
    }
    points.push({day,equity,returns:100*(equity/capital-1),drawdown});
  }
  return {points,episode:trough===0?null:{peak,trough,recovered}};
}

// All differences stay inside one validated snapshot. Costs have already
// reduced the reported equity. Their ratio to capital is not a second debit.
export function studyDifference(line:ResearchSeriesV2,benchmark:ResearchSeriesV2,capital:number){
  if(!line.trades||!benchmark.trades)return null;
  return {
    gain:line.returnPct-benchmark.returnPct,
    equity:(Math.round(line.equity*100)-Math.round(benchmark.equity*100))/100,
    costPct:line.costs*100/capital,
    drawRelief:line.drawdownPct-benchmark.drawdownPct,
  };
}

export function studyPlot(primary:ReturnType<typeof studyPath>,baseline:ReturnType<typeof studyPath>,mode:StudyMode){
  const values=[...primary.points,...baseline.points].map(p=>p[mode]);
  const high=Math.max(...values),low=Math.min(...values);
  const last=primary.points.length-1;
  const x=(index:number)=>1000*index/last;
  const y=(value:number)=>high===low?60:5+110*(high-value)/(high-low);
  const trace=(path:typeof primary)=>path.points.map((p,i)=>x(i).toFixed(2)+','+y(p[mode]).toFixed(2)).join(' ');
  return {high,low,x,y,primary:trace(primary),baseline:trace(baseline)};
}

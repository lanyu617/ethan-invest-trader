// Local-only research. No AI calls, no database writes.
import fs from 'node:fs/promises';
import {backtest} from '../src/ai/backtest.ts';
const root='.local-data/ai/market';
async function load(symbol){const data=JSON.parse(await fs.readFile(`${root}/${symbol}.json`,'utf8'));const q=data.quote;return(q.bars??[]).map(b=>{const f=q.splits.filter(s=>Date.parse(s.at)>Date.parse(b.at)).reduce((n,s)=>n*s.ratio,1);return {...b,open:b.open/f,high:b.high/f,low:b.low/f,close:b.close/f,volume:b.volume*f};});}
const bars=await load('TQQQ'),qqq=await load('QQQ');if(bars.length<300||qqq.length<300)throw Error('先运行 npm run ai:cache，需至少300根完整OHLCV');
const split=Math.floor(bars.length*.7);
const result={generatedAt:new Date().toISOString(),splitDate:bars[split].at,development:backtest(bars.slice(0,split),qqq),holdout:backtest(bars,qqq,split)};
await fs.mkdir('.local-data/ai/backtests',{recursive:true});await fs.writeFile('.local-data/ai/backtests/latest.json',JSON.stringify(result,null,2));
for(const key of ['development','holdout']){const{curve,fills,...summary}=result[key];console.log(JSON.stringify({period:key,...summary}));}

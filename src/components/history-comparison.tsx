import { useMemo, useRef, useState, type ReactNode } from 'react';
import { isTradingDay } from '../ai/market-session';
import { labKeys, labNames, labRules, labStats, seed, type LabKey } from '../ai/strategy-lab';
import { historyReview, historyRanks, type ReviewMetric, type ReviewSort as StandardSort, type Summary } from '../ai/history-review';
import { stabilityRanks } from '../ai/strategy-review';
import type { HistoryResult } from './research-history';
import styles from './history-comparison.module.css';
import { StabilityReview } from './strategy-review';

type Source = Extract<HistoryResult, { kind: 'daily' | 'research' }>;
export type ReviewSort = StandardSort | 'stability';
type Props = {
  data: Source;
  left: LabKey;
  right: LabKey;
  onPair: (left: LabKey, right: LabKey) => void;
  sort: ReviewSort;
  onSort: (value: ReviewSort) => void;
  fallback: () => void;
  chart: ReactNode;
};
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const metricNames = { gain: '收益', drawdown: '最大回撤', volatility: '年化波动', stability: '稳定性' };
const phaseMetrics = ['gain', 'drawdown', 'volatility'] as const;
const pct = (value: number | null, signed = false) => value === null ? '—' :
  (signed && value >= .005 ? '+' : '') + Number(value.toFixed(2)).toFixed(2) + '%';
const tone = (value: number) => value > 0 ? 'positive' : value < 0 ? 'negative' : '';
const options = labKeys.map(k => <option key={k} value={k}>{labNames[k]}</option>);
const titles = { gain: '收益从高到低', drawdown: '回撤从小到大', volatility: '波动从小到大', trades: '交易从少到多', stability:'稳定性从高到低' };
function MetricRow({ label, a, b }: { label: string; a: ReactNode; b: ReactNode }) {
  return <div className={styles.line}><span>{label}</span><b>{a}</b><b>{b}</b></div>;
}

function RiskLines({ a, b, count }: { a: Summary; b: Summary; count: number }) {
  const ratio=(r:Summary)=>r.drawdown<0?(r.gain/-r.drawdown).toFixed(2):'—';
  return <>
    <MetricRow label="区间收益" a={pct(a.gain, true)} b={pct(b.gain, true)}/>
    <MetricRow label="最大回撤" a={pct(a.drawdown)} b={pct(b.drawdown)}/>
    <MetricRow label="收益回撤比" a={ratio(a)} b={ratio(b)}/>
    <MetricRow label="年化波动" a={pct(a.volatility)} b={pct(b.volatility)}/>
    <MetricRow label="最长未回本" a={a.underwater + ' 日'} b={b.underwater + ' 日'}/>
    <MetricRow label="上涨天数" a={a.positive + ' / ' + count} b={b.positive + ' / ' + count}/>
    <MetricRow label="单日最低" a={<>{pct(a.worst, true)}<small>{a.worstDay}</small></>}
      b={<>{pct(b.worst, true)}<small>{b.worstDay}</small></>}/>
  </>;
}

export function HistoryComparison({ data, left, right, onPair, sort, onSort, fallback, chart }: Props) {
  const [metric, setMetric] = useState<ReviewMetric>('gain');
  const [index, setIndex] = useState(0);
  const focus = useRef<HTMLElement>(null);
  const ranking = useRef<HTMLElement>(null);
  const phases = useRef<HTMLElement>(null);
  const points = data.points;
  const report = useMemo(() => historyReview(points, labKeys, seed, isTradingDay), [points]);
  if (!report) {
    return <p role="alert" className="notice">六组净值缺少连续的收盘记录，暂时无法比较。请刷新或换一个区间。</p>;
  }
  const stats = data.kind === 'research' ? data.stats : labStats(data.points);
  const { whole, blocks, groups, excluded } = report;
  const a = whole[left], b = whole[right];
  const delta = a.gain - b.gain;
  const rows = sort==='stability'?stabilityRanks(report):historyRanks(labKeys, whole, stats, sort);
  const block = blocks[Math.min(index, blocks.length - 1)];
  const recent = data.kind === 'daily' ? data.points.filter(p => p.delta[left]).slice(-5).reverse() : [];
  const labels = <MetricRow label="指标" a={labNames[left]} b={labNames[right]}/>;
  const jump = (section: HTMLElement | null) => {
    section?.focus({ preventScroll: true });
    section?.scrollIntoView({ block: 'start' });
  };
  const choose = (key: LabKey) => onPair(key, key === right ? left : right);
  return <div className={styles.review}>
    <div className={styles.period}>
      <span>{points[0].day} 至 {points[points.length - 1].day} · {points.length} 个交易日 · TQQQ</span>
      <div className={styles.links}>
        <button type="button" onClick={() => jump(ranking.current)}>看排行 ↓</button>
        <button type="button" onClick={() => jump(phases.current)}>看分段 ↓</button>
      </div>
    </div>
    <div className={styles.grid}>
      <div className={styles.stack}>
        <section ref={focus} tabIndex={-1} aria-label="双策略对比" className={'card ' + styles.focus}>
          <div className={styles.pair}>
            <label>
              <span>策略 A</span>
              <select aria-label="查看策略" value={left} onChange={e => choose(e.target.value as LabKey)}>{options}</select>
            </label>
            <button type="button" aria-label="交换两项策略" title="交换两项策略" onClick={() => onPair(right, left)}>
              <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 8h16l-4-4M20 16H4l4 4"/>
              </svg>
            </button>
            <label>
              <span>对照 B</span>
              <select aria-label="对照策略" value={right} onChange={e => onPair(left, e.target.value as LabKey)}>
                {labKeys.filter(k => k !== left).map(k => <option key={k} value={k}>{labNames[k]}</option>)}
              </select>
            </label>
          </div>
          <div className={styles.totals} aria-live="polite">
            <div><strong className={tone(a.gain)}>{pct(a.gain, true)}</strong><small>回撤 {pct(a.drawdown)}</small></div>
            <div><strong className={tone(b.gain)}>{pct(b.gain, true)}</strong><small>回撤 {pct(b.drawdown)}</small></div>
          </div>
          <p className={styles.delta}>同期收益{Math.abs(delta) < .005 ? '差距不到 0.01 个百分点' :
            '相差 ' + Math.abs(delta).toFixed(2) + ' 个百分点，' + labNames[delta > 0 ? left : right] + ' 较高'}</p>
          <div className={styles.chart}>{chart}</div>
          <details className={styles.details}>
            <summary>比较波动、回撤和仓位</summary>
            <div className={styles.matrix}>
              {labels}
              <RiskLines a={a} b={b} count={points.length}/>
              <MetricRow label="平均仓位" a={pct(stats[left].exposure)} b={pct(stats[right].exposure)}/>
              <MetricRow label="模拟成交" a={stats[left].trades + ' 笔'} b={stats[right].trades + ' 笔'}/>
              <MetricRow label="期末权益" a={money.format(stats[left].equity)} b={money.format(stats[right].equity)}/>
            </div>
          </details>
          <details className={styles.details}>
            <summary>两条规则怎么调仓</summary>
            {[left, right].map(key => <p key={key}><b>{labNames[key]}</b>　{labRules[key]}</p>)}
          </details>
        </section>
        <section ref={phases} tabIndex={-1} aria-label="历史分段" className={'card ' + styles.stages}>
          <div className={styles.title}>
            <h2>不同市况下的表现</h2>
            <small>{blocks.length} 段 · 每段 21 日</small>
          </div>
          <div role="group" aria-label="市况统计指标" className={styles.tabs}>
            {phaseMetrics.map(key => <button key={key} type="button" aria-pressed={metric === key}
              onClick={() => setMetric(key)}>{metricNames[key]}</button>)}
          </div>
          <div className={styles.matrix} aria-live="polite">
            <MetricRow label="市况 / 段数" a={labNames[left]} b={labNames[right]}/>
            {groups.map(group => <MetricRow key={group.phase} label={group.phase + ' · ' + group.count}
              a={pct(group.average(left, metric), metric === 'gain')} b={pct(group.average(right, metric), metric === 'gain')}/>)}
          </div>
          <p className={styles.note}>按长持走势分组，展示各段{metricNames[metric]}的平均值。没有样本的市况留空。
            {excluded > 0 && '开头不足一段的 ' + excluded + ' 日只计入全期表现。'}</p>
          {block && <>
            <div className={styles.block}>
              <label htmlFor="history-block">逐段查看</label>
              <select id="history-block" aria-label="选择历史阶段" value={index} onChange={e => setIndex(Number(e.target.value))}>
                {blocks.map((part, i) => <option key={part.from} value={i}>
                  {part.from} 至 {part.to} · {part.phase}
                </option>)}
              </select>
            </div>
            <div className={styles.matrix}>
              {labels}
              <RiskLines a={block.stats[left]} b={block.stats[right]} count={21}/>
            </div>
          </>}
          <details className={styles.details}>
            <summary>怎么划分市况</summary>
            <p>从期末倒推，每段 21 个交易日，互不重叠。先看长持权益是否从段初下跌至少 10%，随后从低点到段末回升至少 10%。两个条件都满足，归为急跌反弹。</p>
            <p>其余阶段按长持的整段收益分组。达到 5% 归为上涨，跌到 −5% 或更低归为下跌，其余归为震荡。分组仅用于事后回顾。</p>
          </details>
        </section>
      </div>
      <div className={styles.stack}>
        <section ref={ranking} tabIndex={-1} aria-label="历史策略排行" className={'card ' + styles.ranking}>
          <div className={styles.title}>
            <h2>策略排行</h2>
            <select aria-label="策略排序" value={sort} onChange={e => onSort(e.target.value as ReviewSort)}>
              {(['gain', 'drawdown', 'volatility', 'trades', 'stability'] as const).map(k =>
                <option key={k} value={k}>{titles[k]}</option>)}
            </select>
          </div>
          <p className={styles.note}>六组同一起点、同一时段。点选一行设为策略 A。</p>
          <div className={styles.rows}>
            {rows.map(({ key, rank, score }) => <button type="button" key={key} aria-pressed={key === left}
              data-compare={key === right} onClick={() => { choose(key); jump(focus.current); }}>
              <span className={styles.rank}>{score === null ? '—' : rank}</span>
              <span className={styles.name}>
                <b>{labNames[key]}{(key === left || key === right) && <i>{key === left ? 'A' : 'B'}</i>}</b>
                <small>{sort === 'gain' ? '回撤 ' + pct(whole[key].drawdown) : '收益 ' + pct(whole[key].gain, true)}</small>
              </span>
              <span className={styles.score}>
                <strong className={sort === 'gain' && score !== null ? tone(score) : ''}>
                  {sort==='stability'?(score===null?'—':score+' 分'):sort === 'trades' ? score + ' 笔' : pct(score, sort === 'gain')}
                </strong>
                <small>{sort === 'trades' ? '模拟成交' : metricNames[sort]}</small>
              </span>
            </button>)}
          </div>
          <p className={styles.note}>{sort==='stability'?'按正收益、跑赢长持和控制回撤的段数评分。少于三段不排名。':'排序只反映这段历史。回撤按跌幅从小到大，波动按日收益折算。'}</p>
        </section>
        <StabilityReview key={left+right+points.at(-1)?.day} data={data} report={report} left={left} right={right}/>
        <section className={'card ' + styles.fills}>
          {data.kind === 'research' ? <>
            <h2>{labNames[left]} · 模拟成交</h2>
            <p className={styles.note}>研究快照记录了 {stats[left].trades} 笔模拟成交，未提供逐笔明细。切换后将按相同交易日用嘉信日线重算，结果可能不同。</p>
            <button type="button" className="text-button" onClick={fallback}>用嘉信日线重算模拟成交</button>
          </> : <>
            <div className={styles.title}><h2>{labNames[left]} · 最近成交</h2><small>模拟 · 美东日期</small></div>
            {!recent.length && <p className={styles.note}>区间内没有模拟成交，资金保留为现金。</p>}
            {recent.map(p => <div className={styles.fill} key={p.day}>
              <small>{p.day}</small><span>{p.delta[left] > 0 ? '买入' : '卖出'} {Math.abs(p.delta[left])} 股</span>
              <b>{p.fill === null ? '—' : money.format(p.fill)}</b>
            </div>)}
          </>}
        </section>
        <details className={'card ' + styles.method}>
          <summary>数据来源与计算口径</summary>
          <p>{data.kind === 'research' ?
            '当前使用 Lab 提供的拆股调整后净值和指标。' :
            '当前使用嘉信日线在本机重算，行情和复权方式可能与 Lab 不同。'}数据截至 {points[points.length - 1].day}（美东）。切换来源时，六组策略会一起更新。</p>
          <p>Lab 预先计算并推送 21、63、126、252 日快照。刷新只读取已发布的结果。没有可用快照或选择较长区间时，Trader 会尝试用嘉信日线回测。</p>
          <p>快照只含模拟成交笔数。查看逐笔明细需要在本机重算。历史回测与上线后跟踪、今日交易计划分别计算。</p>
          <p>每次回测均从 10,000 美元现金起步，用开始前 50 个交易日预热。只用上日及更早收盘价决定目标，目标变化后按次日开盘价模拟整股成交。买卖各扣 0.1%，不融资，不计分红、现金利息或税费。</p>
          <p>第一天与期初现金比较，之后按相邻收盘权益计算日收益。分段时从上一段末的权益接续，回撤从本段起点重新计算。最大回撤取权益较此前峰值的最大跌幅，最长未回本指连续低于此前峰值的最长交易日数。</p>
          <p>收益回撤比为区间收益除以最大回撤的绝对值，零回撤时留空。年化波动为日收益样本标准差乘以 √252。平均仓位按每日持仓市值占权益的比例计算。历史模拟不能预测未来表现。</p>
        </details>
      </div>
    </div>
  </div>;
}

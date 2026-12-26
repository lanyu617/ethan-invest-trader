/** Minute crossings are opt-in. No rule changes the AI review budget,
 * order tracking or authorization reminders. */
export interface AlertRules {
  mode: 'all' | 'edges' | 'hits' | 'minute';
  cooldown?:number;
  above: number | null;
  below: number | null;
  move: number | null;
}

export const defaultAlerts: AlertRules = { mode: 'all', above: null, below: null, move: null };

export function parseAlerts(value: unknown): AlertRules {
  if (value === undefined) return { ...defaultAlerts };
  if (!value || typeof value !== 'object') throw Error('提醒设置无效。');
  const { mode, above, below, move, cooldown=15 } = value as AlertRules;
  if (!['all','edges','hits','minute'].includes(mode) || [above, below, move].some(n =>
    n !== null && (!Number.isFinite(n) || n < .01 || n > 1e9))) throw Error('提醒阈值需为不小于 0.01 的数字。');
  if (above !== null && below !== null && above <= below) throw Error('上方价格须高于下方价格。');
  if ((mode === 'hits'||mode==='minute') && [above, below, move].every(n => n === null)) throw Error('请至少设置一个触发条件。');
  if(mode==='minute' && (!Number.isInteger(cooldown)||cooldown<1||cooldown>120))throw Error('冷却时间需为 1 至 120 分钟的整数。');
  return { mode, above, below, move, ...(mode==='minute'?{cooldown}:{}) };
}

export function alertHit(rules: AlertRules, price?: number | null, prior?: number | null) {
  if (!price || !Number.isFinite(price) || price < 0) return '';
  const labels = [];
  if (rules.above !== null && price >= rules.above) labels.push('达到上方价格');
  if (rules.below !== null && price <= rules.below) labels.push('达到下方价格');
  if (rules.move !== null && prior && prior > 0 && Math.abs(price / prior - 1) * 100 + 1e-9 >= rules.move)
    labels.push('涨跌幅达标');
  return labels.join(' · ');
}

export function shouldNotify(rules: AlertRules, hit: string, first: boolean, close: boolean) {
  return rules.mode!=='minute' && (rules.mode === 'all' || !!hit || (rules.mode === 'edges' && (first || close)));
}

export const beijingTime = (at: string | number) => new Date(at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
export const localBeijing = (date = new Date()) => new Date(date.getTime() + 28800000).toISOString().slice(0, 19);
export const parseBeijing = (input: string) => new Date(`${input.length === 16 ? input + ':00' : input}+08:00`).toISOString();
export function formatters(masked: boolean) {
  return {
    usd: (n: number | null | undefined) => n == null ? '—' : masked ? '••••' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n),
    pct: (n: number | null | undefined) => n == null ? '—' : masked ? '••' : `${n.toFixed(2)}%`,
    qty: (n: number) => masked ? '••' : new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 }).format(n),
  };
}

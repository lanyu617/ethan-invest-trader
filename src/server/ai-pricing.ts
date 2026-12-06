// Standard pricing checked 2026-12-06. Unknown models fail closed rather than
// falling back to an unpriced model. USD micro-units avoid floating point sums.
export const AI_MODEL = 'gpt-6.2-sol';
export const MONTH_LIMIT = 100_000_000;
export const SPEND_CEILING = 99_000_000;
export const RESERVE_BASIC = 200_000;
// Includes two maximum-context search passes and a bounded private analysis.
export const RESERVE_NEWS = 9_000_000;
export function usageCost(usage: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } }, searches: number) {
  const input = usage.input_tokens, output = usage.output_tokens, cached = usage.input_tokens_details?.cached_tokens ?? 0;
  if (![input, output, cached, searches].every(v => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) || cached > input! || searches > 2) throw Error('Invalid usage');
  const long = input! > 272000;
  return Math.ceil((input! - cached) * (long ? 4 : 2) + cached * (long ? 0.2 : 0.1) + output! * (long ? 15 : 10) + searches * 10000);
}

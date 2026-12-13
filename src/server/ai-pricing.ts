// Standard pricing checked 2026-12-12. Unknown models fail closed rather than
// falling back to an unpriced model. USD micro-units avoid floating point sums.
export const AI_MODEL = 'gpt-6.2-sol';
export const MONTH_LIMIT = 100_000_000;
export const SPEND_CEILING = 99_000_000;
export const RESERVE_BASIC = 200_000;
// Includes two maximum-context search passes and a bounded private analysis.
export const RESERVE_NEWS = 9_000_000;
interface InputDetails {
  cached_tokens?: number;
  cache_write_tokens?: number;
  cache_write_tokens_details?: { ttl_30m_tokens: number; ttl_12h_tokens: number };
}
export function usageCost(usage: { input_tokens?: number; output_tokens?: number; input_tokens_details?: InputDetails }, searches: number) {
  const input = usage.input_tokens, output = usage.output_tokens, details = usage.input_tokens_details;
  const cached = details?.cached_tokens ?? 0;
  const writes = details?.cache_write_tokens ?? 0;
  const shortWrites = details?.cache_write_tokens_details?.ttl_30m_tokens ?? writes;
  const longWrites = details?.cache_write_tokens_details?.ttl_12h_tokens ?? 0;
  if (![input, output, cached, writes, shortWrites, longWrites, searches].every(v => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0)
    || shortWrites + longWrites !== writes || cached + writes > input! || searches > 2) throw Error('Invalid usage');
  const long = input! > 272000;
  const inputRate = long ? 4 : 2;
  return Math.ceil((input! - cached - writes) * inputRate + cached * (long ? 0.2 : 0.1)
    + (shortWrites * 1.25 + longWrites * 2.5) * inputRate + output! * (long ? 15 : 10) + searches * 10000);
}

export type AnalysisMode = 'short';
// Historical reports remain readable/exportable; new requests only support short-term analysis.
type ReportMode = AnalysisMode | 'compare' | 'grid' | 'long';
export interface RiskSettings { maxPositionPct: number; maxLossPct: number; reserveCash: number; staged?: boolean; research?: boolean }
export const DEFAULT_RISK_SETTINGS: RiskSettings = { maxPositionPct: 100, maxLossPct: 30, reserveCash: 0 };
export interface AnalysisRequest { requestId: string; mode: AnalysisMode; news: boolean; risk: RiskSettings; preview?: boolean; memory?:import('./decision-memory').MemoryRequest }
export interface ResearchPreview {
  intraday?: import('./intraday').IntradayReport;
  id: string; expiresAt: string; portfolioFingerprint: string; quoteAt: string;
  dayPlan?: import('./day-plan').DayPlan;
  research: import('./research-plan').ResearchPlan;
}
export interface Budget {
  month: string; spent: number; reserved: number; remaining: number; limit: number;
  recent: { id: string; at: string; status: string; amount: number }[];
}
export interface StrategyAdvice {
  kind: 'short' | 'grid' | 'long'; verdict: 'observe' | 'consider' | 'avoid';
  reason: string; trigger: string; exit: string; invalidation: string;
}
export interface AnalysisContent {
  action?: import('./plan').RiskPlan['action']; evidenceRefs?: string[];
  summary: string; regime: string; evidence: string[]; portfolio: string;
  strategies: StrategyAdvice[]; nextStep: string; risks: string[];
}
export interface Source { title: string; url: string }
export interface AnalysisReport {
  accountRef?: string;
  memoryUsed?: boolean;
  intraday?: import('./intraday').IntradayReport;
  dataSource?: 'schwab';
  dayPlan?: import('./day-plan').DayPlan;
  research?: import('./research-plan').ResearchPlan;
  searches?: number;
  trading?: ReturnType<typeof import('./trading-context').tradingContext>;
  plan?: import('./plan').RiskPlan;
  events?: import('./events').MarketEvent[];
  evidenceSources?: {id:string;title:string;at:string;url?:string}[];
  id: string; createdAt: string; expiresAt: string; model: string; mode: ReportMode;
  portfolioFingerprint: string; quoteAt: string; content: AnalysisContent;
  sources: Source[]; limitations: string[]; cost: number; inputTokens: number; outputTokens: number;
  budget: Budget; snapshot: { cash: number | null; assets: number | null; maxAdditionalBuy: number; positions: { symbol: string; shares: number; average: number | null; unrealized: number | null }[] };
}
export const isLegacyReport = (report: AnalysisReport) => report.mode !== 'short' || report.content.strategies.some(s => s.kind !== 'short');
// Only investment inputs invalidate a report; visual preferences and notes do not.
export function portfolioFingerprint(state: { brokerStamp?:string; ledger?: unknown[]; ledgerSplits?: unknown[]; valuationMarks?: unknown[] }) {
  // Change detector only, not an authentication hash. Avoid copying the full
  // ledger (including notes) into every locally saved/exported report.
  const text = JSON.stringify([state.ledger ?? [], state.ledgerSplits ?? [], state.valuationMarks ?? [], ...(state.brokerStamp ? [state.brokerStamp] : [])]);
  let a = 2166136261, b = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) { a = Math.imul(a ^ text.charCodeAt(i), 16777619); b = Math.imul(b ^ text.charCodeAt(i), 2246822519); }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

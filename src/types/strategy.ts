export type Timeframe = '1m' | '5m' | '15m' | '30m' | '1h' | '4h' | '1d';
export type Weekday = 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri' | 'Sat' | 'Sun';

export interface MarketDataInfo {
  source: string;
  symbol: string;
  isLive: boolean;
  timeframe: Timeframe;
  lastUpdated: number;
}

export interface Candle {
  index: number;
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  nyHour: number;
  nyMinute: number;
  weekday: Weekday;
  session: 'ASIAN' | 'LONDON' | 'NY_OPEN' | 'NY_PM' | 'OFF_HOURS';
  isNewsWindow: boolean;
  newsEventLabel?: string;
}

export type ConcreteEngineId =
  | 'vwap_momentum_rider'
  | 'supertrend_pullback_scalp'
  | 'prime_squeeze_breakout'
  | 'session_vwap_reclaim'
  | 'nr4_trend_breakout'
  | 'three_bar_reclaim'
  | 'macro_rsi_sniper'
  | 'confluence_pullback_sniper'
  | 'ema50_institutional_touch'
  | 'liquidity_sweep_reclaim'
  | 'supertrend_precision'
  | 'fvg_precision_fill'
  | 'vwap_precision_scalp'
  | 'bb_extreme_snapback'
  | 'trend_rsi_reclaim'
  | 'gold_momentum_scalp';

export type RrMode = 'positive_rr' | 'high_winrate';

export type SignalEngineId = 'auto_best' | ConcreteEngineId;

export interface SignalStrategyDef {
  id: ConcreteEngineId;
  name: string;
  tagline: string;
  positiveTpAtrMult: number;
  positiveSlAtrMult: number;
  highWrTpAtrMult: number;
  highWrSlAtrMult: number;
}

export interface IndicatorPoint {
  atr: number;
  atrSma: number;
  atrRatio: number;
  vwap: number;
  ema20: number;
  ema50: number;
  ema200: number;
  rsi14: number;
  bbUpper: number;
  bbLower: number;
  bbMid: number;
  bbWidthRatio: number;
  donchianHigh20: number;
  donchianLow20: number;
  supertrendDir: 1 | -1;
  rvol: number;
  deltaPressure: number;
  volatilityBlocked: boolean;
  newsBlocked: boolean;
}

export type SignalOutcome = 'WIN' | 'LOSS' | 'OPEN';

export interface SignalRecord {
  id: number;
  strategyName: string;
  direction: 'BUY' | 'SELL';
  entryBar: number;
  exitBar: number;
  entryTime: number;
  exitTime: number;
  weekday: Weekday;
  session: Candle['session'];
  entryPrice: number;
  tpPrice: number;
  slPrice: number;
  initialSlPrice: number;
  exitPrice: number;
  positionSizeOz: number;
  standardLots: number;
  riskDollars: number;
  pnlDollars: number;
  rMultiple: number;
  outcome: SignalOutcome;
  equityBefore: number;
  equityAfter: number;
  reasons: string[];
}

export interface EquityPoint {
  barIndex: number;
  time: number;
  equity: number;
  drawdownPct: number;
}

export interface SessionStats {
  session: string;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  netPnl: number;
}

export type LookbackWindow = '1w' | '1m' | '2m' | '3m' | 'all';

export interface MarketConditionStat {
  regime: 'TRENDING' | 'RANGING' | 'HIGH_VOL';
  label: string;
  description: string;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  netPnl: number;
  profitFactor: number;
}

export interface SignalDeskMetrics {
  totalSignals: number;
  wins: number;
  losses: number;
  winRate: number;
  avgRrRatio: number;
  last10Wins: number;
  last10Losses: number;
  last10WinRate: number;
  last10NetPnl: number;
  weeklyWins: number;
  weeklyLosses: number;
  netProfit: number;
  netReturnPct: number;
  finalEquity: number;
  profitFactor: number;
  maxDrawdownPct: number;
  maxDrawdownDollars: number;
  avgWinDollars: number;
  avgLossDollars: number;
  nextTradeOz: number;
  nextTradeLots: number;
  spikesAvoided: number;
  historyStartTime: number;
  historyEndTime: number;
  historySpanLabel: string;
}

export interface SignalRunResult {
  engineId: ConcreteEngineId;
  engineName: string;
  engineTagline: string;
  indicators: IndicatorPoint[];
  signals: SignalRecord[];
  activeSignal: SignalRecord | null;
  latestDisplaySignal: SignalRecord | null;
  last10Signals: SignalRecord[];
  equityCurve: EquityPoint[];
  sessionStats: SessionStats[];
  marketConditions: MarketConditionStat[];
  lookbackNote?: string;
  metrics: SignalDeskMetrics;
}

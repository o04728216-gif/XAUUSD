import type {
  Candle,
  ConcreteEngineId,
  LookbackWindow,
  SignalRecord,
  SignalRunResult,
  Timeframe,
} from '../types/strategy.ts';
import {
  evaluateAllSignalEngines,
  sliceSignalRunByLookback,
  type LockedLiveExit,
  type SignalUserSettings,
} from './signalEngine.ts';

export type TrendBias = 'BULLISH' | 'BEARISH' | 'NEUTRAL';

export interface SmartTimeframeRank {
  timeframe: Timeframe;
  engineId: ConcreteEngineId;
  engineName: string;
  winRate: number;
  profitFactor: number;
  netProfit: number;
  totalTrades: number;
  avgRr: number;
  recentWinRate: number;
  recentNetProfit: number;
  recentSampleSize: number;
  lossStreak: number;
  htfTrend: TrendBias;
  moneyPowerScore: number;
  hasLiveSignal: boolean;
  liveSignalId: number | null;
  liveSignalDirection: 'BUY' | 'SELL' | null;
  liveSignalEntry: number | null;
  liveSignalTp: number | null;
  liveSignalSl: number | null;
  liveConfidence: number;
  htfAligned: boolean;
  confidenceReasons: string[];
  qualifiesForAutoTrade: boolean;
  rejectReason: string | null;
}

export interface SmartRadarSnapshot {
  updatedAt: number;
  rrMode: SignalUserSettings['rrMode'];
  lookback: LookbackWindow;
  minConfidence: number;
  bestMoneyTimeframe: Timeframe;
  bestMoneyEngineName: string;
  activeTradeCandidate: SmartTimeframeRank | null;
  recommendedTimeframe: Timeframe;
  recommendedReason: string;
  rankings: SmartTimeframeRank[];
}

export const SCAN_TIMEFRAMES: Timeframe[] = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];

const HIGHER_TFS: Record<Timeframe, Timeframe[]> = {
  '1m': ['5m', '15m'],
  '5m': ['15m', '1h'],
  '15m': ['1h', '4h'],
  '30m': ['1h', '4h'],
  '1h': ['4h', '1d'],
  '4h': ['1d'],
  '1d': ['1d'],
};

// Slight liveliness weighting so active intraday/swing timeframes edge out ultra-slow 1d when edge is equal
const TF_ACTIVITY_BONUS: Record<Timeframe, number> = {
  '1m': 1.5,
  '5m': 4.5,
  '15m': 5.0,
  '30m': 4.5,
  '1h': 5.5,
  '4h': 6.0,
  '1d': 2.0,
};

function computeEmaSeries(values: number[], period: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  if (values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  out[period - 1] = ema;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

/**
 * Strictly zero-repaint trend bias computed exclusively from CLOSED bars (index <= length - 2).
 */
export function computeClosedBarTrend(candles: Candle[]): TrendBias {
  if (candles.length < 60) return 'NEUTRAL';
  const closedCount = candles.length - 1;
  const closes = new Array<number>(closedCount);
  for (let i = 0; i < closedCount; i++) closes[i] = candles[i].close;

  const ema20 = computeEmaSeries(closes, 20);
  const ema50 = computeEmaSeries(closes, 50);
  const idx = closedCount - 1;
  const prevIdx = Math.max(0, idx - 3);
  const e20 = ema20[idx];
  const e50 = ema50[idx];
  const e20Prev = ema20[prevIdx];
  const lastClose = closes[idx];

  if (!Number.isFinite(e20) || !Number.isFinite(e50) || !Number.isFinite(e20Prev)) {
    return 'NEUTRAL';
  }

  const bullAlign = e20 > e50 && lastClose >= e20 * 0.9992 && e20 >= e20Prev * 0.9996;
  const bearAlign = e20 < e50 && lastClose <= e20 * 1.0008 && e20 <= e20Prev * 1.0004;

  if (bullAlign) return 'BULLISH';
  if (bearAlign) return 'BEARISH';

  // Mild structural bias fallback if price is clearly above/below EMA50
  const distPct = (lastClose - e50) / Math.max(1e-6, e50);
  if (distPct > 0.0012 && e20 >= e50) return 'BULLISH';
  if (distPct < -0.0012 && e20 <= e50) return 'BEARISH';
  return 'NEUTRAL';
}

function evaluateRecentRegime(signals: SignalRecord[]): {
  recentWinRate: number;
  recentNetProfit: number;
  recentSampleSize: number;
  lossStreak: number;
} {
  const closed = signals.filter((s) => s.outcome === 'WIN' || s.outcome === 'LOSS');
  if (closed.length === 0) {
    return { recentWinRate: 0, recentNetProfit: 0, recentSampleSize: 0, lossStreak: 0 };
  }

  const recentSlice = closed.slice(-10);
  let wins = 0;
  let net = 0;
  for (const s of recentSlice) {
    if (s.outcome === 'WIN') wins++;
    net += s.pnlDollars;
  }

  let lossStreak = 0;
  for (let i = closed.length - 1; i >= 0; i--) {
    if (closed[i].outcome === 'LOSS') lossStreak++;
    else break;
  }

  return {
    recentWinRate: (wins / recentSlice.length) * 100,
    recentNetProfit: net,
    recentSampleSize: recentSlice.length,
    lossStreak,
  };
}

function computeAvgRr(signals: SignalRecord[]): number {
  if (signals.length === 0) return 0;
  let total = 0;
  let count = 0;
  for (const s of signals) {
    const sl = Math.abs(s.entryPrice - s.slPrice);
    const tp = Math.abs(s.tpPrice - s.entryPrice);
    if (sl > 1e-6) {
      total += tp / sl;
      count++;
    }
  }
  return count > 0 ? total / count : 0;
}

function scoreLiveSignalConfidence(
  sig: SignalRecord,
  tf: Timeframe,
  active: SignalRunResult,
  htfTrends: Partial<Record<Timeframe, TrendBias>>,
  recent: { recentWinRate: number; recentNetProfit: number; recentSampleSize: number; lossStreak: number },
  candles: Candle[]
): { score: number; htfAligned: boolean; reasons: string[] } {
  const reasons: string[] = [];
  let score = 0;

  // 1. Higher-Timeframe Trend Alignment (up to 32 pts)
  const higherTfs = HIGHER_TFS[tf];
  const wantBias: TrendBias = sig.direction === 'BUY' ? 'BULLISH' : 'BEARISH';
  const opposeBias: TrendBias = sig.direction === 'BUY' ? 'BEARISH' : 'BULLISH';

  let alignedCount = 0;
  let opposedCount = 0;
  const alignedLabels: string[] = [];
  const opposedLabels: string[] = [];

  for (const htf of higherTfs) {
    const t = htfTrends[htf] ?? 'NEUTRAL';
    if (t === wantBias) {
      alignedCount++;
      alignedLabels.push(htf.toUpperCase());
    } else if (t === opposeBias) {
      opposedCount++;
      opposedLabels.push(htf.toUpperCase());
    }
  }

  const htfAligned = opposedCount === 0 && (alignedCount > 0 || higherTfs.every((h) => (htfTrends[h] ?? 'NEUTRAL') === 'NEUTRAL'));
  if (alignedCount === higherTfs.length && alignedCount > 0) {
    score += 32;
    reasons.push(`HTF ${alignedLabels.join('+')} trend aligned`);
  } else if (alignedCount > 0 && opposedCount === 0) {
    score += 24;
    reasons.push(`HTF ${alignedLabels.join('+')} supportive`);
  } else if (opposedCount === 0) {
    score += 14;
    reasons.push('HTF neutral (no counter-trend)');
  } else {
    score += 0;
    reasons.push(`Counter to ${opposedLabels.join('+')} trend`);
  }

  // 2. Proven Positive-R:R Strategy Edge (up to 28 pts)
  const { winRate, profitFactor, netProfit } = active.metrics;
  const wrPts = Math.max(0, Math.min(14, ((winRate - 45) / 22) * 14));
  const pfPts = Math.max(0, Math.min(10, ((Math.min(profitFactor, 3.2) - 1.1) / 1.4) * 10));
  const netPts = netProfit > 0 ? 4 : 0;
  score += wrPts + pfPts + netPts;
  if (winRate >= 58 && profitFactor >= 1.5) {
    reasons.push(`${winRate.toFixed(0)}% WR · PF ${profitFactor.toFixed(2)}`);
  }

  // 3. Live Recent Momentum & Loss-Streak Shield (up to 25 pts)
  const recWrPts =
    recent.recentSampleSize >= 3
      ? Math.max(0, Math.min(12, ((recent.recentWinRate - 40) / 35) * 12))
      : 6;
  const recNetPts = recent.recentNetProfit > 0 ? 6 : 0;
  const streakPts = recent.lossStreak === 0 ? 7 : recent.lossStreak === 1 ? 3 : 0;
  score += recWrPts + recNetPts + streakPts;

  if (recent.lossStreak >= 2) {
    reasons.push(`Cold streak shield (${recent.lossStreak} recent losses)`);
  } else if (recent.recentSampleSize >= 4 && recent.recentWinRate >= 60) {
    reasons.push(`Hot last ${recent.recentSampleSize} (${recent.recentWinRate.toFixed(0)}% WR)`);
  }

  // 4. Positive R:R + Gold Liquidity Session + Bar Conviction (up to 15 pts)
  const slDist = Math.abs(sig.entryPrice - sig.slPrice);
  const tpDist = Math.abs(sig.tpPrice - sig.entryPrice);
  const rr = slDist > 1e-6 ? tpDist / slDist : 0;
  if (rr >= 1.06) {
    score += 6;
    reasons.push(`Positive ${rr.toFixed(2)}:1 R:R`);
  }

  const refTimeMs = (candles[candles.length - 1]?.time ?? Math.floor(Date.now() / 1000)) * 1000;
  const utcHour = new Date(refTimeMs).getUTCHours();
  const inPrimeLiquidity = utcHour >= 7 && utcHour <= 20;
  if (inPrimeLiquidity) {
    score += 5;
    reasons.push('Prime London/NY liquidity');
  } else {
    score += 2;
  }

  // Closed trigger bar body strength check
  const triggerBar = candles[Math.max(0, Math.min(candles.length - 2, sig.entryBar - 1))];
  if (triggerBar) {
    const range = Math.max(1e-6, triggerBar.high - triggerBar.low);
    const bodyRatio = Math.abs(triggerBar.close - triggerBar.open) / range;
    const bodyMatchesDir =
      (sig.direction === 'BUY' && triggerBar.close >= triggerBar.open) ||
      (sig.direction === 'SELL' && triggerBar.close <= triggerBar.open);
    if (bodyMatchesDir && bodyRatio >= 0.42) {
      score += 4;
    } else if (bodyRatio >= 0.3) {
      score += 2;
    }
  }

  const finalScore = Math.max(0, Math.min(99, Math.round(score)));
  return { score: finalScore, htfAligned, reasons: reasons.slice(0, 4) };
}

export interface RankedTimeframeBundle {
  snapshot: SmartRadarSnapshot;
  resultsByTf: Partial<Record<Timeframe, SignalRunResult>>;
}

/**
 * Evaluates all available XAU/USD timeframes simultaneously, ranks the highest overall
 * money-making timeframes, and detects the highest-confidence live winning trade candidate.
 */
export function evaluateSmartMultiTimeframeRadar(
  candlesByTf: Partial<Record<Timeframe, Candle[]>>,
  baseSettings: SignalUserSettings,
  minConfidence = 72,
  liveLockedExits?: Record<string, LockedLiveExit>,
  lookback: LookbackWindow = 'all'
): RankedTimeframeBundle {
  const clampedMinConf = Math.max(55, Math.min(92, Math.round(minConfidence)));
  const htfTrends: Partial<Record<Timeframe, TrendBias>> = {};

  for (const tf of SCAN_TIMEFRAMES) {
    const c = candlesByTf[tf];
    if (c && c.length >= 60) {
      htfTrends[tf] = computeClosedBarTrend(c);
    } else {
      htfTrends[tf] = 'NEUTRAL';
    }
  }

  const rankings: SmartTimeframeRank[] = [];
  const resultsByTf: Partial<Record<Timeframe, SignalRunResult>> = {};

  const scanSettings: SignalUserSettings = {
    ...baseSettings,
    engineId: 'auto_best',
  };

  // Scale minimum sample & caps cleanly to match the selected History Period (1W / 1M / 2M / 3M / All)
  const minTradesThreshold: Record<LookbackWindow, number> = {
    '1w': 2,
    '1m': 3,
    '2m': 5,
    '3m': 6,
    all: 10,
  };
  const netRCapByLookback: Record<LookbackWindow, number> = {
    '1w': 10,
    '1m': 25,
    '2m': 45,
    '3m': 55,
    all: 70,
  };
  const velocityCapByLookback: Record<LookbackWindow, number> = {
    '1w': 25,
    '1m': 75,
    '2m': 140,
    '3m': 190,
    all: 250,
  };
  const minTradesReq = minTradesThreshold[lookback];
  const netRCap = netRCapByLookback[lookback];
  const velocityCap = velocityCapByLookback[lookback];

  for (const tf of SCAN_TIMEFRAMES) {
    const candles = candlesByTf[tf];
    if (!candles || candles.length < 60) continue;

    const evaluated = evaluateAllSignalEngines(candles, scanSettings, tf, {
      liveLockedExits,
    });
    // Slice each timeframe strictly to the selected History Period (1W / 1M / 2M / 3M / All)
    // WITHOUT disturbing full-history EMA/ATR/VWAP indicator warmups!
    const active = sliceSignalRunByLookback(evaluated.active, candles, lookback, scanSettings);
    resultsByTf[tf] = active;

    const { winRate, profitFactor, netProfit } = active.metrics;
    const totalTrades = active.signals.length;
    const avgRr = computeAvgRr(active.signals);
    const recent = evaluateRecentRegime(active.signals);

    // Pure balance-independent R-multiple edge over the selected History Period
    let grossWinR = 0;
    let grossLossR = 0;
    for (const s of active.signals) {
      if (s.rMultiple > 0) grossWinR += s.rMultiple;
      else if (s.rMultiple < 0) grossLossR += Math.abs(s.rMultiple);
    }
    const netR = grossWinR - grossLossR;
    const rPf = grossLossR > 0 ? grossWinR / grossLossR : grossWinR > 0 ? 9.99 : 0;

    // Composite Money-Making Power Score (0–100) evaluated strictly inside the selected History Period
    let moneyScore = 0;
    if (totalTrades >= minTradesReq && netR > 0 && rPf > 1.04) {
      // 1. Total Money-Making Output inside the selected period (up to 44 pts)
      const totalEarningsPts = Math.max(0, Math.min(44, (netR / netRCap) * 44));
      // 2. Profit Factor Quality (up to 22 pts — capped at 2.4 so tiny-sample outliers can't hijack #1)
      const pfPts = Math.max(0, Math.min(22, ((Math.min(rPf, 2.4) - 1.0) / 1.15) * 22));
      // 3. Active Trade Velocity inside the selected period (up to 16 pts)
      const tradeVelocityPts = Math.max(
        0,
        Math.min(16, (Math.min(totalTrades, velocityCap) / velocityCap) * 16)
      );
      // 4. Recent Last-10 Live Momentum (up to 12 pts)
      const recentPts =
        recent.recentSampleSize >= 3
          ? Math.max(0, Math.min(12, ((recent.recentWinRate - 30) / 50) * 8 + (recent.recentNetProfit > 0 ? 4 : 0)))
          : 4;
      const activityBonus = TF_ACTIVITY_BONUS[tf];
      const streakPenalty = recent.lossStreak >= 2 ? 14 : recent.lossStreak === 1 ? 4 : 0;
      // Only penalize 1D's multi-year calendar mismatch in "All" mode; on 1W/1M/2M/3M all TFs share the exact same calendar window
      const slowDailyPenalty = lookback === 'all' && tf === '1d' && totalTrades < 120 ? 18 : 0;

      moneyScore = Math.max(
        5,
        Math.min(
          99,
          Math.round(
            totalEarningsPts +
              pfPts +
              tradeVelocityPts +
              recentPts +
              activityBonus -
              streakPenalty -
              slowDailyPenalty
          )
        )
      );
    } else if (totalTrades > 0 && netProfit > 0) {
      moneyScore = 20;
    } else {
      moneyScore = 5;
    }

    const liveSig = active.activeSignal;
    let liveConfidence = 0;
    let htfAligned = false;
    let confidenceReasons: string[] = [];
    let qualifiesForAutoTrade = false;
    let rejectReason: string | null = null;

    const refSig = liveSig ?? active.latestDisplaySignal;
    if (refSig) {
      const conf = scoreLiveSignalConfidence(refSig, tf, active, htfTrends, recent, candles);
      liveConfidence = conf.score;
      htfAligned = conf.htfAligned;
      confidenceReasons = conf.reasons;
    }

    if (liveSig) {
      if (netProfit <= 0 || profitFactor < 1.25) {
        rejectReason = 'Strategy profit factor below 1.25';
      } else if (winRate < 50) {
        rejectReason = 'Win rate below 50% threshold';
      } else if (recent.lossStreak >= 2) {
        rejectReason = `Loss-streak shield active (${recent.lossStreak} consecutive losses)`;
      } else if (!htfAligned) {
        rejectReason = 'Blocked: counter to higher-timeframe trend';
      } else if (liveConfidence < clampedMinConf) {
        rejectReason = `Confidence ${liveConfidence}% below ${clampedMinConf}% gate`;
      } else {
        qualifiesForAutoTrade = true;
      }
    }

    rankings.push({
      timeframe: tf,
      engineId: active.engineId,
      engineName: active.engineName,
      winRate,
      profitFactor,
      netProfit,
      totalTrades,
      avgRr,
      recentWinRate: recent.recentWinRate,
      recentNetProfit: recent.recentNetProfit,
      recentSampleSize: recent.recentSampleSize,
      lossStreak: recent.lossStreak,
      htfTrend: htfTrends[tf] ?? 'NEUTRAL',
      moneyPowerScore: moneyScore,
      hasLiveSignal: Boolean(liveSig),
      liveSignalId: liveSig?.id ?? null,
      liveSignalDirection: liveSig?.direction ?? null,
      liveSignalEntry: liveSig?.entryPrice ?? null,
      liveSignalTp: liveSig?.tpPrice ?? null,
      liveSignalSl: liveSig?.slPrice ?? null,
      liveConfidence,
      htfAligned,
      confidenceReasons,
      qualifiesForAutoTrade,
      rejectReason,
    });
  }

  rankings.sort((a, b) => {
    const aPos = a.netProfit > 0 && a.totalTrades > 0 ? 1 : 0;
    const bPos = b.netProfit > 0 && b.totalTrades > 0 ? 1 : 0;
    if (bPos !== aPos) return bPos - aPos;
    if (b.netProfit !== a.netProfit) return b.netProfit - a.netProfit;
    if (b.profitFactor !== a.profitFactor) return b.profitFactor - a.profitFactor;
    return b.moneyPowerScore - a.moneyPowerScore;
  });

  const best = rankings[0];
  const bestMoneyTimeframe: Timeframe = best?.timeframe ?? '1h';
  const bestMoneyEngineName = best?.engineName ?? 'Prime Squeeze Breakout';

  // Pick the highest-confidence qualified LIVE trade candidate across ALL profitable timeframes
  const liveCandidates = rankings
    .filter((r) => r.qualifiesForAutoTrade && r.hasLiveSignal)
    .sort((a, b) => {
      const scoreA = a.liveConfidence * 1.45 + a.moneyPowerScore;
      const scoreB = b.liveConfidence * 1.45 + b.moneyPowerScore;
      return scoreB - scoreA;
    });

  const activeTradeCandidate = liveCandidates[0] ?? null;
  const recommendedTimeframe = activeTradeCandidate ? activeTradeCandidate.timeframe : bestMoneyTimeframe;
  const recommendedReason = activeTradeCandidate
    ? `Live ${activeTradeCandidate.liveSignalDirection} on ${activeTradeCandidate.timeframe.toUpperCase()} (${activeTradeCandidate.liveConfidence}% confidence · ${activeTradeCandidate.winRate.toFixed(0)}% WR · PF ${activeTradeCandidate.profitFactor.toFixed(2)})`
    : `#1 Best Overall Money-Maker: ${bestMoneyTimeframe.toUpperCase()} · ${bestMoneyEngineName} (${best ? `${best.winRate.toFixed(1)}% WR · PF ${best.profitFactor.toFixed(2)} · +$${best.netProfit.toFixed(0)}` : 'Live'})`;

  return {
    snapshot: {
      updatedAt: Date.now(),
      rrMode: baseSettings.rrMode,
      lookback,
      minConfidence: clampedMinConf,
      bestMoneyTimeframe,
      bestMoneyEngineName,
      activeTradeCandidate,
      recommendedTimeframe,
      recommendedReason,
      rankings,
    },
    resultsByTf,
  };
}

import {
  Candle,
  ConcreteEngineId,
  EquityPoint,
  IndicatorPoint,
  LookbackWindow,
  MarketConditionStat,
  RrMode,
  SessionStats,
  SignalDeskMetrics,
  SignalEngineId,
  SignalRecord,
  SignalRunResult,
  SignalStrategyDef,
  Timeframe,
  Weekday,
} from '../types/strategy';

export interface SignalUserSettings {
  startingBalance: number;
  riskPercent: number;
  lotSizingMode?: 'auto_risk' | 'manual_lot';
  manualLotSize?: number;
  skipNewsSpikes: boolean;
  skipWeekends?: boolean;
  autoCompound: boolean;
  engineId: SignalEngineId;
  rrMode: RrMode;
}

const NY_WEEKEND_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  hour: '2-digit',
  hourCycle: 'h23',
});

/**
 * Global Forex Spot Gold (XAU/USD) market weekend closure window:
 * Friday 17:00 New York (EST/EDT) through Sunday 18:00 New York (EST/EDT).
 */
export function isGoldWeekendClosed(weekday: Weekday, nyHour: number): boolean {
  if (weekday === 'Sat') return true;
  if (weekday === 'Fri' && nyHour >= 17) return true;
  if (weekday === 'Sun' && nyHour < 18) return true;
  return false;
}

export function isGoldWeekendClosedAt(timestampMs: number): boolean {
  const parts = NY_WEEKEND_FMT.formatToParts(new Date(timestampMs));
  let weekday: Weekday = 'Mon';
  let nyHour = 0;
  for (const p of parts) {
    if (p.type === 'weekday') weekday = p.value.slice(0, 3) as Weekday;
    if (p.type === 'hour') nyHour = parseInt(p.value, 10) % 24;
  }
  return isGoldWeekendClosed(weekday, nyHour);
}

// EVERY strategy strictly enforces POSITIVE Risk:Reward (TP > SL, >= 1.06:1 ALWAYS — never negative R:R!)
// highWr* = Max Win Rate (1.06:1–1.15:1 Positive R:R) · positive* = Extended Target (1.55:1–1.85:1 Positive R:R)
export const SIGNAL_STRATEGIES: SignalStrategyDef[] = [
  {
    id: 'vwap_momentum_rider',
    name: 'Prime VWAP Momentum Rider',
    tagline: 'High-frequency London/NY trend continuation scalps riding sloping 20/50/200 stacks above/below Daily VWAP',
    positiveTpAtrMult: 2.64,
    positiveSlAtrMult: 1.65,
    highWrTpAtrMult: 1.77,
    highWrSlAtrMult: 1.65,
  },
  {
    id: 'supertrend_pullback_scalp',
    name: 'Supertrend Momentum Pullback',
    tagline: 'Active high-volume Supertrend pullback reversals aligned with 20/50 EMA structure and Daily VWAP',
    positiveTpAtrMult: 2.64,
    positiveSlAtrMult: 1.65,
    highWrTpAtrMult: 1.77,
    highWrSlAtrMult: 1.65,
  },
  {
    id: 'prime_squeeze_breakout',
    name: 'Prime Squeeze Breakout',
    tagline: 'Captures London/NY volatility squeeze breakouts above 20-bar highs/lows in aligned 20/50/200 Gold trends',
    positiveTpAtrMult: 2.75,
    positiveSlAtrMult: 1.75,
    highWrTpAtrMult: 1.88,
    highWrSlAtrMult: 1.75,
  },
  {
    id: 'session_vwap_reclaim',
    name: 'Session VWAP Reclaim',
    tagline: 'Enters London/NY Daily VWAP reclaims aligned with strong rising or falling 20/50/200 macro Gold structure',
    positiveTpAtrMult: 2.65,
    positiveSlAtrMult: 1.70,
    highWrTpAtrMult: 1.82,
    highWrSlAtrMult: 1.70,
  },
  {
    id: 'nr4_trend_breakout',
    name: 'NR4 Compression Breakout',
    tagline: 'Trades tight inside-bar compression breakouts in steep 20/50/200 trends with strong closing delta',
    positiveTpAtrMult: 2.60,
    positiveSlAtrMult: 1.65,
    highWrTpAtrMult: 1.76,
    highWrSlAtrMult: 1.65,
  },
  {
    id: 'three_bar_reclaim',
    name: 'Three-Bar Trend Reclaim',
    tagline: 'Enters after 2 consecutive pullback bars inside a sloping trend are reclaimed by a strong engulfing close',
    positiveTpAtrMult: 2.60,
    positiveSlAtrMult: 1.65,
    highWrTpAtrMult: 1.76,
    highWrSlAtrMult: 1.65,
  },
  {
    id: 'macro_rsi_sniper',
    name: 'Macro Trend RSI Sniper',
    tagline: 'Catches deep RSI curls inside confirmed EMA 200 macro Gold trends with engulfing close confirmation',
    positiveTpAtrMult: 2.85,
    positiveSlAtrMult: 1.80,
    highWrTpAtrMult: 1.92,
    highWrSlAtrMult: 1.80,
  },
  {
    id: 'confluence_pullback_sniper',
    name: 'Confluence Pullback Sniper',
    tagline: 'Ultra-selective London/NY trend pullback engulfing above/below Daily VWAP & 20/50/200 stack',
    positiveTpAtrMult: 2.60,
    positiveSlAtrMult: 1.65,
    highWrTpAtrMult: 1.76,
    highWrSlAtrMult: 1.65,
  },
  {
    id: 'ema50_institutional_touch',
    name: 'EMA 50 Institutional Touch',
    tagline: 'Enters clean pullbacks to a sloping 50 EMA inside strong 20/50/200 Gold trends',
    positiveTpAtrMult: 2.55,
    positiveSlAtrMult: 1.60,
    highWrTpAtrMult: 1.72,
    highWrSlAtrMult: 1.60,
  },
  {
    id: 'liquidity_sweep_reclaim',
    name: 'Liquidity Sweep Reclaim',
    tagline: 'Captures institutional stop-hunts below 10-bar lows or above 10-bar highs that reclaim trend',
    positiveTpAtrMult: 2.55,
    positiveSlAtrMult: 1.60,
    highWrTpAtrMult: 1.72,
    highWrSlAtrMult: 1.60,
  },
  {
    id: 'supertrend_precision',
    name: 'Supertrend Flip Precision',
    tagline: 'Trades confirmed ATR Supertrend trend reversals aligned with 50 EMA structure and closing momentum',
    positiveTpAtrMult: 2.65,
    positiveSlAtrMult: 1.65,
    highWrTpAtrMult: 1.78,
    highWrSlAtrMult: 1.65,
  },
  {
    id: 'fvg_precision_fill',
    name: 'FVG Institutional Momentum',
    tagline: 'Follows strong Fair Value Gap impulses aligned with 20/50/200 trend and Daily VWAP bias',
    positiveTpAtrMult: 2.65,
    positiveSlAtrMult: 1.65,
    highWrTpAtrMult: 1.78,
    highWrSlAtrMult: 1.65,
  },
  {
    id: 'vwap_precision_scalp',
    name: 'VWAP Precision Scalp',
    tagline: 'Catches high-probability Gold bounces off Daily VWAP with volume surge and full EMA stack alignment',
    positiveTpAtrMult: 2.55,
    positiveSlAtrMult: 1.60,
    highWrTpAtrMult: 1.72,
    highWrSlAtrMult: 1.60,
  },
  {
    id: 'bb_extreme_snapback',
    name: 'Bollinger Extreme Snapback',
    tagline: 'Targets sharp snapbacks after price stretches outside the outer Bollinger band with RSI exhaustion',
    positiveTpAtrMult: 2.50,
    positiveSlAtrMult: 1.55,
    highWrTpAtrMult: 1.68,
    highWrSlAtrMult: 1.55,
  },
  {
    id: 'trend_rsi_reclaim',
    name: 'Trend RSI Dip Reclaim',
    tagline: 'Enters oversold RSI curls in confirmed Gold uptrends and overbought turns in confirmed downtrends',
    positiveTpAtrMult: 2.60,
    positiveSlAtrMult: 1.65,
    highWrTpAtrMult: 1.76,
    highWrSlAtrMult: 1.65,
  },
  {
    id: 'gold_momentum_scalp',
    name: 'Gold Breakout Precision',
    tagline: 'Harvests high-volume 20-bar breakout impulses inside strong aligned 20/50/200 Gold trends',
    positiveTpAtrMult: 2.75,
    positiveSlAtrMult: 1.70,
    highWrTpAtrMult: 1.84,
    highWrSlAtrMult: 1.70,
  },
];

export function computeGoldIndicators(
  candles: Candle[],
  skipNewsSpikes: boolean
): IndicatorPoint[] {
  const n = candles.length;
  const out: IndicatorPoint[] = new Array(n);

  const atrArr = new Float64Array(n);
  const bbWidthArr = new Float64Array(n);

  let ema20 = candles[0]?.close ?? 3500;
  let ema50 = candles[0]?.close ?? 3500;
  let ema200 = candles[0]?.close ?? 3500;
  const k20 = 2 / 21;
  const k50 = 2 / 51;
  const k200 = 2 / 201;

  let avgGain = 0;
  let avgLoss = 0;

  let cumPV = 0;
  let cumV = 0;
  let lastDay = -1;

  let stUpper = 0;
  let stLower = 0;
  let stDir: 1 | -1 = 1;

  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const prevClose = i > 0 ? candles[i - 1].close : c.open;
    const tr = Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));

    if (i === 0) atrArr[i] = tr;
    else if (i < 14) atrArr[i] = (atrArr[i - 1] * i + tr) / (i + 1);
    else atrArr[i] = (atrArr[i - 1] * 13 + tr) / 14;

    const diff = i > 0 ? c.close - prevClose : 0;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    if (i <= 14) {
      avgGain = (avgGain * i + gain) / (i + 1);
      avgLoss = (avgLoss * i + loss) / (i + 1);
    } else {
      avgGain = (avgGain * 13 + gain) / 14;
      avgLoss = (avgLoss * 13 + loss) / 14;
    }
    const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
    const rsi14 = 100 - 100 / (1 + rs);

    let atrSum = 0;
    const atrWin = Math.min(i + 1, 50);
    for (let j = i - atrWin + 1; j <= i; j++) atrSum += atrArr[j];
    const atrSma = atrSum / atrWin;
    const atrRatio = atrSma > 0 ? atrArr[i] / atrSma : 1;

    // Bollinger Bands (20, 2)
    const bbWin = Math.min(i + 1, 20);
    let closeSum = 0;
    for (let j = i - bbWin + 1; j <= i; j++) closeSum += candles[j].close;
    const bbMid = closeSum / bbWin;
    let sqSum = 0;
    for (let j = i - bbWin + 1; j <= i; j++) sqSum += (candles[j].close - bbMid) ** 2;
    const bbStd = Math.sqrt(sqSum / bbWin);
    const bbUpper = bbMid + bbStd * 2;
    const bbLower = bbMid - bbStd * 2;
    const bbWidth = bbMid > 0 ? (bbUpper - bbLower) / bbMid : 0;
    bbWidthArr[i] = bbWidth;

    let bbWSum = 0;
    const bbWWin = Math.min(i + 1, 50);
    for (let j = i - bbWWin + 1; j <= i; j++) bbWSum += bbWidthArr[j];
    const bbWidthAvg = bbWSum / bbWWin;
    const bbWidthRatio = bbWidthAvg > 0 ? bbWidth / bbWidthAvg : 1;

    // Prior 20-bar Donchian High/Low (strictly prior bars to prevent any lookahead)
    let donHigh = -Infinity;
    let donLow = Infinity;
    const donStart = Math.max(0, i - 20);
    for (let j = donStart; j < i; j++) {
      if (candles[j].high > donHigh) donHigh = candles[j].high;
      if (candles[j].low < donLow) donLow = candles[j].low;
    }
    if (donHigh === -Infinity) {
      donHigh = c.high;
      donLow = c.low;
    }

    // ATR Supertrend (mult = 2.6)
    const hl2 = (c.high + c.low) / 2;
    const basicUpper = hl2 + 2.6 * atrArr[i];
    const basicLower = hl2 - 2.6 * atrArr[i];
    if (i === 0) {
      stUpper = basicUpper;
      stLower = basicLower;
      stDir = 1;
    } else {
      stUpper = basicUpper < stUpper || prevClose > stUpper ? basicUpper : stUpper;
      stLower = basicLower > stLower || prevClose < stLower ? basicLower : stLower;
      if (stDir === -1 && c.close > stUpper) stDir = 1;
      else if (stDir === 1 && c.close < stLower) stDir = -1;
    }

    let volSum = 0;
    const volWin = Math.min(i + 1, 20);
    for (let j = i - volWin + 1; j <= i; j++) volSum += candles[j].volume;
    const volSma = volSum / volWin;
    const rvol = volSma > 0 ? c.volume / volSma : 1;

    const dayIdx = Math.floor(c.time / 86_400_000);
    if (dayIdx !== lastDay) {
      cumPV = 0;
      cumV = 0;
      lastDay = dayIdx;
    }
    const typical = (c.high + c.low + c.close) / 3;
    cumPV += typical * c.volume;
    cumV += c.volume;
    const vwap = cumV > 0 ? cumPV / cumV : c.close;

    ema20 = c.close * k20 + ema20 * (1 - k20);
    ema50 = c.close * k50 + ema50 * (1 - k50);
    ema200 = c.close * k200 + ema200 * (1 - k200);

    const range = Math.max(c.high - c.low, 0.01);
    const deltaPressure = ((c.close - c.low) - (c.high - c.close)) / range;

    const barRange = c.high - c.low;
    const volatilityBlocked =
      skipNewsSpikes && (atrRatio > 2.25 || barRange > 3.4 * atrArr[i]);
    const newsBlocked = skipNewsSpikes && c.isNewsWindow;

    out[i] = {
      atr: atrArr[i],
      atrSma,
      atrRatio,
      vwap,
      ema20,
      ema50,
      ema200,
      rsi14,
      bbUpper,
      bbLower,
      bbMid,
      bbWidthRatio,
      donchianHigh20: donHigh,
      donchianLow20: donLow,
      supertrendDir: stDir,
      rvol,
      deltaPressure,
      volatilityBlocked,
      newsBlocked,
    };
  }

  return out;
}

export interface LockedLiveExit {
  outcome: 'WIN' | 'LOSS';
  exitPrice: number;
  exitTime: number;
}

export function runSingleSignalEngine(
  candles: Candle[],
  def: SignalStrategyDef,
  settings: SignalUserSettings,
  timeframe: Timeframe,
  sharedIndicators?: IndicatorPoint[],
  liveLockedExits?: Record<string, LockedLiveExit>
): SignalRunResult {
  const indicators = sharedIndicators ?? computeGoldIndicators(candles, settings.skipNewsSpikes);
  const isIntraday =
    timeframe === '1m' || timeframe === '5m' || timeframe === '15m' || timeframe === '30m';

  const signals: SignalRecord[] = [];
  const equityCurve: EquityPoint[] = [];

  let equity = settings.startingBalance;
  let peakEquity = equity;
  let maxDdDollars = 0;
  let maxDdPct = 0;

  let currentDay = -1;
  let consecutiveLosses = 0;
  let dailyLocked = false;
  let spikesAvoided = 0;
  let lastExitBar = -10;

  interface OpenPos {
    direction: 'BUY' | 'SELL';
    entryBar: number;
    entryTime: number;
    weekday: Candle['weekday'];
    session: Candle['session'];
    entryPrice: number;
    tpPrice: number;
    slPrice: number;
    positionSizeOz: number;
    riskDollars: number;
    equityBefore: number;
    feesCost: number;
    reasons: string[];
  }

  let openPos: OpenPos | null = null;
  let seq = 1;

  let exactGrossProfit = 0;
  let exactGrossLoss = 0;

  const spreadCostPerOz = 0.06; // Realistic tight Gold broker spread + fee

  const isManualLots = settings.lotSizingMode === 'manual_lot';

  function sizeOz(slDist: number): { oz: number; lots: number; riskDollars: number } {
    const safeDist = Math.max(slDist, 0.35);
    if (isManualLots) {
      const rawManual = Number(settings.manualLotSize);
      const safeManual = Number.isFinite(rawManual) ? rawManual : 0.01;
      const lots = Math.max(0.01, Math.min(50, Math.round(safeManual * 100) / 100));
      const oz = lots * 100;
      return { oz, lots, riskDollars: oz * safeDist };
    }
    // Real XAU/USD broker contract: 1.00 lot = 100 oz, strict 0.01-lot minimum (1 oz = $1 per $1 move)
    const baseCap = settings.autoCompound ? Math.max(0, equity) : Math.max(0, settings.startingBalance);
    const targetRiskDollars = baseCap * (settings.riskPercent / 100);
    const rawLots = targetRiskDollars / (safeDist * 100);
    const lots = Math.max(0.01, Math.min(50, Math.round(rawLots * 100) / 100));
    const oz = lots * 100;
    return { oz, lots: Number(lots.toFixed(2)), riskDollars: oz * safeDist };
  }

  function openNewPosition(
    barIdx: number,
    c: Candle,
    dir: 'BUY' | 'SELL',
    entryPrice: number,
    tpPrice: number,
    slPrice: number,
    reasons: string[]
  ): OpenPos {
    const cleanEntry = Number(entryPrice.toFixed(2));
    const cleanTp = Number(tpPrice.toFixed(2));
    const cleanSl = Number(slPrice.toFixed(2));
    const slDist = Math.abs(cleanEntry - cleanSl);
    const { oz, riskDollars } = sizeOz(slDist);
    return {
      direction: dir,
      entryBar: barIdx,
      entryTime: c.time,
      weekday: c.weekday,
      session: c.session,
      entryPrice: cleanEntry,
      tpPrice: cleanTp,
      slPrice: cleanSl,
      positionSizeOz: oz,
      riskDollars,
      equityBefore: equity,
      feesCost: spreadCostPerOz * oz,
      reasons,
    };
  }

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];

    const dayIdx = Math.floor(c.time / 86_400_000);
    if (dayIdx !== currentDay) {
      currentDay = dayIdx;
      consecutiveLosses = 0;
      dailyLocked = false;
    }

    // 1. ZERO-REPAINT ENTRY: Strictly confirmed on CLOSED bar (sigBar = i - 1), executed at bar i's IMMUTABLE OPEN!
    // Never inspects candles[i].close / high / low / volume or indicators[i], so the live forming candle NEVER repaints entries!
    const sigBar = i - 1;
    if (!openPos && sigBar > 55 && i - lastExitBar >= 2 && !dailyLocked) {
      const sc = candles[sigBar];
      const sc1 = candles[sigBar - 1];
      const sc2 = candles[sigBar - 2];
      const sind = indicators[sigBar];
      const sindPrev = indicators[sigBar - 1];

      const blockedNews = isIntraday && sind.newsBlocked;
      const blockedVol = sind.volatilityBlocked;
      const skipWeekendsEnabled = settings.skipWeekends !== false;
      const blockedWeekend =
        skipWeekendsEnabled &&
        (isIntraday
          ? isGoldWeekendClosed(c.weekday, c.nyHour) || isGoldWeekendClosed(sc.weekday, sc.nyHour)
          : c.weekday === 'Sat' || c.weekday === 'Sun');

      if (blockedWeekend) {
        // Gold Forex market is closed over the weekend (Fri 17:00 – Sun 18:00 NY)
        continue;
      }

      let dir: 'BUY' | 'SELL' | null = null;
      const reasons: string[] = [];

      const sindPrev2 = indicators[sigBar - 2];
      const sindPrev5 = indicators[sigBar - 5];
      const sindPrev10 = indicators[sigBar - 10];
      const sindPrev15 = indicators[sigBar - 15];
      const isPrimeSession =
        timeframe === '1d' ||
        timeframe === '4h' ||
        sc.session === 'LONDON' ||
        sc.session === 'NY_OPEN' ||
        sc.session === 'NY_PM';

      if (def.id === 'prime_squeeze_breakout') {
        const wasSqueezed =
          sindPrev.bbWidthRatio < 0.75 || (sindPrev2 && sindPrev2.bbWidthRatio < 0.75);
        if (
          isPrimeSession &&
          wasSqueezed &&
          sc.close > sind.donchianHigh20 &&
          sc.close > sind.bbUpper &&
          sc.close > sc.open &&
          sind.ema20 > sind.ema50 &&
          sind.ema50 > sind.ema200 &&
          sind.deltaPressure >= 0.55 &&
          sind.rsi14 < 72
        ) {
          dir = 'BUY';
          reasons.push('Volatility Squeeze Breakout', '20-Bar High & 20/50/200 Aligned');
        } else if (
          isPrimeSession &&
          wasSqueezed &&
          sc.close < sind.donchianLow20 &&
          sc.close < sind.bbLower &&
          sc.close < sc.open &&
          sind.ema20 < sind.ema50 &&
          sind.ema50 < sind.ema200 &&
          sind.deltaPressure <= -0.55 &&
          sind.rsi14 > 28
        ) {
          dir = 'SELL';
          reasons.push('Volatility Squeeze Breakdown', '20-Bar Low & 20/50/200 Aligned');
        }
      } else if (def.id === 'session_vwap_reclaim') {
        if (
          isPrimeSession &&
          sindPrev10 &&
          sind.ema20 > sind.ema50 &&
          sind.ema50 > sind.ema200 &&
          sind.ema200 > sindPrev10.ema200 &&
          sc1.close < sindPrev.vwap &&
          sc.close > sind.vwap &&
          sc.close > sc.open &&
          sind.deltaPressure >= 0.5 &&
          sind.rsi14 >= 48 &&
          sind.rsi14 <= 68
        ) {
          dir = 'BUY';
          reasons.push('Prime Session VWAP Reclaim', 'Rising 20/50/200 Macro Trend');
        } else if (
          isPrimeSession &&
          sindPrev10 &&
          sind.ema20 < sind.ema50 &&
          sind.ema50 < sind.ema200 &&
          sind.ema200 < sindPrev10.ema200 &&
          sc1.close > sindPrev.vwap &&
          sc.close < sind.vwap &&
          sc.close < sc.open &&
          sind.deltaPressure <= -0.5 &&
          sind.rsi14 <= 52 &&
          sind.rsi14 >= 32
        ) {
          dir = 'SELL';
          reasons.push('Prime Session VWAP Reject', 'Falling 20/50/200 Macro Trend');
        }
      } else if (def.id === 'nr4_trend_breakout') {
        const insideRange = sc1.high - sc1.low;
        const isInsideCompressed =
          sc1.high <= sc2.high && sc1.low >= sc2.low && insideRange <= sind.atr * 0.85;
        if (
          isInsideCompressed &&
          sindPrev5 &&
          sind.ema20 > sind.ema50 &&
          sind.ema50 > sind.ema200 &&
          sind.ema50 > sindPrev5.ema50 &&
          sc.close > sc2.high &&
          sc.close > sc.open &&
          sind.deltaPressure >= 0.55 &&
          sind.rsi14 < 70
        ) {
          dir = 'BUY';
          reasons.push('Inside-Bar Compression Breakout', 'Sloping 20/50/200 Uptrend');
        } else if (
          isInsideCompressed &&
          sindPrev5 &&
          sind.ema20 < sind.ema50 &&
          sind.ema50 < sind.ema200 &&
          sind.ema50 < sindPrev5.ema50 &&
          sc.close < sc2.low &&
          sc.close < sc.open &&
          sind.deltaPressure <= -0.55 &&
          sind.rsi14 > 30
        ) {
          dir = 'SELL';
          reasons.push('Inside-Bar Compression Breakdown', 'Sloping 20/50/200 Downtrend');
        }
      } else if (def.id === 'three_bar_reclaim') {
        if (
          isPrimeSession &&
          sindPrev5 &&
          sind.ema20 > sind.ema50 &&
          sind.ema50 > sind.ema200 &&
          sind.ema20 > sindPrev5.ema20 &&
          sc2.close < sc2.open &&
          sc1.close < sc1.open &&
          sc.close > sc.open &&
          sc.close > sc1.high &&
          sc.close > sind.ema20 &&
          sind.deltaPressure >= 0.5 &&
          sind.rsi14 < 66
        ) {
          dir = 'BUY';
          reasons.push('2-Bar Pullback Engulfing Reclaim', 'Confirmed Uptrend Continuation');
        } else if (
          isPrimeSession &&
          sindPrev5 &&
          sind.ema20 < sind.ema50 &&
          sind.ema50 < sind.ema200 &&
          sind.ema20 < sindPrev5.ema20 &&
          sc2.close > sc2.open &&
          sc1.close > sc1.open &&
          sc.close < sc.open &&
          sc.close < sc1.low &&
          sc.close < sind.ema20 &&
          sind.deltaPressure <= -0.5 &&
          sind.rsi14 > 34
        ) {
          dir = 'SELL';
          reasons.push('2-Bar Pullback Engulfing Reject', 'Confirmed Downtrend Continuation');
        }
      } else if (def.id === 'macro_rsi_sniper') {
        if (
          sindPrev15 &&
          sind.ema50 > sind.ema200 &&
          sind.ema200 > sindPrev15.ema200 &&
          sc.close > sind.ema200 &&
          sindPrev.rsi14 <= 35 &&
          sind.rsi14 > sindPrev.rsi14 + 2.5 &&
          sc.close > sc.open &&
          sc.close > sc1.high &&
          sind.deltaPressure >= 0.45
        ) {
          dir = 'BUY';
          reasons.push('Macro 200 EMA Uptrend RSI Curl', 'Confirmed Engulfing Reversal');
        } else if (
          sindPrev15 &&
          sind.ema50 < sind.ema200 &&
          sind.ema200 < sindPrev15.ema200 &&
          sc.close < sind.ema200 &&
          sindPrev.rsi14 >= 65 &&
          sind.rsi14 < sindPrev.rsi14 - 2.5 &&
          sc.close < sc.open &&
          sc.close < sc1.low &&
          sind.deltaPressure <= -0.45
        ) {
          dir = 'SELL';
          reasons.push('Macro 200 EMA Downtrend RSI Turn', 'Confirmed Engulfing Rejection');
        }
      } else if (def.id === 'vwap_momentum_rider') {
        const utcHr = new Date(sc.time).getUTCHours();
        const inSession = utcHr >= 6 && utcHr <= 20;
        const body = Math.abs(sc.close - sc.open);
        if (
          inSession &&
          sindPrev5 &&
          sind.ema20 > sind.ema50 &&
          sind.ema50 > sind.ema200 &&
          sind.ema50 > sindPrev5.ema50 &&
          sc.close > sind.vwap &&
          sc.close > sind.ema20 &&
          sc1.low <= sind.ema20 + sind.atr * 0.35 &&
          sc.close > sc.open &&
          body >= sind.atr * 0.35 &&
          sind.rvol >= 0.85
        ) {
          dir = 'BUY';
          reasons.push('Prime Session EMA20/VWAP Continuation', '20/50/200 Uptrend Momentum');
        } else if (
          inSession &&
          sindPrev5 &&
          sind.ema20 < sind.ema50 &&
          sind.ema50 < sind.ema200 &&
          sind.ema50 < sindPrev5.ema50 &&
          sc.close < sind.vwap &&
          sc.close < sind.ema20 &&
          sc1.high >= sind.ema20 - sind.atr * 0.35 &&
          sc.close < sc.open &&
          body >= sind.atr * 0.35 &&
          sind.rvol >= 0.85
        ) {
          dir = 'SELL';
          reasons.push('Prime Session EMA20/VWAP Breakdown', '20/50/200 Downtrend Momentum');
        }
      } else if (def.id === 'supertrend_pullback_scalp') {
        if (
          sind.supertrendDir === 1 &&
          sind.ema20 > sind.ema50 &&
          sc.close > sind.ema50 &&
          sc.close > sind.vwap &&
          sc1.close < sc1.open &&
          sc.close > sc.open &&
          sc.close > sc1.open &&
          sind.deltaPressure >= 0.3 &&
          sind.rsi14 < 70
        ) {
          dir = 'BUY';
          reasons.push('Supertrend Bullish Pullback Reclaim', 'Above 50 EMA & Daily VWAP');
        } else if (
          sind.supertrendDir === -1 &&
          sind.ema20 < sind.ema50 &&
          sc.close < sind.ema50 &&
          sc.close < sind.vwap &&
          sc1.close > sc1.open &&
          sc.close < sc.open &&
          sc.close < sc1.open &&
          sind.deltaPressure <= -0.3 &&
          sind.rsi14 > 30
        ) {
          dir = 'SELL';
          reasons.push('Supertrend Bearish Pullback Reject', 'Below 50 EMA & Daily VWAP');
        }
      } else if (def.id === 'ema50_institutional_touch') {
        if (
          sind.ema20 > sind.ema50 &&
          sind.ema50 > sind.ema200 &&
          sind.ema50 > sindPrev.ema50 &&
          sc.low <= sind.ema50 + sind.atr * 0.12 &&
          sc.close > sind.ema50 &&
          sc.close > sc.open &&
          sind.deltaPressure >= 0.3
        ) {
          dir = 'BUY';
          reasons.push('20/50/200 Uptrend Stack', 'Confirmed 50 EMA Bar-Close Bounce');
        } else if (
          sind.ema20 < sind.ema50 &&
          sind.ema50 < sind.ema200 &&
          sind.ema50 < sindPrev.ema50 &&
          sc.high >= sind.ema50 - sind.atr * 0.12 &&
          sc.close < sind.ema50 &&
          sc.close < sc.open &&
          sind.deltaPressure <= -0.3
        ) {
          dir = 'SELL';
          reasons.push('20/50/200 Downtrend Stack', 'Confirmed 50 EMA Bar-Close Reject');
        }
      } else if (def.id === 'liquidity_sweep_reclaim') {
        let lo10 = Infinity;
        let hi10 = -Infinity;
        for (let j = sigBar - 10; j < sigBar; j++) {
          if (candles[j].low < lo10) lo10 = candles[j].low;
          if (candles[j].high > hi10) hi10 = candles[j].high;
        }
        const body = Math.abs(sc.close - sc.open);
        const lowerWick = Math.min(sc.open, sc.close) - sc.low;
        const upperWick = sc.high - Math.max(sc.open, sc.close);

        if (
          sc.low < lo10 &&
          sc.close > lo10 &&
          lowerWick >= body * 0.9 &&
          sc.close > sind.ema200 &&
          sind.rsi14 < 55
        ) {
          dir = 'BUY';
          reasons.push('10-Bar Liquidity Sweep', 'Confirmed Close Reclaim Above 200 EMA');
        } else if (
          sc.high > hi10 &&
          sc.close < hi10 &&
          upperWick >= body * 0.9 &&
          sc.close < sind.ema200 &&
          sind.rsi14 > 45
        ) {
          dir = 'SELL';
          reasons.push('10-Bar Liquidity Sweep', 'Confirmed Close Reject Below 200 EMA');
        }
      } else if (def.id === 'supertrend_precision') {
        if (
          sindPrev.supertrendDir === -1 &&
          sind.supertrendDir === 1 &&
          sc.close > sind.ema50 &&
          sc.close > sc.open
        ) {
          dir = 'BUY';
          reasons.push('Confirmed Supertrend Bullish Flip', 'Above 50 EMA Structure');
        } else if (
          sindPrev.supertrendDir === 1 &&
          sind.supertrendDir === -1 &&
          sc.close < sind.ema50 &&
          sc.close < sc.open
        ) {
          dir = 'SELL';
          reasons.push('Confirmed Supertrend Bearish Flip', 'Below 50 EMA Structure');
        }
      } else if (def.id === 'fvg_precision_fill') {
        const bullFvg = sc2.high < sc.low && sc.low - sc2.high >= sind.atr * 0.15;
        const bearFvg = sc2.low > sc.high && sc2.low - sc.high >= sind.atr * 0.15;
        if (
          bullFvg &&
          sind.ema20 > sind.ema50 &&
          sind.ema50 > sind.ema200 &&
          sindPrev.deltaPressure >= 0.3 &&
          sind.rvol >= 1.0 &&
          sc.close > sind.vwap
        ) {
          dir = 'BUY';
          reasons.push('Confirmed Bullish Fair Value Gap', '20/50/200 & Daily VWAP Aligned');
        } else if (
          bearFvg &&
          sind.ema20 < sind.ema50 &&
          sind.ema50 < sind.ema200 &&
          sindPrev.deltaPressure <= -0.3 &&
          sind.rvol >= 1.0 &&
          sc.close < sind.vwap
        ) {
          dir = 'SELL';
          reasons.push('Confirmed Bearish Fair Value Gap', '20/50/200 & Daily VWAP Aligned');
        }
      } else if (def.id === 'vwap_precision_scalp') {
        if (
          sc.low <= sind.vwap + sind.atr * 0.15 &&
          sc.close > sind.vwap &&
          sc.close > sc.open &&
          sind.ema20 > sind.ema50 &&
          sind.ema50 > sind.ema200 &&
          sind.deltaPressure >= 0.35 &&
          sind.rvol >= 1.0
        ) {
          dir = 'BUY';
          reasons.push('Confirmed Daily VWAP Bounce', 'Full Uptrend Stack & Volume');
        } else if (
          sc.high >= sind.vwap - sind.atr * 0.15 &&
          sc.close < sind.vwap &&
          sc.close < sc.open &&
          sind.ema20 < sind.ema50 &&
          sind.ema50 < sind.ema200 &&
          sind.deltaPressure <= -0.35 &&
          sind.rvol >= 1.0
        ) {
          dir = 'SELL';
          reasons.push('Confirmed Daily VWAP Reject', 'Full Downtrend Stack & Volume');
        }
      } else if (def.id === 'bb_extreme_snapback') {
        if (
          sc1.low < sindPrev.bbLower &&
          sc.close > sind.bbLower &&
          sc.close > sc.open &&
          sindPrev.rsi14 <= 32 &&
          sind.rsi14 > sindPrev.rsi14 &&
          sind.deltaPressure >= 0.25
        ) {
          dir = 'BUY';
          reasons.push('Confirmed Lower BB Snapback', 'Oversold RSI Reversal');
        } else if (
          sc1.high > sindPrev.bbUpper &&
          sc.close < sind.bbUpper &&
          sc.close < sc.open &&
          sindPrev.rsi14 >= 68 &&
          sind.rsi14 < sindPrev.rsi14 &&
          sind.deltaPressure <= -0.25
        ) {
          dir = 'SELL';
          reasons.push('Confirmed Upper BB Snapback', 'Overbought RSI Reversal');
        }
      } else if (def.id === 'trend_rsi_reclaim') {
        if (
          sind.ema50 > sind.ema200 &&
          sc.close > sind.ema200 &&
          sindPrev.rsi14 <= 38 &&
          sind.rsi14 > sindPrev.rsi14 + 2 &&
          sc.close > sc.open &&
          sind.deltaPressure >= 0.3
        ) {
          dir = 'BUY';
          reasons.push('Confirmed Uptrend RSI Dip', 'Bullish Close Momentum');
        } else if (
          sind.ema50 < sind.ema200 &&
          sc.close < sind.ema200 &&
          sindPrev.rsi14 >= 62 &&
          sind.rsi14 < sindPrev.rsi14 - 2 &&
          sc.close < sc.open &&
          sind.deltaPressure <= -0.3
        ) {
          dir = 'SELL';
          reasons.push('Confirmed Downtrend RSI Rally', 'Bearish Close Momentum');
        }
      } else if (def.id === 'gold_momentum_scalp') {
        if (
          sc.close > sind.donchianHigh20 &&
          sc.close > sc.open &&
          sind.ema20 > sind.ema50 &&
          sind.ema50 > sind.ema200 &&
          sind.deltaPressure >= 0.4 &&
          sind.rvol >= 1.15 &&
          sind.rsi14 < 72
        ) {
          dir = 'BUY';
          reasons.push('Confirmed 20-Bar High Breakout', 'High-Volume Uptrend Close');
        } else if (
          sc.close < sind.donchianLow20 &&
          sc.close < sc.open &&
          sind.ema20 < sind.ema50 &&
          sind.ema50 < sind.ema200 &&
          sind.deltaPressure <= -0.4 &&
          sind.rvol >= 1.15 &&
          sind.rsi14 > 28
        ) {
          dir = 'SELL';
          reasons.push('Confirmed 20-Bar Low Breakdown', 'High-Volume Downtrend Close');
        }
      } else if (def.id === 'confluence_pullback_sniper') {
        const body = Math.abs(sc.close - sc.open);
        const sep = Math.abs(sind.ema20 - sind.ema50) >= sind.atr * 0.25;
        if (
          isPrimeSession &&
          sindPrev5 &&
          sep &&
          sind.ema20 > sind.ema50 &&
          sind.ema50 > sind.ema200 &&
          sind.ema50 > sindPrev5.ema50 &&
          sc.close > sind.vwap &&
          sc1.close < sc1.open &&
          sc.close > sc.open &&
          sc.close > sc1.high &&
          sc.low <= sind.ema20 &&
          body >= sind.atr * 0.45 &&
          sind.rsi14 >= 46 &&
          sind.rsi14 <= 66 &&
          sind.deltaPressure >= 0.55
        ) {
          dir = 'BUY';
          reasons.push('Prime Session Engulfing Pullback', '20/50/200 + VWAP Confluence');
        } else if (
          isPrimeSession &&
          sindPrev5 &&
          sep &&
          sind.ema20 < sind.ema50 &&
          sind.ema50 < sind.ema200 &&
          sind.ema50 < sindPrev5.ema50 &&
          sc.close < sind.vwap &&
          sc1.close > sc1.open &&
          sc.close < sc.open &&
          sc.close < sc1.low &&
          sc.high >= sind.ema20 &&
          body >= sind.atr * 0.45 &&
          sind.rsi14 <= 54 &&
          sind.rsi14 >= 34 &&
          sind.deltaPressure <= -0.55
        ) {
          dir = 'SELL';
          reasons.push('Prime Session Bearish Engulfing', '20/50/200 + VWAP Confluence');
        }
      }

      if (dir) {
        if (blockedNews || blockedVol) {
          spikesAvoided += 1;
        } else {
          // Entry executes at candles[i].open (100% FIXED & IMMUTABLE at bar open!)
          // TP & SL locked from strictly closed bar sind.atr — ZERO repaint possible!
          // STRICTLY POSITIVE R:R ALWAYS (TP >= 1.06x SL in Max Win Rate mode, >= 1.55x SL in Extended R:R mode)
          const entryPx = c.open;
          const isExtendedRr = settings.rrMode === 'positive_rr';
          const tpMult = isExtendedRr ? def.positiveTpAtrMult : def.highWrTpAtrMult;
          const slMult = isExtendedRr ? def.positiveSlAtrMult : def.highWrSlAtrMult;
          const slDist = Math.max(1.2, sind.atr * slMult);
          const rawTpDist = Math.max(1.3, sind.atr * tpMult);
          const minPositiveRatio = isExtendedRr ? 1.55 : 1.06;
          const tpDist = Math.max(rawTpDist, slDist * minPositiveRatio);
          const tpPx = dir === 'BUY' ? entryPx + tpDist : entryPx - tpDist;
          const slPx = dir === 'BUY' ? entryPx - slDist : entryPx + slDist;
          openPos = openNewPosition(i, c, dir, entryPx, tpPx, slPx, reasons);
        }
      }
    }

    // 2. STRICT PHYSICAL CANDLE-TOUCH TP & SL VERIFICATION (on entry bar open->high/low and all subsequent bars!)
    if (openPos) {
      const p = openPos;
      const tradeKey = `${def.id}_${settings.rrMode}_${timeframe}_${p.entryTime}`;
      const lockedExit = liveLockedExits?.[tradeKey];

      const touchedSL =
        (p.direction === 'BUY' && c.low <= p.slPrice) ||
        (p.direction === 'SELL' && c.high >= p.slPrice);
      const touchedTP =
        (p.direction === 'BUY' && c.high >= p.tpPrice) ||
        (p.direction === 'SELL' && c.low <= p.tpPrice);

      if (lockedExit || touchedSL || touchedTP) {
        // If this trade was already filled live on a real-time touch, honor that permanent fill!
        // Otherwise conservative OHLC rule: if same historical candle touches both SL & TP, count as LOSS.
        const isWin = lockedExit ? lockedExit.outcome === 'WIN' : touchedTP && !touchedSL;
        const exitPrice = lockedExit ? lockedExit.exitPrice : isWin ? p.tpPrice : p.slPrice;
        const exitTime = lockedExit ? lockedExit.exitTime : c.time;
        const outcome: 'WIN' | 'LOSS' = isWin ? 'WIN' : 'LOSS';

        const grossPnl =
          p.direction === 'BUY'
            ? (exitPrice - p.entryPrice) * p.positionSizeOz
            : (p.entryPrice - exitPrice) * p.positionSizeOz;
        const totalPnl = grossPnl - p.feesCost;
        equity = equity + totalPnl;
        if (totalPnl > 0) exactGrossProfit += totalPnl;
        else if (totalPnl < 0) exactGrossLoss += Math.abs(totalPnl);

        if (outcome === 'LOSS') consecutiveLosses += 1;
        else consecutiveLosses = 0;

        if (consecutiveLosses >= 3) {
          dailyLocked = true;
        }

        signals.push({
          id: seq++,
          strategyName: def.name,
          direction: p.direction,
          entryBar: p.entryBar,
          exitBar: i,
          entryTime: p.entryTime,
          exitTime,
          weekday: p.weekday,
          session: p.session,
          entryPrice: p.entryPrice,
          tpPrice: p.tpPrice,
          slPrice: p.slPrice,
          initialSlPrice: p.slPrice,
          exitPrice: Number(exitPrice.toFixed(2)),
          positionSizeOz: Number(p.positionSizeOz.toFixed(2)),
          standardLots: Number((p.positionSizeOz / 100).toFixed(2)),
          riskDollars: Number(p.riskDollars.toFixed(2)),
          pnlDollars: Number(totalPnl.toFixed(2)),
          rMultiple: p.riskDollars > 0 ? Number((totalPnl / p.riskDollars).toFixed(2)) : 0,
          outcome,
          equityBefore: Number(p.equityBefore.toFixed(2)),
          equityAfter: Number(equity.toFixed(2)),
          reasons: p.reasons,
        });
        lastExitBar = i;
        openPos = null;
      }
    }

    if (equity > peakEquity) peakEquity = equity;
    const ddDollars = peakEquity - equity;
    const ddPct = peakEquity > 0 ? (ddDollars / peakEquity) * 100 : 0;
    if (ddDollars > maxDdDollars) maxDdDollars = ddDollars;
    if (ddPct > maxDdPct) maxDdPct = ddPct;

    if (i % 5 === 0 || i === candles.length - 1) {
      equityCurve.push({
        barIndex: i,
        time: c.time,
        equity: Number(equity.toFixed(2)),
        drawdownPct: Number(ddPct.toFixed(2)),
      });
    }
  }

  // Expose live currently open signal (price has not yet touched TP or SL)
  let activeSignal: SignalRecord | null = null;
  if (openPos && candles.length > 0) {
    const lastC = candles[candles.length - 1];
    const p = openPos;
    const floatPnl =
      (p.direction === 'BUY'
        ? (lastC.close - p.entryPrice) * p.positionSizeOz
        : (p.entryPrice - lastC.close) * p.positionSizeOz) - p.feesCost;

    activeSignal = {
      id: seq,
      strategyName: def.name,
      direction: p.direction,
      entryBar: p.entryBar,
      exitBar: candles.length - 1,
      entryTime: p.entryTime,
      exitTime: lastC.time,
      weekday: p.weekday,
      session: p.session,
      entryPrice: p.entryPrice,
      tpPrice: p.tpPrice,
      slPrice: p.slPrice,
      initialSlPrice: p.slPrice,
      exitPrice: lastC.close,
      positionSizeOz: Number(p.positionSizeOz.toFixed(2)),
      standardLots: Number((p.positionSizeOz / 100).toFixed(2)),
      riskDollars: Number(p.riskDollars.toFixed(2)),
      pnlDollars: Number(floatPnl.toFixed(2)),
      rMultiple: p.riskDollars > 0 ? Number((floatPnl / p.riskDollars).toFixed(2)) : 0,
      outcome: 'OPEN',
      equityBefore: Number(p.equityBefore.toFixed(2)),
      equityAfter: Number((equity + floatPnl).toFixed(2)),
      reasons: p.reasons,
    };
  }

  const wins = signals.filter((s) => s.outcome === 'WIN').length;
  const losses = signals.filter((s) => s.outcome === 'LOSS').length;
  const totalSignals = wins + losses;
  const winRate = totalSignals > 0 ? (wins / totalSignals) * 100 : 0;

  const last10Signals = signals.slice(-10).reverse();
  const last10Wins = last10Signals.filter((s) => s.outcome === 'WIN').length;
  const last10Losses = last10Signals.filter((s) => s.outcome === 'LOSS').length;
  const last10WinRate =
    last10Wins + last10Losses > 0 ? (last10Wins / (last10Wins + last10Losses)) * 100 : 0;
  const last10NetPnl = last10Signals.reduce((acc, s) => acc + s.pnlDollars, 0);

  const lastTime = candles[candles.length - 1]?.time ?? Date.now();
  const cutoff = lastTime - 7 * 24 * 60 * 60 * 1000;
  let weeklyWins = 0;
  let weeklyLosses = 0;
  for (const s of signals) {
    if (s.exitTime >= cutoff) {
      if (s.outcome === 'WIN') weeklyWins += 1;
      else if (s.outcome === 'LOSS') weeklyLosses += 1;
    }
  }

  const grossProfit = exactGrossProfit;
  const grossLoss = exactGrossLoss;
  const netProfit = equity - settings.startingBalance;
  const netReturnPct =
    settings.startingBalance > 0 ? (netProfit / settings.startingBalance) * 100 : 0;
  const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 9.99 : 0;

  const avgWinDollars = wins > 0 ? exactGrossProfit / wins : 0;
  const avgLossDollars = losses > 0 ? exactGrossLoss / losses : 0;

  const lastAtr = indicators[indicators.length - 1]?.atr ?? 1.8;
  const activeSlMult =
    settings.rrMode === 'positive_rr' ? def.positiveSlAtrMult : def.highWrSlAtrMult;
  const activeTpMult =
    settings.rrMode === 'positive_rr' ? def.positiveTpAtrMult : def.highWrTpAtrMult;
  const nextPos = sizeOz(Math.max(lastAtr * activeSlMult, 1.2));

  const rrSamples = signals
    .map((s) => {
      const risk = Math.abs(s.entryPrice - s.slPrice);
      return risk > 0 ? Math.abs(s.tpPrice - s.entryPrice) / risk : 0;
    })
    .filter((v) => v > 0);
  const avgRrRatio =
    rrSamples.length > 0
      ? rrSamples.reduce((a, b) => a + b, 0) / rrSamples.length
      : activeTpMult / activeSlMult;

  const sessionMap: { key: Candle['session']; label: string }[] = [
    { key: 'LONDON', label: 'London Hours (02:30–06:00 NY)' },
    { key: 'NY_OPEN', label: 'New York Open (08:00–11:30 NY)' },
    { key: 'NY_PM', label: 'New York Afternoon (11:30–16:00 NY)' },
    { key: 'ASIAN', label: 'Asia Hours (19:00–02:30 NY)' },
    { key: 'OFF_HOURS', label: 'Quiet Transition Hours' },
  ];

  const sessionStats: SessionStats[] = sessionMap.map(({ key, label }) => {
    const st = signals.filter((s) => s.session === key);
    const sw = st.filter((s) => s.outcome === 'WIN').length;
    const sl = st.filter((s) => s.outcome === 'LOSS').length;
    const pnl = st.reduce((a, s) => a + s.pnlDollars, 0);
    return {
      session: label,
      trades: st.length,
      wins: sw,
      losses: sl,
      winRate: sw + sl > 0 ? (sw / (sw + sl)) * 100 : 0,
      netPnl: Number(pnl.toFixed(2)),
    };
  });

  const latestDisplaySignal =
    activeSignal ?? (signals.length > 0 ? signals[signals.length - 1] : null);

  const firstTime = candles[0]?.time ?? Date.now();
  const endTime = candles[candles.length - 1]?.time ?? Date.now();
  const fmtSpanDate = (ms: number, includeYear: boolean) =>
    new Date(ms).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      ...(includeYear ? { year: 'numeric' } : {}),
      timeZone: 'America/New_York',
    });
  const spanDays = Math.max(1, Math.round((endTime - firstTime) / 86_400_000));
  const includeYear = spanDays > 180;
  const historySpanLabel = `${fmtSpanDate(firstTime, includeYear)} – ${fmtSpanDate(endTime, includeYear)}`;

  const metrics: SignalDeskMetrics = {
    totalSignals,
    wins,
    losses,
    winRate: Number(winRate.toFixed(1)),
    avgRrRatio: Number(avgRrRatio.toFixed(2)),
    last10Wins,
    last10Losses,
    last10WinRate: Number(last10WinRate.toFixed(1)),
    last10NetPnl: Number(last10NetPnl.toFixed(2)),
    weeklyWins,
    weeklyLosses,
    netProfit: Number(netProfit.toFixed(2)),
    netReturnPct: Number(netReturnPct.toFixed(1)),
    finalEquity: Number(equity.toFixed(2)),
    profitFactor: Number(profitFactor.toFixed(2)),
    maxDrawdownPct: Number(maxDdPct.toFixed(2)),
    maxDrawdownDollars: Number(maxDdDollars.toFixed(2)),
    avgWinDollars: Number(avgWinDollars.toFixed(2)),
    avgLossDollars: Number(avgLossDollars.toFixed(2)),
    nextTradeOz: Number(nextPos.oz.toFixed(2)),
    nextTradeLots: Number(nextPos.lots.toFixed(2)),
    spikesAvoided,
    historyStartTime: firstTime,
    historyEndTime: endTime,
    historySpanLabel,
  };

  const marketConditions = computeMarketConditionStats(signals, indicators);

  return {
    engineId: def.id,
    engineName: def.name,
    engineTagline: def.tagline,
    indicators,
    signals,
    activeSignal,
    latestDisplaySignal,
    last10Signals,
    equityCurve,
    sessionStats,
    marketConditions,
    metrics,
  };
}

/**
 * Evaluates all 8 Gold strategies under STRICT ZERO-REPAINT bar-close confirmation
 * and physical candle-touch TP/SL rules.
 * Accepts optional lockedAutoEngineId so live ticks/new closes NEVER silently swap strategies mid-trade.
 */
export function evaluateAllSignalEngines(
  candles: Candle[],
  settings: SignalUserSettings,
  timeframe: Timeframe,
  options?: {
    lockedAutoEngineId?: ConcreteEngineId | null;
    liveLockedExits?: Record<string, LockedLiveExit>;
  }
): {
  active: SignalRunResult;
  winningRanked: SignalRunResult[];
  allEvaluatedCount: number;
} {
  const sharedIndicators = computeGoldIndicators(candles, settings.skipNewsSpikes);
  const allResults = SIGNAL_STRATEGIES.map((def) =>
    runSingleSignalEngine(
      candles,
      def,
      settings,
      timeframe,
      sharedIndicators,
      options?.liveLockedExits
    )
  );

  const isExtendedMode = settings.rrMode === 'positive_rr';

  const isCompoundingRisk = settings.autoCompound && settings.lotSizingMode !== 'manual_lot';
  const riskFrac = Math.min(0.1, Math.max(0.005, settings.riskPercent / 100));

  // Balance-independent R-multiple & geometric log-growth metrics so strategy rankings NEVER flip when Starting Balance changes
  // and compounded equity NEVER picks a high-variance strategy that loses to volatility drag.
  const getREdge = (r: SignalRunResult) => {
    let grossWinR = 0;
    let grossLossR = 0;
    let logGrowth = 0;
    for (const s of r.signals) {
      if (s.rMultiple > 0) grossWinR += s.rMultiple;
      else if (s.rMultiple < 0) grossLossR += Math.abs(s.rMultiple);
      logGrowth += Math.log(Math.max(0.05, 1 + riskFrac * s.rMultiple));
    }
    const netR = grossWinR - grossLossR;
    const rPf = grossLossR > 0 ? grossWinR / grossLossR : grossWinR > 0 ? 9.99 : 0;
    const isCompoundedPositive = !isCompoundingRisk || logGrowth > 0.02;
    return { netR, rPf, logGrowth, isCompoundedPositive };
  };

  const score = (r: SignalRunResult) => {
    const { netR, rPf, logGrowth } = getREdge(r);
    const trades = r.metrics.totalSignals;
    // Reward actual compounded growth (logGrowth) + total net R-multiples + active trade frequency (150-320+ trades) + PF + WR
    const logScore = isCompoundingRisk ? Math.min(Math.max(logGrowth, -2), 8) * 75 : 0;
    const netRScore = Math.min(Math.max(netR, -30), 140) * (isCompoundingRisk ? 2.6 : 4.2);
    const pfScore = Math.min(rPf, 2.6) * 32;
    const wrScore = r.metrics.winRate * (isExtendedMode ? 1.1 : 2.0);
    const volumeBonus = Math.min(trades, 320) * 0.16;
    // Penalize ultra-rare < 50 trade setups so active 150-400+ trade money-makers lead #1 Auto-Best
    const rarePenalty = trades < 50 ? (50 - trades) * 1.2 : 0;
    return logScore + netRScore + pfScore + wrScore + volumeBonus - rarePenalty;
  };

  const sortedAll = [...allResults].sort((a, b) => {
    const aEdge = getREdge(a);
    const bEdge = getREdge(b);
    const aProfitable = aEdge.netR > 0 && aEdge.rPf >= 1.03 && aEdge.isCompoundedPositive ? 1 : 0;
    const bProfitable = bEdge.netR > 0 && bEdge.rPf >= 1.03 && bEdge.isCompoundedPositive ? 1 : 0;
    if (aProfitable !== bProfitable) return bProfitable - aProfitable;

    // Prioritize proven active profitable engines (>= 80 trades & netR >= 12R & positive compounded growth)
    const aActiveMoney =
      aEdge.netR >= 12 && aEdge.rPf >= 1.08 && aEdge.isCompoundedPositive && a.metrics.totalSignals >= 80
        ? 1
        : 0;
    const bActiveMoney =
      bEdge.netR >= 12 && bEdge.rPf >= 1.08 && bEdge.isCompoundedPositive && b.metrics.totalSignals >= 80
        ? 1
        : 0;
    if (aActiveMoney !== bActiveMoney) return bActiveMoney - aActiveMoney;

    return score(b) - score(a);
  });

  let winningRanked: SignalRunResult[];
  if (isExtendedMode) {
    const strongExtended = sortedAll.filter((r) => {
      const e = getREdge(r);
      return e.netR > 0 && e.rPf >= 1.05 && e.isCompoundedPositive && r.metrics.totalSignals >= 12;
    });
    const anyPositive = sortedAll.filter((r) => {
      const e = getREdge(r);
      return e.netR > 0 && e.isCompoundedPositive;
    });
    const fallbackPositive = sortedAll.filter((r) => getREdge(r).netR > 0);
    winningRanked =
      strongExtended.length > 0
        ? strongExtended
        : anyPositive.length > 0
          ? anyPositive
          : fallbackPositive.length > 0
            ? fallbackPositive
            : [sortedAll[0]];
  } else {
    const strongActive = sortedAll.filter((r) => {
      const e = getREdge(r);
      return e.netR > 0 && e.rPf >= 1.05 && e.isCompoundedPositive && r.metrics.totalSignals >= 12;
    });
    const anyPositive = sortedAll.filter((r) => {
      const e = getREdge(r);
      return e.netR > 0 && e.isCompoundedPositive;
    });
    const fallbackPositive = sortedAll.filter((r) => getREdge(r).netR > 0);
    winningRanked =
      strongActive.length > 0
        ? strongActive
        : anyPositive.length > 0
          ? anyPositive
          : fallbackPositive.length > 0
            ? fallbackPositive
            : [sortedAll[0]];
  }

  let active: SignalRunResult;
  if (settings.engineId === 'auto_best') {
    // Keep locked auto-best engine frozen for this timeframe + mode so live trades NEVER flip strategies!
    const lockedMatch = options?.lockedAutoEngineId
      ? allResults.find((r) => r.engineId === options.lockedAutoEngineId)
      : undefined;
    active = lockedMatch ?? winningRanked[0];
  } else {
    active =
      winningRanked.find((r) => r.engineId === settings.engineId) ??
      allResults.find((r) => r.engineId === settings.engineId) ??
      winningRanked[0];
  }

  return {
    active,
    winningRanked,
    allEvaluatedCount: allResults.length,
  };
}

export function getStrategyMeta(id: ConcreteEngineId): SignalStrategyDef | undefined {
  return SIGNAL_STRATEGIES.find((s) => s.id === id);
}

/**
 * Classifies each verified trade by the objective market regime present at its entry bar
 * so traders can honestly see where a strategy thrives (trending, ranging, or high volatility).
 */
export function computeMarketConditionStats(
  signals: SignalRecord[],
  indicators: IndicatorPoint[]
): MarketConditionStat[] {
  const buckets: Record<
    MarketConditionStat['regime'],
    { label: string; description: string; trades: SignalRecord[] }
  > = {
    TRENDING: {
      label: 'Trending Markets',
      description: 'Clean directional EMA20/50 impulse',
      trades: [],
    },
    RANGING: {
      label: 'Ranging / Choppy',
      description: 'Sideways consolidation & tight overlap',
      trades: [],
    },
    HIGH_VOL: {
      label: 'High Volatility / Spikes',
      description: 'Expanded ATR > 1.35x normal range',
      trades: [],
    },
  };

  for (const s of signals) {
    const ind = indicators[s.entryBar];
    if (!ind || ind.atr <= 0) {
      buckets.RANGING.trades.push(s);
      continue;
    }
    const emaSep = Math.abs(ind.ema20 - ind.ema50) / ind.atr;
    if (ind.atrRatio > 1.35) {
      buckets.HIGH_VOL.trades.push(s);
    } else if (emaSep >= 0.85) {
      buckets.TRENDING.trades.push(s);
    } else {
      buckets.RANGING.trades.push(s);
    }
  }

  return (['TRENDING', 'RANGING', 'HIGH_VOL'] as const).map((regime) => {
    const b = buckets[regime];
    let wins = 0;
    let losses = 0;
    let grossWin = 0;
    let grossLoss = 0;
    let netPnl = 0;
    for (const s of b.trades) {
      netPnl += s.pnlDollars;
      if (s.outcome === 'WIN') {
        wins++;
        grossWin += Math.max(0, s.pnlDollars);
      } else if (s.outcome === 'LOSS') {
        losses++;
        grossLoss += Math.abs(Math.min(0, s.pnlDollars));
      }
    }
    const total = wins + losses;
    const winRate = total > 0 ? (wins / total) * 100 : 0;
    const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 9.99 : 0;
    return {
      regime,
      label: b.label,
      description: b.description,
      trades: total,
      wins,
      losses,
      winRate: Number(winRate.toFixed(1)),
      netPnl: Number(netPnl.toFixed(2)),
      profitFactor: Number(Math.min(9.99, profitFactor).toFixed(2)),
    };
  });
}

const LOOKBACK_DAYS: Record<Exclude<LookbackWindow, 'all'>, number> = {
  '1w': 7,
  '1m': 30,
  '2m': 60,
  '3m': 90,
};

/**
 * Slices a zero-repaint SignalRunResult to a recent lookback window (1W, 1M, 2M, 3M, or All)
 * WITHOUT altering indicator warmups or bar-close signals, and re-simulates exact dollar equity
 * starting from `settings.startingBalance` at the start of that window.
 */
export function sliceSignalRunByLookback(
  result: SignalRunResult,
  candles: Candle[],
  lookback: LookbackWindow,
  settings: SignalUserSettings
): SignalRunResult {
  if (lookback === 'all' || candles.length === 0) {
    return result;
  }

  const days = LOOKBACK_DAYS[lookback];
  const endTime = candles[candles.length - 1].time;
  const earliestCandleTime = candles[0].time;
  const cutoffTime = endTime - days * 86_400_000;
  const actualSpanDays = Math.max(1, Math.round((endTime - earliestCandleTime) / 86_400_000));
  const effectiveStartTime = Math.max(earliestCandleTime, cutoffTime);
  const lookbackNote =
    earliestCandleTime > cutoffTime + 2 * 86_400_000
      ? `Feed covers last ${actualSpanDays}d on this timeframe`
      : undefined;

  const isManualLots = settings.lotSizingMode === 'manual_lot';
  const startBal = Math.max(10, settings.startingBalance);
  let equity = startBal;
  let peakEquity = startBal;
  let maxDdDollars = 0;
  let maxDdPct = 0;

  const sizeForSlDist = (slDist: number, currentEquity: number) => {
    const safeDist = Math.max(slDist, 0.35);
    if (isManualLots) {
      const rawManual = Number(settings.manualLotSize);
      const safeManual = Number.isFinite(rawManual) ? rawManual : 0.01;
      const lots = Math.max(0.01, Math.min(50, Math.round(safeManual * 100) / 100));
      const oz = lots * 100;
      return { oz, lots: Number(lots.toFixed(2)), riskDollars: oz * safeDist };
    }
    const baseCap = settings.autoCompound ? Math.max(0, currentEquity) : startBal;
    const targetRisk = baseCap * (settings.riskPercent / 100);
    const rawLots = targetRisk / (safeDist * 100);
    const lots = Math.max(0.01, Math.min(50, Math.round(rawLots * 100) / 100));
    const oz = lots * 100;
    return { oz, lots: Number(lots.toFixed(2)), riskDollars: oz * safeDist };
  };

  const windowRawSignals = result.signals.filter((s) => s.entryTime >= cutoffTime);
  const equityCurve: EquityPoint[] = [
    {
      barIndex: windowRawSignals[0]?.entryBar ?? Math.max(0, candles.length - 1),
      time: effectiveStartTime,
      equity: Number(equity.toFixed(2)),
      drawdownPct: 0,
    },
  ];

  const slicedSignals: SignalRecord[] = [];
  let seqId = 1;
  let wins = 0;
  let losses = 0;
  let grossWin = 0;
  let grossLoss = 0;

  const spreadCostPerOz = 0.06;

  for (const orig of windowRawSignals) {
    const slDist = Math.abs(orig.entryPrice - orig.initialSlPrice);
    const pos = sizeForSlDist(slDist, equity);
    const priceDelta =
      orig.direction === 'BUY'
        ? orig.exitPrice - orig.entryPrice
        : orig.entryPrice - orig.exitPrice;
    const pnlDollars = priceDelta * pos.oz - spreadCostPerOz * pos.oz;
    const equityBefore = equity;
    equity = equity + pnlDollars;

    if (equity > peakEquity) peakEquity = equity;
    const ddDollars = Math.max(0, peakEquity - equity);
    const ddPct = peakEquity > 0 ? (ddDollars / peakEquity) * 100 : 0;
    if (ddDollars > maxDdDollars) maxDdDollars = ddDollars;
    if (ddPct > maxDdPct) maxDdPct = ddPct;

    if (orig.outcome === 'WIN') {
      wins++;
      grossWin += Math.max(0, pnlDollars);
    } else if (orig.outcome === 'LOSS') {
      losses++;
      grossLoss += Math.abs(Math.min(0, pnlDollars));
    }

    slicedSignals.push({
      ...orig,
      id: seqId++,
      positionSizeOz: Number(pos.oz.toFixed(2)),
      standardLots: pos.lots,
      riskDollars: Number(pos.riskDollars.toFixed(2)),
      pnlDollars: Number(pnlDollars.toFixed(2)),
      rMultiple: pos.riskDollars > 0 ? Number((pnlDollars / pos.riskDollars).toFixed(2)) : 0,
      equityBefore: Number(equityBefore.toFixed(2)),
      equityAfter: Number(equity.toFixed(2)),
    });

    equityCurve.push({
      barIndex: orig.exitBar,
      time: orig.exitTime,
      equity: Number(equity.toFixed(2)),
      drawdownPct: Number(ddPct.toFixed(2)),
    });
  }

  let activeSignal: SignalRecord | null = null;
  if (result.activeSignal && result.activeSignal.entryTime >= cutoffTime) {
    const orig = result.activeSignal;
    const slDist = Math.abs(orig.entryPrice - orig.initialSlPrice);
    const pos = sizeForSlDist(slDist, equity);
    const priceDelta =
      orig.direction === 'BUY'
        ? orig.exitPrice - orig.entryPrice
        : orig.entryPrice - orig.exitPrice;
    const pnlDollars = priceDelta * pos.oz - spreadCostPerOz * pos.oz;
    activeSignal = {
      ...orig,
      id: seqId,
      positionSizeOz: Number(pos.oz.toFixed(2)),
      standardLots: pos.lots,
      riskDollars: Number(pos.riskDollars.toFixed(2)),
      pnlDollars: Number(pnlDollars.toFixed(2)),
      rMultiple: pos.riskDollars > 0 ? Number((pnlDollars / pos.riskDollars).toFixed(2)) : 0,
      equityBefore: Number(equity.toFixed(2)),
      equityAfter: Number((equity + pnlDollars).toFixed(2)),
    };
  }

  const totalSignals = slicedSignals.length;
  const winRate = totalSignals > 0 ? (wins / totalSignals) * 100 : 0;
  const netProfit = equity - startBal;
  const netReturnPct = startBal > 0 ? (netProfit / startBal) * 100 : 0;
  const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 9.99 : 0;
  const avgWinDollars = wins > 0 ? grossWin / wins : 0;
  const avgLossDollars = losses > 0 ? grossLoss / losses : 0;

  const last10Signals = slicedSignals.slice(-10).reverse();
  const last10Wins = last10Signals.filter((s) => s.outcome === 'WIN').length;
  const last10Losses = last10Signals.filter((s) => s.outcome === 'LOSS').length;
  const last10WinRate = last10Signals.length > 0 ? (last10Wins / last10Signals.length) * 100 : 0;
  const last10NetPnl = last10Signals.reduce((acc, s) => acc + s.pnlDollars, 0);

  const weekCutoff = endTime - 7 * 86_400_000;
  const weeklySigs = slicedSignals.filter((s) => s.entryTime >= weekCutoff);
  const weeklyWins = weeklySigs.filter((s) => s.outcome === 'WIN').length;
  const weeklyLosses = weeklySigs.filter((s) => s.outcome === 'LOSS').length;

  const rrSamples = slicedSignals
    .map((s) => {
      const risk = Math.abs(s.entryPrice - s.slPrice);
      return risk > 0 ? Math.abs(s.tpPrice - s.entryPrice) / risk : 0;
    })
    .filter((v) => v > 0);
  const avgRrRatio =
    rrSamples.length > 0
      ? rrSamples.reduce((a, b) => a + b, 0) / rrSamples.length
      : result.metrics.avgRrRatio;

  const lastAtr = result.indicators[candles.length - 1]?.atr ?? 2.5;
  const approxSlDist = Math.max(lastAtr * 1.1, 1.5);
  const nextPos = sizeForSlDist(approxSlDist, equity);

  const sessionMap: { key: Candle['session']; label: string }[] = [
    { key: 'LONDON', label: 'London Hours (02:30–06:00 NY)' },
    { key: 'NY_OPEN', label: 'New York Open (08:00–11:30 NY)' },
    { key: 'NY_PM', label: 'New York Afternoon (11:30–16:00 NY)' },
    { key: 'ASIAN', label: 'Asia Hours (19:00–02:30 NY)' },
    { key: 'OFF_HOURS', label: 'Quiet Transition Hours' },
  ];

  const sessionStats: SessionStats[] = sessionMap.map(({ key, label }) => {
    const st = slicedSignals.filter((s) => s.session === key);
    const sw = st.filter((s) => s.outcome === 'WIN').length;
    const sl = st.filter((s) => s.outcome === 'LOSS').length;
    const pnl = st.reduce((a, s) => a + s.pnlDollars, 0);
    return {
      session: label,
      trades: st.length,
      wins: sw,
      losses: sl,
      winRate: sw + sl > 0 ? (sw / (sw + sl)) * 100 : 0,
      netPnl: Number(pnl.toFixed(2)),
    };
  });

  const marketConditions = computeMarketConditionStats(slicedSignals, result.indicators);

  const fmtSpanDate = (ms: number) =>
    new Date(ms).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      timeZone: 'America/New_York',
    });
  const historySpanLabel = `${fmtSpanDate(effectiveStartTime)} – ${fmtSpanDate(endTime)}`;

  const latestDisplaySignal =
    activeSignal ??
    (slicedSignals.length > 0 ? slicedSignals[slicedSignals.length - 1] : result.latestDisplaySignal);

  return {
    ...result,
    signals: slicedSignals,
    activeSignal,
    latestDisplaySignal,
    last10Signals,
    equityCurve,
    sessionStats,
    marketConditions,
    lookbackNote,
    metrics: {
      ...result.metrics,
      totalSignals,
      wins,
      losses,
      winRate: Number(winRate.toFixed(1)),
      avgRrRatio: Number(avgRrRatio.toFixed(2)),
      last10Wins,
      last10Losses,
      last10WinRate: Number(last10WinRate.toFixed(1)),
      last10NetPnl: Number(last10NetPnl.toFixed(2)),
      weeklyWins,
      weeklyLosses,
      netProfit: Number(netProfit.toFixed(2)),
      netReturnPct: Number(netReturnPct.toFixed(1)),
      finalEquity: Number(equity.toFixed(2)),
      profitFactor: Number(Math.min(9.99, profitFactor).toFixed(2)),
      maxDrawdownPct: Number(maxDdPct.toFixed(2)),
      maxDrawdownDollars: Number(maxDdDollars.toFixed(2)),
      avgWinDollars: Number(avgWinDollars.toFixed(2)),
      avgLossDollars: Number(avgLossDollars.toFixed(2)),
      nextTradeOz: Number(nextPos.oz.toFixed(2)),
      nextTradeLots: Number(nextPos.lots.toFixed(2)),
      historyStartTime: effectiveStartTime,
      historyEndTime: endTime,
      historySpanLabel,
    },
  };
}

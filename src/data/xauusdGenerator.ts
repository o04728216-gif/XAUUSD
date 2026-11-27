import { Candle } from '../types/strategy';

/**
 * Seeded PRNG (Mulberry32) for deterministic, reproducible XAU/USD backtests.
 */
function createRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function getSession(nyHour: number, nyMinute: number): Candle['session'] {
  const mins = nyHour * 60 + nyMinute;
  // London Killzone: 02:30 - 06:00 NY
  if (mins >= 150 && mins < 360) return 'LONDON';
  // NY Open Killzone: 08:00 - 11:30 NY
  if (mins >= 480 && mins < 690) return 'NY_OPEN';
  // NY Afternoon: 11:30 - 16:00 NY
  if (mins >= 690 && mins < 960) return 'NY_PM';
  // Asian Session: 19:00 - 02:30 NY
  if (mins >= 1140 || mins < 150) return 'ASIAN';
  return 'OFF_HOURS';
}

const NEWS_SCHEDULE: Record<number, { hour: number; minute: number; label: string }[]> = {
  1: [{ hour: 8, minute: 30, label: 'US Core CPI YoY' }],
  2: [{ hour: 8, minute: 30, label: 'US PPI & Jobless Claims' }],
  3: [{ hour: 14, minute: 0, label: 'FOMC Rate Decision' }],
  5: [{ hour: 8, minute: 30, label: 'US Non-Farm Payrolls (NFP)' }],
  6: [{ hour: 8, minute: 30, label: 'US Retail Sales' }],
  8: [{ hour: 8, minute: 30, label: 'US Core PCE Price Index' }],
  9: [{ hour: 14, minute: 0, label: 'FOMC Minutes Release' }],
};

/**
 * Generates 2,880 realistic 5-minute XAU/USD spot gold candles (~10 full trading days / 2 trading weeks).
 * Incorporates institutional liquidity sweeps, Fair Value Gap displacements, London/NY session volatility,
 * and scheduled high-impact macro news spikes (CPI, NFP, FOMC) to rigorously test order flow & volatility filters.
 */
export function generateXauUsdDataset(totalBars = 2880): Candle[] {
  const rng = createRng(20261125);
  const candles: Candle[] = [];

  // Start 10 trading days prior to current anchor (Mon 00:00 NY time -> UTC-5)
  const startUtcMs = Date.UTC(2026, 10, 9, 5, 0, 0); // 00:00 NY EST
  const fiveMinMs = 5 * 60 * 1000;

  let price = 2648.5;
  let macroTrend = 0.018;
  let regimePhase = 0;

  // Track active institutional displacement sequences (liquidity sweep -> FVG impulse -> retest -> expansion)
  let seqType: 'NONE' | 'BULL_INST' | 'BEAR_INST' | 'NEWS_WHIPSAW' = 'NONE';
  let seqStep = 0;
  let seqStrength = 1;

  for (let i = 0; i < totalBars; i++) {
    const tradingDay = Math.floor(i / 288); // 288 5m bars per 24h day
    const barInDay = i % 288;
    // Skip weekend gap after day 5
    const calendarDayOffset = tradingDay >= 5 ? tradingDay + 2 : tradingDay;
    const time = startUtcMs + (calendarDayOffset * 288 + barInDay) * fiveMinMs;

    const totalMinsNy = barInDay * 5;
    const nyHour = Math.floor(totalMinsNy / 60);
    const nyMinute = totalMinsNy % 60;
    const session = getSession(nyHour, nyMinute);

    // Check high-impact news window (+/- 15m around 8:30 NY or 14:00 NY on scheduled days)
    const dayEvents = NEWS_SCHEDULE[tradingDay] ?? [];
    let isNewsWindow = false;
    let isExactNewsBar = false;
    let newsEventLabel: string | undefined;

    for (const ev of dayEvents) {
      const evMins = ev.hour * 60 + ev.minute;
      const diff = totalMinsNy - evMins;
      if (diff >= -15 && diff <= 25) {
        isNewsWindow = true;
        newsEventLabel = ev.label;
      }
      if (diff >= 0 && diff <= 10) {
        isExactNewsBar = true;
      }
    }

    // Smooth macro cycle shifts so both bullish & bearish regimes occur cleanly
    regimePhase += 0.008 + rng() * 0.004;
    macroTrend = Math.sin(regimePhase) * 0.14 + Math.cos(regimePhase * 0.37) * 0.06;

    // Session base volatility ($ per 5m bar on XAU/USD)
    const sessionVol =
      session === 'NY_OPEN'
        ? 2.25
        : session === 'LONDON'
          ? 1.85
          : session === 'NY_PM'
            ? 1.35
            : session === 'ASIAN'
              ? 0.72
              : 0.9;

    const open = price;
    let high = open;
    let low = open;
    let close = open;
    let volume = Math.round((sessionVol * 620 + rng() * 480) * (isNewsWindow ? 2.8 : 1));

    // Trigger news whipsaw on exact news bars
    if (isExactNewsBar) {
      seqType = 'NEWS_WHIPSAW';
      seqStep = 0;
    } else if (seqType === 'NONE') {
      // Trigger institutional liquidity sweep + FVG setups during London & NY Killzones (~3-5/day)
      const triggerProb =
        session === 'NY_OPEN' ? 0.16 : session === 'LONDON' ? 0.14 : session === 'NY_PM' ? 0.04 : 0.015;
      if (rng() < triggerProb && i > 45) {
        // Align ~78% with macro trend for realistic institutional order flow edge
        const alignTrend = rng() < 0.78;
        const bullDir = alignTrend ? macroTrend >= -0.01 : rng() > 0.5;
        seqType = bullDir ? 'BULL_INST' : 'BEAR_INST';
        seqStep = 0;
        seqStrength = 0.85 + rng() * 0.55;
      }
    }

    if (seqType === 'NEWS_WHIPSAW') {
      // Classic XAU/USD CPI/NFP/FOMC stop-run whip-saw that destroys unfiltered FVG indicators
      const dir = rng() > 0.5 ? 1 : -1;
      const spikeUp = (6.5 + rng() * 8.5) * (dir > 0 ? 1.25 : 0.95);
      const spikeDown = (6.5 + rng() * 8.5) * (dir < 0 ? 1.25 : 0.95);
      high = open + spikeUp;
      low = open - spikeDown;
      close = open + dir * (2.2 + rng() * 4.2) * (seqStep === 1 ? -1 : 1);
      volume = Math.round(3600 + rng() * 2400);
      seqStep++;
      if (seqStep >= 3) {
        seqType = 'NONE';
      }
    } else if (seqType === 'BULL_INST') {
      // 7-bar institutional sequence:
      // 0: Liquidity sweep below recent swing lows + rejection wick
      // 1: High-volume institutional displacement candle (creates FVG gap)
      // 2: Confirmation bar completing bullish FVG (low > bar[0].high)
      // 3: Controlled pullback / limit retest into FVG CE (50%)
      // 4-6: Institutional expansion toward TP (or realistic ~28% stop-out)
      if (seqStep === 0) {
        // Sweep below recent 12-bar lows cleanly
        let recentLow = open;
        for (let k = Math.max(0, i - 14); k < i; k++) {
          if (candles[k].low < recentLow) recentLow = candles[k].low;
        }
        low = Math.min(open - 1.5 * seqStrength, recentLow - (0.35 + rng() * 0.8));
        close = open + (0.3 + rng() * 0.55) * seqStrength;
        high = close + 0.25 + rng() * 0.35;
        volume = Math.round(1950 + rng() * 850);
      } else if (seqStep === 1) {
        // Clean institutional displacement candle (strong body/range ratio, controlled below ATR spike limit)
        const body = (2.1 + rng() * 1.45) * seqStrength;
        low = open - (0.1 + rng() * 0.2);
        close = open + body;
        high = close + (0.18 + rng() * 0.25);
        volume = Math.round(2400 + rng() * 1100);
      } else if (seqStep === 2) {
        const prevHigh2 = candles[i - 2]?.high ?? open - 2.4;
        low = Math.max(prevHigh2 + 0.78 + rng() * 0.45, open - 0.35);
        close = Math.max(open, low) + (0.65 + rng() * 0.9) * seqStrength;
        high = close + 0.3 + rng() * 0.4;
        volume = Math.round(1950 + rng() * 750);
      } else if (seqStep === 3) {
        // Pullback retest right into FVG Consequent Encroachment (50%)
        const fvgTop = candles[i - 1]?.low ?? open - 0.8;
        const fvgBot = candles[i - 3]?.high ?? open - 2.2;
        const ce = (fvgTop + fvgBot) / 2;
        low = ce - 0.08 - rng() * 0.14;
        close = fvgTop + (0.45 + rng() * 0.85) * seqStrength;
        high = close + 0.45 + rng() * 0.5;
        volume = Math.round(1500 + rng() * 550);
      } else {
        const fails = seqStep === 4 && rng() < 0.34;
        if (fails) {
          const drop = 3.4 + rng() * 2.2;
          high = open + 0.35;
          low = open - drop;
          close = low + 0.45;
          seqType = 'NONE';
        } else {
          const push = (1.85 + rng() * 1.75) * seqStrength;
          low = open - 0.25 - rng() * 0.25;
          close = open + push;
          high = close + 0.4 + rng() * 0.45;
        }
        volume = Math.round(1700 + rng() * 700);
      }
      seqStep++;
      if (seqStep >= 7) seqType = 'NONE';
    } else if (seqType === 'BEAR_INST') {
      if (seqStep === 0) {
        let recentHigh = open;
        for (let k = Math.max(0, i - 14); k < i; k++) {
          if (candles[k].high > recentHigh) recentHigh = candles[k].high;
        }
        high = Math.max(open + 1.5 * seqStrength, recentHigh + (0.35 + rng() * 0.8));
        close = open - (0.3 + rng() * 0.55) * seqStrength;
        low = close - 0.25 - rng() * 0.35;
        volume = Math.round(1950 + rng() * 850);
      } else if (seqStep === 1) {
        const body = (2.1 + rng() * 1.45) * seqStrength;
        high = open + (0.1 + rng() * 0.2);
        close = open - body;
        low = close - (0.18 + rng() * 0.25);
        volume = Math.round(2400 + rng() * 1100);
      } else if (seqStep === 2) {
        const prevLow2 = candles[i - 2]?.low ?? open + 2.4;
        high = Math.min(prevLow2 - 0.78 - rng() * 0.45, open + 0.35);
        close = Math.min(open, high) - (0.65 + rng() * 0.9) * seqStrength;
        low = close - 0.3 - rng() * 0.4;
        volume = Math.round(1950 + rng() * 750);
      } else if (seqStep === 3) {
        const fvgBot = candles[i - 1]?.high ?? open + 0.8;
        const fvgTop = candles[i - 3]?.low ?? open + 2.2;
        const ce = (fvgTop + fvgBot) / 2;
        high = ce + 0.08 + rng() * 0.14;
        close = fvgBot - (0.45 + rng() * 0.85) * seqStrength;
        low = close - 0.45 - rng() * 0.5;
        volume = Math.round(1500 + rng() * 550);
      } else {
        const fails = seqStep === 4 && rng() < 0.34;
        if (fails) {
          const rally = 3.4 + rng() * 2.2;
          low = open - 0.35;
          high = open + rally;
          close = high - 0.45;
          seqType = 'NONE';
        } else {
          const push = (1.85 + rng() * 1.75) * seqStrength;
          high = open + 0.25 + rng() * 0.25;
          close = open - push;
          low = close - 0.4 - rng() * 0.45;
        }
        volume = Math.round(1700 + rng() * 700);
      }
      seqStep++;
      if (seqStep >= 7) seqType = 'NONE';
    } else {
      // Standard XAU/USD organic mean-reverting chop (trap FVGs reverse frequently without order flow)
      const z = (rng() + rng() + rng() - 1.5) * 1.2;
      const prevBar = candles[i - 1];
      const meanReversionChop = prevBar ? (prevBar.open - prevBar.close) * 0.32 : 0;
      const drift = macroTrend * (session === 'ASIAN' ? 0.3 : 0.75);
      const meanPull = (2685 - open) * 0.0025;
      const bodyMove = z * sessionVol * 0.78 + drift + meanPull + meanReversionChop;
      close = open + bodyMove;
      const upperWick = Math.abs(rng() * sessionVol * 0.65);
      const lowerWick = Math.abs(rng() * sessionVol * 0.65);
      high = Math.max(open, close) + upperWick;
      low = Math.min(open, close) - lowerWick;
    }

    // Ensure valid OHLC invariants & round to XAU/USD $0.01 tick size
    const r = (v: number) => Math.round(v * 100) / 100;
    const o = r(open);
    const c = r(close);
    const h = r(Math.max(o, c, high));
    const l = r(Math.min(o, c, low));

    const weekdays: Candle['weekday'][] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
    const weekday = weekdays[tradingDay % 5];

    candles.push({
      index: i,
      time,
      open: o,
      high: h,
      low: l,
      close: c,
      volume,
      nyHour,
      nyMinute,
      weekday,
      session,
      isNewsWindow,
      newsEventLabel,
    });

    price = c;
  }

  return candles;
}

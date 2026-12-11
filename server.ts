import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import {
  evaluateAllSignalEngines,
  isGoldWeekendClosedAt,
  LockedLiveExit,
  SIGNAL_STRATEGIES,
  SignalUserSettings,
} from './src/engine/signalEngine.ts';
import {
  evaluateSmartMultiTimeframeRadar,
  SCAN_TIMEFRAMES,
  type SmartRadarSnapshot,
} from './src/engine/smartScanner.ts';
import type {
  Candle,
  ConcreteEngineId,
  LookbackWindow,
  RrMode,
  SignalEngineId,
  SignalRecord,
} from './src/types/strategy.ts';
import { exnessAutoTrader } from './src/server/exnessAutoTrader.ts';
import { generateMt4BridgeEa, generateMt5BridgeEa } from './src/server/eaGenerator.ts';
import { loadVault, saveTelegramVault } from './src/server/persistentConfig.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Deterministic fingerprint of the deployed platform & strategy code.
 * Changes automatically on every new GitHub push / Coolify deploy so the entire
 * website & winning strategies update cleanly while preserving Exness + Telegram 24/7 connections.
 */
function computePlatformReleaseHash(): string {
  const hash = crypto.createHash('sha256');
  const trackedFiles = [
    path.resolve(__dirname, 'src/engine/signalEngine.ts'),
    path.resolve(__dirname, 'src/engine/smartScanner.ts'),
    path.resolve(__dirname, 'src/App.tsx'),
    path.resolve(__dirname, 'dist/index.html'),
  ];
  for (const filePath of trackedFiles) {
    try {
      if (fs.existsSync(filePath)) {
        hash.update(filePath);
        hash.update(fs.readFileSync(filePath));
      }
    } catch {
      // Ignore unreadable optional files (e.g. dist/index.html in dev mode)
    }
  }
  return hash.digest('hex').slice(0, 16);
}

const PLATFORM_RELEASE_HASH = computePlatformReleaseHash();

const TELEGRAM_TOKEN_RE = /^\d{6,15}:[A-Za-z0-9_-]{20,64}$/;
const TELEGRAM_CHAT_ID_RE = /^(-?\d{5,20}|@[A-Za-z][A-Za-z0-9_]{3,31})$/;
const VALID_ENGINE_IDS = new Set<string>(['auto_best', ...SIGNAL_STRATEGIES.map((s) => s.id)]);
const VALID_LOOKBACKS = new Set<LookbackWindow>(['1w', '1m', '2m', '3m', 'all']);
const telegramRateMap = new Map<string, number[]>();

function isRateLimited(key: string, maxPerMin = 24): boolean {
  const now = Date.now();
  const windowStart = now - 60_000;
  const arr = (telegramRateMap.get(key) ?? []).filter((t) => t > windowStart);
  if (arr.length >= maxPerMin) {
    telegramRateMap.set(key, arr);
    return true;
  }
  arr.push(now);
  telegramRateMap.set(key, arr);
  return false;
}

async function sendTelegramMessage(
  rawToken: string | undefined,
  rawChatId: string | undefined,
  rawText: string
): Promise<{ ok: boolean; error?: string }> {
  const envToken = (process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
  const envChatId = (process.env.TELEGRAM_CHAT_ID ?? '').trim();

  const token = (rawToken ?? '').trim() || envToken;
  const chatId = (rawChatId ?? '').trim() || envChatId;
  const text = rawText.trim();

  if (!token || !TELEGRAM_TOKEN_RE.test(token)) {
    return { ok: false, error: 'Invalid Telegram Bot Token format (expected 123456789:ABC...)' };
  }
  if (!chatId || !TELEGRAM_CHAT_ID_RE.test(chatId)) {
    return { ok: false, error: 'Invalid Telegram Chat ID format (expected numeric ID or @channel)' };
  }
  if (!text || text.length > 3500) {
    return { ok: false, error: 'Alert message must be between 1 and 3,500 characters' };
  }

  // Strictly hardcode Telegram's official HTTPS API endpoint (validated token prevents path manipulation)
  const endpoint = `https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`;
  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(7000),
    });

    const data = (await resp.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
    if (!resp.ok || !data?.ok) {
      return {
        ok: false,
        error: data?.description ? `Telegram rejected message: ${data.description}` : `Telegram HTTP ${resp.status}`,
      };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Could not reach Telegram servers. Check connection and try again.' };
  }
}

type Timeframe = '1m' | '5m' | '15m' | '30m' | '1h' | '4h' | '1d';
type Weekday = 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri' | 'Sat' | 'Sun';

const ALLOWED_TIMEFRAMES = new Set<Timeframe>(['1m', '5m', '15m', '30m', '1h', '4h', '1d']);

interface RawCandle {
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

interface CacheEntry {
  fetchedAt: number;
  payload: {
    candles: RawCandle[];
    source: string;
    symbol: string;
    isLive: boolean;
    timeframe: Timeframe;
    lastUpdated: number;
  };
}

const cache = new Map<Timeframe, CacheEntry>();
const CACHE_TTL_MS = 15_000;

const TF_DURATION_MS: Record<Timeframe, number> = {
  '1m': 60_000,
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '30m': 30 * 60_000,
  '1h': 60 * 60_000,
  '4h': 4 * 60 * 60_000,
  '1d': 24 * 60 * 60_000,
};

let lastTickCache: { price: number; time: number; source: string } | null = null;
let lastTickFetchedAt = 0;

const nyFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour12: false,
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

function getNyParts(ms: number): { hour: number; minute: number; weekday: Weekday } {
  const parts = nyFormatter.formatToParts(new Date(ms));
  let hour = 0;
  let minute = 0;
  let weekday: Weekday = 'Mon';
  for (const p of parts) {
    if (p.type === 'hour') hour = parseInt(p.value, 10) % 24;
    if (p.type === 'minute') minute = parseInt(p.value, 10);
    if (p.type === 'weekday') weekday = p.value.slice(0, 3) as Weekday;
  }
  return { hour, minute, weekday };
}

function getSession(nyHour: number, nyMinute: number): RawCandle['session'] {
  const mins = nyHour * 60 + nyMinute;
  if (mins >= 150 && mins < 360) return 'LONDON';
  if (mins >= 480 && mins < 690) return 'NY_OPEN';
  if (mins >= 690 && mins < 960) return 'NY_PM';
  if (mins >= 1140 || mins < 150) return 'ASIAN';
  return 'OFF_HOURS';
}

function detectNewsWindow(nyHour: number, nyMinute: number, weekday: Weekday): { isNews: boolean; label?: string } {
  if (weekday === 'Sat' || weekday === 'Sun') return { isNews: false };
  const mins = nyHour * 60 + nyMinute;
  if (mins >= 495 && mins <= 525) {
    return { isNews: true, label: 'US 8:30 AM Macro Window' };
  }
  if (weekday === 'Wed' && mins >= 825 && mins <= 870) {
    return { isNews: true, label: 'FOMC Afternoon Window' };
  }
  return { isNews: false };
}

function normalizeCandles(
  rows: { time: number; open: number; high: number; low: number; close: number; volume: number }[],
  weekdaysOnly: boolean
): RawCandle[] {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const out: RawCandle[] = [];
  for (const row of rows) {
    const { hour, minute, weekday } = getNyParts(row.time);
    // Only filter crypto weekend bars (Sat + Sun before 18:00 NY forex open); never strip real Forex sessions
    if (weekdaysOnly && (weekday === 'Sat' || (weekday === 'Sun' && hour < 18))) {
      continue;
    }
    const news = detectNewsWindow(hour, minute, weekday);
    out.push({
      index: out.length,
      time: row.time,
      open: r2(row.open),
      high: r2(row.high),
      low: r2(row.low),
      close: r2(row.close),
      volume: Math.max(1, Math.round(row.volume * 100) / 100),
      nyHour: hour,
      nyMinute: minute,
      weekday,
      session: getSession(hour, minute),
      isNewsWindow: news.isNews,
      newsEventLabel: news.label,
    });
  }
  return out;
}

async function fetchBinanceBatch(tf: Timeframe, limit: number, endTime?: number) {
  const qs = `symbol=PAXGUSDT&interval=${tf}&limit=${limit}${endTime ? `&endTime=${endTime}` : ''}`;
  const url = `https://data-api.binance.vision/api/v3/klines?${qs}`;
  const resp = await fetch(url, {
    headers: { 'User-Agent': 'AurumSignals/1.0' },
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) throw new Error(`Binance Vision HTTP ${resp.status}`);
  const raw = (await resp.json()) as unknown[][];
  if (!Array.isArray(raw)) throw new Error('Invalid klines format');
  return raw.map((k) => ({
    time: Number(k[0]),
    open: parseFloat(String(k[1])),
    high: parseFloat(String(k[2])),
    low: parseFloat(String(k[3])),
    close: parseFloat(String(k[4])),
    volume: parseFloat(String(k[5])) * 100,
  }));
}

async function fetchBinancePaxg(tf: Timeframe): Promise<RawCandle[]> {
  // Fetch deep real historical Gold candles across multiple paginated 1000-bar batches
  const pagesByTf: Record<Timeframe, number> = {
    '1m': 5,   // ~5,000 1m bars (~3.5+ days)
    '5m': 6,   // ~6,000 5m bars (~3+ weeks)
    '15m': 6,  // ~6,000 15m bars (~2 months)
    '30m': 6,  // ~6,000 30m bars (~4 months)
    '1h': 6,   // ~6,000 1h bars (~8+ months)
    '4h': 6,   // ~6,000 4h bars (~2.7+ years)
    '1d': 3,   // All available daily history back to PAXG inception (2020+)
  };
  const maxPages = pagesByTf[tf];

  const batches: Awaited<ReturnType<typeof fetchBinanceBatch>>[] = [];
  let cursorEnd: number | undefined = undefined;

  for (let p = 0; p < maxPages; p++) {
    try {
      const batch = await fetchBinanceBatch(tf, 1000, cursorEnd);
      if (batch.length === 0) break;
      batches.unshift(batch);
      if (batch.length < 1000) break; // Reached earliest available candle!
      cursorEnd = batch[0].time - 1;
    } catch (err) {
      if (batches.length === 0) throw err;
      break; // Keep all earlier batches if a deeper page times out
    }
  }

  const combined = batches.flat();
  if (combined.length < 30) throw new Error('Insufficient klines');

  // Deduplicate by timestamp just in case
  const seen = new Set<number>();
  const deduped = combined.filter((row) => {
    if (seen.has(row.time)) return false;
    seen.add(row.time);
    return true;
  });

  return normalizeCandles(deduped, tf !== '1d');
}

interface SwissquoteBboEntry {
  ts?: number;
  spreadProfilePrices?: Array<{
    spreadProfile?: string;
    bid?: number;
    ask?: number;
  }>;
}

interface OhlcvRow {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const immutableStore = new Map<Timeframe, RawCandle[]>();
// Tracks the timestamp of any temporary Swissquote-only live forming bar so it is NEVER frozen
// into closed history before Dukascopy publishes the canonical official bar OHLCV.
const syntheticFormingBarTime = new Map<Timeframe, number>();

async function fetchSwissquoteXauUsd(): Promise<{
  price: number;
  bid: number;
  ask: number;
  ts: number | null;
} | null> {
  try {
    const resp = await fetch(
      'https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD',
      {
        headers: { 'User-Agent': 'AurumSignals/1.0' },
        signal: AbortSignal.timeout(4500),
      }
    );
    if (!resp.ok) return null;
    const raw = (await resp.json()) as SwissquoteBboEntry[];
    if (!Array.isArray(raw)) return null;

    for (const entry of raw) {
      const profiles = entry.spreadProfilePrices ?? [];
      const chosen =
        profiles.find((p) => p.spreadProfile === 'standard' && p.bid && p.ask) ??
        profiles.find((p) => (p.bid ?? 0) > 100 && (p.ask ?? 0) > 100);
      if (chosen && chosen.bid && chosen.ask && chosen.bid > 100 && chosen.ask > 100) {
        const mid = Math.round(((chosen.bid + chosen.ask) / 2) * 100) / 100;
        return {
          price: mid,
          bid: Math.round(chosen.bid * 100) / 100,
          ask: Math.round(chosen.ask * 100) / 100,
          ts: typeof entry.ts === 'number' && entry.ts > 1_000_000_000_000 ? entry.ts : null,
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Append-only merge that NEVER mutates or drops already-closed official Dukascopy bars,
 * and strictly prevents synthetic Swissquote placeholders from being frozen into closed history.
 * Guarantees 100% zero-repaint AND 100% identical closed candles across Production and Preview.
 */
function mergeImmutableCandles(
  tf: Timeframe,
  incoming: RawCandle[],
  incomingSyntheticTime: number | null = null
): RawCandle[] {
  const tfMs = TF_DURATION_MS[tf];
  const minStepMs = Math.floor(tfMs * 0.8);

  // Deduplicate incoming by exact timestamp and sort ascending
  const byTime = new Map<number, RawCandle>();
  for (const c of incoming) {
    byTime.set(c.time, c);
  }
  const cleanIncoming = Array.from(byTime.values()).sort((a, b) => a.time - b.time);

  const existing = immutableStore.get(tf);
  if (!existing || existing.length === 0) {
    const seeded = cleanIncoming.map((c, idx) => ({ ...c, index: idx }));
    immutableStore.set(tf, seeded);
    if (incomingSyntheticTime !== null && seeded[seeded.length - 1]?.time === incomingSyntheticTime) {
      syntheticFormingBarTime.set(tf, incomingSyntheticTime);
    } else {
      syntheticFormingBarTime.delete(tf);
    }
    return seeded;
  }

  // Keep ALL previously closed official candles (0 .. existing.length - 2) 100% untouched & immutable!
  const merged = existing.slice(0, -1);
  const prevLive = existing[existing.length - 1];
  const prevWasSynthetic = syntheticFormingBarTime.get(tf) === prevLive.time;

  const matchingPrevLive = cleanIncoming.find(
    (c) => c.time === prevLive.time || (c.time > prevLive.time && c.time < prevLive.time + minStepMs)
  );
  const strictlyNewer = cleanIncoming.filter((c) => c.time >= prevLive.time + minStepMs);

  const matchIsOfficial =
    Boolean(matchingPrevLive) && matchingPrevLive!.time !== incomingSyntheticTime;

  if (matchingPrevLive) {
    if (matchIsOfficial && (strictlyNewer.length > 0 || prevWasSynthetic)) {
      // Bar is now officially published by Dukascopy BEFORE ever being evaluated as a closed bar:
      // adopt Dukascopy's canonical bank OHLCV so Production & Preview match 100% identically!
      merged.push({
        ...matchingPrevLive,
        time: prevLive.time,
        index: merged.length,
      });
    } else {
      // Still forming in the same live bucket: expand high/low monotonically so nothing un-touches
      merged.push({
        ...matchingPrevLive,
        time: prevLive.time,
        index: merged.length,
        open: prevLive.open,
        high: Math.max(prevLive.high, matchingPrevLive.high),
        low: Math.min(prevLive.low, matchingPrevLive.low),
        volume: Math.max(prevLive.volume, matchingPrevLive.volume),
      });
    }
  } else {
    merged.push({ ...prevLive, index: merged.length });
  }

  let lastTime = merged[merged.length - 1].time;
  let lastIsSynthetic = prevWasSynthetic && !matchIsOfficial;

  for (const nb of strictlyNewer) {
    const nbIsSynthetic = nb.time === incomingSyntheticTime;
    // CRITICAL: Never push a newer synthetic forming bar on top of an unfinalized synthetic bar!
    // Wait until Dukascopy publishes the official bar so Production never fires ghost trades.
    if (lastIsSynthetic && nbIsSynthetic) {
      continue;
    }
    if (nb.time >= lastTime + minStepMs) {
      merged.push({ ...nb, index: merged.length });
      lastTime = nb.time;
      lastIsSynthetic = nbIsSynthetic;
    }
  }

  immutableStore.set(tf, merged);
  if (lastIsSynthetic) {
    syntheticFormingBarTime.set(tf, merged[merged.length - 1].time);
  } else {
    syntheticFormingBarTime.delete(tf);
  }
  return merged;
}

async function fetchDukascopyRaw(
  dukaInterval: string,
  limit: number,
  lastUpdate: number = Date.now()
): Promise<OhlcvRow[]> {
  const url =
    `https://freeserv.dukascopy.com/2.0/index.php?path=chart/json3` +
    `&splits=true&stocks=true&time_direction=P&jsonp=cb` +
    `&last_update=${Math.floor(lastUpdate)}&offer_side=B` +
    `&instrument=XAU%2FUSD&interval=${encodeURIComponent(dukaInterval)}&limit=${limit}`;

  const resp = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      Referer: 'https://www.dukascopy.com/swiss/english/marketwatch/charts/',
    },
    signal: AbortSignal.timeout(9000),
  });
  if (!resp.ok) throw new Error(`Dukascopy HTTP ${resp.status}`);

  const text = await resp.text();
  const match = text.match(/^[^(]+\(([\s\S]*)\);?\s*$/);
  if (!match) throw new Error('Invalid Dukascopy JSONP format');

  const parsed = JSON.parse(match[1]) as unknown;
  if (!Array.isArray(parsed)) throw new Error('Invalid Dukascopy candle array');

  const byTime = new Map<number, OhlcvRow>();
  for (const item of parsed) {
    if (!Array.isArray(item) || item.length < 5) continue;
    const t = Number(item[0]);
    const o = Number(item[1]);
    const h = Number(item[2]);
    const l = Number(item[3]);
    const c = Number(item[4]);
    const v = Number(item[5] ?? 1);
    if (
      !Number.isFinite(t) ||
      t <= 0 ||
      !Number.isFinite(o) ||
      !Number.isFinite(h) ||
      !Number.isFinite(l) ||
      !Number.isFinite(c) ||
      o <= 100 ||
      c <= 100
    ) {
      continue;
    }
    byTime.set(t, {
      time: t,
      open: o,
      high: Math.max(o, h, l, c),
      low: Math.min(o, h, l, c),
      close: c,
      volume: Number.isFinite(v) && v > 0 ? v : 1,
    });
  }

  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

/**
 * Real-Time Institutional Forex Spot XAU/USD feed via Dukascopy Bank + live Swissquote BBO ticks.
 * Zero 10-minute futures delay, zero artificial basis offset, exact timeframe-aligned forming bar.
 */
async function fetchDukascopyXauUsd(tf: Timeframe): Promise<{ candles: RawCandle[]; source: string }> {
  const cfgMap: Record<
    Timeframe,
    { interval: string; limit: number; deepPages: number; subInterval?: string; subLimit?: number }
  > = {
    '1m': { interval: '1MIN', limit: 1500, deepPages: 8 },
    '5m': { interval: '5MIN', limit: 1500, deepPages: 13, subInterval: '1MIN', subLimit: 20 },
    '15m': { interval: '15MIN', limit: 1500, deepPages: 10, subInterval: '1MIN', subLimit: 40 },
    '30m': { interval: '30MIN', limit: 1000, deepPages: 12, subInterval: '1MIN', subLimit: 70 },
    '1h': { interval: '1HOUR', limit: 1500, deepPages: 10, subInterval: '1MIN', subLimit: 130 },
    '4h': { interval: '4HOUR', limit: 1500, deepPages: 6, subInterval: '1MIN', subLimit: 280 },
    '1d': { interval: '1DAY', limit: 1500, deepPages: 4, subInterval: '5MIN', subLimit: 320 },
  };
  const cfg = cfgMap[tf];
  const tfMs = TF_DURATION_MS[tf];
  const now = Date.now();
  const hasDeepHistory = (immutableStore.get(tf)?.length ?? 0) >= 500;
  const page1Limit = hasDeepHistory ? 30 : cfg.limit;

  // Fetch primary bars, recent sub-bars (for exact live forming candle), and Swissquote spot quote in parallel
  const [page1, subBars, spotQuote] = await Promise.all([
    fetchDukascopyRaw(cfg.interval, page1Limit, now),
    cfg.subInterval
      ? fetchDukascopyRaw(cfg.subInterval, cfg.subLimit ?? 60, now).catch(() => [] as OhlcvRow[])
      : Promise.resolve([] as OhlcvRow[]),
    fetchSwissquoteXauUsd(),
  ]);

  if (!hasDeepHistory && page1.length < 30) {
    throw new Error('Insufficient Dukascopy XAU/USD candles');
  }
  if (page1.length === 0) {
    throw new Error('Empty Dukascopy XAU/USD response');
  }

  // On initial load for each timeframe, paginate deeply back for maximum verified non-repainting history.
  // On subsequent live refreshes, only 30 latest bars + subBars are fetched (<250ms) and merged immutably!
  const allRowsMap = new Map<number, OhlcvRow>();
  for (const r of page1) {
    allRowsMap.set(r.time, r);
  }

  if (!hasDeepHistory && cfg.deepPages > 1) {
    let cursor = page1[0].time - 1;
    for (let p = 1; p < cfg.deepPages; p++) {
      try {
        const olderPage = await fetchDukascopyRaw(cfg.interval, cfg.limit, cursor);
        if (olderPage.length === 0) break;
        const earliestInPage = olderPage[0].time;
        if (earliestInPage >= cursor) break;
        for (const r of olderPage) {
          if (r.time < cursor) allRowsMap.set(r.time, r);
        }
        cursor = earliestInPage - 1;
        if (olderPage.length < Math.floor(cfg.limit * 0.5)) break; // Reached earliest available Forex Spot history
      } catch {
        break; // Preserve all already-fetched deep pages if an older page times out
      }
    }
  }

  const rows = Array.from(allRowsMap.values()).sort((a, b) => a.time - b.time);
  const lastCompleted = rows[rows.length - 1];

  const spotFresh =
    spotQuote !== null &&
    spotQuote.price > 100 &&
    (spotQuote.ts === null || now - spotQuote.ts < 15 * 60_000);
  const spotMid = spotFresh ? spotQuote!.price : null;

  let syntheticTime: number | null = null;

  if (tf === '1m') {
    const currentBucketStart = Math.floor(now / tfMs) * tfMs;
    const marketOpen = now - lastCompleted.time < 10 * 60_000;
    if (spotMid !== null && marketOpen && Math.abs(spotMid - lastCompleted.close) < 25) {
      if (lastCompleted.time === currentBucketStart) {
        lastCompleted.close = spotMid;
        lastCompleted.high = Math.max(lastCompleted.high, spotMid);
        lastCompleted.low = Math.min(lastCompleted.low, spotMid);
      } else if (currentBucketStart === lastCompleted.time + tfMs) {
        // Only append the immediate live forming bucket right after the latest official closed bar
        rows.push({
          time: currentBucketStart,
          open: lastCompleted.close,
          high: Math.max(lastCompleted.close, spotMid),
          low: Math.min(lastCompleted.close, spotMid),
          close: spotMid,
          volume: 1,
        });
        syntheticTime = currentBucketStart;
      }
    }
  } else {
    // Build any completed/forming buckets newer than Dukascopy's last higher-TF candle from real sub-bars
    const dayRolloverOffset = tf === '1d' ? lastCompleted.time % tfMs : 0;
    const bucketOf = (t: number) =>
      tf === '1d'
        ? Math.floor((t - dayRolloverOffset) / tfMs) * tfMs + dayRolloverOffset
        : Math.floor(t / tfMs) * tfMs;

    const minNewBucketTime = lastCompleted.time + tfMs;
    const extraBuckets = new Map<number, OhlcvRow>();

    for (const sb of subBars) {
      const bTime = bucketOf(sb.time);
      if (bTime < minNewBucketTime) continue;
      const existingBucket = extraBuckets.get(bTime);
      if (!existingBucket) {
        extraBuckets.set(bTime, {
          time: bTime,
          open: sb.open,
          high: sb.high,
          low: sb.low,
          close: sb.close,
          volume: sb.volume,
        });
      } else {
        existingBucket.high = Math.max(existingBucket.high, sb.high);
        existingBucket.low = Math.min(existingBucket.low, sb.low);
        existingBucket.close = sb.close;
        existingBucket.volume += sb.volume;
      }
    }

    const sortedExtra = Array.from(extraBuckets.values()).sort((a, b) => a.time - b.time);
    for (const eb of sortedExtra) {
      rows.push(eb);
    }

    const newestBar = rows[rows.length - 1];
    const newestSubTime = subBars.length > 0 ? subBars[subBars.length - 1].time : newestBar.time;
    const currentBucketStart = bucketOf(now);
    const marketOpen = now - newestSubTime < 15 * 60_000;

    if (spotMid !== null && marketOpen && Math.abs(spotMid - newestBar.close) < 25) {
      if (newestBar.time === currentBucketStart) {
        newestBar.close = spotMid;
        newestBar.high = Math.max(newestBar.high, spotMid);
        newestBar.low = Math.min(newestBar.low, spotMid);
      } else if (
        newestBar.time < currentBucketStart &&
        currentBucketStart - newestBar.time <= tfMs
      ) {
        rows.push({
          time: currentBucketStart,
          open: newestBar.close,
          high: Math.max(newestBar.close, spotMid),
          low: Math.min(newestBar.close, spotMid),
          close: spotMid,
          volume: 1,
        });
        syntheticTime = currentBucketStart;
      }
    }
  }

  // Real Forex Spot XAU/USD candles: never strip Sunday evening NY open sessions!
  const normalized = normalizeCandles(rows, false);
  const immutableCandles = mergeImmutableCandles(tf, normalized, syntheticTime);

  return {
    candles: immutableCandles,
    source: 'Live Forex XAU/USD (Dukascopy)',
  };
}

// === 24/7 SERVER-SIDE ZERO-REPAINT XAU/USD SIGNAL & TELEGRAM WORKER ===

interface ServerDeliveryLog {
  id: number;
  time: number;
  kind: 'TEST' | 'NEW_SIGNAL' | 'HIT_TP' | 'HIT_SL' | 'MANUAL';
  summary: string;
  ok: boolean;
  error?: string;
}

interface ServerWorkerState {
  running: boolean;
  telegramEnabled: boolean;
  botToken: string; // Stored strictly in server memory or process.env — NEVER exposed in responses
  chatId: string;
  timeframe: Timeframe;
  rrMode: RrMode;
  engineId: SignalEngineId;
  startingBalance: number;
  riskPercent: number;
  lotSizingMode: 'auto_risk' | 'manual_lot';
  manualLotSize: number;
  autoSwitchTimeframe: boolean;
  minConfidence: number;
  skipNewsSpikes: boolean;
  skipWeekends: boolean;
  lookback: LookbackWindow;
  autoCompound: boolean;
  notifyNewSignal: boolean;
  notifyOutcome: boolean;
  resolvedEngineId: ConcreteEngineId | null;
  resolvedEngineName: string;
  smartRadar: SmartRadarSnapshot | null;
  seededContexts: Set<string>;
  lastCheckedAt: number | null;
  lastPrice: number | null;
  lastError: string | null;
  baselineContextKey: string;
  seenOpenKeys: Set<string>;
  seenClosedKeys: Set<string>;
  liveLockedExits: Record<string, LockedLiveExit>;
  lastBucket: number;
  lastCandleRefreshAt: number;
  logs: ServerDeliveryLog[];
  logSeq: number;
  isPolling: boolean;
  timer: ReturnType<typeof setInterval> | null;
}

function maskChatId(id: string): string {
  const clean = id.trim();
  if (!clean) return '';
  if (clean.startsWith('@')) {
    return clean.length <= 5 ? '@***' : `${clean.slice(0, 3)}***${clean.slice(-2)}`;
  }
  if (clean.length <= 4) return '****';
  return `${'*'.repeat(Math.min(6, clean.length - 4))}${clean.slice(-4)}`;
}

function parseEnvTimeframe(): Timeframe {
  const raw = String(process.env.ALERT_TIMEFRAME || '1m').toLowerCase() as Timeframe;
  return ALLOWED_TIMEFRAMES.has(raw) ? raw : '1m';
}

function parseEnvRrMode(): RrMode {
  return process.env.ALERT_RR_MODE === 'positive_rr' ? 'positive_rr' : 'high_winrate';
}

function parseEnvEngineId(): SignalEngineId {
  const raw = String(process.env.ALERT_ENGINE_ID || 'auto_best');
  return VALID_ENGINE_IDS.has(raw) ? (raw as SignalEngineId) : 'auto_best';
}

function createInitialServerWorker(): ServerWorkerState {
  const saved = loadVault().telegram;

  // Detect a fresh code deploy (different releaseHash than what was last persisted on disk).
  // On a new deploy: KEEP Exness connection + Telegram 24/7 credentials/enabled state 100% intact,
  // and refresh ALL platform/strategy defaults to the exact newly deployed code!
  const isNewDeploy = Boolean(saved && saved.releaseHash !== PLATFORM_RELEASE_HASH);
  const strategySaved = isNewDeploy ? undefined : saved;

  let botToken =
    typeof saved?.botToken === 'string' && TELEGRAM_TOKEN_RE.test(saved.botToken.trim())
      ? saved.botToken.trim()
      : '';
  let chatId =
    typeof saved?.chatId === 'string' && TELEGRAM_CHAT_ID_RE.test(saved.chatId.trim())
      ? saved.chatId.trim()
      : '';

  // Non-empty Coolify env vars override without erasing saved vault creds when blank
  const envToken = (process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
  const envChat = (process.env.TELEGRAM_CHAT_ID ?? '').trim();
  if (envToken && TELEGRAM_TOKEN_RE.test(envToken)) botToken = envToken;
  if (envChat && TELEGRAM_CHAT_ID_RE.test(envChat)) chatId = envChat;

  const savedTf =
    strategySaved?.timeframe && ALLOWED_TIMEFRAMES.has(strategySaved.timeframe)
      ? strategySaved.timeframe
      : null;
  const envTfRaw = (process.env.ALERT_TIMEFRAME ?? '').trim().toLowerCase() as Timeframe;
  const timeframe: Timeframe =
    envTfRaw && ALLOWED_TIMEFRAMES.has(envTfRaw) ? envTfRaw : savedTf ?? parseEnvTimeframe();

  const envRrRaw = (process.env.ALERT_RR_MODE ?? '').trim();
  const rrMode: RrMode =
    envRrRaw === 'positive_rr' || envRrRaw === 'high_winrate'
      ? envRrRaw
      : strategySaved?.rrMode === 'positive_rr' || strategySaved?.rrMode === 'high_winrate'
        ? strategySaved.rrMode
        : parseEnvRrMode();

  const envEngRaw = (process.env.ALERT_ENGINE_ID ?? '').trim();
  const engineId: SignalEngineId =
    envEngRaw && VALID_ENGINE_IDS.has(envEngRaw)
      ? (envEngRaw as SignalEngineId)
      : strategySaved?.engineId && VALID_ENGINE_IDS.has(strategySaved.engineId)
        ? strategySaved.engineId
        : parseEnvEngineId();

  const startingBalance =
    typeof strategySaved?.startingBalance === 'number' && Number.isFinite(strategySaved.startingBalance)
      ? Math.max(10, Math.min(1_000_000, strategySaved.startingBalance))
      : Math.max(10, Math.min(1_000_000, Number(process.env.ALERT_BALANCE) || 100));

  const riskPercent =
    typeof strategySaved?.riskPercent === 'number' && Number.isFinite(strategySaved.riskPercent)
      ? Math.max(0.5, Math.min(10, strategySaved.riskPercent))
      : Math.max(0.5, Math.min(10, Number(process.env.ALERT_RISK_PERCENT) || 10));

  const lotSizingMode: 'auto_risk' | 'manual_lot' =
    strategySaved?.lotSizingMode === 'manual_lot' ? 'manual_lot' : 'auto_risk';

  const manualLotSize =
    typeof strategySaved?.manualLotSize === 'number' && Number.isFinite(strategySaved.manualLotSize)
      ? Math.max(0.01, Math.min(50, Math.round(strategySaved.manualLotSize * 100) / 100))
      : 0.05;

  const autoSwitchTimeframe =
    typeof strategySaved?.autoSwitchTimeframe === 'boolean'
      ? strategySaved.autoSwitchTimeframe
      : process.env.ALERT_AUTO_SWITCH === 'true';

  const minConfidence =
    typeof strategySaved?.minConfidence === 'number' && Number.isFinite(strategySaved.minConfidence)
      ? Math.max(55, Math.min(92, Math.round(strategySaved.minConfidence)))
      : Math.max(55, Math.min(92, Math.round(Number(process.env.ALERT_MIN_CONFIDENCE) || 72)));

  const initial: ServerWorkerState = {
    running: false,
    // Always preserve Telegram 24/7 connection & notification toggles across deploys!
    telegramEnabled: Boolean(saved?.telegramEnabled && botToken && chatId),
    botToken,
    chatId,
    timeframe,
    rrMode,
    engineId,
    startingBalance,
    riskPercent,
    lotSizingMode,
    manualLotSize,
    autoSwitchTimeframe,
    minConfidence,
    skipNewsSpikes:
      typeof strategySaved?.skipNewsSpikes === 'boolean' ? strategySaved.skipNewsSpikes : true,
    skipWeekends:
      typeof strategySaved?.skipWeekends === 'boolean' ? strategySaved.skipWeekends : true,
    lookback:
      strategySaved?.lookback && VALID_LOOKBACKS.has(strategySaved.lookback)
        ? strategySaved.lookback
        : '1w',
    autoCompound:
      typeof strategySaved?.autoCompound === 'boolean' ? strategySaved.autoCompound : true,
    notifyNewSignal: typeof saved?.notifyNewSignal === 'boolean' ? saved.notifyNewSignal : true,
    notifyOutcome: typeof saved?.notifyOutcome === 'boolean' ? saved.notifyOutcome : true,
    resolvedEngineId: null,
    resolvedEngineName: '',
    smartRadar: null,
    seededContexts: new Set(),
    lastCheckedAt: null,
    lastPrice: null,
    lastError: null,
    baselineContextKey: '',
    seenOpenKeys: new Set(),
    seenClosedKeys: new Set(),
    liveLockedExits: {},
    lastBucket: -1,
    lastCandleRefreshAt: 0,
    logs: [],
    logSeq: 1,
    isPolling: false,
    timer: null,
  };

  if (isNewDeploy) {
    console.log(
      `[Deploy Sync] New platform release ${PLATFORM_RELEASE_HASH} detected — refreshed all strategies & platform defaults while preserving Exness + Telegram 24/7 connections.`
    );
    saveTelegramVault({
      botToken: initial.botToken,
      chatId: initial.chatId,
      telegramEnabled: initial.telegramEnabled,
      timeframe: initial.timeframe,
      rrMode: initial.rrMode,
      engineId: initial.engineId,
      startingBalance: initial.startingBalance,
      riskPercent: initial.riskPercent,
      lotSizingMode: initial.lotSizingMode,
      manualLotSize: initial.manualLotSize,
      autoSwitchTimeframe: initial.autoSwitchTimeframe,
      minConfidence: initial.minConfidence,
      skipNewsSpikes: initial.skipNewsSpikes,
      skipWeekends: initial.skipWeekends,
      lookback: initial.lookback,
      autoCompound: initial.autoCompound,
      notifyNewSignal: initial.notifyNewSignal,
      notifyOutcome: initial.notifyOutcome,
      releaseHash: PLATFORM_RELEASE_HASH,
    });
  }

  return initial;
}

const serverWorker: ServerWorkerState = createInitialServerWorker();

function persistTelegramWorkerState(): void {
  saveTelegramVault({
    botToken: serverWorker.botToken,
    chatId: serverWorker.chatId,
    telegramEnabled: serverWorker.telegramEnabled,
    timeframe: serverWorker.timeframe,
    rrMode: serverWorker.rrMode,
    engineId: serverWorker.engineId,
    startingBalance: serverWorker.startingBalance,
    riskPercent: serverWorker.riskPercent,
    lotSizingMode: serverWorker.lotSizingMode,
    manualLotSize: serverWorker.manualLotSize,
    autoSwitchTimeframe: serverWorker.autoSwitchTimeframe,
    minConfidence: serverWorker.minConfidence,
    skipNewsSpikes: serverWorker.skipNewsSpikes,
    skipWeekends: serverWorker.skipWeekends,
    lookback: serverWorker.lookback,
    autoCompound: serverWorker.autoCompound,
    notifyNewSignal: serverWorker.notifyNewSignal,
    notifyOutcome: serverWorker.notifyOutcome,
    releaseHash: PLATFORM_RELEASE_HASH,
  });
}

function fmtWorkerMoney(val: number): string {
  const sign = val >= 0 ? '+' : '-';
  const abs = Math.abs(val);
  return abs < 100
    ? `${sign}$${abs.toFixed(2)}`
    : `${sign}$${abs.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

function pushWorkerLog(
  kind: ServerDeliveryLog['kind'],
  summary: string,
  ok: boolean,
  error?: string
) {
  serverWorker.logs.unshift({
    id: serverWorker.logSeq++,
    time: Date.now(),
    kind,
    summary,
    ok,
    error,
  });
  if (serverWorker.logs.length > 20) {
    serverWorker.logs.length = 20;
  }
}

function formatServerNewSignal(sig: SignalRecord, engineName: string, tf: Timeframe): string {
  const risk = Math.abs(sig.entryPrice - sig.slPrice);
  const reward = Math.abs(sig.tpPrice - sig.entryPrice);
  const rr = risk > 0 ? (reward / risk).toFixed(2) : '0.00';
  const targetWin = (reward * sig.positionSizeOz).toFixed(2);
  const maxRisk = (risk * sig.positionSizeOz).toFixed(2);
  const icon = sig.direction === 'BUY' ? '🟢' : '🔴';
  const sideLabel = sig.direction === 'BUY' ? 'BUY GOLD (LONG)' : 'SELL GOLD (SHORT)';

  return [
    `${icon} ${sideLabel} — XAU/USD (${tf.toUpperCase()})`,
    '━━━━━━━━━━━━━━━━━━━━━━',
    '',
    `📍 Entry Price:   $${sig.entryPrice.toFixed(2)}`,
    '',
    `🎯 Take Profit:   $${sig.tpPrice.toFixed(2)}   (+$${targetWin})`,
    `🛑 Stop Loss:     $${sig.slPrice.toFixed(2)}   (-$${maxRisk})`,
    '',
    '━━━━━━━━━━━━━━━━━━━━━━',
    `📦 Lot Size:      ${sig.standardLots.toFixed(2)} Lots (${sig.positionSizeOz.toFixed(0)} oz)`,
    `⚖️ Risk / Reward: ${rr} : 1`,
    '',
    `📊 Strategy:      ${engineName}`,
    `🔒 Execution:     Zero-Repaint · Bar-Close Confirmed`,
    `💡 Reason:        ${sig.reasons.join(' · ')}`,
  ].join('\n');
}

function formatServerOutcome(sig: SignalRecord, engineName: string, tf: Timeframe): string {
  const isWin = sig.outcome === 'WIN';
  const sideLabel = sig.direction === 'BUY' ? 'BUY GOLD (LONG)' : 'SELL GOLD (SHORT)';
  const header = isWin
    ? `✅ HIT TAKE PROFIT — XAU/USD (${tf.toUpperCase()})`
    : `❌ HIT STOP LOSS — XAU/USD (${tf.toUpperCase()})`;

  return [
    header,
    '━━━━━━━━━━━━━━━━━━━━━━',
    '',
    `${isWin ? '💰 Amount Won' : '💸 Amount Lost'}:   ${fmtWorkerMoney(sig.pnlDollars)}`,
    `🏦 New Balance:   $${sig.equityAfter.toFixed(2)}`,
    '',
    '━━━━━━━━━━━━━━━━━━━━━━',
    `📈 Direction:     ${sideLabel}`,
    `📍 Entry Price:   $${sig.entryPrice.toFixed(2)}`,
    `${isWin ? '🎯 Exit (TP)' : '🛑 Exit (SL)'}:     $${sig.exitPrice.toFixed(2)}`,
    `📦 Lot Size:      ${sig.standardLots.toFixed(2)} Lots (${sig.positionSizeOz.toFixed(0)} oz)`,
    '',
    `📊 Strategy:      ${engineName}`,
  ].join('\n');
}

function getEffectiveWorkerCreds(): { token: string; chatId: string; hasServerEnv: boolean } {
  const envToken = (process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
  const envChatId = (process.env.TELEGRAM_CHAT_ID ?? '').trim();
  const hasServerEnv = TELEGRAM_TOKEN_RE.test(envToken) && TELEGRAM_CHAT_ID_RE.test(envChatId);
  const token = serverWorker.botToken || envToken;
  const chatId = serverWorker.chatId || envChatId;
  return { token, chatId, hasServerEnv };
}

const radarTfFetchedAt: Partial<Record<Timeframe, number>> = {};
const RADAR_REFRESH_INTERVAL_MS: Record<Timeframe, number> = {
  '1m': 35_000,
  '5m': 40_000,
  '15m': 75_000,
  '30m': 90_000,
  '1h': 110_000,
  '4h': 160_000,
  '1d': 240_000,
};

let radarFetchInFlight: Promise<Partial<Record<Timeframe, Candle[]>>> | null = null;

async function ensureAllTimeframesLoaded(
  forceRefresh = false
): Promise<Partial<Record<Timeframe, Candle[]>>> {
  if (radarFetchInFlight && !forceRefresh) {
    return radarFetchInFlight;
  }

  const run = async (): Promise<Partial<Record<Timeframe, Candle[]>>> => {
    const now = Date.now();
    const tasks = SCAN_TIMEFRAMES.map(async (tf) => {
      const existing = immutableStore.get(tf);
      const lastFetched = radarTfFetchedAt[tf] ?? 0;
      const ttl = RADAR_REFRESH_INTERVAL_MS[tf];
      const needFetch =
        forceRefresh || !existing || existing.length < 60 || now - lastFetched > ttl;
      if (!needFetch) return;

      try {
        const fetched = await fetchDukascopyXauUsd(tf);
        radarTfFetchedAt[tf] = Date.now();
        cache.set(tf, {
          fetchedAt: Date.now(),
          payload: {
            candles: fetched.candles,
            source: fetched.source,
            symbol: 'XAU/USD',
            isLive: true,
            timeframe: tf,
            lastUpdated: Date.now(),
          },
        });
      } catch {
        if (!existing || existing.length < 60) {
          try {
            const rawFallback = await fetchBinancePaxg(tf);
            mergeImmutableCandles(tf, rawFallback);
            radarTfFetchedAt[tf] = Date.now();
          } catch {
            // Keep any previously cached candles
          }
        }
      }
    });

    await Promise.allSettled(tasks);

    // Apply latest Swissquote live spot tick monotonically across every loaded timeframe
    const sq = await fetchSwissquoteXauUsd();
    const spotPrice = sq && sq.price > 100 ? sq.price : lastTickCache?.price ?? null;
    if (sq && sq.price > 100) {
      lastTickCache = { price: sq.price, time: Date.now(), source: 'Live Forex XAU/USD' };
      lastTickFetchedAt = Date.now();
    }

    const candlesByTf: Partial<Record<Timeframe, Candle[]>> = {};
    const tickNow = Date.now();
    for (const tf of SCAN_TIMEFRAMES) {
      const c = immutableStore.get(tf);
      if (c && c.length >= 60) {
        if (spotPrice && spotPrice > 100) {
          const last = c[c.length - 1];
          const tfMs = TF_DURATION_MS[tf];
          // Only update live spot on the actively forming bucket, never mutating a closed bar
          if (tickNow - last.time < tfMs) {
            last.close = spotPrice;
            last.high = Math.max(last.high, spotPrice);
            last.low = Math.min(last.low, spotPrice);
          }
        }
        candlesByTf[tf] = c;
      }
    }
    return candlesByTf;
  };

  radarFetchInFlight = run().finally(() => {
    radarFetchInFlight = null;
  });
  return radarFetchInFlight;
}

async function runServerWorkerTick(): Promise<void> {
  if (!serverWorker.running || serverWorker.isPolling) return;
  const { token, chatId } = getEffectiveWorkerCreds();
  const hasTelegram =
    serverWorker.telegramEnabled &&
    TELEGRAM_TOKEN_RE.test(token) &&
    TELEGRAM_CHAT_ID_RE.test(chatId);
  const hasAutoTrader = exnessAutoTrader.isArmed();

  if (!hasTelegram && !hasAutoTrader) {
    serverWorker.lastError = null;
    return;
  }

  serverWorker.isPolling = true;
  if (hasAutoTrader) {
    void exnessAutoTrader.ensureKeepAlive();
  }
  try {
    const now = Date.now();
    // Skip live weekend trading & alerts while XAU/USD Gold market is closed (Fri 17:00 – Sun 18:00 NY)
    if (serverWorker.skipWeekends && isGoldWeekendClosedAt(now)) {
      serverWorker.lastCheckedAt = now;
      serverWorker.lastError = null;
      return;
    }

    const workerSettings: SignalUserSettings = {
      startingBalance: serverWorker.startingBalance,
      riskPercent: serverWorker.riskPercent,
      lotSizingMode: serverWorker.lotSizingMode,
      manualLotSize: serverWorker.manualLotSize,
      skipNewsSpikes: serverWorker.skipNewsSpikes,
      skipWeekends: serverWorker.skipWeekends,
      autoCompound: serverWorker.autoCompound,
      engineId: serverWorker.engineId,
      rrMode: serverWorker.rrMode,
    };

    // === SMART MULTI-TIMEFRAME AUTO-SWITCH MODE (Default) ===
    if (serverWorker.autoSwitchTimeframe) {
      const candlesByTf = await ensureAllTimeframesLoaded(false);
      const loadedTfs = Object.keys(candlesByTf) as Timeframe[];
      if (loadedTfs.length === 0) {
        serverWorker.lastError = 'Waiting for XAU/USD multi-timeframe candles...';
        return;
      }

      const sampleCandles = candlesByTf['5m'] ?? candlesByTf[loadedTfs[0]];
      const spotNow = lastTickCache?.price ?? sampleCandles?.[sampleCandles.length - 1]?.close ?? null;
      if (spotNow && spotNow > 100) {
        serverWorker.lastPrice = spotNow;
      }

      // Mark open Practice Account positions to live spot & alert TP/SL closes
      if (serverWorker.lastPrice) {
        const practiceClosed = exnessAutoTrader.updatePracticeMarkToMarket(serverWorker.lastPrice);
        if (practiceClosed.length > 0 && hasTelegram && serverWorker.notifyOutcome) {
          for (const ev of practiceClosed) {
            const isWin = ev.outcome === 'WIN';
            const text = [
              `${isWin ? '✅ PRACTICE HIT TP' : '❌ PRACTICE HIT SL'} — XAU/USD (${ev.timeframe.toUpperCase()})`,
              '━━━━━━━━━━━━━━━━━━━━━━',
              '',
              `${isWin ? '💰 Amount Won' : '💸 Amount Lost'}:   ${fmtWorkerMoney(ev.pnlDollars)}`,
              `🏦 Practice Bal:  $${ev.newBalance.toFixed(2)}`,
              '',
              `📍 Entry:         $${ev.entryPrice.toFixed(2)}`,
              `${isWin ? '🎯 Exit (TP)' : '🛑 Exit (SL)'}:     $${ev.exitPrice.toFixed(2)}`,
              `📦 Lot Size:      ${ev.lots.toFixed(2)} Lots · #${ev.ticket}`,
            ].join('\n');
            void sendTelegramMessage(token, chatId, text);
          }
        }
      }

      const bundle = evaluateSmartMultiTimeframeRadar(
        candlesByTf,
        workerSettings,
        serverWorker.minConfidence,
        serverWorker.liveLockedExits,
        serverWorker.lookback
      );
      serverWorker.smartRadar = bundle.snapshot;
      serverWorker.lastCheckedAt = now;
      serverWorker.lastError = null;

      // Latch forming-bar exits & seed baselines across EVERY timeframe so auto-switching never replays old trades
      for (const tf of loadedTfs) {
        const active = bundle.resultsByTf[tf];
        const c = candlesByTf[tf];
        if (!active || !c) continue;

        const lastBarIdx = c.length - 1;
        const latestClosed = active.signals[active.signals.length - 1];
        if (latestClosed && latestClosed.exitBar === lastBarIdx && latestClosed.outcome !== 'OPEN') {
          const exitKey = `${active.engineId}_${serverWorker.rrMode}_${tf}_${latestClosed.entryTime}`;
          if (!serverWorker.liveLockedExits[exitKey]) {
            serverWorker.liveLockedExits[exitKey] = {
              outcome: latestClosed.outcome,
              exitPrice: latestClosed.exitPrice,
              exitTime: latestClosed.exitTime,
            };
          }
        }

        const ctxKey = `${tf}_${serverWorker.rrMode}_${active.engineId}`;
        const makeSigKey = (s: SignalRecord) => `${ctxKey}_${s.entryTime}_${s.direction}`;

        if (!serverWorker.seededContexts.has(ctxKey)) {
          serverWorker.seededContexts.add(ctxKey);
          for (const s of active.signals) {
            const k = makeSigKey(s);
            serverWorker.seenOpenKeys.add(k);
            serverWorker.seenClosedKeys.add(k);
          }
          if (active.activeSignal) {
            serverWorker.seenOpenKeys.add(makeSigKey(active.activeSignal));
          }
          continue;
        }

        // Send TP/SL outcome alerts for any previously live signal that just closed on ANY timeframe
        if (hasTelegram && serverWorker.notifyOutcome && latestClosed) {
          const closedKey = makeSigKey(latestClosed);
          if (serverWorker.seenOpenKeys.has(closedKey) && !serverWorker.seenClosedKeys.has(closedKey)) {
            serverWorker.seenClosedKeys.add(closedKey);
            const isWin = latestClosed.outcome === 'WIN';
            const text = formatServerOutcome(latestClosed, active.engineName, tf);
            const res = await sendTelegramMessage(token, chatId, text);
            pushWorkerLog(
              isWin ? 'HIT_TP' : 'HIT_SL',
              `[${tf.toUpperCase()}] ${isWin ? 'HIT TP · WON' : 'HIT SL · LOST'} ${fmtWorkerMoney(latestClosed.pnlDollars)}`,
              res.ok,
              res.error
            );
          }
        }
      }

      // Check if ANY profitable timeframe just fired a HIGH-CONFIDENCE, HTF-ALIGNED live trade!
      const candidate = bundle.snapshot.activeTradeCandidate;
      if (candidate) {
        const candResult = bundle.resultsByTf[candidate.timeframe];
        const sig = candResult?.activeSignal;
        if (candResult && sig) {
          // Auto-switch server worker immediately to the winning live timeframe!
          serverWorker.timeframe = candidate.timeframe;
          serverWorker.resolvedEngineId = candidate.engineId;
          serverWorker.resolvedEngineName = candidate.engineName;

          const ctxKey = `${candidate.timeframe}_${serverWorker.rrMode}_${candidate.engineId}`;
          const k = `${ctxKey}_${sig.entryTime}_${sig.direction}`;
          if (!serverWorker.seenOpenKeys.has(k)) {
            serverWorker.seenOpenKeys.add(k);

            let exnessSummaryLine = '';
            let sigForTelegram = sig;
            if (hasAutoTrader) {
              const execRes = await exnessAutoTrader.executeSignal(
                sig,
                candidate.timeframe,
                candidate.engineName,
                serverWorker.lastPrice,
                k,
                {
                  riskPercent: serverWorker.riskPercent,
                  lotSizingMode: serverWorker.lotSizingMode,
                  manualLotSize: serverWorker.manualLotSize,
                  fallbackEquity: serverWorker.startingBalance,
                }
              );
              if (execRes) {
                if (execRes.status === 'EXECUTED') {
                  sigForTelegram = {
                    ...sig,
                    entryPrice: execRes.entryPrice,
                    tpPrice: execRes.tpPrice,
                    slPrice: execRes.slPrice,
                    standardLots: execRes.lots,
                    positionSizeOz: Number((execRes.lots * 100).toFixed(2)),
                  };
                  exnessSummaryLine = `\n\n🤖 Exness Order:  FILLED #${execRes.orderId ?? ''} (${execRes.lots.toFixed(2)} Lots · ${execRes.symbol})`;
                } else {
                  exnessSummaryLine = `\n\n⚠️ Exness Status: ${execRes.status} — ${execRes.message}`;
                }
              }
            }

            if (hasTelegram && serverWorker.notifyNewSignal) {
              const smartHeader = `\n🧠 Smart Auto-Switch: ${candidate.timeframe.toUpperCase()} · ${candidate.liveConfidence}% Confidence · ${candidate.confidenceReasons.join(' · ')}`;
              const text =
                formatServerNewSignal(sigForTelegram, candidate.engineName, candidate.timeframe) +
                smartHeader +
                exnessSummaryLine;
              const res = await sendTelegramMessage(token, chatId, text);
              pushWorkerLog(
                'NEW_SIGNAL',
                `[AUTO ${candidate.timeframe.toUpperCase()} · ${candidate.liveConfidence}%] ${sig.direction} @ $${sig.entryPrice.toFixed(2)}`,
                res.ok,
                res.error
              );
            }
          }
        }
      } else {
        // No live signal firing this instant -> keep auto-switched to the #1 Best Overall Money-Making Timeframe
        serverWorker.timeframe = bundle.snapshot.bestMoneyTimeframe;
        const bestRank = bundle.snapshot.rankings[0];
        if (bestRank) {
          serverWorker.resolvedEngineId = bestRank.engineId;
          serverWorker.resolvedEngineName = bestRank.engineName;
        }
      }
      return;
    }

    // === MANUAL SINGLE-TIMEFRAME MODE ===
    const tf = serverWorker.timeframe;
    const tfMs = TF_DURATION_MS[tf];
    const bucket = Math.floor(now / tfMs);

    let candles = immutableStore.get(tf);
    const latestBarTime = candles && candles.length > 0 ? candles[candles.length - 1].time : 0;
    const expectedCurrentBucketStart = bucket * tfMs;
    const missingCurrentBucket = latestBarTime < expectedCurrentBucketStart;
    const refreshIntervalMs = tf === '1m' ? 12_000 : 25_000;
    const needCandleFetch =
      !candles ||
      candles.length < 60 ||
      bucket !== serverWorker.lastBucket ||
      missingCurrentBucket ||
      now - serverWorker.lastCandleRefreshAt > refreshIntervalMs;

    if (needCandleFetch) {
      try {
        const fetched = await fetchDukascopyXauUsd(tf);
        candles = fetched.candles;
        const fetchedLatest = candles[candles.length - 1]?.time ?? 0;
        if (fetchedLatest >= expectedCurrentBucketStart) {
          serverWorker.lastBucket = bucket;
        }
        serverWorker.lastCandleRefreshAt = now;
      } catch {
        if (!candles || candles.length < 60) {
          const fallbackRaw = await fetchBinancePaxg(tf);
          candles = mergeImmutableCandles(tf, fallbackRaw);
          serverWorker.lastBucket = bucket;
          serverWorker.lastCandleRefreshAt = now;
        }
      }
    }

    if (!candles || candles.length < 60) {
      serverWorker.lastError = 'Waiting for XAU/USD candles...';
      return;
    }

    // Apply live Swissquote Forex XAU/USD spot tick monotonically ONLY to the actively forming bucket
    const sq = await fetchSwissquoteXauUsd();
    if (sq && sq.price > 100) {
      serverWorker.lastPrice = sq.price;
      lastTickCache = { price: sq.price, time: now, source: 'Live Forex XAU/USD' };
      lastTickFetchedAt = now;
      const last = candles[candles.length - 1];
      if (now - last.time < tfMs) {
        last.close = sq.price;
        last.high = Math.max(last.high, sq.price);
        last.low = Math.min(last.low, sq.price);
      }
    } else {
      serverWorker.lastPrice = candles[candles.length - 1].close;
    }

    // Mark open Practice Account positions to live XAU/USD spot and auto-close on TP/SL hits
    if (serverWorker.lastPrice) {
      const practiceClosed = exnessAutoTrader.updatePracticeMarkToMarket(serverWorker.lastPrice);
      if (practiceClosed.length > 0 && hasTelegram && serverWorker.notifyOutcome) {
        for (const ev of practiceClosed) {
          const isWin = ev.outcome === 'WIN';
          const text = [
            `${isWin ? '✅ PRACTICE HIT TP' : '❌ PRACTICE HIT SL'} — XAU/USD (${ev.timeframe.toUpperCase()})`,
            '━━━━━━━━━━━━━━━━━━━━━━',
            '',
            `${isWin ? '💰 Amount Won' : '💸 Amount Lost'}:   ${fmtWorkerMoney(ev.pnlDollars)}`,
            `🏦 Practice Bal:  $${ev.newBalance.toFixed(2)}`,
            '',
            `📍 Entry:         $${ev.entryPrice.toFixed(2)}`,
            `${isWin ? '🎯 Exit (TP)' : '🛑 Exit (SL)'}:     $${ev.exitPrice.toFixed(2)}`,
            `📦 Lot Size:      ${ev.lots.toFixed(2)} Lots · #${ev.ticket}`,
          ].join('\n');
          void sendTelegramMessage(token, chatId, text);
        }
      }
    }

    const { active } = evaluateAllSignalEngines(candles, workerSettings, tf, {
      lockedAutoEngineId:
        serverWorker.engineId === 'auto_best' ? serverWorker.resolvedEngineId : null,
      liveLockedExits: serverWorker.liveLockedExits,
      lookback: serverWorker.lookback,
    });

    if (serverWorker.engineId === 'auto_best' && !serverWorker.resolvedEngineId) {
      serverWorker.resolvedEngineId = active.engineId;
    }
    serverWorker.resolvedEngineName = active.engineName;
    serverWorker.lastCheckedAt = now;
    serverWorker.lastError = null;

    const lastBarIdx = candles.length - 1;
    const latestClosed = active.signals[active.signals.length - 1];
    if (latestClosed && latestClosed.exitBar === lastBarIdx && latestClosed.outcome !== 'OPEN') {
      const exitKey = `${active.engineId}_${serverWorker.rrMode}_${tf}_${latestClosed.entryTime}`;
      if (!serverWorker.liveLockedExits[exitKey]) {
        serverWorker.liveLockedExits[exitKey] = {
          outcome: latestClosed.outcome,
          exitPrice: latestClosed.exitPrice,
          exitTime: latestClosed.exitTime,
        };
      }
    }

    const contextKey = `${tf}_${serverWorker.rrMode}_${active.engineId}`;
    const makeSigKey = (s: SignalRecord) => `${contextKey}_${s.entryTime}_${s.direction}`;

    if (serverWorker.baselineContextKey !== contextKey) {
      serverWorker.baselineContextKey = contextKey;
      serverWorker.seenOpenKeys = new Set();
      serverWorker.seenClosedKeys = new Set();
      for (const s of active.signals) {
        const k = makeSigKey(s);
        serverWorker.seenOpenKeys.add(k);
        serverWorker.seenClosedKeys.add(k);
      }
      if (active.activeSignal) {
        serverWorker.seenOpenKeys.add(makeSigKey(active.activeSignal));
      }
      return;
    }

    if (active.activeSignal) {
      const sig = active.activeSignal;
      const k = makeSigKey(sig);
      if (!serverWorker.seenOpenKeys.has(k)) {
        serverWorker.seenOpenKeys.add(k);

        let exnessSummaryLine = '';
        let sigForTelegram = sig;
        if (hasAutoTrader) {
          const execRes = await exnessAutoTrader.executeSignal(
            sig,
            tf,
            active.engineName,
            serverWorker.lastPrice,
            k,
            {
              riskPercent: serverWorker.riskPercent,
              lotSizingMode: serverWorker.lotSizingMode,
              manualLotSize: serverWorker.manualLotSize,
              fallbackEquity: serverWorker.startingBalance,
            }
          );
          if (execRes) {
            if (execRes.status === 'EXECUTED') {
              sigForTelegram = {
                ...sig,
                entryPrice: execRes.entryPrice,
                tpPrice: execRes.tpPrice,
                slPrice: execRes.slPrice,
                standardLots: execRes.lots,
                positionSizeOz: Number((execRes.lots * 100).toFixed(2)),
              };
              exnessSummaryLine = `\n\n🤖 Exness Order:  FILLED #${execRes.orderId ?? ''} (${execRes.lots.toFixed(2)} Lots · ${execRes.symbol})`;
            } else {
              exnessSummaryLine = `\n\n⚠️ Exness Status: ${execRes.status} — ${execRes.message}`;
            }
          }
        }

        if (hasTelegram && serverWorker.notifyNewSignal) {
          const text = formatServerNewSignal(sigForTelegram, active.engineName, tf) + exnessSummaryLine;
          const res = await sendTelegramMessage(token, chatId, text);
          pushWorkerLog(
            'NEW_SIGNAL',
            `NEW ${sig.direction} @ $${sig.entryPrice.toFixed(2)} (TP $${sig.tpPrice.toFixed(2)} / SL $${sig.slPrice.toFixed(2)})`,
            res.ok,
            res.error
          );
        }
      }
    }

    if (hasTelegram && serverWorker.notifyOutcome && latestClosed) {
      const k = makeSigKey(latestClosed);
      if (!serverWorker.seenClosedKeys.has(k)) {
        serverWorker.seenClosedKeys.add(k);
        const isWin = latestClosed.outcome === 'WIN';
        const text = formatServerOutcome(latestClosed, active.engineName, tf);
        const res = await sendTelegramMessage(token, chatId, text);
        pushWorkerLog(
          isWin ? 'HIT_TP' : 'HIT_SL',
          `${isWin ? 'HIT TP · WON' : 'HIT SL · LOST'} ${fmtWorkerMoney(latestClosed.pnlDollars)}`,
          res.ok,
          res.error
        );
      }
    }
  } catch (err) {
    serverWorker.lastError =
      err instanceof Error ? err.message : 'Temporary feed error; retrying automatically';
  } finally {
    serverWorker.isPolling = false;
  }
}

function startServerWorkerLoop() {
  if (serverWorker.timer) {
    clearInterval(serverWorker.timer);
    serverWorker.timer = null;
  }
  serverWorker.running = true;
  void runServerWorkerTick();
  serverWorker.timer = setInterval(() => {
    void runServerWorkerTick();
  }, 3000);
}

function stopServerWorkerLoop() {
  serverWorker.running = false;
  if (serverWorker.timer) {
    clearInterval(serverWorker.timer);
    serverWorker.timer = null;
  }
}

function getPublicWorkerStatus() {
  const { token, chatId, hasServerEnv } = getEffectiveWorkerCreds();
  const hasActiveCreds = TELEGRAM_TOKEN_RE.test(token) && TELEGRAM_CHAT_ID_RE.test(chatId);
  return {
    serverConfigured: hasServerEnv,
    hasActiveCreds,
    persistedOnDisk: hasActiveCreds && Boolean(serverWorker.botToken && serverWorker.chatId),
    maskedChatId: hasActiveCreds ? maskChatId(chatId) : '',
    running: serverWorker.running && serverWorker.telegramEnabled,
    timeframe: serverWorker.timeframe,
    rrMode: serverWorker.rrMode,
    engineId: serverWorker.engineId,
    resolvedEngineName: serverWorker.resolvedEngineName,
    startingBalance: serverWorker.startingBalance,
    riskPercent: serverWorker.riskPercent,
    lotSizingMode: serverWorker.lotSizingMode,
    manualLotSize: serverWorker.manualLotSize,
    skipNewsSpikes: serverWorker.skipNewsSpikes,
    skipWeekends: serverWorker.skipWeekends,
    lookback: serverWorker.lookback,
    autoCompound: serverWorker.autoCompound,
    autoSwitchTimeframe: serverWorker.autoSwitchTimeframe,
    minConfidence: serverWorker.minConfidence,
    notifyNewSignal: serverWorker.notifyNewSignal,
    notifyOutcome: serverWorker.notifyOutcome,
    lastCheckedAt: serverWorker.lastCheckedAt,
    lastPrice: serverWorker.lastPrice,
    lastError: serverWorker.lastError,
    releaseHash: PLATFORM_RELEASE_HASH,
    logs: serverWorker.logs,
  };
}

function getFullAutoTraderResponse() {
  return {
    ...exnessAutoTrader.getPublicStatus(),
    timeframe: serverWorker.timeframe,
    rrMode: serverWorker.rrMode,
    engineId: serverWorker.engineId,
    resolvedEngineName: serverWorker.resolvedEngineName,
    startingBalance: serverWorker.startingBalance,
    riskPercent: serverWorker.riskPercent,
    lotSizingMode: serverWorker.lotSizingMode,
    manualLotSize: serverWorker.manualLotSize,
    skipNewsSpikes: serverWorker.skipNewsSpikes,
    skipWeekends: serverWorker.skipWeekends,
    lookback: serverWorker.lookback,
    autoCompound: serverWorker.autoCompound,
    autoSwitchTimeframe: serverWorker.autoSwitchTimeframe,
    minConfidence: serverWorker.minConfidence,
    smartRadar: serverWorker.smartRadar,
    workerRunning: serverWorker.running,
    lastCheckedAt: serverWorker.lastCheckedAt,
    lastPrice: serverWorker.lastPrice,
  };
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '32kb' }));

  const resolvePublicBaseUrl = (req: express.Request): string => {
    const rawHost = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
    const rawProto = (req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim().toLowerCase();
    const proto = rawProto === 'http' ? 'http' : 'https';
    if (/^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawHost)) {
      return `${proto}://${rawHost}`;
    }
    const envUrl = (process.env.APP_URL ?? '').trim().replace(/\/+$/, '');
    if (/^https?:\/\/[a-zA-Z0-9.-]+(:\d{1,5})?/.test(envUrl)) {
      return envUrl;
    }
    return `http://localhost:${PORT}`;
  };

  // Coolify / VPS health check endpoint
  app.get('/api/health', (_req, res) => {
    const trader = exnessAutoTrader.getPublicStatus();
    return res.json({
      ok: true,
      releaseHash: PLATFORM_RELEASE_HASH,
      workerRunning: serverWorker.running,
      telegramEnabled: serverWorker.telegramEnabled,
      autoTraderArmed: exnessAutoTrader.isArmed(),
      exnessConnected: trader.connected,
      mt5Mode: trader.bridgeMode,
      timeframe: serverWorker.timeframe,
      lastCheckedAt: serverWorker.lastCheckedAt,
    });
  });

  // === 100% FREE FOREVER SELF-HOSTED EXNESS MT5/MT4 EA BRIDGE ===
  // Connects directly to your own MetaTrader 5 / MetaTrader 4 terminal — zero third-party trials!
  app.post('/api/ea/heartbeat', (req, res) => {
    const ipKey = `ea_hb_${String(req.ip || 'ea')}`;
    if (isRateLimited(ipKey, 150)) {
      return res.status(429).json({ ok: false, error: 'Too many heartbeat requests.' });
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const providedKey =
      req.header('x-bridge-key') ??
      (typeof body.bridgeKey === 'string' ? body.bridgeKey : '');
    if (!exnessAutoTrader.verifyEaBridgeKey(providedKey)) {
      return res.status(401).json({ ok: false, error: 'Invalid Bridge Key. Re-download AurumExnessBridge.mq5 from the app.' });
    }
    const result = exnessAutoTrader.handleEaHeartbeat(body);
    return res.json(result);
  });

  app.post('/api/ea/ack', (req, res) => {
    const ipKey = `ea_ack_${String(req.ip || 'ea')}`;
    if (isRateLimited(ipKey, 60)) {
      return res.status(429).json({ ok: false, error: 'Too many ack requests.' });
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const providedKey =
      req.header('x-bridge-key') ??
      (typeof body.bridgeKey === 'string' ? body.bridgeKey : '');
    if (!exnessAutoTrader.verifyEaBridgeKey(providedKey)) {
      return res.status(401).json({ ok: false, error: 'Invalid Bridge Key.' });
    }
    const result = exnessAutoTrader.handleEaAck(body);
    return res.json(result);
  });

  app.get('/api/ea/download', (req, res) => {
    const ipKey = `ea_dl_${String(req.ip || 'client')}`;
    if (isRateLimited(ipKey, 30)) {
      return res.status(429).json({ ok: false, error: 'Too many download requests.' });
    }
    const passcode = req.header('x-admin-passcode') ?? undefined;
    if (!exnessAutoTrader.verifyAdminPasscode(passcode)) {
      return res.status(401).json({ ok: false, error: 'Invalid Auto-Trader Admin Passcode.' });
    }
    const platform = String(req.query.platform ?? 'mt5').toLowerCase() === 'mt4' ? 'mt4' : 'mt5';
    const baseUrl = resolvePublicBaseUrl(req);
    const status = exnessAutoTrader.getPublicStatus();
    const source =
      platform === 'mt4'
        ? generateMt4BridgeEa({
            serverUrl: baseUrl,
            bridgeKey: exnessAutoTrader.getEaBridgeKey(),
            defaultSymbol: status.symbol || 'XAUUSDm',
          })
        : generateMt5BridgeEa({
            serverUrl: baseUrl,
            bridgeKey: exnessAutoTrader.getEaBridgeKey(),
            defaultSymbol: status.symbol || 'XAUUSDm',
          });

    const filename = platform === 'mt4' ? 'AurumExnessBridge.mq4' : 'AurumExnessBridge.mq5';
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    return res.send(source);
  });

  app.post('/api/ea/rotate-key', (req, res) => {
    const ipKey = `ea_rot_${String(req.ip || 'client')}`;
    if (isRateLimited(ipKey, 10)) {
      return res.status(429).json({ ok: false, error: 'Too many requests.' });
    }
    const passcode = req.header('x-admin-passcode') ?? undefined;
    if (!exnessAutoTrader.verifyAdminPasscode(passcode)) {
      return res.status(401).json({ ok: false, error: 'Invalid Auto-Trader Admin Passcode.' });
    }
    exnessAutoTrader.rotateEaBridgeKey();
    return res.json({
      ok: true,
      message: 'Generated a fresh Bridge Key. Re-download AurumExnessBridge.mq5 to reconnect MT5.',
      status: getFullAutoTraderResponse(),
    });
  });

  // === UNIFIED DASHBOARD -> EXNESS 24/7 + TELEGRAM 24/7 AUTO-SYNC ===
  // Automatically mirrors every dashboard setting (timeframe, strategy, R:R mode, balance, risk %,
  // manual lot size, news filter, auto-compound, smart auto-switch, confidence threshold) to BOTH
  // Exness Live Auto-Trade AND Telegram 24/7 without ever altering saved credentials or armed status.
  app.post('/api/dashboard/sync', async (req, res) => {
    const ipKey = `dash_sync_${String(req.ip || 'client')}`;
    if (isRateLimited(ipKey, 90)) {
      return res.status(429).json({ ok: false, error: 'Too many sync updates. Please pause a second.' });
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    let strategyContextChanged = false;
    let anyChanged = false;

    const tfRaw = typeof body.timeframe === 'string' ? (body.timeframe.toLowerCase() as Timeframe) : null;
    if (tfRaw && ALLOWED_TIMEFRAMES.has(tfRaw) && tfRaw !== serverWorker.timeframe) {
      serverWorker.timeframe = tfRaw;
      strategyContextChanged = true;
      anyChanged = true;
    }
    if (
      (body.rrMode === 'positive_rr' || body.rrMode === 'high_winrate') &&
      body.rrMode !== serverWorker.rrMode
    ) {
      serverWorker.rrMode = body.rrMode;
      strategyContextChanged = true;
      anyChanged = true;
    }
    if (
      typeof body.engineId === 'string' &&
      VALID_ENGINE_IDS.has(body.engineId) &&
      body.engineId !== serverWorker.engineId
    ) {
      serverWorker.engineId = body.engineId as SignalEngineId;
      strategyContextChanged = true;
      anyChanged = true;
    }
    if (typeof body.startingBalance === 'number' && Number.isFinite(body.startingBalance)) {
      const clampedBal = Math.max(10, Math.min(1_000_000, body.startingBalance));
      if (clampedBal !== serverWorker.startingBalance) {
        serverWorker.startingBalance = clampedBal;
        anyChanged = true;
      }
    }
    if (typeof body.riskPercent === 'number' && Number.isFinite(body.riskPercent)) {
      const clampedRisk = Math.max(0.5, Math.min(10, Math.round(body.riskPercent * 10) / 10));
      if (clampedRisk !== serverWorker.riskPercent) {
        serverWorker.riskPercent = clampedRisk;
        anyChanged = true;
      }
    }
    if (body.lotSizingMode === 'auto_risk' || body.lotSizingMode === 'manual_lot') {
      if (body.lotSizingMode !== serverWorker.lotSizingMode) {
        serverWorker.lotSizingMode = body.lotSizingMode;
        anyChanged = true;
      }
    }
    if (typeof body.manualLotSize === 'number' && Number.isFinite(body.manualLotSize)) {
      const clampedLot = Math.max(0.01, Math.min(50, Math.round(body.manualLotSize * 100) / 100));
      if (clampedLot !== serverWorker.manualLotSize) {
        serverWorker.manualLotSize = clampedLot;
        anyChanged = true;
      }
    }
    if (typeof body.skipNewsSpikes === 'boolean' && body.skipNewsSpikes !== serverWorker.skipNewsSpikes) {
      serverWorker.skipNewsSpikes = body.skipNewsSpikes;
      strategyContextChanged = true;
      anyChanged = true;
    }
    if (typeof body.skipWeekends === 'boolean' && body.skipWeekends !== serverWorker.skipWeekends) {
      serverWorker.skipWeekends = body.skipWeekends;
      strategyContextChanged = true;
      anyChanged = true;
    }
    if (
      typeof body.lookback === 'string' &&
      VALID_LOOKBACKS.has(body.lookback as LookbackWindow) &&
      body.lookback !== serverWorker.lookback
    ) {
      serverWorker.lookback = body.lookback as LookbackWindow;
      anyChanged = true;
    }
    if (typeof body.autoCompound === 'boolean' && body.autoCompound !== serverWorker.autoCompound) {
      serverWorker.autoCompound = body.autoCompound;
      anyChanged = true;
    }
    if (typeof body.autoSwitchTimeframe === 'boolean' && body.autoSwitchTimeframe !== serverWorker.autoSwitchTimeframe) {
      serverWorker.autoSwitchTimeframe = body.autoSwitchTimeframe;
      strategyContextChanged = true;
      anyChanged = true;
    }
    if (typeof body.minConfidence === 'number' && Number.isFinite(body.minConfidence)) {
      const clampedConf = Math.max(55, Math.min(92, Math.round(body.minConfidence)));
      if (clampedConf !== serverWorker.minConfidence) {
        serverWorker.minConfidence = clampedConf;
        strategyContextChanged = true;
        anyChanged = true;
      }
    }

    // Mirror dashboard lot sizing choice onto Exness Live Auto-Trade (never touches credentials or armed state)
    const passcode = req.header('x-admin-passcode') ?? undefined;
    if (exnessAutoTrader.verifyAdminPasscode(passcode)) {
      const currentExness = exnessAutoTrader.getPublicStatus();
      if (serverWorker.lotSizingMode === 'manual_lot') {
        const targetFixed = Math.max(0.01, Math.min(10, serverWorker.manualLotSize));
        const nextMax = Math.max(currentExness.maxLots, targetFixed);
        if (
          currentExness.lotMode !== 'fixed' ||
          currentExness.fixedLots !== targetFixed ||
          currentExness.maxLots !== nextMax
        ) {
          exnessAutoTrader.configure({
            lotMode: 'fixed',
            fixedLots: targetFixed,
            maxLots: nextMax,
          });
        }
      } else if (currentExness.lotMode !== 'strategy') {
        exnessAutoTrader.configure({ lotMode: 'strategy' });
      }
    }

    if (strategyContextChanged) {
      serverWorker.resolvedEngineId = null;
      serverWorker.baselineContextKey = '';
      serverWorker.seededContexts.clear();
    }
    if (anyChanged) {
      persistTelegramWorkerState();
    }

    return res.json({
      ok: true,
      syncedAt: Date.now(),
      workerStatus: getPublicWorkerStatus(),
      autoTraderStatus: getFullAutoTraderResponse(),
    });
  });

  // === EXNESS 24/7 AUTO-TRADER ENDPOINTS ===
  app.get('/api/autotrader/status', async (_req, res) => {
    const spot = lastTickCache?.price ?? (await fetchSwissquoteXauUsd())?.price ?? null;
    if (spot && spot > 100) {
      exnessAutoTrader.updatePracticeMarkToMarket(spot);
    }
    await exnessAutoTrader.refreshLiveAccountState(false);
    return res.json(getFullAutoTraderResponse());
  });

  app.post('/api/autotrader/configure', async (req, res) => {
    const ipKey = `at_cfg_${String(req.ip || 'client')}`;
    if (isRateLimited(ipKey, 20)) {
      return res.status(429).json({ ok: false, error: 'Too many requests. Please wait a minute.' });
    }
    const passcode = req.header('x-admin-passcode') ?? undefined;
    if (!exnessAutoTrader.verifyAdminPasscode(passcode)) {
      return res.status(401).json({ ok: false, error: 'Invalid Auto-Trader Admin Passcode.' });
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const cfgRes = exnessAutoTrader.configure(body);
    if (!cfgRes.ok) {
      return res.status(400).json({ ok: false, error: cfgRes.error, status: getFullAutoTraderResponse() });
    }

    // Optionally sync the 24/7 server worker timeframe/strategy settings from the active dashboard view
    let workerConfigChanged = false;
    const tfRaw = typeof body.timeframe === 'string' ? (body.timeframe.toLowerCase() as Timeframe) : null;
    if (tfRaw && ALLOWED_TIMEFRAMES.has(tfRaw) && tfRaw !== serverWorker.timeframe) {
      serverWorker.timeframe = tfRaw;
      workerConfigChanged = true;
    }
    if (
      (body.rrMode === 'positive_rr' || body.rrMode === 'high_winrate') &&
      body.rrMode !== serverWorker.rrMode
    ) {
      serverWorker.rrMode = body.rrMode;
      workerConfigChanged = true;
    }
    if (
      typeof body.engineId === 'string' &&
      VALID_ENGINE_IDS.has(body.engineId) &&
      body.engineId !== serverWorker.engineId
    ) {
      serverWorker.engineId = body.engineId as SignalEngineId;
      workerConfigChanged = true;
    }
    if (typeof body.startingBalance === 'number' && Number.isFinite(body.startingBalance)) {
      serverWorker.startingBalance = Math.max(10, Math.min(1_000_000, body.startingBalance));
    }
    if (typeof body.riskPercent === 'number' && Number.isFinite(body.riskPercent)) {
      serverWorker.riskPercent = Math.max(0.5, Math.min(10, body.riskPercent));
    }
    if (body.lotSizingMode === 'auto_risk' || body.lotSizingMode === 'manual_lot') {
      if (body.lotSizingMode !== serverWorker.lotSizingMode) {
        serverWorker.lotSizingMode = body.lotSizingMode;
        workerConfigChanged = true;
      }
    }
    if (typeof body.manualLotSize === 'number' && Number.isFinite(body.manualLotSize)) {
      const clampedLot = Math.max(0.01, Math.min(50, Math.round(body.manualLotSize * 100) / 100));
      if (clampedLot !== serverWorker.manualLotSize) {
        serverWorker.manualLotSize = clampedLot;
        workerConfigChanged = true;
      }
    }
    if (typeof body.autoSwitchTimeframe === 'boolean' && body.autoSwitchTimeframe !== serverWorker.autoSwitchTimeframe) {
      serverWorker.autoSwitchTimeframe = body.autoSwitchTimeframe;
      workerConfigChanged = true;
    }
    if (typeof body.minConfidence === 'number' && Number.isFinite(body.minConfidence)) {
      const clampedConf = Math.max(55, Math.min(92, Math.round(body.minConfidence)));
      if (clampedConf !== serverWorker.minConfidence) {
        serverWorker.minConfidence = clampedConf;
        workerConfigChanged = true;
      }
    }
    if (typeof body.skipNewsSpikes === 'boolean') {
      serverWorker.skipNewsSpikes = body.skipNewsSpikes;
    }
    if (typeof body.skipWeekends === 'boolean') {
      serverWorker.skipWeekends = body.skipWeekends;
    }
    if (typeof body.lookback === 'string' && VALID_LOOKBACKS.has(body.lookback as LookbackWindow)) {
      serverWorker.lookback = body.lookback as LookbackWindow;
    }
    if (typeof body.autoCompound === 'boolean') {
      serverWorker.autoCompound = body.autoCompound;
    }

    if (workerConfigChanged) {
      serverWorker.resolvedEngineId = null;
      serverWorker.baselineContextKey = '';
      serverWorker.seededContexts.clear();
    }
    persistTelegramWorkerState();

    if (exnessAutoTrader.isArmed()) {
      // Seed baseline before executing so arming NEVER fires old historical signals
      if (!serverWorker.running) {
        serverWorker.baselineContextKey = '';
        startServerWorkerLoop();
        await new Promise((r) => setTimeout(r, 350));
      }
    } else if (!serverWorker.telegramEnabled) {
      stopServerWorkerLoop();
    }

    return res.json({ ok: true, status: getFullAutoTraderResponse() });
  });

  app.post('/api/autotrader/test-connection', async (req, res) => {
    const ipKey = `at_test_${String(req.ip || 'client')}`;
    if (isRateLimited(ipKey, 12)) {
      return res.status(429).json({ ok: false, error: 'Too many connection attempts. Please wait a minute.' });
    }
    const passcode = req.header('x-admin-passcode') ?? undefined;
    if (!exnessAutoTrader.verifyAdminPasscode(passcode)) {
      return res.status(401).json({ ok: false, error: 'Invalid Auto-Trader Admin Passcode.' });
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    if (Object.keys(body).length > 0) {
      // Save non-arm credential fields before verifying (never auto-arms during a test)
      const { armed: _ignored, ...credFields } = body;
      const cfgRes = exnessAutoTrader.configure(credFields);
      if (!cfgRes.ok) {
        return res.status(400).json({ ok: false, error: cfgRes.error, status: getFullAutoTraderResponse() });
      }
    }

    const result = await exnessAutoTrader.confirmExnessConnection();
    return res.status(result.ok ? 200 : 400).json({ ...result, status: getFullAutoTraderResponse() });
  });

  // One-Push Manual Trade Execution (for taking the active strategy's trade on Exness right away)
  app.post('/api/autotrader/execute-manual', async (req, res) => {
    const ipKey = `at_manual_${String(req.ip || 'client')}`;
    if (isRateLimited(ipKey, 15)) {
      return res.status(429).json({ ok: false, error: 'Too many trade requests. Please wait a minute.' });
    }
    const passcode = req.header('x-admin-passcode') ?? undefined;
    if (!exnessAutoTrader.verifyAdminPasscode(passcode)) {
      return res.status(401).json({ ok: false, error: 'Invalid Auto-Trader Admin Passcode.' });
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    // Optionally save updated credentials / lot controls passed alongside the push (never auto-arms)
    const {
      direction,
      entryPrice,
      tpPrice,
      slPrice,
      standardLots,
      signalId,
      engineName,
      timeframe: rawTf,
      armed: _ignoredArmed,
      ...maybeCreds
    } = body;

    if (
      typeof maybeCreds.executionMode === 'string' ||
      typeof maybeCreds.login === 'string' ||
      typeof maybeCreds.password === 'string' ||
      typeof maybeCreds.server === 'string' ||
      typeof maybeCreds.symbol === 'string' ||
      typeof maybeCreds.lotMode === 'string'
    ) {
      const cfgRes = exnessAutoTrader.configure(maybeCreds);
      if (!cfgRes.ok) {
        return res.status(400).json({ ok: false, error: cfgRes.error, status: getFullAutoTraderResponse() });
      }
    }

    if (direction !== 'BUY' && direction !== 'SELL') {
      return res.status(400).json({ ok: false, error: 'Invalid trade direction (must be BUY or SELL).' });
    }
    const entryNum = Number(entryPrice);
    const tpNum = Number(tpPrice);
    const slNum = Number(slPrice);
    const lotsNum = Number(standardLots);
    if (
      !Number.isFinite(entryNum) ||
      entryNum < 100 ||
      !Number.isFinite(tpNum) ||
      tpNum < 100 ||
      !Number.isFinite(slNum) ||
      slNum < 100 ||
      !Number.isFinite(lotsNum) ||
      lotsNum < 0.01
    ) {
      return res.status(400).json({ ok: false, error: 'Invalid entry, TP, SL, or lot size values.' });
    }

    const tfCandidate = String(rawTf || serverWorker.timeframe).toLowerCase() as Timeframe;
    const tf: Timeframe = ALLOWED_TIMEFRAMES.has(tfCandidate) ? tfCandidate : '5m';
    const cleanEngine =
      typeof engineName === 'string' && engineName.trim()
        ? engineName.trim().slice(0, 80)
        : serverWorker.resolvedEngineName || 'Aurum Strategy';
    const sigNum = Number.isFinite(Number(signalId)) ? Math.floor(Number(signalId)) : 0;

    // Fetch live spot quote for fresh TP/SL anchor validation
    const sq = await fetchSwissquoteXauUsd();
    const liveSpot = sq?.price ?? lastTickCache?.price ?? entryNum;

    const result = await exnessAutoTrader.executeManualPush({
      signalId: sigNum,
      timeframe: tf,
      direction,
      entryPrice: entryNum,
      tpPrice: tpNum,
      slPrice: slNum,
      standardLots: lotsNum,
      engineName: cleanEngine,
      liveSpotPrice: liveSpot,
      riskSettings: {
        riskPercent:
          typeof maybeCreds.riskPercent === 'number' && Number.isFinite(maybeCreds.riskPercent)
            ? maybeCreds.riskPercent
            : serverWorker.riskPercent,
        lotSizingMode:
          maybeCreds.lotSizingMode === 'manual_lot' || maybeCreds.lotSizingMode === 'auto_risk'
            ? maybeCreds.lotSizingMode
            : serverWorker.lotSizingMode,
        manualLotSize:
          typeof maybeCreds.manualLotSize === 'number' && Number.isFinite(maybeCreds.manualLotSize)
            ? maybeCreds.manualLotSize
            : serverWorker.manualLotSize,
        fallbackEquity:
          typeof maybeCreds.startingBalance === 'number' && Number.isFinite(maybeCreds.startingBalance)
            ? maybeCreds.startingBalance
            : serverWorker.startingBalance,
      },
    });

    // Optionally send a clean Telegram confirmation if 24/7 Telegram is enabled and order filled
    if (result.ok && serverWorker.telegramEnabled) {
      const { token, chatId } = getEffectiveWorkerCreds();
      if (TELEGRAM_TOKEN_RE.test(token) && TELEGRAM_CHAT_ID_RE.test(chatId)) {
        const ex = result.execution;
        const icon = ex.direction === 'BUY' ? '🟢' : '🔴';
        const msg = [
          `${icon} MANUAL EXNESS TRADE FILLED — XAU/USD (${tf.toUpperCase()})`,
          '━━━━━━━━━━━━━━━━━━━━━━',
          '',
          `📍 Fill Price:    $${ex.entryPrice.toFixed(2)}`,
          `🎯 Take Profit:   $${ex.tpPrice.toFixed(2)}`,
          `🛑 Stop Loss:     $${ex.slPrice.toFixed(2)}`,
          `📦 Lot Size:      ${ex.lots.toFixed(2)} Lots (${ex.symbol})`,
          '',
          `🤖 Ticket:        #${ex.orderId ?? 'FILLED'}`,
          `📊 Strategy:      ${cleanEngine}`,
        ].join('\n');
        void sendTelegramMessage(token, chatId, msg);
      }
    }

    return res.status(result.ok ? 200 : 400).json({
      ok: result.ok,
      execution: result.execution,
      message: result.execution.message,
      error: result.error,
      status: getFullAutoTraderResponse(),
    });
  });

  app.post('/api/autotrader/close-position', async (req, res) => {
    const ipKey = `at_close_${String(req.ip || 'client')}`;
    if (isRateLimited(ipKey, 20)) {
      return res.status(429).json({ ok: false, error: 'Too many requests.' });
    }
    const passcode = req.header('x-admin-passcode') ?? undefined;
    if (!exnessAutoTrader.verifyAdminPasscode(passcode)) {
      return res.status(401).json({ ok: false, error: 'Invalid Auto-Trader Admin Passcode.' });
    }
    const body = (req.body ?? {}) as { ticket?: unknown };
    const ticket = typeof body.ticket === 'string' ? body.ticket.trim() : '';
    if (!ticket) {
      return res.status(400).json({ ok: false, error: 'Missing position ticket.' });
    }
    const sq = await fetchSwissquoteXauUsd();
    const liveSpot = sq?.price ?? lastTickCache?.price ?? null;
    const result = await exnessAutoTrader.closePositionByTicket(ticket, liveSpot);
    return res.status(result.ok ? 200 : 400).json({ ...result, status: getFullAutoTraderResponse() });
  });

  app.post('/api/autotrader/reset-practice', (req, res) => {
    const ipKey = `at_reset_${String(req.ip || 'client')}`;
    if (isRateLimited(ipKey, 12)) {
      return res.status(429).json({ ok: false, error: 'Too many requests.' });
    }
    const passcode = req.header('x-admin-passcode') ?? undefined;
    if (!exnessAutoTrader.verifyAdminPasscode(passcode)) {
      return res.status(401).json({ ok: false, error: 'Invalid Auto-Trader Admin Passcode.' });
    }
    const body = (req.body ?? {}) as { startingBalance?: unknown };
    const bal = typeof body.startingBalance === 'number' ? body.startingBalance : undefined;
    const result = exnessAutoTrader.resetPracticeAccount(bal);
    return res.json({ ...result, status: getFullAutoTraderResponse() });
  });

  app.post('/api/autotrader/kill-switch', async (req, res) => {
    const ipKey = `at_kill_${String(req.ip || 'client')}`;
    if (isRateLimited(ipKey, 15)) {
      return res.status(429).json({ ok: false, error: 'Rate limit exceeded.' });
    }
    const passcode = req.header('x-admin-passcode') ?? undefined;
    if (!exnessAutoTrader.verifyAdminPasscode(passcode)) {
      return res.status(401).json({ ok: false, error: 'Invalid Auto-Trader Admin Passcode.' });
    }
    const body = (req.body ?? {}) as { closePositions?: unknown };
    const closePositions = body.closePositions === true;
    const result = await exnessAutoTrader.emergencyKillSwitch(closePositions);
    if (!serverWorker.telegramEnabled) {
      stopServerWorkerLoop();
    }
    return res.json({ ...result, status: getFullAutoTraderResponse() });
  });

  // Telegram & 24/7 Worker Status (NEVER exposes bot token or chat ID)
  app.get('/api/telegram/status', (_req, res) => {
    return res.json(getPublicWorkerStatus());
  });

  // Configure & Start/Stop the 24/7 Server-Side Signal Monitor
  app.post('/api/telegram/worker/configure', async (req, res) => {
    const ipKey = String(req.ip || 'client');
    if (isRateLimited(ipKey, 20)) {
      return res.status(429).json({ ok: false, error: 'Too many requests. Please wait a minute.' });
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const enable = body.enabled !== false;

    const rawToken = typeof body.botToken === 'string' ? body.botToken.trim() : '';
    const rawChatId = typeof body.chatId === 'string' ? body.chatId.trim() : '';

    if (rawToken) {
      if (!TELEGRAM_TOKEN_RE.test(rawToken)) {
        return res
          .status(400)
          .json({ ok: false, error: 'Invalid Telegram Bot Token format (expected 123456789:ABC...)' });
      }
      serverWorker.botToken = rawToken;
    }
    if (rawChatId) {
      if (!TELEGRAM_CHAT_ID_RE.test(rawChatId)) {
        return res
          .status(400)
          .json({ ok: false, error: 'Invalid Telegram Chat ID format (expected numeric ID or @channel)' });
      }
      serverWorker.chatId = rawChatId;
    }

    const tfRaw = typeof body.timeframe === 'string' ? (body.timeframe.toLowerCase() as Timeframe) : serverWorker.timeframe;
    if (ALLOWED_TIMEFRAMES.has(tfRaw)) {
      serverWorker.timeframe = tfRaw;
    }

    if (body.rrMode === 'positive_rr' || body.rrMode === 'high_winrate') {
      serverWorker.rrMode = body.rrMode;
    }

    if (typeof body.engineId === 'string' && VALID_ENGINE_IDS.has(body.engineId)) {
      serverWorker.engineId = body.engineId as SignalEngineId;
    }

    if (typeof body.startingBalance === 'number' && Number.isFinite(body.startingBalance)) {
      serverWorker.startingBalance = Math.max(10, Math.min(1_000_000, body.startingBalance));
    }
    if (typeof body.riskPercent === 'number' && Number.isFinite(body.riskPercent)) {
      serverWorker.riskPercent = Math.max(0.5, Math.min(10, body.riskPercent));
    }
    if (body.lotSizingMode === 'auto_risk' || body.lotSizingMode === 'manual_lot') {
      serverWorker.lotSizingMode = body.lotSizingMode;
    }
    if (typeof body.manualLotSize === 'number' && Number.isFinite(body.manualLotSize)) {
      serverWorker.manualLotSize = Math.max(0.01, Math.min(50, Math.round(body.manualLotSize * 100) / 100));
    }
    if (typeof body.autoSwitchTimeframe === 'boolean') {
      serverWorker.autoSwitchTimeframe = body.autoSwitchTimeframe;
    }
    if (typeof body.minConfidence === 'number' && Number.isFinite(body.minConfidence)) {
      serverWorker.minConfidence = Math.max(55, Math.min(92, Math.round(body.minConfidence)));
    }
    if (typeof body.skipNewsSpikes === 'boolean') {
      serverWorker.skipNewsSpikes = body.skipNewsSpikes;
    }
    if (typeof body.skipWeekends === 'boolean') {
      serverWorker.skipWeekends = body.skipWeekends;
    }
    if (typeof body.lookback === 'string' && VALID_LOOKBACKS.has(body.lookback as LookbackWindow)) {
      serverWorker.lookback = body.lookback as LookbackWindow;
    }
    if (typeof body.autoCompound === 'boolean') {
      serverWorker.autoCompound = body.autoCompound;
    }
    if (typeof body.notifyNewSignal === 'boolean') {
      serverWorker.notifyNewSignal = body.notifyNewSignal;
    }
    if (typeof body.notifyOutcome === 'boolean') {
      serverWorker.notifyOutcome = body.notifyOutcome;
    }

    // Reset locked strategy & baseline when strategy/timeframe/mode changes so zero spam occurs
    serverWorker.resolvedEngineId = null;
    serverWorker.baselineContextKey = '';
    serverWorker.seededContexts.clear();

    if (!enable) {
      serverWorker.telegramEnabled = false;
      persistTelegramWorkerState();
      if (!exnessAutoTrader.isArmed()) {
        stopServerWorkerLoop();
      }
      return res.json({ ok: true, status: getPublicWorkerStatus() });
    }

    const { token, chatId } = getEffectiveWorkerCreds();
    if (!TELEGRAM_TOKEN_RE.test(token) || !TELEGRAM_CHAT_ID_RE.test(chatId)) {
      return res.status(400).json({
        ok: false,
        error: 'Please enter a valid Telegram Bot Token and Chat ID (or set them in Coolify env vars).',
      });
    }

    serverWorker.telegramEnabled = true;
    persistTelegramWorkerState();
    startServerWorkerLoop();
    // Wait briefly for initial seed tick so UI immediately shows resolved strategy
    await new Promise((r) => setTimeout(r, 350));
    return res.json({ ok: true, status: getPublicWorkerStatus() });
  });

  // Send a Telegram test alert to verify Bot Token + Chat ID
  app.post('/api/telegram/test', async (req, res) => {
    const ipKey = String(req.ip || 'client');
    if (isRateLimited(ipKey, 12)) {
      return res.status(429).json({ ok: false, error: 'Too many requests. Please wait a minute.' });
    }
    const body = (req.body ?? {}) as { botToken?: unknown; chatId?: unknown };
    const { token: storedToken, chatId: storedChatId } = getEffectiveWorkerCreds();
    const incomingToken = typeof body.botToken === 'string' ? body.botToken.trim() : '';
    const incomingChatId = typeof body.chatId === 'string' ? body.chatId.trim() : '';
    const botToken = incomingToken || storedToken;
    const chatId = incomingChatId || storedChatId;

    const testText = [
      '✅ AURUM SIGNALS — TELEGRAM CONNECTED',
      '━━━━━━━━━━━━━━━━━━━━━━',
      '',
      '📡 Feed:          Live Forex XAU/USD',
      `⏱️ Timeframe:     ${serverWorker.timeframe.toUpperCase()} (24/7 Zero-Repaint)`,
      '',
      '━━━━━━━━━━━━━━━━━━━━━━',
      'You will receive instant alerts for:',
      '',
      '• 🟢 / 🔴 New Entry, Take Profit, Stop Loss & Lot Size',
      '• ✅ Take Profit hits + exact $ won',
      '• ❌ Stop Loss hits + exact $ lost',
    ].join('\n');

    const result = await sendTelegramMessage(botToken, chatId, testText);
    if (result.ok) {
      let updated = false;
      if (incomingToken && TELEGRAM_TOKEN_RE.test(incomingToken)) {
        serverWorker.botToken = incomingToken;
        updated = true;
      }
      if (incomingChatId && TELEGRAM_CHAT_ID_RE.test(incomingChatId)) {
        serverWorker.chatId = incomingChatId;
        updated = true;
      }
      if (updated) {
        persistTelegramWorkerState();
      }
    }
    pushWorkerLog('TEST', 'Connection Test Message', result.ok, result.error);
    return res.status(result.ok ? 200 : 400).json({ ...result, status: getPublicWorkerStatus() });
  });

  // Send an instant manual or browser-triggered signal alert to Telegram
  app.post('/api/telegram/notify', async (req, res) => {
    const ipKey = String(req.ip || 'client');
    if (isRateLimited(ipKey, 24)) {
      return res.status(429).json({ ok: false, error: 'Rate limit reached. Please wait briefly.' });
    }
    const body = (req.body ?? {}) as {
      botToken?: unknown;
      chatId?: unknown;
      text?: unknown;
      summary?: unknown;
    };
    const { token: storedToken, chatId: storedChatId } = getEffectiveWorkerCreds();
    const incomingToken = typeof body.botToken === 'string' ? body.botToken.trim() : '';
    const incomingChatId = typeof body.chatId === 'string' ? body.chatId.trim() : '';
    const botToken = incomingToken || storedToken;
    const chatId = incomingChatId || storedChatId;
    const text = typeof body.text === 'string' ? body.text : '';
    const summary =
      typeof body.summary === 'string' && body.summary.trim()
        ? body.summary.trim().slice(0, 120)
        : 'Manual Signal Push';

    const result = await sendTelegramMessage(botToken, chatId, text);
    if (result.ok) {
      let updated = false;
      if (incomingToken && TELEGRAM_TOKEN_RE.test(incomingToken)) {
        serverWorker.botToken = incomingToken;
        updated = true;
      }
      if (incomingChatId && TELEGRAM_CHAT_ID_RE.test(incomingChatId)) {
        serverWorker.chatId = incomingChatId;
        updated = true;
      }
      if (updated) {
        persistTelegramWorkerState();
      }
    }
    pushWorkerLog('MANUAL', summary, result.ok, result.error);
    return res.status(result.ok ? 200 : 400).json({ ...result, status: getPublicWorkerStatus() });
  });

  // Lightweight 1-second live Forex Spot XAU/USD price endpoint for real-time candle ticking
  app.get('/api/gold-price', async (_req, res) => {
    if (lastTickCache && Date.now() - lastTickFetchedAt < 900) {
      return res.json(lastTickCache);
    }

    // 1. Primary: Swissquote Live Institutional Forex Spot XAU/USD
    const sq = await fetchSwissquoteXauUsd();
    if (sq && sq.price > 100) {
      lastTickCache = { price: sq.price, time: Date.now(), source: 'Live Forex XAU/USD' };
      lastTickFetchedAt = Date.now();
      return res.json(lastTickCache);
    }

    // 2. Secondary: Dukascopy Bank Real-Time Forex Spot XAU/USD 1m close
    try {
      const latest1m = await fetchDukascopyRaw('1MIN', 2, Date.now());
      const bar = latest1m[latest1m.length - 1];
      if (bar && bar.close > 100) {
        const price = Math.round(bar.close * 100) / 100;
        lastTickCache = { price, time: Date.now(), source: 'Live Forex XAU/USD (Dukascopy)' };
        lastTickFetchedAt = Date.now();
        return res.json(lastTickCache);
      }
    } catch {
      // Fall through to cached or emergency fallback
    }

    if (lastTickCache) return res.json(lastTickCache);
    return res.status(503).json({ error: 'Live XAU/USD tick unavailable' });
  });

  // === SMART MULTI-TIMEFRAME MONEY-MAKING RADAR (PUBLIC MARKET ANALYTICS) ===
  const smartRadarCache = new Map<string, { fetchedAt: number; snapshot: SmartRadarSnapshot }>();

  app.get('/api/smart-radar', async (req, res) => {
    const rrMode: RrMode = req.query.rrMode === 'positive_rr' ? 'positive_rr' : 'high_winrate';
    const rawLookback = String(req.query.lookback ?? serverWorker.lookback).toLowerCase() as LookbackWindow;
    const lookback: LookbackWindow = VALID_LOOKBACKS.has(rawLookback) ? rawLookback : 'all';
    const rawConf = Number(req.query.minConfidence);
    const minConfidence = Number.isFinite(rawConf)
      ? Math.max(55, Math.min(92, Math.round(rawConf)))
      : serverWorker.minConfidence;
    const lotSizingMode: 'auto_risk' | 'manual_lot' =
      req.query.lotSizingMode === 'manual_lot' ? 'manual_lot' : 'auto_risk';
    const rawManualLot = Number(req.query.manualLotSize);
    const manualLotSize = Number.isFinite(rawManualLot)
      ? Math.max(0.01, Math.min(50, Math.round(rawManualLot * 100) / 100))
      : serverWorker.manualLotSize;
    const rawBal = Number(req.query.startingBalance);
    const startingBalance = Number.isFinite(rawBal)
      ? Math.max(10, Math.min(1_000_000, rawBal))
      : serverWorker.startingBalance;
    const rawRisk = Number(req.query.riskPercent);
    const riskPercent = Number.isFinite(rawRisk)
      ? Math.max(0.5, Math.min(10, rawRisk))
      : serverWorker.riskPercent;
    const skipNewsSpikes =
      req.query.skipNewsSpikes !== undefined
        ? req.query.skipNewsSpikes !== '0' && req.query.skipNewsSpikes !== 'false'
        : serverWorker.skipNewsSpikes;
    const skipWeekends =
      req.query.skipWeekends !== undefined
        ? req.query.skipWeekends !== '0' && req.query.skipWeekends !== 'false'
        : serverWorker.skipWeekends;
    const autoCompound =
      req.query.autoCompound !== undefined
        ? req.query.autoCompound !== '0' && req.query.autoCompound !== 'false'
        : serverWorker.autoCompound;
    const forceRefresh = req.query.refresh === '1';

    const cacheKey = `${rrMode}_${lookback}_${minConfidence}_${lotSizingMode}_${manualLotSize}_${startingBalance}_${riskPercent}_${skipNewsSpikes ? 1 : 0}_${skipWeekends ? 1 : 0}_${autoCompound ? 1 : 0}`;
    const cached = smartRadarCache.get(cacheKey);
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < 12_000) {
      return res.json({
        ...cached.snapshot,
        autoSwitchTimeframe: serverWorker.autoSwitchTimeframe,
        serverActiveTimeframe: serverWorker.timeframe,
      });
    }

    try {
      const candlesByTf = await ensureAllTimeframesLoaded(forceRefresh);
      const scanSettings: SignalUserSettings = {
        startingBalance,
        riskPercent,
        lotSizingMode,
        manualLotSize,
        skipNewsSpikes,
        skipWeekends,
        autoCompound,
        engineId: 'auto_best',
        rrMode,
      };
      const bundle = evaluateSmartMultiTimeframeRadar(
        candlesByTf,
        scanSettings,
        minConfidence,
        serverWorker.liveLockedExits,
        lookback
      );
      smartRadarCache.set(cacheKey, { fetchedAt: Date.now(), snapshot: bundle.snapshot });
      return res.json({
        ...bundle.snapshot,
        autoSwitchTimeframe: serverWorker.autoSwitchTimeframe,
        serverActiveTimeframe: serverWorker.timeframe,
      });
    } catch (err) {
      return res.status(503).json({
        error: err instanceof Error ? err.message : 'Unable to scan timeframes right now',
      });
    }
  });

  app.get('/api/gold-candles', async (req, res) => {
    const tfRaw = String(req.query.tf || '5m').toLowerCase() as Timeframe;
    const tf: Timeframe = ALLOWED_TIMEFRAMES.has(tfRaw) ? tfRaw : '5m';
    const forceRefresh = req.query.refresh === '1';

    const cached = cache.get(tf);
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      return res.json(cached.payload);
    }

    try {
      const { candles, source } = await fetchDukascopyXauUsd(tf);
      const payload = {
        candles,
        source,
        symbol: 'XAU/USD',
        isLive: true,
        timeframe: tf,
        lastUpdated: Date.now(),
      };
      cache.set(tf, { fetchedAt: Date.now(), payload });
      return res.json(payload);
    } catch {
      try {
        const rawFallback = await fetchBinancePaxg(tf);
        const candles = mergeImmutableCandles(tf, rawFallback);
        const payload = {
          candles,
          source: 'Spot Gold Backup Feed',
          symbol: 'XAU/USD',
          isLive: true,
          timeframe: tf,
          lastUpdated: Date.now(),
        };
        cache.set(tf, { fetchedAt: Date.now(), payload });
        return res.json(payload);
      } catch (err) {
        return res.status(503).json({
          error: err instanceof Error ? err.message : 'Unable to reach live XAU/USD market feeds',
          isLive: false,
        });
      }
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    // Hashed JS/CSS bundles in /assets can cache forever, while index.html NEVER caches
    // so every Coolify / Railpack deploy immediately updates the entire website & strategies!
    app.use(
      express.static(distPath, {
        index: false,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  let exnessKeepAliveTimer: ReturnType<typeof setInterval> | null = null;

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://localhost:${PORT}`);
    const { token, chatId, hasServerEnv } = getEffectiveWorkerCreds();
    const hasValidTelegram = TELEGRAM_TOKEN_RE.test(token) && TELEGRAM_CHAT_ID_RE.test(chatId);
    const shouldAutoTelegram =
      hasValidTelegram &&
      (serverWorker.telegramEnabled || (hasServerEnv && process.env.ALERT_ENABLED !== 'false'));
    const shouldAutoTrade = exnessAutoTrader.isArmed();
    if (shouldAutoTelegram) {
      serverWorker.telegramEnabled = true;
    }
    if (shouldAutoTelegram || shouldAutoTrade) {
      console.log(
        `[24/7 Worker] Auto-starting XAU/USD monitor (${serverWorker.timeframe}, ${serverWorker.rrMode}) · Telegram=${shouldAutoTelegram} · ExnessAutoTrader=${shouldAutoTrade} · BuiltInMT5=ON`
      );
      startServerWorkerLoop();
    }
    if (exnessAutoTrader.hasExnessCreds() && exnessAutoTrader.getPublicStatus().executionMode === 'live_exness') {
      void exnessAutoTrader.ensureKeepAlive();
    }
    // 24/7 background heartbeat: keeps Built-In Direct Exness MT5/MT4 connected & self-healing forever
    exnessKeepAliveTimer = setInterval(() => {
      void exnessAutoTrader.ensureKeepAlive();
    }, 60_000);
  });

  const gracefulShutdown = (signal: string) => {
    console.log(`[Server] Received ${signal}, shutting down cleanly...`);
    stopServerWorkerLoop();
    if (exnessKeepAliveTimer) {
      clearInterval(exnessKeepAliveTimer);
      exnessKeepAliveTimer = null;
    }
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

startServer();

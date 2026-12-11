import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Bell, Check, Copy, History, Trophy, Zap } from 'lucide-react';
import { BacktestReportView } from './components/BacktestReportView';
import {
  AutoTraderStatus,
  ExecutionMode,
  ExnessAutoTraderModal,
  ExnessFormState,
} from './components/ExnessAutoTraderModal';
import { Last10Panel } from './components/Last10Panel';
import { MarketConditionPanel } from './components/MarketConditionPanel';
import { SignalHeroCard } from './components/SignalHeroCard';
import { SmartTimeframeRadar } from './components/SmartTimeframeRadar';
import { StrategyCompareView } from './components/StrategyCompareView';
import {
  ServerWorkerStatus,
  TelegramAlertModal,
  TelegramFormState,
} from './components/TelegramAlertModal';
import { TradingChart } from './components/TradingChart';
import { generateXauUsdDataset } from './data/xauusdGenerator';
import {
  evaluateAllSignalEngines,
  LockedLiveExit,
  SignalUserSettings,
} from './engine/signalEngine';
import type { SmartRadarSnapshot } from './engine/smartScanner';
import {
  Candle,
  ConcreteEngineId,
  LookbackWindow,
  MarketDataInfo,
  SignalRecord,
  Timeframe,
} from './types/strategy';

type ActiveView = 'signals' | 'history' | 'lab';

const TF_DURATION_MS: Record<Timeframe, number> = {
  '1m': 60_000,
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '30m': 30 * 60_000,
  '1h': 60 * 60_000,
  '4h': 4 * 60 * 60_000,
  '1d': 24 * 60 * 60_000,
};

function formatCountdown(msRemaining: number, tf: Timeframe): string {
  const totalSec = Math.max(0, Math.floor(msRemaining / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (tf === '1h' || tf === '4h' || tf === '1d') {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function fmtMoney(val: number): string {
  const sign = val >= 0 ? '+' : '-';
  const abs = Math.abs(val);
  return abs < 100
    ? `${sign}$${abs.toFixed(2)}`
    : `${sign}$${abs.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

export default function App() {
  const fallbackCandles = useMemo(() => generateXauUsdDataset(750), []);

  const [timeframe, setTimeframe] = useState<Timeframe>('1m');
  const [candles, setCandles] = useState<Candle[]>(fallbackCandles);
  const [marketInfo, setMarketInfo] = useState<MarketDataInfo>({
    source: 'Connecting to live Gold feed...',
    symbol: 'XAU/USD',
    isLive: false,
    timeframe: '1m',
    lastUpdated: Date.now(),
  });
  const [isLoadingData, setIsLoadingData] = useState<boolean>(true);
  const [countdownText, setCountdownText] = useState<string>('00:00');

  const [activeView, setActiveView] = useState<ActiveView>('signals');
  const [settings, setSettings] = useState<SignalUserSettings>({
    startingBalance: 100,
    riskPercent: 10,
    lotSizingMode: 'auto_risk',
    manualLotSize: 0.05,
    skipNewsSpikes: true,
    skipWeekends: true,
    autoCompound: true,
    engineId: 'auto_best',
    rrMode: 'high_winrate',
  });

  const [selectedSignal, setSelectedSignal] = useState<SignalRecord | null>(null);
  const [focusBarIndex, setFocusBarIndex] = useState<number | null>(null);
  const [copiedHeader, setCopiedHeader] = useState(false);
  const [lookback, setLookback] = useState<LookbackWindow>('1w');

  // Smart Multi-Timeframe Auto-Switch & High-Confidence Radar state (locked on 1M by default)
  const [autoSwitchTimeframe, setAutoSwitchTimeframe] = useState<boolean>(false);
  const [minConfidence, setMinConfidence] = useState<number>(72);
  const [smartRadar, setSmartRadar] = useState<SmartRadarSnapshot | null>(null);
  const [isScanningRadar, setIsScanningRadar] = useState<boolean>(false);

  // 24/7 Server-Side Telegram Worker UI state (credentials never stored in localStorage)
  const [isTelegramOpen, setIsTelegramOpen] = useState(false);
  const [tgForm, setTgForm] = useState<TelegramFormState>({
    botToken: '',
    chatId: '',
    notifyNewSignal: true,
    notifyOutcome: true,
  });
  const [workerStatus, setWorkerStatus] = useState<ServerWorkerStatus>({
    serverConfigured: false,
    hasActiveCreds: false,
    persistedOnDisk: false,
    maskedChatId: '',
    running: false,
    timeframe: '1m',
    rrMode: 'high_winrate',
    engineId: 'auto_best',
    resolvedEngineName: '',
    startingBalance: 100,
    riskPercent: 10,
    notifyNewSignal: true,
    notifyOutcome: true,
    lastCheckedAt: null,
    lastPrice: null,
    lastError: null,
    logs: [],
  });

  // 24/7 Exness Auto-Trader UI state (credentials never hardcoded or stored in browser localStorage)
  const [isAutoTraderOpen, setIsAutoTraderOpen] = useState(false);
  const [exnessForm, setExnessForm] = useState<ExnessFormState>({
    executionMode: 'live_exness',
    server: '',
    login: '',
    password: '',
    symbol: 'XAUUSDm',
    lotMode: 'strategy',
    fixedLots: 0.01,
    maxLots: 20,
    maxOpenPositions: 1,
    maxDailyTrades: 0,
    practiceStartingBalance: 10000,
    adminPasscode: '',
  });
  const [autoTraderStatus, setAutoTraderStatus] = useState<AutoTraderStatus>({
    executionMode: 'live_exness',
    armed: false,
    connected: false,
    connectionLabel: 'Not Connected',
    passcodeRequired: false,
    hasExnessCreds: false,
    persistedOnDisk: false,
    maskedLogin: '',
    server: '',
    platform: 'mt5',
    symbol: 'XAUUSDm',
    lotMode: 'strategy',
    fixedLots: 0.01,
    maxLots: 20,
    maxOpenPositions: 1,
    maxDailyTrades: 0,
    dailyTradesCount: 0,
    practiceStartingBalance: 10000,
    openPositions: [],
    accountInfo: null,
    lastError: null,
    executions: [],
    timeframe: '5m',
    rrMode: 'high_winrate',
    engineId: 'auto_best',
    resolvedEngineName: '',
    workerRunning: false,
    lastCheckedAt: null,
    lastPrice: null,
  });

  const hydratedTgRef = useRef(false);
  const hydratedExnessRef = useRef(false);
  const lastSyncedSigRef = useRef<string>('');
  const knownReleaseHashRef = useRef<string>('');
  const [dashboardHydrated, setDashboardHydrated] = useState(false);

  const refreshWorkerStatus = useCallback(async () => {
    try {
      const r = await fetch('/api/telegram/status', { cache: 'no-store' });
      if (!r.ok) return;
      const d = (await r.json()) as ServerWorkerStatus;
      if (d.releaseHash) {
        if (!knownReleaseHashRef.current) {
          knownReleaseHashRef.current = d.releaseHash;
        } else if (knownReleaseHashRef.current !== d.releaseHash) {
          // A new Coolify / Railpack deploy just went live — reload to load the exact new UI & strategies!
          knownReleaseHashRef.current = d.releaseHash;
          window.location.reload();
          return;
        }
      }
      setWorkerStatus(d);
      if (!hydratedTgRef.current) {
        hydratedTgRef.current = true;
        setTgForm((prev) => ({
          ...prev,
          notifyNewSignal: d.notifyNewSignal,
          notifyOutcome: d.notifyOutcome,
        }));
        const nextAutoSwitch =
          typeof d.autoSwitchTimeframe === 'boolean' ? d.autoSwitchTimeframe : true;
        const nextMinConf =
          typeof d.minConfidence === 'number' && Number.isFinite(d.minConfidence)
            ? d.minConfidence
            : 72;
        const nextTf: Timeframe = d.timeframe || '5m';
        const nextLookback: LookbackWindow =
          d.lookback === '1w' ||
          d.lookback === '1m' ||
          d.lookback === '2m' ||
          d.lookback === '3m' ||
          d.lookback === 'all'
            ? d.lookback
            : 'all';
        const nextSettings: SignalUserSettings = {
          startingBalance:
            typeof d.startingBalance === 'number' && Number.isFinite(d.startingBalance)
              ? d.startingBalance
              : 100,
          riskPercent:
            typeof d.riskPercent === 'number' && Number.isFinite(d.riskPercent)
              ? d.riskPercent
              : 2,
          lotSizingMode: d.lotSizingMode === 'manual_lot' ? 'manual_lot' : 'auto_risk',
          manualLotSize:
            typeof d.manualLotSize === 'number' && Number.isFinite(d.manualLotSize)
              ? d.manualLotSize
              : 0.05,
          skipNewsSpikes: typeof d.skipNewsSpikes === 'boolean' ? d.skipNewsSpikes : true,
          skipWeekends: typeof d.skipWeekends === 'boolean' ? d.skipWeekends : true,
          autoCompound: typeof d.autoCompound === 'boolean' ? d.autoCompound : true,
          engineId: d.engineId || 'auto_best',
          rrMode: d.rrMode === 'positive_rr' ? 'positive_rr' : 'high_winrate',
        };
        setAutoSwitchTimeframe(nextAutoSwitch);
        setMinConfidence(nextMinConf);
        setTimeframe(nextTf);
        setLookback(nextLookback);
        setSettings(nextSettings);
        lastSyncedSigRef.current = JSON.stringify({
          timeframe: nextTf,
          rrMode: nextSettings.rrMode,
          engineId: nextSettings.engineId,
          startingBalance: nextSettings.startingBalance,
          riskPercent: nextSettings.riskPercent,
          lotSizingMode: nextSettings.lotSizingMode,
          manualLotSize: nextSettings.manualLotSize,
          skipNewsSpikes: nextSettings.skipNewsSpikes,
          skipWeekends: nextSettings.skipWeekends,
          lookback: nextLookback,
          autoCompound: nextSettings.autoCompound,
          autoSwitchTimeframe: nextAutoSwitch,
          minConfidence: nextMinConf,
        });
        setDashboardHydrated(true);
      }
    } catch {
      if (!hydratedTgRef.current) {
        hydratedTgRef.current = true;
        setDashboardHydrated(true);
      }
    }
  }, []);

  const refreshAutoTraderStatus = useCallback(async () => {
    try {
      const r = await fetch('/api/autotrader/status');
      if (!r.ok) return;
      const d = (await r.json()) as AutoTraderStatus;
      setAutoTraderStatus(d);
      if (!hydratedExnessRef.current) {
        hydratedExnessRef.current = true;
        setExnessForm((prev) => ({
          ...prev,
          executionMode: d.executionMode,
          server: prev.server || d.server || '',
          symbol: d.symbol || prev.symbol,
          lotMode: d.lotMode,
          fixedLots: d.fixedLots,
          maxLots: d.maxLots,
          maxOpenPositions: d.maxOpenPositions,
          maxDailyTrades: d.maxDailyTrades,
          practiceStartingBalance: d.practiceStartingBalance,
        }));
      }
    } catch {
      // Ignore transient network errors
    }
  }, []);

  useEffect(() => {
    void refreshWorkerStatus();
    void refreshAutoTraderStatus();
    const id = window.setInterval(() => {
      void refreshWorkerStatus();
      void refreshAutoTraderStatus();
    }, 3000);
    return () => window.clearInterval(id);
  }, [refreshWorkerStatus, refreshAutoTraderStatus]);

  const autoSwitchRef = useRef(autoSwitchTimeframe);
  autoSwitchRef.current = autoSwitchTimeframe;
  const timeframeRef = useRef(timeframe);
  timeframeRef.current = timeframe;

  const refreshSmartRadar = useCallback(
    async (forceRefresh = false) => {
      setIsScanningRadar(true);
      try {
        const params = new URLSearchParams({
          rrMode: settings.rrMode,
          lookback,
          minConfidence: String(minConfidence),
          lotSizingMode: settings.lotSizingMode ?? 'auto_risk',
          manualLotSize: String(settings.manualLotSize ?? 0.05),
          startingBalance: String(settings.startingBalance),
          riskPercent: String(settings.riskPercent),
          skipNewsSpikes: settings.skipNewsSpikes ? '1' : '0',
          skipWeekends: settings.skipWeekends !== false ? '1' : '0',
          autoCompound: settings.autoCompound ? '1' : '0',
        });
        if (forceRefresh) params.set('refresh', '1');
        const r = await fetch(`/api/smart-radar?${params.toString()}`);
        if (!r.ok) return;
        const data = (await r.json()) as SmartRadarSnapshot;
        if (data && Array.isArray(data.rankings)) {
          setSmartRadar(data);
          if (
            autoSwitchRef.current &&
            data.recommendedTimeframe &&
            data.recommendedTimeframe !== timeframeRef.current
          ) {
            setTimeframe(data.recommendedTimeframe);
            setSettings((prev) =>
              prev.engineId === 'auto_best' ? prev : { ...prev, engineId: 'auto_best' }
            );
            setSelectedSignal(null);
            setFocusBarIndex(null);
          }
        }
      } catch {
        // Ignore transient network hiccups
      } finally {
        setIsScanningRadar(false);
      }
    },
    [
      settings.rrMode,
      lookback,
      settings.lotSizingMode,
      settings.manualLotSize,
      settings.startingBalance,
      settings.riskPercent,
      settings.skipNewsSpikes,
      settings.skipWeekends,
      settings.autoCompound,
      minConfidence,
    ]
  );

  useEffect(() => {
    void refreshSmartRadar(false);
    const id = window.setInterval(() => {
      void refreshSmartRadar(false);
    }, 22_000);
    return () => window.clearInterval(id);
  }, [refreshSmartRadar]);

  // Zero-Repaint Locks:
  // 1) Lock the resolved #1 auto_best strategy per (timeframe + rrMode) once live data loads
  //    so 1-second ticks or bar closes NEVER silently swap strategies mid-trade.
  const lockedAutoEnginesRef = useRef<Record<string, ConcreteEngineId>>({});
  // 2) Permanently latch live forming-candle TP/SL fills so a real-time touch NEVER flips later.
  const liveLockedExitsRef = useRef<Record<string, LockedLiveExit>>({});
  const loadedTfRef = useRef<Timeframe | null>(null);

  const loadLiveCandles = useCallback(
    async (tf: Timeframe, forceRefresh = false) => {
      setIsLoadingData(true);
      try {
        const res = await fetch(
          `/api/gold-candles?tf=${encodeURIComponent(tf)}${forceRefresh ? '&refresh=1' : ''}`
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as {
          candles: Candle[];
          source: string;
          symbol: string;
          isLive: boolean;
          timeframe: Timeframe;
          lastUpdated: number;
        };
        if (Array.isArray(data.candles) && data.candles.length >= 30) {
          setCandles((prev) => {
            // If refreshing the SAME live timeframe, preserve all closed candles immutably (append-only!)
            if (loadedTfRef.current === tf && prev.length >= 30) {
              const incoming = data.candles;
              const prevLive = prev[prev.length - 1];
              const matchPrev = incoming.find((c) => c.time === prevLive.time);
              const strictlyNewer = incoming.filter((c) => c.time > prevLive.time);
              if (matchPrev || strictlyNewer.length > 0) {
                const merged = prev.slice(0, -1);
                if (matchPrev) {
                  if (strictlyNewer.length > 0) {
                    // Server just finalized prevLive with canonical official Dukascopy OHLCV before closed-bar evaluation
                    merged.push({
                      ...matchPrev,
                      index: merged.length,
                    });
                  } else {
                    merged.push({
                      ...matchPrev,
                      index: merged.length,
                      open: prevLive.open,
                      high: Math.max(prevLive.high, matchPrev.high),
                      low: Math.min(prevLive.low, matchPrev.low),
                    });
                  }
                } else {
                  merged.push({ ...prevLive, index: merged.length });
                }
                for (const nb of strictlyNewer) {
                  merged.push({ ...nb, index: merged.length });
                }
                return merged;
              }
            }
            loadedTfRef.current = tf;
            return data.candles;
          });
          setMarketInfo({
            source: data.source,
            symbol: data.symbol,
            isLive: data.isLive,
            timeframe: data.timeframe,
            lastUpdated: data.lastUpdated,
          });
        } else {
          throw new Error('Empty market response');
        }
      } catch {
        setCandles(fallbackCandles);
        loadedTfRef.current = null;
        setMarketInfo({
          source: 'Offline Fallback Data',
          symbol: 'XAU/USD',
          isLive: false,
          timeframe: tf,
          lastUpdated: Date.now(),
        });
      } finally {
        setIsLoadingData(false);
      }
    },
    [fallbackCandles]
  );

  useEffect(() => {
    loadLiveCandles(timeframe, false);
  }, [timeframe, loadLiveCandles]);

  // Real-time 1-second Next-Candle Countdown + Live Rightmost Candle Movement
  const lastBucketRef = useRef<number>(Math.floor(Date.now() / TF_DURATION_MS[timeframe]));

  useEffect(() => {
    const tfMs = TF_DURATION_MS[timeframe];
    lastBucketRef.current = Math.floor(Date.now() / tfMs);

    const tickLiveGold = async () => {
      const now = Date.now();
      const bucket = Math.floor(now / tfMs);
      const remaining = tfMs - (now % tfMs);
      setCountdownText(formatCountdown(remaining, timeframe));

      if (bucket !== lastBucketRef.current) {
        lastBucketRef.current = bucket;
        loadLiveCandles(timeframe, true);
        return;
      }

      try {
        const resp = await fetch('/api/gold-price');
        if (!resp.ok) return;
        const tick = (await resp.json()) as { price?: number };
        const livePx = tick.price;
        if (typeof livePx === 'number' && livePx > 100) {
          setCandles((prev) => {
            if (prev.length === 0) return prev;
            const last = prev[prev.length - 1];
            // Only update actively forming bucket; never mutate an already-closed bar
            if (now - last.time >= tfMs) return prev;
            if (last.close === livePx) return prev;
            const next = prev.slice();
            // ONLY mutate live forming bar close & monotonic high/low — NEVER touch open or any closed bar!
            next[next.length - 1] = {
              ...last,
              close: livePx,
              high: Math.max(last.high, livePx),
              low: Math.min(last.low, livePx),
            };
            return next;
          });
        }
      } catch {
        // Ignore transient network errors
      }
    };

    tickLiveGold();
    const timer = window.setInterval(tickLiveGold, 1000);
    return () => window.clearInterval(timer);
  }, [timeframe, loadLiveCandles]);

  const lockKey = `${timeframe}_${settings.rrMode}_${lookback}_${settings.autoCompound ? 1 : 0}_${settings.skipNewsSpikes ? 1 : 0}_${settings.skipWeekends !== false ? 1 : 0}`;
  const isCurrentTfLive =
    marketInfo.isLive && marketInfo.timeframe === timeframe && candles.length >= 200;
  const lockedAutoId = isCurrentTfLive ? lockedAutoEnginesRef.current[lockKey] ?? null : null;

  const {
    active: activeResult,
    winningRanked,
    allEvaluatedCount,
  } = useMemo(
    () =>
      evaluateAllSignalEngines(candles, settings, timeframe, {
        lockedAutoEngineId: lockedAutoId,
        liveLockedExits: liveLockedExitsRef.current,
        lookback,
      }),
    [candles, settings, timeframe, lockedAutoId, lookback]
  );

  // Lock the #1 Auto-Best engine for this (timeframe, rrMode, lookback) ONLY once THIS exact timeframe's live candles have loaded,
  // and latch any real-time forming-bar TP/SL touch permanently so it can NEVER flip!
  useEffect(() => {
    if (isCurrentTfLive && settings.engineId === 'auto_best' && !lockedAutoEnginesRef.current[lockKey]) {
      lockedAutoEnginesRef.current[lockKey] = activeResult.engineId;
    }

    const lastBarIdx = candles.length - 1;
    if (isCurrentTfLive && lastBarIdx > 0) {
      const latestClosed = activeResult.signals[activeResult.signals.length - 1];
      if (latestClosed && latestClosed.exitBar === lastBarIdx && latestClosed.outcome !== 'OPEN') {
        const tradeKey = `${activeResult.engineId}_${settings.rrMode}_${timeframe}_${latestClosed.entryTime}`;
        if (!liveLockedExitsRef.current[tradeKey]) {
          liveLockedExitsRef.current[tradeKey] = {
            outcome: latestClosed.outcome,
            exitPrice: latestClosed.exitPrice,
            exitTime: latestClosed.exitTime,
          };
        }
      }
    }
  }, [isCurrentTfLive, settings.engineId, settings.rrMode, timeframe, lockKey, activeResult, candles.length]);

  const handleStartOrUpdateWorker = async (): Promise<{ ok: boolean; error?: string }> => {
    try {
      const resp = await fetch('/api/telegram/worker/configure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          botToken: tgForm.botToken.trim() || undefined,
          chatId: tgForm.chatId.trim() || undefined,
          timeframe,
          rrMode: settings.rrMode,
          engineId: settings.engineId,
          startingBalance: settings.startingBalance,
          riskPercent: settings.riskPercent,
          lotSizingMode: settings.lotSizingMode ?? 'auto_risk',
          manualLotSize: settings.manualLotSize ?? 0.05,
          autoSwitchTimeframe,
          minConfidence,
          skipNewsSpikes: settings.skipNewsSpikes,
          skipWeekends: settings.skipWeekends !== false,
          lookback,
          autoCompound: settings.autoCompound,
          notifyNewSignal: tgForm.notifyNewSignal,
          notifyOutcome: tgForm.notifyOutcome,
        }),
      });
      const data = (await resp.json().catch(() => ({ ok: false, error: 'Invalid response' }))) as {
        ok?: boolean;
        error?: string;
        status?: ServerWorkerStatus;
      };
      if (data.status) setWorkerStatus(data.status);
      return { ok: Boolean(resp.ok && data.ok), error: data.error };
    } catch {
      return { ok: false, error: 'Network error reaching alert server.' };
    }
  };

  const handleStopWorker = async (): Promise<{ ok: boolean; error?: string }> => {
    try {
      const resp = await fetch('/api/telegram/worker/configure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      });
      const data = (await resp.json().catch(() => ({ ok: false, error: 'Invalid response' }))) as {
        ok?: boolean;
        error?: string;
        status?: ServerWorkerStatus;
      };
      if (data.status) setWorkerStatus(data.status);
      return { ok: Boolean(resp.ok && data.ok), error: data.error };
    } catch {
      return { ok: false, error: 'Network error reaching alert server.' };
    }
  };

  const handleSendTelegramTest = async (): Promise<{ ok: boolean; error?: string }> => {
    try {
      const resp = await fetch('/api/telegram/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          botToken: tgForm.botToken.trim() || undefined,
          chatId: tgForm.chatId.trim() || undefined,
        }),
      });
      const data = (await resp.json().catch(() => ({ ok: false, error: 'Invalid response' }))) as {
        ok?: boolean;
        error?: string;
        status?: ServerWorkerStatus;
      };
      if (data.status) setWorkerStatus(data.status);
      return { ok: Boolean(resp.ok && data.ok), error: data.error };
    } catch {
      return { ok: false, error: 'Network error reaching alert server.' };
    }
  };

  const handleSendCurrentSignalToTelegram = async (): Promise<{ ok: boolean; error?: string }> => {
    const sig = activeResult.latestDisplaySignal;
    if (!sig) return { ok: false, error: 'No signal available yet.' };
    const risk = Math.abs(sig.entryPrice - sig.slPrice);
    const reward = Math.abs(sig.tpPrice - sig.entryPrice);
    const rr = risk > 0 ? (reward / risk).toFixed(2) : '0.00';
    const isWin = sig.outcome === 'WIN';
    const sideLabel = sig.direction === 'BUY' ? 'BUY GOLD (LONG)' : 'SELL GOLD (SHORT)';
    const text =
      sig.outcome === 'OPEN'
        ? [
            `${sig.direction === 'BUY' ? '🟢' : '🔴'} ${sideLabel} — XAU/USD (${timeframe.toUpperCase()})`,
            '━━━━━━━━━━━━━━━━━━━━━━',
            '',
            `📍 Entry Price:   $${sig.entryPrice.toFixed(2)}`,
            '',
            `🎯 Take Profit:   $${sig.tpPrice.toFixed(2)}   (+$${(reward * sig.positionSizeOz).toFixed(2)})`,
            `🛑 Stop Loss:     $${sig.slPrice.toFixed(2)}   (-$${(risk * sig.positionSizeOz).toFixed(2)})`,
            '',
            '━━━━━━━━━━━━━━━━━━━━━━',
            `📦 Lot Size:      ${sig.standardLots.toFixed(2)} Lots (${sig.positionSizeOz.toFixed(0)} oz)`,
            `⚖️ Risk / Reward: ${rr} : 1`,
            '',
            `📊 Strategy:      ${activeResult.engineName}`,
            `🔒 Execution:     Zero-Repaint · Bar-Close Confirmed`,
            `💡 Reason:        ${sig.reasons.join(' · ')}`,
          ].join('\n')
        : [
            isWin
              ? `✅ HIT TAKE PROFIT — XAU/USD (${timeframe.toUpperCase()})`
              : `❌ HIT STOP LOSS — XAU/USD (${timeframe.toUpperCase()})`,
            '━━━━━━━━━━━━━━━━━━━━━━',
            '',
            `${isWin ? '💰 Amount Won' : '💸 Amount Lost'}:   ${fmtMoney(sig.pnlDollars)}`,
            `🏦 New Balance:   $${sig.equityAfter.toFixed(2)}`,
            '',
            '━━━━━━━━━━━━━━━━━━━━━━',
            `📈 Direction:     ${sideLabel}`,
            `📍 Entry Price:   $${sig.entryPrice.toFixed(2)}`,
            `${isWin ? '🎯 Exit (TP)' : '🛑 Exit (SL)'}:     $${sig.exitPrice.toFixed(2)}`,
            `📦 Lot Size:      ${sig.standardLots.toFixed(2)} Lots (${sig.positionSizeOz.toFixed(0)} oz)`,
            '',
            `📊 Strategy:      ${activeResult.engineName}`,
          ].join('\n');

    try {
      const resp = await fetch('/api/telegram/notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          botToken: tgForm.botToken.trim() || undefined,
          chatId: tgForm.chatId.trim() || undefined,
          text,
          summary: `Manual Push: ${sig.direction} @ $${sig.entryPrice.toFixed(2)}`,
        }),
      });
      const data = (await resp.json().catch(() => ({ ok: false, error: 'Invalid response' }))) as {
        ok?: boolean;
        error?: string;
        status?: ServerWorkerStatus;
      };
      if (data.status) setWorkerStatus(data.status);
      return { ok: Boolean(resp.ok && data.ok), error: data.error };
    } catch {
      return { ok: false, error: 'Network error reaching alert server.' };
    }
  };

  const buildExnessHeaders = (): Record<string, string> => {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (exnessForm.adminPasscode.trim()) {
      h['X-Admin-Passcode'] = exnessForm.adminPasscode.trim();
    }
    return h;
  };

  const buildExnessPayload = (armed?: boolean, overrideMode?: ExecutionMode) => ({
    executionMode: overrideMode ?? exnessForm.executionMode,
    server: exnessForm.server.trim() || undefined,
    login: exnessForm.login.trim() || undefined,
    password: exnessForm.password.trim() || undefined,
    symbol: exnessForm.symbol.trim() || undefined,
    lotMode: exnessForm.lotMode,
    fixedLots: exnessForm.fixedLots,
    maxLots: exnessForm.maxLots,
    maxOpenPositions: exnessForm.maxOpenPositions,
    maxDailyTrades: exnessForm.maxDailyTrades,
    practiceStartingBalance: exnessForm.practiceStartingBalance,
    timeframe,
    rrMode: settings.rrMode,
    engineId: settings.engineId,
    startingBalance: settings.startingBalance,
    riskPercent: settings.riskPercent,
    lotSizingMode: settings.lotSizingMode ?? 'auto_risk',
    manualLotSize: settings.manualLotSize ?? 0.05,
    autoSwitchTimeframe,
    minConfidence,
    skipNewsSpikes: settings.skipNewsSpikes,
    skipWeekends: settings.skipWeekends !== false,
    lookback,
    autoCompound: settings.autoCompound,
    ...(typeof armed === 'boolean' ? { armed } : {}),
  });

  const handleSwitchExnessMode = async (mode: ExecutionMode) => {
    try {
      const resp = await fetch('/api/autotrader/configure', {
        method: 'POST',
        headers: buildExnessHeaders(),
        body: JSON.stringify(buildExnessPayload(undefined, mode)),
      });
      const data = (await resp.json().catch(() => ({ ok: false, error: 'Invalid response' }))) as {
        ok?: boolean;
        error?: string;
        status?: AutoTraderStatus;
      };
      if (data.status) setAutoTraderStatus(data.status);
      return { ok: Boolean(resp.ok && data.ok), error: data.error };
    } catch {
      return { ok: false, error: 'Network error switching mode.' };
    }
  };

  const handleConfirmExnessConnection = async () => {
    try {
      const resp = await fetch('/api/autotrader/test-connection', {
        method: 'POST',
        headers: buildExnessHeaders(),
        body: JSON.stringify(buildExnessPayload()),
      });
      const data = (await resp.json().catch(() => ({ ok: false, error: 'Invalid response' }))) as {
        ok?: boolean;
        message?: string;
        error?: string;
        status?: AutoTraderStatus;
      };
      if (data.status) setAutoTraderStatus(data.status);
      return {
        ok: Boolean(resp.ok && data.ok),
        message: data.message,
        error: data.error,
      };
    } catch {
      return { ok: false, error: 'Network error reaching Exness server.' };
    }
  };

  const handleDownloadEa = async (platform: 'mt5' | 'mt4') => {
    try {
      const headers: Record<string, string> = {};
      if (exnessForm.adminPasscode.trim()) {
        headers['X-Admin-Passcode'] = exnessForm.adminPasscode.trim();
      }
      const resp = await fetch(`/api/ea/download?platform=${platform}`, { headers });
      if (!resp.ok) {
        const errData = (await resp.json().catch(() => null)) as { error?: string } | null;
        return { ok: false, error: errData?.error ?? 'Could not download EA file.' };
      }
      const text = await resp.text();
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = platform === 'mt4' ? 'AurumExnessBridge.mq4' : 'AurumExnessBridge.mq5';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      return { ok: true };
    } catch {
      return { ok: false, error: 'Network error downloading connector.' };
    }
  };

  const handleRotateBridgeKey = async () => {
    try {
      const resp = await fetch('/api/ea/rotate-key', {
        method: 'POST',
        headers: buildExnessHeaders(),
      });
      const data = (await resp.json().catch(() => ({ ok: false, error: 'Invalid response' }))) as {
        ok?: boolean;
        message?: string;
        error?: string;
        status?: AutoTraderStatus;
      };
      if (data.status) setAutoTraderStatus(data.status);
      return { ok: Boolean(resp.ok && data.ok), message: data.message, error: data.error };
    } catch {
      return { ok: false, error: 'Network error rotating bridge key.' };
    }
  };

  const handleClosePracticePosition = async (ticket: string) => {
    try {
      const resp = await fetch('/api/autotrader/close-position', {
        method: 'POST',
        headers: buildExnessHeaders(),
        body: JSON.stringify({ ticket }),
      });
      const data = (await resp.json().catch(() => ({ ok: false, error: 'Invalid response' }))) as {
        ok?: boolean;
        message?: string;
        error?: string;
        status?: AutoTraderStatus;
      };
      if (data.status) setAutoTraderStatus(data.status);
      return { ok: Boolean(resp.ok && data.ok), message: data.message, error: data.error };
    } catch {
      return { ok: false, error: 'Network error closing position.' };
    }
  };

  const handleResetPractice = async (startingBalance: number) => {
    try {
      const resp = await fetch('/api/autotrader/reset-practice', {
        method: 'POST',
        headers: buildExnessHeaders(),
        body: JSON.stringify({ startingBalance }),
      });
      const data = (await resp.json().catch(() => ({ ok: false, error: 'Invalid response' }))) as {
        ok?: boolean;
        message?: string;
        error?: string;
        status?: AutoTraderStatus;
      };
      if (data.status) setAutoTraderStatus(data.status);
      return { ok: Boolean(resp.ok && data.ok), message: data.message, error: data.error };
    } catch {
      return { ok: false, error: 'Network error resetting practice balance.' };
    }
  };

  const handleManualPushTrade = async (sig: SignalRecord) => {
    try {
      const resp = await fetch('/api/autotrader/execute-manual', {
        method: 'POST',
        headers: buildExnessHeaders(),
        body: JSON.stringify({
          ...buildExnessPayload(),
          signalId: sig.id,
          direction: sig.direction,
          entryPrice: sig.entryPrice,
          tpPrice: sig.tpPrice,
          slPrice: sig.slPrice,
          standardLots: sig.standardLots,
          engineName: activeResult.engineName,
          timeframe,
        }),
      });
      const data = (await resp.json().catch(() => ({ ok: false, error: 'Invalid response' }))) as {
        ok?: boolean;
        message?: string;
        error?: string;
        status?: AutoTraderStatus;
      };
      if (data.status) setAutoTraderStatus(data.status);
      return {
        ok: Boolean(resp.ok && data.ok),
        message: data.message,
        error: data.error ?? data.message,
      };
    } catch {
      return { ok: false, error: 'Network error sending trade to Exness.' };
    }
  };

  const handleArmAutoTrader = async () => {
    try {
      const resp = await fetch('/api/autotrader/configure', {
        method: 'POST',
        headers: buildExnessHeaders(),
        body: JSON.stringify(buildExnessPayload(true)),
      });
      const data = (await resp.json().catch(() => ({ ok: false, error: 'Invalid response' }))) as {
        ok?: boolean;
        error?: string;
        status?: AutoTraderStatus;
      };
      if (data.status) setAutoTraderStatus(data.status);
      return { ok: Boolean(resp.ok && data.ok), error: data.error };
    } catch {
      return { ok: false, error: 'Network error turning on Auto-Trade.' };
    }
  };

  const handleDisarmAutoTrader = async () => {
    try {
      const resp = await fetch('/api/autotrader/configure', {
        method: 'POST',
        headers: buildExnessHeaders(),
        body: JSON.stringify({ armed: false }),
      });
      const data = (await resp.json().catch(() => ({ ok: false, error: 'Invalid response' }))) as {
        ok?: boolean;
        error?: string;
        status?: AutoTraderStatus;
      };
      if (data.status) setAutoTraderStatus(data.status);
      return { ok: Boolean(resp.ok && data.ok), error: data.error };
    } catch {
      return { ok: false, error: 'Network error turning off Auto-Trade.' };
    }
  };

  const handleKillSwitch = async (closePositions: boolean) => {
    try {
      const resp = await fetch('/api/autotrader/kill-switch', {
        method: 'POST',
        headers: buildExnessHeaders(),
        body: JSON.stringify({ closePositions }),
      });
      const data = (await resp.json().catch(() => ({ ok: false, error: 'Invalid response' }))) as {
        ok?: boolean;
        message?: string;
        error?: string;
        status?: AutoTraderStatus;
      };
      if (data.status) setAutoTraderStatus(data.status);
      return { ok: Boolean(resp.ok && data.ok), message: data.message, error: data.error };
    } catch {
      return { ok: false, error: 'Network error stopping Auto-Trade.' };
    }
  };

  // Automatic live propagation: ANYTHING changed on the dashboard immediately syncs to BOTH
  // Exness Live Auto-Trade AND Telegram 24/7 (persisted on disk without touching credentials or armed state).
  const adminPasscodeRef = useRef(exnessForm.adminPasscode);
  adminPasscodeRef.current = exnessForm.adminPasscode;

  useEffect(() => {
    if (!dashboardHydrated) return;

    const payload = {
      timeframe,
      rrMode: settings.rrMode,
      engineId: settings.engineId,
      startingBalance: settings.startingBalance,
      riskPercent: settings.riskPercent,
      lotSizingMode: settings.lotSizingMode ?? 'auto_risk',
      manualLotSize: settings.manualLotSize ?? 0.05,
      skipNewsSpikes: settings.skipNewsSpikes,
      skipWeekends: settings.skipWeekends !== false,
      lookback,
      autoCompound: settings.autoCompound,
      autoSwitchTimeframe,
      minConfidence,
    };
    const sig = JSON.stringify(payload);
    if (sig === lastSyncedSigRef.current) return;

    const timer = window.setTimeout(async () => {
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (adminPasscodeRef.current.trim()) {
          headers['X-Admin-Passcode'] = adminPasscodeRef.current.trim();
        }
        const resp = await fetch('/api/dashboard/sync', {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        });
        if (!resp.ok) return;
        const data = (await resp.json().catch(() => null)) as {
          ok?: boolean;
          workerStatus?: ServerWorkerStatus;
          autoTraderStatus?: AutoTraderStatus;
        } | null;
        if (data?.ok) {
          lastSyncedSigRef.current = sig;
          if (data.workerStatus) setWorkerStatus(data.workerStatus);
          if (data.autoTraderStatus) {
            setAutoTraderStatus(data.autoTraderStatus);
            setExnessForm((prev) => ({
              ...prev,
              lotMode: data.autoTraderStatus!.lotMode,
              fixedLots: data.autoTraderStatus!.fixedLots,
              maxLots: data.autoTraderStatus!.maxLots,
            }));
          }
        }
      } catch {
        // Non-blocking background sync; retries on next state change
      }
    }, 280);

    return () => window.clearTimeout(timer);
  }, [
    dashboardHydrated,
    timeframe,
    settings.rrMode,
    settings.engineId,
    settings.startingBalance,
    settings.riskPercent,
    settings.lotSizingMode,
    settings.manualLotSize,
    settings.skipNewsSpikes,
    settings.skipWeekends,
    lookback,
    settings.autoCompound,
    autoSwitchTimeframe,
    minConfidence,
  ]);

  const handleToggleAutoSwitch = (nextEnabled: boolean) => {
    setAutoSwitchTimeframe(nextEnabled);
    if (nextEnabled) {
      setSettings((prev) => ({ ...prev, engineId: 'auto_best' }));
      if (smartRadar?.recommendedTimeframe && smartRadar.recommendedTimeframe !== timeframe) {
        setTimeframe(smartRadar.recommendedTimeframe);
        setSelectedSignal(null);
        setFocusBarIndex(null);
      }
    }
  };

  const handleChangeMinConfidence = (nextConf: number) => {
    setMinConfidence(nextConf);
  };

  const handleChangeTimeframe = (tf: Timeframe) => {
    setAutoSwitchTimeframe(false);
    setTimeframe(tf);
    setSelectedSignal(null);
    setFocusBarIndex(null);
  };

  const handleInspectSignal = (sig: SignalRecord) => {
    setSelectedSignal(sig);
    setFocusBarIndex(sig.entryBar);
    setActiveView('signals');
  };

  const handleCopyActiveSignal = async () => {
    const sig = activeResult.latestDisplaySignal;
    if (!sig) return;
    const text = [
      `AURUM SIGNALS — XAU/USD (${timeframe.toUpperCase()})`,
      `Action: ${sig.direction === 'BUY' ? 'BUY GOLD (LONG)' : 'SELL GOLD (SHORT)'}`,
      `Entry: $${sig.entryPrice.toFixed(2)}`,
      `Take Profit (TP): $${sig.tpPrice.toFixed(2)}`,
      `Stop Loss (SL): $${sig.slPrice.toFixed(2)}`,
      `Lot Size (Min 0.01): ${sig.standardLots.toFixed(2)} Lots (${sig.positionSizeOz.toFixed(0)} oz)`,
    ].join('\n');

    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopiedHeader(true);
    setTimeout(() => setCopiedHeader(false), 2000);
  };

  const navItems: { id: ActiveView; label: string }[] = [
    { id: 'signals', label: 'Live Signals' },
    { id: 'history', label: 'Signal History' },
    { id: 'lab', label: `Winning Strategies (${winningRanked.length})` },
  ];

  const livePrice = candles[candles.length - 1]?.close;
  const { metrics } = activeResult;

  return (
    <div className="min-h-screen flex flex-col bg-[#090C10] text-[#E6E9F0]">
      {/* Strict 3-Zone Top Bar (Compact 52px Mobile App Bar, Full 56px Desktop Bar) */}
      <header className="sticky top-0 z-30 h-[52px] lg:h-14 px-3.5 sm:px-5 bg-[#0D1119]/95 backdrop-blur-md border-b border-white/[0.08] flex items-center justify-between gap-3 lg:gap-8">
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            setActiveView('signals');
          }}
          className="font-display text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0"
        >
          Aurum Signals
        </a>

        {/* Mobile Center Live Spot Readout */}
        {livePrice !== undefined && (
          <div className="lg:hidden flex items-center gap-1.5 font-mono tabular-nums text-xs text-[#F5D88B] whitespace-nowrap">
            <span className="text-[10px] font-sans text-slate-400">XAU</span>
            <span className="font-bold">${livePrice.toFixed(2)}</span>
          </div>
        )}

        {/* Desktop Nav Links */}
        <nav className="hidden lg:flex items-center gap-7">
          {navItems.map((item) => {
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveView(item.id)}
                className={`relative py-4 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                  isActive ? 'text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {item.label}
                {isActive && (
                  <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-[#E5B94E]" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Right Action Zone (1 Primary Copy CTA on Mobile; Full Desk Controls on Desktop) */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              void refreshAutoTraderStatus();
              setIsAutoTraderOpen(true);
            }}
            className={`hidden lg:flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
              autoTraderStatus.armed
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35 hover:bg-emerald-500/20'
                : 'bg-[#181E2B] text-slate-200 border-white/[0.1] hover:bg-[#222B3D]'
            }`}
          >
            <Zap className="w-3.5 h-3.5 text-[#E5B94E]" />
            <span>
              {autoTraderStatus.executionMode === 'practice'
                ? autoTraderStatus.armed
                  ? 'Practice Auto ON'
                  : 'Practice Account'
                : autoTraderStatus.armed
                  ? 'Exness Auto ON'
                  : 'Exness Auto-Trade'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              void refreshWorkerStatus();
              setIsTelegramOpen(true);
            }}
            className={`hidden lg:flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
              workerStatus.running
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35 hover:bg-emerald-500/20'
                : 'bg-[#181E2B] text-slate-200 border-white/[0.1] hover:bg-[#222B3D]'
            }`}
          >
            <Bell className="w-3.5 h-3.5" />
            <span>{workerStatus.running ? 'Telegram 24/7 Live' : 'Telegram 24/7'}</span>
          </button>

          <button
            type="button"
            onClick={handleCopyActiveSignal}
            className="flex items-center gap-1.5 px-3 lg:px-4 py-2 min-h-[38px] lg:min-h-0 text-xs font-semibold text-[#090C10] bg-[#E5B94E] hover:bg-[#F0C968] active:scale-[0.98] rounded-md transition-all whitespace-nowrap"
          >
            {copiedHeader ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            <span className="lg:hidden">{copiedHeader ? 'Copied' : 'Copy Signal'}</span>
            <span className="hidden lg:inline">{copiedHeader ? 'Signal Copied' : 'Copy Active Signal'}</span>
          </button>
        </div>
      </header>

      {/* Main Signal Desk Workspace */}
      <main className="flex-1 w-full max-w-[1640px] mx-auto px-3 sm:px-4 lg:px-6 py-3 sm:py-4 lg:py-5 space-y-3 sm:space-y-4">
        {activeView === 'signals' && (
          <>
            <SmartTimeframeRadar
              radar={smartRadar}
              isLoading={isScanningRadar}
              lookback={lookback}
              autoSwitchEnabled={autoSwitchTimeframe}
              onToggleAutoSwitch={handleToggleAutoSwitch}
              minConfidence={minConfidence}
              onChangeMinConfidence={handleChangeMinConfidence}
              activeTimeframe={timeframe}
              onSelectManualTimeframe={handleChangeTimeframe}
              onRefreshScan={() => void refreshSmartRadar(true)}
            />

            <SignalHeroCard
              activeResult={activeResult}
              winningEngines={winningRanked}
              settings={settings}
              onChangeSettings={setSettings}
              lookback={lookback}
              onChangeLookback={setLookback}
              timeframe={timeframe}
              marketInfo={marketInfo}
              livePrice={livePrice}
              countdownText={countdownText}
              onJumpToSignal={handleInspectSignal}
              executionMode={exnessForm.executionMode}
              exnessHasCreds={
                autoTraderStatus.hasExnessCreds ||
                (exnessForm.server.trim().length >= 3 &&
                  exnessForm.login.trim().length >= 4 &&
                  exnessForm.password.trim().length >= 4)
              }
              liveBrokerEquity={
                autoTraderStatus.connected && autoTraderStatus.accountInfo
                  ? autoTraderStatus.accountInfo.equity > 0
                    ? autoTraderStatus.accountInfo.equity
                    : autoTraderStatus.accountInfo.balance
                  : null
              }
              exnessLotMode={exnessForm.lotMode}
              exnessFixedLots={exnessForm.fixedLots}
              exnessMaxLots={exnessForm.maxLots}
              onOpenExnessModal={() => {
                void refreshAutoTraderStatus();
                setIsAutoTraderOpen(true);
              }}
              onPushTradeToExness={handleManualPushTrade}
            />

            {autoTraderStatus.openPositions.length > 0 && (
              <div className="bg-[#11151D] border border-emerald-500/30 rounded-lg px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-semibold text-emerald-400 uppercase tracking-wide text-[11px]">
                    {autoTraderStatus.executionMode === 'practice'
                      ? 'Live Practice Trade Open'
                      : `Live Exness Trade Open (${autoTraderStatus.server})`}
                  </span>
                  {autoTraderStatus.openPositions.map((pos) => (
                    <div key={pos.ticket} className="flex flex-wrap items-center gap-2 font-mono">
                      <span
                        className={
                          pos.direction === 'BUY'
                            ? 'text-emerald-400 font-bold'
                            : 'text-red-400 font-bold'
                        }
                      >
                        {pos.direction} {pos.lots.toFixed(2)} Lots
                      </span>
                      <span className="text-slate-400">
                        @ ${pos.entryPrice.toFixed(2)} (TP ${pos.tpPrice.toFixed(2)} / SL $
                        {pos.slPrice.toFixed(2)})
                      </span>
                      <span
                        className={`font-bold ${
                          pos.floatingPnl >= 0 ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {pos.floatingPnl >= 0 ? '+' : '-'}${Math.abs(pos.floatingPnl).toFixed(2)}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleClosePracticePosition(pos.ticket)}
                        className="font-sans px-2 py-0.5 rounded bg-red-950/60 hover:bg-red-900/70 text-red-200 border border-red-500/30 text-[11px] font-semibold"
                      >
                        Close
                      </button>
                    </div>
                  ))}
                </div>
                {autoTraderStatus.accountInfo && (
                  <div className="font-mono tabular-nums text-[11px] text-slate-300">
                    {autoTraderStatus.executionMode === 'practice' ? 'Practice Equity:' : 'Exness Equity:'}{' '}
                    <span className="text-white font-semibold">
                      $
                      {autoTraderStatus.accountInfo.equity.toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}
                    </span>
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_336px] gap-4 items-stretch">
              <div className="min-w-0 space-y-4">
                <TradingChart
                  candles={candles}
                  result={activeResult}
                  timeframe={timeframe}
                  onChangeTimeframe={handleChangeTimeframe}
                  marketInfo={marketInfo}
                  isLoadingData={isLoadingData}
                  onRefreshData={() => loadLiveCandles(timeframe, true)}
                  countdownText={countdownText}
                  focusBarIndex={focusBarIndex}
                  onSelectSignal={(sig) => {
                    setSelectedSignal(sig);
                    setFocusBarIndex(sig.entryBar);
                  }}
                  selectedSignalId={selectedSignal?.id ?? null}
                />

                {selectedSignal && (
                  <div className="bg-[#11151D] border border-white/[0.1] rounded-lg p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-white/[0.08]">
                      <div className="flex items-center gap-2.5 text-xs">
                        <span className="font-display font-bold text-sm text-white">
                          Signal #{selectedSignal.id} · {selectedSignal.weekday} ·{' '}
                          {selectedSignal.direction === 'BUY' ? 'BUY GOLD' : 'SELL GOLD'}
                        </span>
                        <span className="text-slate-600">·</span>
                        <span
                          className={`font-mono tabular-nums font-bold ${
                            selectedSignal.outcome === 'WIN'
                              ? 'text-emerald-400'
                              : selectedSignal.outcome === 'LOSS'
                                ? 'text-red-400'
                                : 'text-[#E5B94E]'
                          }`}
                        >
                          {selectedSignal.outcome === 'WIN'
                            ? `HIT TP · WON ${fmtMoney(selectedSignal.pnlDollars)}`
                            : selectedSignal.outcome === 'LOSS'
                              ? `HIT SL · LOST ${fmtMoney(selectedSignal.pnlDollars)}`
                              : `LIVE ${fmtMoney(selectedSignal.pnlDollars)}`}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedSignal(null)}
                        className="text-xs text-slate-400 hover:text-white transition-colors"
                      >
                        Close
                      </button>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 pt-3 text-xs font-mono tabular-nums">
                      <div>
                        <div className="font-sans text-[11px] text-slate-500">Entry Price</div>
                        <div className="text-white font-semibold mt-0.5">
                          ${selectedSignal.entryPrice.toFixed(2)}
                        </div>
                      </div>
                      <div>
                        <div className="font-sans text-[11px] text-emerald-400/80">Take Profit</div>
                        <div className="text-emerald-300 font-semibold mt-0.5">
                          ${selectedSignal.tpPrice.toFixed(2)}
                        </div>
                      </div>
                      <div>
                        <div className="font-sans text-[11px] text-red-400/80">Stop Loss</div>
                        <div className="text-red-300 font-semibold mt-0.5">
                          ${selectedSignal.slPrice.toFixed(2)}
                        </div>
                      </div>
                      <div>
                        <div className="font-sans text-[11px] text-slate-500">Lot Size</div>
                        <div className="text-[#F5D88B] font-semibold mt-0.5">
                          {selectedSignal.standardLots.toFixed(2)} Lots ({selectedSignal.positionSizeOz.toFixed(0)} oz)
                        </div>
                      </div>
                      <div>
                        <div className="font-sans text-[11px] text-slate-500">Signal Reasons</div>
                        <div
                          className="font-sans text-slate-300 mt-0.5 truncate"
                          title={selectedSignal.reasons.join(' · ')}
                        >
                          {selectedSignal.reasons.join(' · ')}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <StatTile
                    label={lookback === 'all' ? 'Overall Money Made' : `${lookback.toUpperCase()} Money Made`}
                    value={fmtMoney(metrics.netProfit)}
                    sub={`$${settings.startingBalance} → $${metrics.finalEquity.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (${metrics.netReturnPct >= 0 ? '+' : ''}${metrics.netReturnPct.toFixed(1)}%)`}
                    accent={metrics.netProfit >= 0 ? 'emerald' : 'red'}
                  />
                  <StatTile
                    label={lookback === 'all' ? 'Overall Win Rate (All Trades)' : `Win Rate (${lookback.toUpperCase()} Period)`}
                    value={`${metrics.winRate.toFixed(1)}%`}
                    sub={`${metrics.wins} Won · ${metrics.losses} Lost · ${metrics.totalSignals} Trades`}
                    accent={metrics.winRate >= 50 ? 'emerald' : 'gold'}
                  />
                  <StatTile
                    label="History Checked & Last 10"
                    value={`${metrics.totalSignals} Trades`}
                    sub={`${metrics.historySpanLabel} · Last 10: ${metrics.last10Wins}W/${metrics.last10Losses}L`}
                    accent={metrics.profitFactor >= 1.2 ? 'emerald' : 'gold'}
                  />
                  <StatTile
                    label="Next Signal Lot Size"
                    value={`${metrics.nextTradeLots.toFixed(2)} Lots`}
                    sub={`${metrics.nextTradeOz.toFixed(0)} oz · Profit Factor ${metrics.profitFactor.toFixed(2)}x`}
                    accent="gold"
                  />
                </div>

                <MarketConditionPanel
                  conditions={activeResult.marketConditions}
                  engineName={activeResult.engineName}
                  lookback={lookback}
                  historySpanLabel={metrics.historySpanLabel}
                  autoSwitchEnabled={autoSwitchTimeframe}
                />
              </div>

              <Last10Panel
                result={activeResult}
                lookback={lookback}
                selectedSignalId={selectedSignal?.id ?? null}
                onSelectSignal={handleInspectSignal}
              />
            </div>
          </>
        )}

        {activeView === 'history' && (
          <BacktestReportView
            result={activeResult}
            marketInfo={marketInfo}
            startingBalance={settings.startingBalance}
            candleCount={candles.length}
            lookback={lookback}
            onChangeLookback={setLookback}
            autoSwitchEnabled={autoSwitchTimeframe}
            onInspectSignalOnChart={handleInspectSignal}
          />
        )}

        {activeView === 'lab' && (
          <StrategyCompareView
            winningRanked={winningRanked}
            allEvaluatedCount={allEvaluatedCount}
            selectedEngineId={settings.engineId}
            activeResolvedId={activeResult.engineId}
            rrMode={settings.rrMode}
            onChangeRrMode={(mode) =>
              setSettings((prev) => ({ ...prev, rrMode: mode, engineId: 'auto_best' }))
            }
            marketInfo={marketInfo}
            startingBalance={settings.startingBalance}
            onSelectEngine={(id) => {
              setSettings((prev) => ({ ...prev, engineId: id }));
              setSelectedSignal(null);
              setFocusBarIndex(null);
              setActiveView('signals');
            }}
          />
        )}
      </main>

      {/* Honest Trading Risk Disclosure Footer (extra bottom clearance on mobile for bottom nav bar) */}
      <footer className="mt-auto border-t border-white/[0.06] bg-[#0B0E14] px-4 lg:px-5 pt-3 pb-[calc(5.25rem+env(safe-area-inset-bottom))] lg:pb-3 text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2">
        <span>
          Zero-Repaint Engine: Signals confirm strictly on closed candles, execute at the next candle&apos;s immutable open, and verify every win/loss strictly by physical candle touch on live Forex XAU/USD data. Past performance never guarantees future results; trading Gold carries substantial risk of loss.
        </span>
        <span className="font-mono tabular-nums text-slate-400">
          Feed: {marketInfo.source} · {timeframe.toUpperCase()}
        </span>
      </footer>

      {/* Fixed Thumb-Zone Mobile Bottom Tab Bar (5 core destinations, <=15% combined sticky height) */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#0D1119]/95 backdrop-blur-md border-t border-white/[0.1] pb-[env(safe-area-inset-bottom)]"
      >
        <div className="grid grid-cols-5 h-[60px] items-center">
          <button
            type="button"
            onClick={() => {
              setActiveView('signals');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className={`flex flex-col items-center justify-center gap-0.5 h-full min-h-[44px] transition-colors ${
              activeView === 'signals' ? 'text-[#E5B94E]' : 'text-slate-400 active:text-white'
            }`}
          >
            <Activity className="w-5 h-5" />
            <span className="text-[10px] font-medium tracking-tight">Signals</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveView('history');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className={`flex flex-col items-center justify-center gap-0.5 h-full min-h-[44px] transition-colors ${
              activeView === 'history' ? 'text-[#E5B94E]' : 'text-slate-400 active:text-white'
            }`}
          >
            <History className="w-5 h-5" />
            <span className="text-[10px] font-medium tracking-tight">History</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveView('lab');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className={`flex flex-col items-center justify-center gap-0.5 h-full min-h-[44px] transition-colors ${
              activeView === 'lab' ? 'text-[#E5B94E]' : 'text-slate-400 active:text-white'
            }`}
          >
            <Trophy className="w-5 h-5" />
            <span className="text-[10px] font-medium tracking-tight">Strategies</span>
          </button>

          <button
            type="button"
            onClick={() => {
              void refreshAutoTraderStatus();
              setIsAutoTraderOpen(true);
            }}
            className={`flex flex-col items-center justify-center gap-0.5 h-full min-h-[44px] transition-colors ${
              autoTraderStatus.armed ? 'text-emerald-400' : 'text-slate-400 active:text-white'
            }`}
          >
            <Zap className="w-5 h-5" />
            <span className="text-[10px] font-medium tracking-tight">
              {autoTraderStatus.armed ? 'Exness ON' : 'Exness'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              void refreshWorkerStatus();
              setIsTelegramOpen(true);
            }}
            className={`flex flex-col items-center justify-center gap-0.5 h-full min-h-[44px] transition-colors ${
              workerStatus.running ? 'text-emerald-400' : 'text-slate-400 active:text-white'
            }`}
          >
            <Bell className="w-5 h-5" />
            <span className="text-[10px] font-medium tracking-tight">
              {workerStatus.running ? 'TG Live' : 'Telegram'}
            </span>
          </button>
        </div>
      </nav>

      <TelegramAlertModal
        isOpen={isTelegramOpen}
        onClose={() => setIsTelegramOpen(false)}
        form={tgForm}
        onChangeForm={setTgForm}
        workerStatus={workerStatus}
        currentTimeframe={timeframe}
        currentRrMode={settings.rrMode}
        currentEngineName={activeResult.engineName}
        latestSignal={activeResult.latestDisplaySignal}
        onStartOrUpdateWorker={handleStartOrUpdateWorker}
        onStopWorker={handleStopWorker}
        onSendTest={handleSendTelegramTest}
        onSendCurrentSignal={handleSendCurrentSignalToTelegram}
      />

      <ExnessAutoTraderModal
        isOpen={isAutoTraderOpen}
        onClose={() => setIsAutoTraderOpen(false)}
        form={exnessForm}
        onChangeForm={setExnessForm}
        status={autoTraderStatus}
        currentTimeframe={timeframe}
        currentRrMode={settings.rrMode}
        currentEngineName={activeResult.engineName}
        autoSwitchTimeframe={autoSwitchTimeframe}
        onToggleAutoSwitch={handleToggleAutoSwitch}
        minConfidence={minConfidence}
        onChangeMinConfidence={handleChangeMinConfidence}
        latestSignal={activeResult.latestDisplaySignal}
        riskPercent={settings.riskPercent}
        lotSizingMode={settings.lotSizingMode ?? 'auto_risk'}
        manualLotSize={settings.manualLotSize ?? 0.05}
        startingBalance={settings.startingBalance}
        onSwitchMode={handleSwitchExnessMode}
        onConfirmConnection={handleConfirmExnessConnection}
        onDownloadEa={handleDownloadEa}
        onRotateBridgeKey={handleRotateBridgeKey}
        onManualPushTrade={handleManualPushTrade}
        onClosePosition={handleClosePracticePosition}
        onResetPractice={handleResetPractice}
        onArmAutoTrader={handleArmAutoTrader}
        onDisarmAutoTrader={handleDisarmAutoTrader}
        onKillSwitch={handleKillSwitch}
      />
    </div>
  );
}

interface StatTileProps {
  label: string;
  value: string;
  sub: string;
  accent: 'emerald' | 'red' | 'gold';
}

const StatTile: React.FC<StatTileProps> = ({ label, value, sub, accent }) => (
  <div className="bg-[#11151D] border border-white/[0.08] rounded-lg px-4 py-3">
    <div className="text-[11px] text-slate-400">{label}</div>
    <div
      className={`font-mono tabular-nums text-base sm:text-lg font-bold mt-0.5 ${
        accent === 'emerald'
          ? 'text-emerald-400'
          : accent === 'red'
            ? 'text-red-400'
            : 'text-[#F5D88B]'
      }`}
    >
      {value}
    </div>
    <div className="text-[11px] text-slate-500 mt-0.5 truncate">{sub}</div>
  </div>
);

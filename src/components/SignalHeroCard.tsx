import React, { useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Check,
  Copy,
  Loader2,
  Send,
  ShieldCheck,
  Sparkles,
  Target,
  TrendingUp,
} from 'lucide-react';
import {
  LookbackWindow,
  MarketDataInfo,
  SignalEngineId,
  SignalRecord,
  SignalRunResult,
  Timeframe,
} from '../types/strategy';
import { SignalUserSettings } from '../engine/signalEngine';

interface SignalHeroCardProps {
  activeResult: SignalRunResult;
  winningEngines: SignalRunResult[];
  settings: SignalUserSettings;
  onChangeSettings: (next: SignalUserSettings) => void;
  lookback: LookbackWindow;
  onChangeLookback: (next: LookbackWindow) => void;
  timeframe: Timeframe;
  marketInfo: MarketDataInfo;
  livePrice?: number;
  countdownText: string;
  onJumpToSignal: (sig: SignalRecord) => void;
  executionMode: 'live_exness' | 'practice';
  exnessHasCreds: boolean;
  onOpenExnessModal: () => void;
  onPushTradeToExness: (sig: SignalRecord) => Promise<{ ok: boolean; message?: string; error?: string }>;
}

const BALANCE_PRESETS = [100, 500, 1000, 5000, 25000];
const RISK_PRESETS = [1, 2, 3, 5, 10];
const LOT_PRESETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1.0];
const LOOKBACK_OPTIONS: { id: LookbackWindow; label: string }[] = [
  { id: '1w', label: '1W' },
  { id: '1m', label: '1M' },
  { id: '2m', label: '2M' },
  { id: '3m', label: '3M' },
  { id: 'all', label: 'All' },
];

function fmtMoney(val: number): string {
  const sign = val >= 0 ? '+' : '-';
  const abs = Math.abs(val);
  return abs < 100
    ? `${sign}$${abs.toFixed(2)}`
    : `${sign}$${abs.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

function fmtLots(lots: number): string {
  if (lots >= 0.01) return lots.toFixed(2);
  if (lots >= 0.001) return lots.toFixed(3);
  return lots.toFixed(4);
}

function fmtOz(oz: number): string {
  if (oz >= 10) return oz.toFixed(1).replace(/\.0$/, '');
  return oz.toFixed(2);
}

function formatSignalTime(ts: number, weekday: string): string {
  const d = new Date(ts);
  const hh = d.toLocaleString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'America/New_York',
  });
  return `${weekday} · ${hh} NY`;
}

export const SignalHeroCard: React.FC<SignalHeroCardProps> = ({
  activeResult,
  winningEngines,
  settings,
  onChangeSettings,
  lookback,
  onChangeLookback,
  timeframe,
  livePrice,
  countdownText,
  onJumpToSignal,
  executionMode,
  exnessHasCreds,
  onOpenExnessModal,
  onPushTradeToExness,
}) => {
  const [copied, setCopied] = useState(false);
  const [isPushingTrade, setIsPushingTrade] = useState(false);
  const [pushNotice, setPushNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const signal = activeResult.latestDisplaySignal;
  const isLiveOpen = activeResult.activeSignal !== null;
  const { metrics } = activeResult;

  const isBuy = signal?.direction === 'BUY';
  const rrRatio =
    signal && Math.abs(signal.entryPrice - signal.slPrice) > 0
      ? Math.abs(signal.tpPrice - signal.entryPrice) /
        Math.abs(signal.entryPrice - signal.slPrice)
      : 0;

  const handleCopySignal = async () => {
    if (!signal) return;
    const text = [
      `XAU/USD GOLD SIGNAL (${timeframe.toUpperCase()}) — ${signal.direction === 'BUY' ? 'BUY / LONG' : 'SELL / SHORT'}`,
      `Winning Strategy: ${activeResult.engineName}`,
      `Entry Price: $${signal.entryPrice.toFixed(2)}`,
      `Take Profit (TP): $${signal.tpPrice.toFixed(2)}`,
      `Stop Loss (SL): $${signal.slPrice.toFixed(2)}`,
      `Lot Size (Min 0.01): ${signal.standardLots.toFixed(2)} Lots (${signal.positionSizeOz.toFixed(0)} oz)`,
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
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleOnePushTrade = async () => {
    if (!signal) return;
    if (executionMode === 'live_exness' && !exnessHasCreds) {
      onOpenExnessModal();
      return;
    }
    setIsPushingTrade(true);
    setPushNotice(null);
    const res = await onPushTradeToExness(signal);
    setIsPushingTrade(false);
    setPushNotice({
      ok: res.ok,
      text: res.ok
        ? res.message ?? `Sent ${signal.direction} order!`
        : res.error ?? 'Could not place order.',
    });
    setTimeout(() => setPushNotice(null), 7000);
  };

  const potentialWinDollars = signal
    ? Math.abs(signal.tpPrice - signal.entryPrice) * signal.positionSizeOz
    : 0;
  const riskDollars = signal
    ? Math.abs(signal.entryPrice - signal.slPrice) * signal.positionSizeOz
    : 0;

  // Ensure select value always stays valid if a manually selected engine is filtered out on a different timeframe
  const selectValue: SignalEngineId =
    settings.engineId === 'auto_best' ||
    winningEngines.some((w) => w.engineId === settings.engineId)
      ? settings.engineId
      : 'auto_best';

  return (
    <section className="bg-[#11151D] border border-white/[0.08] rounded-lg overflow-hidden">
      {/* Main Active / Latest Signal Action Row */}
      <div className="p-4 lg:p-5 grid grid-cols-1 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1.6fr)_auto] gap-5 items-center">
        {/* Column 1: Signal Direction & Status */}
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              className={`font-semibold tracking-wide uppercase ${
                isLiveOpen ? 'text-[#E5B94E]' : 'text-slate-400'
              }`}
            >
              {isLiveOpen ? 'Active Live Signal' : 'Latest Verified Signal'}
            </span>
            <span className="text-slate-600">·</span>
            <span className="text-slate-200 font-medium">{activeResult.engineName}</span>
            <span className="text-slate-600">·</span>
            <span className="text-emerald-400/90 text-[11px] font-medium">
              Zero-Repaint · Bar-Close Confirmed
            </span>
            {selectValue === 'auto_best' && (
              <>
                <span className="text-slate-600">·</span>
                <span className="text-[#E5B94E] text-[11px] font-medium flex items-center gap-1">
                  <Sparkles className="w-3 h-3" />
                  #1 Top Winner ({timeframe.toUpperCase()})
                </span>
              </>
            )}
          </div>

          {signal ? (
            <>
              <div className="flex flex-wrap items-baseline gap-3">
                <div
                  className={`inline-flex items-center gap-1.5 font-display text-2xl sm:text-[26px] font-bold tracking-tight ${
                    isBuy ? 'text-emerald-400' : 'text-red-400'
                  }`}
                >
                  {isBuy ? (
                    <ArrowUpRight className="w-6 h-6 shrink-0" />
                  ) : (
                    <ArrowDownRight className="w-6 h-6 shrink-0" />
                  )}
                  <span>{isBuy ? 'BUY GOLD (LONG)' : 'SELL GOLD (SHORT)'}</span>
                </div>

                {isLiveOpen ? (
                  <span
                    className={`font-mono tabular-nums text-sm font-semibold ${
                      signal.pnlDollars >= 0 ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    Live {fmtMoney(signal.pnlDollars)}
                  </span>
                ) : (
                  <span
                    className={`font-mono tabular-nums text-sm font-semibold ${
                      signal.outcome === 'WIN' ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {signal.outcome === 'WIN'
                      ? `HIT TP · WON ${fmtMoney(signal.pnlDollars)}`
                      : `HIT SL · LOST ${fmtMoney(signal.pnlDollars)}`}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                <span className="font-mono tabular-nums">
                  {formatSignalTime(signal.entryTime, signal.weekday)}
                </span>
                <span className="text-slate-600">·</span>
                <span>{signal.reasons.join(' · ')}</span>
              </div>
            </>
          ) : (
            <div className="space-y-1">
              <div className="font-display text-xl font-bold text-slate-200">
                Scanning Live Gold Candles…
              </div>
              <p className="text-xs text-slate-400">
                Waiting for the next confirmed XAU/USD setup. Next candle closes in{' '}
                <span className="font-mono tabular-nums text-white">{countdownText}</span>.
              </p>
            </div>
          )}
        </div>

        {/* Column 2: Exact Entry, Take Profit, Stop Loss & Trade Size Readout */}
        {signal && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-[#0B0E14] border border-white/[0.07] rounded-md px-3.5 py-2.5">
              <div className="text-[11px] text-slate-400">Entry Price</div>
              <div className="font-mono tabular-nums text-lg font-bold text-white mt-0.5">
                ${signal.entryPrice.toFixed(2)}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
                Spot {livePrice ? `$${livePrice.toFixed(2)}` : 'Live'}
              </div>
            </div>

            <div className="bg-emerald-950/25 border border-emerald-500/25 rounded-md px-3.5 py-2.5">
              <div className="flex items-center justify-between text-[11px] text-emerald-300">
                <span>Take Profit (TP)</span>
                <Target className="w-3 h-3" />
              </div>
              <div className="font-mono tabular-nums text-lg font-bold text-emerald-400 mt-0.5">
                ${signal.tpPrice.toFixed(2)}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-emerald-300/80 mt-0.5">
                Target +${potentialWinDollars.toFixed(2)}
              </div>
            </div>

            <div className="bg-red-950/25 border border-red-500/25 rounded-md px-3.5 py-2.5">
              <div className="flex items-center justify-between text-[11px] text-red-300">
                <span>Stop Loss (SL)</span>
                <ShieldCheck className="w-3 h-3" />
              </div>
              <div className="font-mono tabular-nums text-lg font-bold text-red-400 mt-0.5">
                ${signal.slPrice.toFixed(2)}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-red-300/80 mt-0.5">
                Max Risk -${riskDollars.toFixed(2)}
              </div>
            </div>

            <div className="bg-[#0B0E14] border border-white/[0.07] rounded-md px-3.5 py-2.5">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>
                  {settings.lotSizingMode === 'manual_lot'
                    ? 'Manual Lot Size'
                    : `Lot Size (${settings.riskPercent}% · Min 0.01)`}
                </span>
                <TrendingUp className="w-3 h-3 text-[#E5B94E]" />
              </div>
              <div className="font-mono tabular-nums text-lg font-bold text-[#F5D88B] mt-0.5">
                {fmtLots(signal.standardLots)} Lots
              </div>
              <div className="text-[11px] font-mono tabular-nums mt-0.5 flex items-center gap-1.5">
                <span className="text-slate-400">{fmtOz(signal.positionSizeOz)} oz</span>
                <span className="text-slate-600">·</span>
                <span className="text-emerald-400 font-semibold">
                  +{rrRatio.toFixed(2)}:1 R:R
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Column 3: Quick Signal Actions (One-Push Exness Trade + Copy + Show on Chart) */}
        {signal && (
          <div className="flex flex-col gap-2 shrink-0">
            <button
              type="button"
              onClick={handleOnePushTrade}
              disabled={isPushingTrade}
              className="flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-[#090C10] bg-emerald-400 hover:bg-emerald-300 rounded-md transition-colors whitespace-nowrap disabled:opacity-60"
            >
              {isPushingTrade ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              <span>
                {isPushingTrade
                  ? 'Sending Order...'
                  : executionMode === 'practice'
                    ? `Take ${signal.direction} (Practice)`
                    : `Take ${signal.direction} on Exness`}
              </span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopySignal}
                className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#0B0E14] bg-[#E5B94E] hover:bg-[#F0C968] rounded-md transition-colors whitespace-nowrap"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Copied' : 'Copy TP / SL'}</span>
              </button>
              <button
                type="button"
                onClick={() => onJumpToSignal(signal)}
                className="flex-1 px-3 py-2 text-xs font-medium text-slate-200 bg-[#181E2B] hover:bg-[#222B3D] border border-white/[0.08] rounded-md transition-colors whitespace-nowrap"
              >
                Show on Chart
              </button>
            </div>
          </div>
        )}
      </div>

      {pushNotice && (
        <div
          className={`px-4 lg:px-5 py-2 border-t text-xs flex items-center justify-between gap-2 ${
            pushNotice.ok
              ? 'bg-emerald-950/35 border-emerald-500/30 text-emerald-200'
              : 'bg-red-950/35 border-red-500/30 text-red-200'
          }`}
        >
          <span>{pushNotice.text}</span>
          <button
            type="button"
            onClick={() => setPushNotice(null)}
            className="text-[11px] opacity-80 hover:opacity-100 underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Inline Beginner-Friendly Controls Strip (ONLY Winning Strategies in Dropdown!) */}
      <div className="px-4 lg:px-5 py-2.5 bg-[#0D1119] border-t border-white/[0.07] flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-slate-400">Starting Balance</span>
          <div className="flex items-center bg-[#151A25] border border-white/[0.1] rounded px-2 py-1">
            <span className="text-[#E5B94E] font-mono text-xs mr-1">$</span>
            <input
              type="number"
              min={10}
              max={1000000}
              step={10}
              value={settings.startingBalance}
              onChange={(e) => {
                const v = Math.max(10, Number(e.target.value) || 100);
                onChangeSettings({ ...settings, startingBalance: v });
              }}
              aria-label="Starting Balance in US Dollars"
              className="w-16 bg-transparent font-mono tabular-nums text-xs text-white focus:outline-none"
            />
          </div>
          <div className="flex items-center gap-1">
            {BALANCE_PRESETS.map((amt) => (
              <button
                key={amt}
                type="button"
                onClick={() => onChangeSettings({ ...settings, startingBalance: amt })}
                className={`px-2 py-1 rounded font-mono tabular-nums text-[11px] transition-colors ${
                  settings.startingBalance === amt
                    ? 'bg-[#E5B94E] text-[#0B0E14] font-semibold'
                    : 'text-slate-400 hover:text-white hover:bg-white/[0.06]'
                }`}
              >
                {amt >= 1000 ? `$${amt / 1000}k` : `$${amt}`}
              </button>
            ))}
          </div>
        </div>

        {/* Position Sizing: Auto Risk % OR Manual Lot Size Simulator */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 bg-[#151A25] p-0.5 rounded border border-white/[0.08]">
            <button
              type="button"
              onClick={() =>
                onChangeSettings({ ...settings, lotSizingMode: 'auto_risk' })
              }
              className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
                settings.lotSizingMode !== 'manual_lot'
                  ? 'bg-[#E5B94E] text-[#0B0E14] font-semibold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Auto Risk %
            </button>
            <button
              type="button"
              onClick={() =>
                onChangeSettings({
                  ...settings,
                  lotSizingMode: 'manual_lot',
                  manualLotSize: settings.manualLotSize ?? 0.05,
                })
              }
              className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
                settings.lotSizingMode === 'manual_lot'
                  ? 'bg-emerald-400 text-[#090C10] font-semibold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Manual Lots
            </button>
          </div>

          {settings.lotSizingMode === 'manual_lot' ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="flex items-center bg-[#151A25] border border-emerald-500/35 rounded px-2 py-0.5">
                <input
                  type="number"
                  min={0.01}
                  max={50}
                  step={0.01}
                  value={settings.manualLotSize ?? 0.05}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    const nextLots = Number.isFinite(parsed)
                      ? Math.max(0.01, Math.min(50, Math.round(parsed * 100) / 100))
                      : 0.01;
                    onChangeSettings({
                      ...settings,
                      lotSizingMode: 'manual_lot',
                      manualLotSize: nextLots,
                    });
                  }}
                  aria-label="Manual Lot Size (Min 0.01)"
                  className="w-14 bg-transparent font-mono tabular-nums text-xs text-emerald-300 font-semibold focus:outline-none"
                />
                <span className="text-[10px] text-slate-400 font-mono ml-1">Lots</span>
              </div>
              <div className="flex items-center gap-1">
                {LOT_PRESETS.map((lot) => (
                  <button
                    key={lot}
                    type="button"
                    onClick={() =>
                      onChangeSettings({
                        ...settings,
                        lotSizingMode: 'manual_lot',
                        manualLotSize: lot,
                      })
                    }
                    className={`px-1.5 py-0.5 rounded font-mono tabular-nums text-[11px] transition-colors ${
                      settings.manualLotSize === lot
                        ? 'bg-emerald-400 text-[#090C10] font-semibold'
                        : 'text-slate-400 hover:text-white hover:bg-white/[0.06]'
                    }`}
                  >
                    {lot.toFixed(2)}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="flex items-center bg-[#151A25] border border-[#E5B94E]/35 rounded px-2 py-0.5">
                <input
                  type="number"
                  min={0.5}
                  max={10}
                  step={0.5}
                  value={settings.riskPercent}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    if (!Number.isFinite(parsed)) return;
                    const clamped = Math.max(0.5, Math.min(10, Math.round(parsed * 10) / 10));
                    onChangeSettings({
                      ...settings,
                      lotSizingMode: 'auto_risk',
                      riskPercent: clamped,
                    });
                  }}
                  aria-label="Risk Percent Per Trade (up to 10%)"
                  className="w-10 bg-transparent font-mono tabular-nums text-xs text-white focus:outline-none"
                />
                <span className="text-[10px] font-mono text-[#E5B94E] ml-0.5">%</span>
              </div>
              <div className="flex items-center gap-1 bg-[#151A25] p-0.5 rounded border border-white/[0.08]">
                {RISK_PRESETS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() =>
                      onChangeSettings({
                        ...settings,
                        lotSizingMode: 'auto_risk',
                        riskPercent: r,
                      })
                    }
                    className={`px-2 py-0.5 rounded font-mono tabular-nums text-[11px] transition-colors ${
                      settings.riskPercent === r
                        ? 'bg-[#E5B94E] text-[#0B0E14] font-semibold'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {r}%
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Positive Risk-to-Reward Mode Toggle (NEVER Negative R:R!) */}
        <div className="flex items-center gap-2">
          <span className="text-slate-400">Positive R:R</span>
          <div className="flex items-center gap-1 bg-[#151A25] p-0.5 rounded border border-white/[0.08]">
            <button
              type="button"
              onClick={() =>
                onChangeSettings({ ...settings, rrMode: 'high_winrate', engineId: 'auto_best' })
              }
              className={`px-2.5 py-0.5 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
                settings.rrMode === 'high_winrate'
                  ? 'bg-[#E5B94E] text-[#090C10] font-semibold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Max Win Rate (1.1:1+)
            </button>
            <button
              type="button"
              onClick={() =>
                onChangeSettings({ ...settings, rrMode: 'positive_rr', engineId: 'auto_best' })
              }
              className={`px-2.5 py-0.5 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
                settings.rrMode === 'positive_rr'
                  ? 'bg-emerald-500 text-[#090C10] font-semibold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Extended (1.6:1+)
            </button>
          </div>
        </div>

        {/* Winning-Only Strategy Selector */}
        <div className="flex items-center gap-2">
          <label htmlFor="signal-engine-select" className="text-slate-400">
            Winning Strategy
          </label>
          <select
            id="signal-engine-select"
            value={selectValue}
            onChange={(e) =>
              onChangeSettings({ ...settings, engineId: e.target.value as SignalEngineId })
            }
            className="bg-[#151A25] border border-white/[0.1] text-slate-100 text-xs rounded px-2.5 py-1 focus:outline-none focus:border-[#E5B94E]"
          >
            <option value="auto_best">
              Auto-Best Winner ({activeResult.engineName} · {activeResult.metrics.winRate.toFixed(1)}% WR · {activeResult.metrics.avgRrRatio.toFixed(2)}:1 R:R)
            </option>
            {winningEngines.map((w) => (
              <option key={w.engineId} value={w.engineId}>
                {w.engineName} ({w.metrics.winRate.toFixed(1)}% WR · {w.metrics.avgRrRatio.toFixed(2)}:1 R:R · {w.metrics.totalSignals} trades · {fmtMoney(w.metrics.netProfit)})
              </option>
            ))}
          </select>
        </div>

        {/* History Lookback Window Selector (1W / 1M / 2M / 3M / All) */}
        <div className="flex items-center gap-2">
          <span className="text-slate-400">History Period</span>
          <div className="flex items-center gap-0.5 bg-[#151A25] p-0.5 rounded border border-white/[0.08]">
            {LOOKBACK_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeLookback(opt.id)}
                className={`px-2 py-0.5 rounded font-mono tabular-nums text-[11px] transition-colors ${
                  lookback === opt.id
                    ? 'bg-[#E5B94E] text-[#090C10] font-semibold'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() =>
              onChangeSettings({ ...settings, skipNewsSpikes: !settings.skipNewsSpikes })
            }
            className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
              settings.skipNewsSpikes
                ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                : 'bg-[#151A25] text-slate-400 border border-white/[0.08]'
            }`}
          >
            Skip News Spikes: {settings.skipNewsSpikes ? 'ON' : 'OFF'}
          </button>

          <button
            type="button"
            onClick={() =>
              onChangeSettings({ ...settings, autoCompound: !settings.autoCompound })
            }
            className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
              settings.autoCompound
                ? 'bg-[#E5B94E]/15 text-[#F5D88B] border border-[#E5B94E]/30'
                : 'bg-[#151A25] text-slate-400 border border-white/[0.08]'
            }`}
          >
            Auto-Grow Size: {settings.autoCompound ? 'ON' : 'OFF'}
          </button>

          <div className="flex items-center gap-2 font-mono tabular-nums text-[11px] text-slate-300 pl-2 border-l border-white/[0.08]">
            <span>{lookback === 'all' ? 'Overall Made:' : `${lookback.toUpperCase()} Made:`}</span>
            <span
              className={`font-semibold ${
                metrics.netProfit >= 0 ? 'text-emerald-400' : 'text-red-400'
              }`}
            >
              {fmtMoney(metrics.netProfit)}
            </span>
            <span className="text-slate-500">·</span>
            <span className="font-semibold text-[#F5D88B]">
              ${metrics.finalEquity.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
            <span className="text-slate-500">·</span>
            <span className="text-slate-300">
              {metrics.totalSignals} trades ({metrics.winRate.toFixed(1)}% WR)
            </span>
          </div>
        </div>
      </div>
    </section>
  );
};

import React from 'react';
import { ArrowDownRight, ArrowUpRight, CheckCircle2, Minus, RefreshCw, ShieldCheck, Sparkles } from 'lucide-react';
import type { SmartRadarSnapshot, SmartTimeframeRank } from '../engine/smartScanner';
import type { LookbackWindow, Timeframe } from '../types/strategy';

interface SmartTimeframeRadarProps {
  radar: SmartRadarSnapshot | null;
  isLoading: boolean;
  lookback: LookbackWindow;
  autoSwitchEnabled: boolean;
  onToggleAutoSwitch: (enabled: boolean) => void;
  minConfidence: number;
  onChangeMinConfidence: (val: number) => void;
  activeTimeframe: Timeframe;
  onSelectManualTimeframe: (tf: Timeframe) => void;
  onRefreshScan: () => void;
}

const CONFIDENCE_PRESETS = [65, 72, 80];

function fmtNet(val: number): string {
  const sign = val >= 0 ? '+' : '-';
  const abs = Math.abs(val);
  if (abs >= 1000) return `${sign}$${abs.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  return `${sign}$${abs.toFixed(abs < 100 ? 2 : 0)}`;
}

export const SmartTimeframeRadar: React.FC<SmartTimeframeRadarProps> = ({
  radar,
  isLoading,
  lookback,
  autoSwitchEnabled,
  onToggleAutoSwitch,
  minConfidence,
  onChangeMinConfidence,
  activeTimeframe,
  onSelectManualTimeframe,
  onRefreshScan,
}) => {
  const rankings: SmartTimeframeRank[] = radar?.rankings ?? [];
  const candidate = radar?.activeTradeCandidate ?? null;
  const periodTag = lookback === 'all' ? 'All' : lookback.toUpperCase();

  return (
    <section
      aria-label="Smart Multi-Timeframe Auto-Switch Radar"
      className="bg-[#11151D] border border-white/[0.1] rounded-lg overflow-hidden"
    >
      {/* Top Control Header */}
      <div className="px-3 sm:px-4 py-2.5 bg-[#0D1119] border-b border-white/[0.08] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5">
        <div className="flex flex-wrap items-center justify-between lg:justify-start gap-2 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={() => onToggleAutoSwitch(!autoSwitchEnabled)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 rounded-md text-xs font-semibold border transition-colors whitespace-nowrap active:scale-[0.98] ${
              autoSwitchEnabled
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/20'
                : 'bg-[#181E2B] text-slate-300 border-white/[0.12] hover:text-white'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 text-[#E5B94E] shrink-0" />
            <span>{autoSwitchEnabled ? 'Auto-Switch: ON' : 'Auto-Switch: OFF'}</span>
          </button>

          <button
            type="button"
            onClick={onRefreshScan}
            disabled={isLoading}
            className="sm:hidden inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] text-xs font-medium text-slate-200 bg-[#181E2B] active:bg-[#222B3D] border border-white/[0.1] rounded-md transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin text-[#E5B94E]' : ''}`} />
            <span>{isLoading ? 'Scanning' : 'Scan'}</span>
          </button>

          <div className="flex items-center gap-2 text-xs min-w-0 w-full sm:w-auto">
            {candidate ? (
              <span className="inline-flex items-center gap-1.5 text-emerald-300 font-semibold truncate">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  Auto-Switched to {candidate.timeframe.toUpperCase()} · LIVE {candidate.liveSignalDirection} ({candidate.liveConfidence}%)
                </span>
              </span>
            ) : radar ? (
              <span className="text-slate-300 truncate">
                <span className="text-[#E5B94E] font-semibold">
                  Best Money-Maker ({periodTag}):
                </span>{' '}
                <span className="text-white font-semibold">{radar.bestMoneyTimeframe.toUpperCase()}</span>{' '}
                <span className="text-slate-400">· {radar.bestMoneyEngineName}</span>
              </span>
            ) : (
              <span className="text-slate-400">Scanning all 7 XAU/USD timeframes...</span>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-2.5 shrink-0">
          <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
            <ShieldCheck className="w-3.5 h-3.5 text-[#E5B94E] shrink-0" />
            <span className="hidden xs:inline sm:inline">Confidence:</span>
            <div className="inline-flex items-center bg-[#090C10] border border-white/[0.1] rounded-md p-0.5">
              {CONFIDENCE_PRESETS.map((pct) => {
                const active = minConfidence === pct;
                return (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => onChangeMinConfidence(pct)}
                    className={`px-2.5 sm:px-2 py-1.5 sm:py-0.5 min-h-[34px] sm:min-h-0 text-[11px] font-mono font-semibold rounded transition-colors ${
                      active
                        ? 'bg-[#E5B94E] text-[#090C10]'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {pct}%+
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            onClick={onRefreshScan}
            disabled={isLoading}
            className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-slate-300 hover:text-white bg-[#181E2B] hover:bg-[#222B3D] border border-white/[0.1] rounded transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${isLoading ? 'animate-spin text-[#E5B94E]' : ''}`} />
            <span>{isLoading ? 'Scanning' : 'Scan All'}</span>
          </button>

          <span className="sm:hidden text-[10px] text-slate-500 font-mono">Swipe TFs →</span>
        </div>
      </div>

      {/* 7-Timeframe Live Money-Making Strip (Swipeable Carousel on Mobile, Full Grid on Tablet/Desktop) */}
      <div className="p-2.5 sm:p-3">
        {rankings.length === 0 ? (
          <div className="flex sm:grid sm:grid-cols-4 xl:grid-cols-7 gap-2 overflow-x-auto no-scrollbar snap-x snap-mandatory">
            {['1M', '5M', '15M', '30M', '1H', '4H', '1D'].map((label) => (
              <div
                key={label}
                className="min-w-[158px] sm:min-w-0 shrink-0 snap-start bg-[#0B0F17] border border-white/[0.06] rounded-md p-2.5 h-[88px] animate-pulse flex flex-col justify-between"
              >
                <div className="text-xs font-mono font-bold text-slate-500">{label}</div>
                <div className="h-3 bg-white/[0.05] rounded w-3/4" />
                <div className="h-2.5 bg-white/[0.04] rounded w-1/2" />
              </div>
            ))}
          </div>
        ) : (
          <div className="flex sm:grid sm:grid-cols-4 xl:grid-cols-7 gap-2 overflow-x-auto no-scrollbar snap-x snap-mandatory">
            {rankings.map((item, idx) => {
              const isSelected = item.timeframe === activeTimeframe;
              const isBest = idx === 0;
              const isLiveQualified = item.hasLiveSignal && item.qualifiesForAutoTrade;
              const isLiveFiltered = item.hasLiveSignal && !item.qualifiesForAutoTrade;

              return (
                <button
                  key={item.timeframe}
                  type="button"
                  onClick={() => onSelectManualTimeframe(item.timeframe)}
                  className={`min-w-[162px] sm:min-w-0 shrink-0 snap-start text-left rounded-md p-2.5 border transition-colors flex flex-col justify-between gap-1.5 active:scale-[0.98] ${
                    isLiveQualified
                      ? 'bg-emerald-500/[0.09] border-emerald-500/45 hover:border-emerald-400'
                      : isSelected
                        ? 'bg-[#171E2C] border-[#E5B94E]/60'
                        : 'bg-[#0B0F17] border-white/[0.07] hover:border-white/[0.18]'
                  }`}
                >
                  {/* Row 1: TF + Rank + HTF Trend */}
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-xs font-bold text-white uppercase">
                        {item.timeframe}
                      </span>
                      {isBest && (
                        <span className="text-[10px] font-bold uppercase tracking-wide text-[#E5B94E]">
                          #1 Best
                        </span>
                      )}
                    </div>
                    <span
                      title={`Closed-bar trend: ${item.htfTrend}`}
                      className={`inline-flex items-center gap-0.5 text-[10px] font-mono font-semibold ${
                        item.htfTrend === 'BULLISH'
                          ? 'text-emerald-400'
                          : item.htfTrend === 'BEARISH'
                            ? 'text-red-400'
                            : 'text-slate-500'
                      }`}
                    >
                      {item.htfTrend === 'BULLISH' ? (
                        <ArrowUpRight className="w-3 h-3" />
                      ) : item.htfTrend === 'BEARISH' ? (
                        <ArrowDownRight className="w-3 h-3" />
                      ) : (
                        <Minus className="w-3 h-3" />
                      )}
                      {item.htfTrend === 'BULLISH' ? 'BULL' : item.htfTrend === 'BEARISH' ? 'BEAR' : 'FLAT'}
                    </span>
                  </div>

                  {/* Row 2: Strategy name */}
                  <div className="text-[11px] text-slate-300 font-medium truncate">
                    {item.engineName}
                  </div>

                  {/* Row 3: WR, PF, Net Profit */}
                  <div className="flex items-center justify-between gap-1 font-mono tabular-nums text-[11px]">
                    <span className={item.winRate >= 60 ? 'text-emerald-400 font-bold' : 'text-slate-200 font-semibold'}>
                      {item.winRate.toFixed(1)}%
                    </span>
                    <span className="text-slate-400">PF {item.profitFactor.toFixed(2)}</span>
                    <span className={item.netProfit >= 0 ? 'text-emerald-400 font-semibold' : 'text-red-400 font-semibold'}>
                      {fmtNet(item.netProfit)}
                    </span>
                  </div>

                  {/* Row 4: Live Confidence / Auto-Trade Gate status */}
                  <div className="pt-1 border-t border-white/[0.06] flex items-center justify-between gap-1 text-[10px] font-mono tabular-nums">
                    {isLiveQualified ? (
                      <span
                        className={`font-bold ${
                          item.liveSignalDirection === 'BUY' ? 'text-emerald-300' : 'text-red-300'
                        }`}
                      >
                        LIVE {item.liveSignalDirection} · {item.liveConfidence}%
                      </span>
                    ) : isLiveFiltered ? (
                      <span className="text-amber-300 truncate" title={item.rejectReason ?? undefined}>
                        Guard · {item.liveConfidence}%
                      </span>
                    ) : (
                      <span className="text-slate-400">
                        Power {item.moneyPowerScore}
                      </span>
                    )}
                    <span className="text-slate-500">
                      {item.lossStreak >= 2
                        ? 'Shield'
                        : item.recentSampleSize > 0
                          ? `L${item.recentSampleSize} ${item.recentWinRate.toFixed(0)}%`
                          : `${item.totalTrades}t`}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
};

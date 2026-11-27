import React, { useMemo, useState } from 'react';
import { CheckCircle2, XCircle } from 'lucide-react';
import { LookbackWindow, SignalRecord, SignalRunResult } from '../types/strategy';

interface Last10PanelProps {
  result: SignalRunResult;
  lookback: LookbackWindow;
  selectedSignalId: number | null;
  onSelectSignal: (signal: SignalRecord) => void;
}

const LOOKBACK_TITLE: Record<LookbackWindow, string> = {
  '1w': 'Last 1 Week',
  '1m': 'Last 1 Month',
  '2m': 'Last 2 Months',
  '3m': 'Last 3 Months',
  all: 'Overall Results',
};

function fmtMoney(val: number): string {
  const sign = val >= 0 ? '+' : '-';
  const abs = Math.abs(val);
  return abs < 100
    ? `${sign}$${abs.toFixed(2)}`
    : `${sign}$${abs.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

function fmtDateTime(ts: number): string {
  return new Date(ts).toLocaleString('en-US', {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'America/New_York',
  });
}

export const Last10Panel: React.FC<Last10PanelProps> = ({
  result,
  lookback,
  selectedSignalId,
  onSelectSignal,
}) => {
  const [listMode, setListMode] = useState<'all' | 'last10'>('all');
  const { signals, last10Signals, metrics } = result;

  const allSignalsNewestFirst = useMemo(() => [...signals].reverse(), [signals]);
  const displayedSignals = listMode === 'all' ? allSignalsNewestFirst : last10Signals;

  return (
    <aside className="flex flex-col bg-[#11151D] border border-white/[0.08] rounded-lg overflow-hidden h-full">
      {/* Scoreboard for Selected Lookback Period */}
      <div className="px-4 py-3 bg-[#151A25] border-b border-white/[0.08]">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="font-display text-sm font-bold text-white">
              {LOOKBACK_TITLE[lookback]} ({metrics.totalSignals} Trades)
            </h2>
            <div className="text-[11px] font-mono tabular-nums text-slate-400 mt-0.5">
              {metrics.historySpanLabel}
            </div>
            {result.lookbackNote && (
              <div className="text-[10px] text-[#E5B94E]/90 mt-0.5">{result.lookbackNote}</div>
            )}
          </div>
          <div className="text-right font-mono tabular-nums">
            <div
              className={`text-sm font-bold ${
                metrics.netProfit >= 0 ? 'text-emerald-400' : 'text-red-400'
              }`}
            >
              {fmtMoney(metrics.netProfit)}
            </div>
            <div className="text-[10px] text-[#F5D88B]">
              Bal ${metrics.finalEquity.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
          </div>
        </div>

        {/* Overall Won / Lost / Overall Win Rate (Judged on ALL Trades!) */}
        <div className="mt-2.5 grid grid-cols-3 gap-2 text-center font-mono tabular-nums">
          <div className="bg-emerald-950/35 border border-emerald-500/20 rounded py-1.5 px-2">
            <div className="text-base font-bold text-emerald-400">{metrics.wins}</div>
            <div className="font-sans text-[10px] text-emerald-300/80 uppercase tracking-wide">
              All Won
            </div>
          </div>
          <div className="bg-red-950/35 border border-red-500/20 rounded py-1.5 px-2">
            <div className="text-base font-bold text-red-400">{metrics.losses}</div>
            <div className="font-sans text-[10px] text-red-300/80 uppercase tracking-wide">
              All Lost
            </div>
          </div>
          <div className="bg-[#0B0E14] border border-white/[0.08] rounded py-1.5 px-2">
            <div className="text-base font-bold text-[#F5D88B]">
              {metrics.winRate.toFixed(1)}%
            </div>
            <div className="font-sans text-[10px] text-slate-400 uppercase tracking-wide">
              Win Rate
            </div>
          </div>
        </div>

        {/* Last 10 Streak Strip + Mode Toggle (All Trades vs Last 10) */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-0.5 p-0.5 bg-[#0B0E14] border border-white/[0.08] rounded-md">
            <button
              type="button"
              onClick={() => setListMode('all')}
              className={`min-h-[36px] sm:min-h-0 px-3 sm:px-2 py-1.5 sm:py-1 text-xs sm:text-[11px] font-medium rounded transition-colors ${
                listMode === 'all'
                  ? 'bg-[#E5B94E] text-[#0B0E14] font-semibold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              All ({metrics.totalSignals})
            </button>
            <button
              type="button"
              onClick={() => setListMode('last10')}
              className={`min-h-[36px] sm:min-h-0 px-3 sm:px-2 py-1.5 sm:py-1 text-xs sm:text-[11px] font-medium rounded transition-colors ${
                listMode === 'last10'
                  ? 'bg-[#E5B94E] text-[#0B0E14] font-semibold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Last 10 ({metrics.last10Wins}W/{metrics.last10Losses}L)
            </button>
          </div>

          <span className="font-mono tabular-nums text-[11px] sm:text-[10px] text-slate-400">
            Last 10: {fmtMoney(metrics.last10NetPnl)}
          </span>
        </div>
      </div>

      {/* Scrollable Signal List (All Historical Trades OR Last 10) */}
      <div className="flex-1 overflow-y-auto divide-y divide-white/[0.06] max-h-[420px] xl:max-h-[530px]">
        {displayedSignals.length === 0 ? (
          <div className="px-4 py-10 text-center text-xs text-slate-400">
            No completed trades on this timeframe yet.
          </div>
        ) : (
          displayedSignals.map((sig) => {
            const isWin = sig.outcome === 'WIN';
            const isSelected = selectedSignalId === sig.id;
            return (
              <button
                key={sig.id}
                type="button"
                onClick={() => onSelectSignal(sig)}
                className={`w-full text-left px-3.5 py-3 sm:py-2.5 transition-colors active:bg-white/[0.06] ${
                  isSelected ? 'bg-[#E5B94E]/12' : 'hover:bg-white/[0.03]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {isWin ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                    )}
                    <span
                      className={`text-xs font-bold tracking-wide ${
                        isWin ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {isWin ? 'WON' : 'LOST'}
                    </span>
                    <span className="text-slate-600 text-[11px]">·</span>
                    <span
                      className={`text-xs font-semibold ${
                        sig.direction === 'BUY' ? 'text-emerald-300' : 'text-red-300'
                      }`}
                    >
                      {sig.direction}
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-slate-500">
                      #{sig.id}
                    </span>
                  </div>

                  <span
                    className={`font-mono tabular-nums text-xs font-bold ${
                      sig.pnlDollars >= 0 ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {fmtMoney(sig.pnlDollars)}
                  </span>
                </div>

                {/* Exact Entry / Take Profit / Stop Loss Numbers */}
                <div className="mt-1.5 grid grid-cols-3 gap-1.5 font-mono tabular-nums text-[11px]">
                  <div>
                    <span className="text-slate-500 font-sans text-[10px] block">Entry</span>
                    <span className="text-slate-200">${sig.entryPrice.toFixed(2)}</span>
                  </div>
                  <div>
                    <span className="text-emerald-400/75 font-sans text-[10px] block">TP</span>
                    <span className="text-emerald-300">${sig.tpPrice.toFixed(2)}</span>
                  </div>
                  <div>
                    <span className="text-red-400/75 font-sans text-[10px] block">SL</span>
                    <span className="text-red-300">${sig.slPrice.toFixed(2)}</span>
                  </div>
                </div>

                <div className="mt-1 flex items-center justify-between text-[10px] text-slate-500">
                  <span className="font-mono tabular-nums">
                    {sig.weekday} · {fmtDateTime(sig.entryTime)}
                  </span>
                  <span className={isWin ? 'text-emerald-400/80' : 'text-red-400/80'}>
                    {sig.standardLots.toFixed(2)}L · Bal ${sig.equityAfter.toFixed(2)}
                  </span>
                </div>
              </button>
            );
          })
        )}
      </div>

      <div className="px-4 py-2.5 sm:py-2 bg-[#0D1119] border-t border-white/[0.06] text-[11px] text-slate-400 flex items-center justify-between">
        <span>Tap any trade to jump on chart</span>
        <span className="font-mono tabular-nums text-emerald-400 font-semibold">
          Overall {fmtMoney(metrics.netProfit)}
        </span>
      </div>
    </aside>
  );
};

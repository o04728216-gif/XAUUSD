import React, { useMemo } from 'react';
import { Check, Sparkles, Trophy } from 'lucide-react';
import {
  ConcreteEngineId,
  MarketDataInfo,
  RrMode,
  SignalEngineId,
  SignalRunResult,
} from '../types/strategy';

interface StrategyCompareViewProps {
  winningRanked: SignalRunResult[];
  allEvaluatedCount: number;
  selectedEngineId: SignalEngineId;
  activeResolvedId: ConcreteEngineId;
  rrMode: RrMode;
  onChangeRrMode: (mode: RrMode) => void;
  marketInfo: MarketDataInfo;
  startingBalance: number;
  onSelectEngine: (id: SignalEngineId) => void;
}

const LINE_COLORS = ['#10B981', '#E5B94E', '#38BDF8', '#A78BFA', '#FB923C', '#2DD4BF', '#F472B6', '#94A3B8'];

function fmtMoney(val: number): string {
  const sign = val >= 0 ? '+' : '-';
  const abs = Math.abs(val);
  return abs < 100
    ? `${sign}$${abs.toFixed(2)}`
    : `${sign}$${abs.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

export const StrategyCompareView: React.FC<StrategyCompareViewProps> = ({
  winningRanked,
  allEvaluatedCount,
  selectedEngineId,
  activeResolvedId,
  rrMode,
  onChangeRrMode,
  marketInfo,
  startingBalance,
  onSelectEngine,
}) => {
  const topEngine = winningRanked[0];
  const filteredOutCount = Math.max(0, allEvaluatedCount - winningRanked.length);

  const multiChart = useMemo(() => {
    const w = 860;
    const h = 230;
    const padX = 16;
    const padY = 18;

    let minVal = startingBalance;
    let maxVal = startingBalance;
    for (const r of winningRanked) {
      for (const pt of r.equityCurve) {
        if (pt.equity < minVal) minVal = pt.equity;
        if (pt.equity > maxVal) maxVal = pt.equity;
      }
    }
    const span = Math.max(maxVal - minVal, 1);

    const series = winningRanked.map((r, idx) => {
      const len = Math.max(2, r.equityCurve.length);
      const path = r.equityCurve
        .map((pt, i) => {
          const x = padX + (i / (len - 1)) * (w - padX * 2);
          const y = padY + ((maxVal - pt.equity) / span) * (h - padY * 2);
          return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
        })
        .join(' ');
      return {
        id: r.engineId,
        name: r.engineName,
        netProfit: r.metrics.netProfit,
        color: LINE_COLORS[idx % LINE_COLORS.length],
        path,
      };
    });

    const baseY = padY + ((maxVal - startingBalance) / span) * (h - padY * 2);
    return { w, h, series, baseY };
  }, [winningRanked, startingBalance]);

  return (
    <div className="space-y-5">
      {/* Header + Auto-Best Winner Mode */}
      <div className="flex flex-wrap items-center justify-between gap-4 bg-[#11151D] border border-white/[0.08] rounded-lg p-4">
        <div>
          <h1 className="font-display text-xl font-bold text-white">
            Verified Winning Gold Strategies ({marketInfo.timeframe.toUpperCase()})
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Ranked strictly by overall all-time Win Rate &amp; total money made across {topEngine?.metrics.historySpanLabel ?? 'full history'} ({filteredOutCount} underperforming {filteredOutCount === 1 ? 'model' : 'models'} automatically hidden).
          </p>
        </div>

        <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5 w-full sm:w-auto">
          <div className="grid grid-cols-2 sm:flex items-center gap-1 bg-[#0B0E14] p-1 rounded-md border border-white/[0.08]">
            <button
              type="button"
              onClick={() => onChangeRrMode('high_winrate')}
              className={`px-3 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 rounded text-xs font-medium transition-colors ${
                rrMode === 'high_winrate'
                  ? 'bg-[#E5B94E] text-[#090C10] font-semibold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Max WR (1.1:1+)
            </button>
            <button
              type="button"
              onClick={() => onChangeRrMode('positive_rr')}
              className={`px-3 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 rounded text-xs font-medium transition-colors ${
                rrMode === 'positive_rr'
                  ? 'bg-emerald-500 text-[#090C10] font-semibold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Extended (1.6:1+)
            </button>
          </div>

          <button
            type="button"
            onClick={() => onSelectEngine('auto_best')}
            className={`flex items-center justify-center gap-2 px-4 py-2.5 sm:py-2 min-h-[44px] sm:min-h-0 rounded-md text-xs font-semibold transition-colors ${
              selectedEngineId === 'auto_best'
                ? 'bg-[#E5B94E] text-[#0B0E14]'
                : 'bg-[#181E2B] text-slate-200 hover:bg-[#222B3D] border border-white/[0.1]'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {selectedEngineId === 'auto_best'
                ? `Auto-Best Active (#1: ${topEngine?.engineName ?? ''})`
                : 'Enable Auto-Select Best Winner'}
            </span>
          </button>
        </div>
      </div>

      {/* Multi-Curve Winning Equity Comparison SVG */}
      <div className="bg-[#11151D] border border-white/[0.08] rounded-lg p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
          <h2 className="font-display text-sm font-bold text-white">
            Winning Strategies Growth Curves (${startingBalance.toLocaleString()} Start)
          </h2>
          <div className="flex flex-wrap items-center gap-3 text-[11px]">
            {multiChart.series.map((s) => (
              <div key={s.id} className="flex items-center gap-1.5">
                <span
                  className="w-2.5 h-0.5 inline-block"
                  style={{ backgroundColor: s.color }}
                />
                <span className="text-slate-300">{s.name}</span>
              </div>
            ))}
          </div>
        </div>

        <svg viewBox={`0 0 ${multiChart.w} ${multiChart.h}`} className="w-full h-[230px]">
          <line
            x1="16"
            x2={multiChart.w - 16}
            y1={multiChart.baseY}
            y2={multiChart.baseY}
            stroke="rgba(255,255,255,0.16)"
            strokeDasharray="4 4"
            strokeWidth="1"
          />
          {multiChart.series.map((s) => (
            <path
              key={s.id}
              d={s.path}
              fill="none"
              stroke={s.color}
              strokeWidth={s.id === activeResolvedId ? 2.6 : 1.6}
              opacity={s.id === activeResolvedId ? 1 : 0.72}
            />
          ))}
        </svg>
      </div>

      {/* Ranked Winning-Only Leaderboard (Mobile Cards + Desktop Table) */}
      <div className="bg-[#11151D] border border-white/[0.08] rounded-lg overflow-hidden">
        {/* Mobile Strategy Cards */}
        <div className="md:hidden divide-y divide-white/[0.06]">
          {winningRanked.map((r, idx) => {
            const isActive = r.engineId === activeResolvedId;
            const isBest = idx === 0;
            return (
              <div
                key={r.engineId}
                className={`p-3.5 space-y-3 ${isActive ? 'bg-[#E5B94E]/[0.07]' : ''}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      {isBest ? (
                        <span className="inline-flex items-center gap-1 text-[#E5B94E] font-mono text-xs font-bold">
                          <Trophy className="w-3.5 h-3.5" />
                          #1 BEST
                        </span>
                      ) : (
                        <span className="font-mono text-xs text-slate-500">#{idx + 1}</span>
                      )}
                      <span className="font-semibold text-sm text-white truncate">{r.engineName}</span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5">{r.engineTagline}</p>
                  </div>
                  <div className="text-right font-mono tabular-nums shrink-0">
                    <div
                      className={`text-sm font-bold ${
                        r.metrics.netProfit >= 0 ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {fmtMoney(r.metrics.netProfit)}
                    </div>
                    <div className="text-[10px] text-[#F5D88B]">
                      Bal ${r.metrics.finalEquity.toFixed(2)}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-4 gap-2 bg-[#0B0E14] border border-white/[0.06] rounded-md p-2 font-mono tabular-nums text-center">
                  <div>
                    <div className="font-sans text-[10px] text-slate-500">Win Rate</div>
                    <div className="text-xs font-bold text-emerald-300 mt-0.5">
                      {r.metrics.winRate.toFixed(1)}%
                    </div>
                  </div>
                  <div>
                    <div className="font-sans text-[10px] text-slate-500">Avg R:R</div>
                    <div className="text-xs font-semibold text-emerald-400 mt-0.5">
                      {r.metrics.avgRrRatio.toFixed(2)}:1
                    </div>
                  </div>
                  <div>
                    <div className="font-sans text-[10px] text-slate-500">PF</div>
                    <div className="text-xs font-semibold text-slate-200 mt-0.5">
                      {r.metrics.profitFactor.toFixed(2)}
                    </div>
                  </div>
                  <div>
                    <div className="font-sans text-[10px] text-slate-500">Trades</div>
                    <div className="text-xs font-semibold text-white mt-0.5">
                      {r.metrics.totalSignals}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onSelectEngine(r.engineId)}
                  className={`w-full flex items-center justify-center gap-1.5 px-4 py-2.5 min-h-[44px] rounded-md text-xs font-semibold transition-colors active:scale-[0.98] ${
                    isActive
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                      : 'bg-[#181E2B] hover:bg-[#E5B94E] text-slate-100 hover:text-[#0B0E14] border border-white/[0.1]'
                  }`}
                >
                  {isActive && <Check className="w-4 h-4" />}
                  <span>{isActive ? 'Currently Active Strategy' : 'Activate This Strategy'}</span>
                </button>
              </div>
            );
          })}
        </div>

        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-white/[0.08] text-[11px] text-slate-400 bg-[#0D1119]">
                <th className="py-3 px-4 font-medium">Rank</th>
                <th className="py-3 px-3 font-medium">Winning Strategy</th>
                <th className="py-3 px-3 font-medium text-right">Overall Made</th>
                <th className="py-3 px-3 font-medium text-right">End Balance</th>
                <th className="py-3 px-3 font-medium text-right">All Trades (W / L)</th>
                <th className="py-3 px-3 font-medium text-right">Overall Win Rate</th>
                <th className="py-3 px-3 font-medium text-right">Avg R:R</th>
                <th className="py-3 px-3 font-medium text-right">Profit Factor</th>
                <th className="py-3 px-3 font-medium text-right">Max Dip</th>
                <th className="py-3 px-4 font-medium text-right">Use Strategy</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06] font-mono tabular-nums">
              {winningRanked.map((r, idx) => {
                const isActive = r.engineId === activeResolvedId;
                const isBest = idx === 0;
                return (
                  <tr
                    key={r.engineId}
                    className={`transition-colors ${
                      isActive ? 'bg-[#E5B94E]/[0.07]' : 'hover:bg-white/[0.025]'
                    }`}
                  >
                    <td className="py-3 px-4">
                      {isBest ? (
                        <span className="inline-flex items-center gap-1 text-[#E5B94E] font-bold">
                          <Trophy className="w-3.5 h-3.5" />
                          #1
                        </span>
                      ) : (
                        <span className="text-slate-500">#{idx + 1}</span>
                      )}
                    </td>
                    <td className="py-3 px-3 font-sans">
                      <div className="font-semibold text-white">{r.engineName}</div>
                      <div className="text-[11px] text-slate-400 mt-0.5">{r.engineTagline}</div>
                    </td>
                    <td
                      className={`py-3 px-3 text-right font-bold ${
                        r.metrics.netProfit >= 0 ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {fmtMoney(r.metrics.netProfit)}
                      <div className="text-[10px] font-normal text-slate-500">
                        {r.metrics.netReturnPct >= 0 ? '+' : ''}
                        {r.metrics.netReturnPct.toFixed(1)}%
                      </div>
                    </td>
                    <td className="py-3 px-3 text-right text-[#F5D88B] font-semibold">
                      ${r.metrics.finalEquity.toFixed(2)}
                    </td>
                    <td className="py-3 px-3 text-right">
                      <span className="text-white font-semibold">{r.metrics.totalSignals}</span>
                      <div className="text-[10px]">
                        <span className="text-emerald-400">{r.metrics.wins}W</span>
                        <span className="text-slate-600"> / </span>
                        <span className="text-red-400">{r.metrics.losses}L</span>
                      </div>
                    </td>
                    <td className="py-3 px-3 text-right text-emerald-300 font-semibold">
                      {r.metrics.winRate.toFixed(1)}%
                      <div className="text-[10px] font-normal text-slate-500">
                        Last 10: {r.metrics.last10Wins}W/{r.metrics.last10Losses}L
                      </div>
                    </td>
                    <td
                      className={`py-3 px-3 text-right font-semibold ${
                        r.metrics.avgRrRatio >= 1 ? 'text-emerald-400' : 'text-amber-300'
                      }`}
                    >
                      {r.metrics.avgRrRatio.toFixed(2)}:1
                    </td>
                    <td className="py-3 px-3 text-right text-slate-200">
                      {r.metrics.profitFactor.toFixed(2)}
                    </td>
                    <td className="py-3 px-3 text-right text-slate-300">
                      -{r.metrics.maxDrawdownPct.toFixed(2)}%
                    </td>
                    <td className="py-3 px-4 text-right font-sans">
                      <button
                        type="button"
                        onClick={() => onSelectEngine(r.engineId)}
                        className={`inline-flex items-center gap-1 px-3 py-1.5 rounded text-xs font-semibold transition-colors ${
                          isActive
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-[#181E2B] hover:bg-[#E5B94E] text-slate-200 hover:text-[#0B0E14]'
                        }`}
                      >
                        {isActive && <Check className="w-3.5 h-3.5" />}
                        <span>{isActive ? 'Active' : 'Activate'}</span>
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

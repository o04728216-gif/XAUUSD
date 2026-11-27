import React from 'react';
import { Activity, Compass, Waves } from 'lucide-react';
import { LookbackWindow, MarketConditionStat } from '../types/strategy';

interface MarketConditionPanelProps {
  conditions: MarketConditionStat[];
  engineName: string;
  lookback: LookbackWindow;
  historySpanLabel: string;
  autoSwitchEnabled: boolean;
}

const LOOKBACK_LABEL: Record<LookbackWindow, string> = {
  '1w': 'Last 1 Week',
  '1m': 'Last 1 Month',
  '2m': 'Last 2 Months',
  '3m': 'Last 3 Months',
  all: 'All History',
};

function fmtMoney(val: number): string {
  const sign = val >= 0 ? '+' : '-';
  const abs = Math.abs(val);
  return abs < 100
    ? `${sign}$${abs.toFixed(2)}`
    : `${sign}$${abs.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

export const MarketConditionPanel: React.FC<MarketConditionPanelProps> = ({
  conditions,
  engineName,
  lookback,
  historySpanLabel,
  autoSwitchEnabled,
}) => {
  const iconFor = (regime: MarketConditionStat['regime']) => {
    if (regime === 'TRENDING') return <Compass className="w-3.5 h-3.5 text-emerald-400" />;
    if (regime === 'HIGH_VOL') return <Activity className="w-3.5 h-3.5 text-[#E5B94E]" />;
    return <Waves className="w-3.5 h-3.5 text-sky-400" />;
  };

  return (
    <section className="bg-[#11151D] border border-white/[0.08] rounded-lg p-3.5 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-display text-xs font-bold text-white tracking-wide uppercase">
            Market Condition Breakdown
          </h3>
          <span className="text-slate-600 text-xs">·</span>
          <span className="text-[11px] text-slate-400">
            {engineName} · {LOOKBACK_LABEL[lookback]} ({historySpanLabel})
          </span>
        </div>
        <span className="text-[11px] text-slate-400">
          {autoSwitchEnabled
            ? 'Smart Auto-Switch adapts across 16 strategies & 7 timeframes'
            : 'Turn Smart Auto-Switch ON to adapt across changing regimes'}
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        {conditions.map((c) => {
          const isPositive = c.netPnl > 0;
          const isNegative = c.netPnl < 0;
          return (
            <div
              key={c.regime}
              className="bg-[#0B0E14] border border-white/[0.07] rounded-md px-3 py-2.5 flex flex-col justify-between gap-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  {iconFor(c.regime)}
                  <span className="text-xs font-semibold text-slate-200 truncate">{c.label}</span>
                </div>
                <span
                  className={`font-mono tabular-nums text-xs font-bold shrink-0 ${
                    isPositive ? 'text-emerald-400' : isNegative ? 'text-red-400' : 'text-slate-400'
                  }`}
                >
                  {c.trades > 0 ? fmtMoney(c.netPnl) : '—'}
                </span>
              </div>

              <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                <span className={c.winRate >= 50 ? 'text-emerald-300 font-semibold' : 'text-[#F5D88B] font-semibold'}>
                  {c.trades > 0 ? `${c.winRate.toFixed(1)}% WR` : 'No trades'}
                </span>
                <span className="text-slate-400">
                  {c.trades > 0
                    ? `${c.wins}W / ${c.losses}L · PF ${c.profitFactor.toFixed(2)}`
                    : c.description}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      <p className="text-[11px] text-slate-500 leading-relaxed">
        Honest check: no single strategy wins in every market condition. Momentum setups perform best in directional London/NY trends, while choppy sideways sessions can produce drawdowns—which is why Aurum pairs Skip News Spikes, strictly positive R:R, and 16 trend + mean-reversion strategies under Smart Auto-Switch.
      </p>
    </section>
  );
};

import React, { useMemo, useState } from 'react';
import { Download, Search } from 'lucide-react';
import { LookbackWindow, MarketDataInfo, SignalRecord, SignalRunResult } from '../types/strategy';
import { MarketConditionPanel } from './MarketConditionPanel';

interface BacktestReportViewProps {
  result: SignalRunResult;
  marketInfo: MarketDataInfo;
  startingBalance: number;
  candleCount: number;
  lookback: LookbackWindow;
  onChangeLookback: (next: LookbackWindow) => void;
  autoSwitchEnabled: boolean;
  onInspectSignalOnChart: (signal: SignalRecord) => void;
}

const LOOKBACK_OPTIONS: { id: LookbackWindow; label: string }[] = [
  { id: '1w', label: '1 Week' },
  { id: '1m', label: '1 Month' },
  { id: '2m', label: '2 Months' },
  { id: '3m', label: '3 Months' },
  { id: 'all', label: 'All History' },
];

function fmtMoney(val: number): string {
  const sign = val >= 0 ? '+' : '-';
  const abs = Math.abs(val);
  return abs < 100
    ? `${sign}$${abs.toFixed(2)}`
    : `${sign}$${abs.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

function fmtDate(ts: number): string {
  return new Date(ts).toLocaleString('en-US', {
    year: '2-digit',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'America/New_York',
  });
}

export const BacktestReportView: React.FC<BacktestReportViewProps> = ({
  result,
  marketInfo,
  startingBalance,
  candleCount,
  lookback,
  onChangeLookback,
  autoSwitchEnabled,
  onInspectSignalOnChart,
}) => {
  const [filter, setFilter] = useState<'ALL' | 'WIN' | 'LOSS'>('ALL');
  const [query, setQuery] = useState('');
  const [visibleRows, setVisibleRows] = useState(100);

  const { metrics, signals, equityCurve, sessionStats, marketConditions } = result;

  const filteredSignals = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...signals]
      .reverse()
      .filter((s) => {
        if (filter === 'WIN' && s.outcome !== 'WIN') return false;
        if (filter === 'LOSS' && s.outcome !== 'LOSS') return false;
        if (!q) return true;
        return (
          s.direction.toLowerCase().includes(q) ||
          s.weekday.toLowerCase().includes(q) ||
          s.outcome.toLowerCase().includes(q) ||
          s.reasons.some((r) => r.toLowerCase().includes(q))
        );
      });
  }, [signals, filter, query]);

  const equitySvg = useMemo(() => {
    if (equityCurve.length < 2) return null;
    const w = 780;
    const h = 210;
    const padX = 14;
    const padY = 16;

    const vals = equityCurve.map((p) => p.equity);
    const minVal = Math.min(...vals, startingBalance);
    const maxVal = Math.max(...vals, startingBalance);
    const span = Math.max(maxVal - minVal, 1);

    const pts = equityCurve.map((p, idx) => {
      const x = padX + (idx / (equityCurve.length - 1)) * (w - padX * 2);
      const y = padY + ((maxVal - p.equity) / span) * (h - padY * 2);
      return { x, y };
    });

    const linePath = pts
      .map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
      .join(' ');
    const areaPath = `${linePath} L${pts[pts.length - 1].x.toFixed(1)},${h - padY} L${pts[0].x.toFixed(1)},${h - padY} Z`;
    const baseY = padY + ((maxVal - startingBalance) / span) * (h - padY * 2);

    return { w, h, linePath, areaPath, baseY, minVal, maxVal };
  }, [equityCurve, startingBalance]);

  const handleExportCsv = () => {
    const header = [
      'Signal #',
      'Day',
      'Time (NY)',
      'Direction',
      'Outcome',
      'Entry',
      'Take Profit',
      'Stop Loss',
      'Exit',
      'Lots (Min 0.01)',
      'Profit ($)',
      'Balance After ($)',
    ];
    const rows = signals.map((s) => [
      s.id,
      s.weekday,
      fmtDate(s.entryTime),
      s.direction,
      s.outcome === 'WIN' ? 'WON (HIT TP)' : 'LOST (HIT SL)',
      s.entryPrice.toFixed(2),
      s.tpPrice.toFixed(2),
      s.slPrice.toFixed(2),
      s.exitPrice.toFixed(2),
      s.standardLots.toFixed(2),
      s.pnlDollars.toFixed(2),
      s.equityAfter.toFixed(2),
    ]);
    const csv = [header, ...rows].map((r) => r.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `aurum-signals-xauusd-${marketInfo.timeframe}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold text-white">
            Signal History &amp; Verified TP/SL Results
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            {result.engineName} verified across {candleCount.toLocaleString()} live Gold candles ({metrics.historySpanLabel} · {marketInfo.timeframe.toUpperCase()}) with {metrics.totalSignals} total trades under strict candle-touch TP &amp; SL verification.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <div className="flex items-center gap-0.5 p-0.5 bg-[#151A25] border border-white/[0.1] rounded-md overflow-x-auto no-scrollbar max-w-full">
            {LOOKBACK_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeLookback(opt.id)}
                className={`px-3 sm:px-2.5 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  lookback === opt.id
                    ? 'bg-[#E5B94E] text-[#090C10] font-semibold'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleExportCsv}
            className="flex items-center justify-center gap-1.5 px-3.5 py-2.5 sm:py-2 min-h-[42px] sm:min-h-0 text-xs font-semibold text-slate-200 bg-[#181E2B] hover:bg-[#222B3D] border border-white/[0.1] rounded-md transition-colors"
          >
            <Download className="w-3.5 h-3.5 text-[#E5B94E]" />
            <span>Download CSV</span>
          </button>
        </div>
      </div>

      {/* Key Metrics Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <MetricBox
          label="Overall Money Made"
          value={fmtMoney(metrics.netProfit)}
          sub={`$${startingBalance.toLocaleString()} → $${metrics.finalEquity.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (${metrics.netReturnPct >= 0 ? '+' : ''}${metrics.netReturnPct.toFixed(1)}%)`}
          tone={metrics.netProfit >= 0 ? 'emerald' : 'red'}
        />
        <MetricBox
          label="All-Time Trade Count"
          value={`${metrics.totalSignals} Trades`}
          sub={`${metrics.wins} Hit TP · ${metrics.losses} Hit SL · ${metrics.historySpanLabel}`}
          tone="gold"
        />
        <MetricBox
          label="Overall Win Rate"
          value={`${metrics.winRate.toFixed(1)}%`}
          sub={`Judged across all ${metrics.totalSignals} trades`}
          tone={metrics.winRate >= 50 ? 'emerald' : 'gold'}
        />
        <MetricBox
          label="Profit Factor"
          value={metrics.profitFactor.toFixed(2)}
          sub={`Avg Win $${metrics.avgWinDollars.toFixed(2)} / Loss $${metrics.avgLossDollars.toFixed(2)}`}
          tone={metrics.profitFactor >= 1.25 ? 'emerald' : 'gold'}
        />
        <MetricBox
          label="Last 10 Signals"
          value={`${metrics.last10Wins}W · ${metrics.last10Losses}L`}
          sub={`${metrics.last10WinRate.toFixed(0)}% recent · ${fmtMoney(metrics.last10NetPnl)}`}
          tone={metrics.last10NetPnl >= 0 ? 'emerald' : 'red'}
        />
      </div>

      {/* Balance Growth Curve + Session Breakdown */}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] gap-4">
        <div className="bg-[#11151D] border border-white/[0.08] rounded-lg p-4">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h2 className="font-display text-sm font-bold text-white">Balance Growth Curve</h2>
              <p className="text-[11px] text-slate-400">
                Realized balance progression from ${startingBalance.toLocaleString()}
              </p>
            </div>
            <div className="font-mono tabular-nums text-xs text-slate-400">
              High:{' '}
              <span className="text-emerald-400">
                ${equitySvg ? equitySvg.maxVal.toFixed(2) : startingBalance.toFixed(2)}
              </span>
            </div>
          </div>

          {equitySvg ? (
            <svg viewBox={`0 0 ${equitySvg.w} ${equitySvg.h}`} className="w-full h-[210px] overflow-visible">
              <defs>
                <linearGradient id="aurumEquityFill" x1="0" y1="0" x2="0" y2="1">
                  <stop
                    offset="0%"
                    stopColor={metrics.netProfit >= 0 ? '#10B981' : '#EF4444'}
                    stopOpacity="0.28"
                  />
                  <stop
                    offset="100%"
                    stopColor={metrics.netProfit >= 0 ? '#10B981' : '#EF4444'}
                    stopOpacity="0.01"
                  />
                </linearGradient>
              </defs>
              <line
                x1="14"
                x2={equitySvg.w - 14}
                y1={equitySvg.baseY}
                y2={equitySvg.baseY}
                stroke="rgba(255,255,255,0.16)"
                strokeDasharray="4 4"
                strokeWidth="1"
              />
              <path d={equitySvg.areaPath} fill="url(#aurumEquityFill)" />
              <path
                d={equitySvg.linePath}
                fill="none"
                stroke={metrics.netProfit >= 0 ? '#10B981' : '#EF4444'}
                strokeWidth="2.2"
              />
            </svg>
          ) : (
            <div className="h-[210px] flex items-center justify-center text-xs text-slate-500">
              Not enough completed signals to plot growth curve yet.
            </div>
          )}
        </div>

        <div className="bg-[#11151D] border border-white/[0.08] rounded-lg p-4">
          <h2 className="font-display text-sm font-bold text-white mb-1">
            Results by Market Session
          </h2>
          <p className="text-[11px] text-slate-400 mb-3">
            When Gold signals performed strongest (New York clock)
          </p>
          <div className="divide-y divide-white/[0.06] text-xs">
            {sessionStats.map((st) => (
              <div key={st.session} className="py-2.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-slate-200 font-medium truncate">{st.session}</div>
                  <div className="font-mono tabular-nums text-[11px] text-slate-500">
                    {st.trades} signals · {st.wins}W / {st.losses}L ({st.winRate.toFixed(0)}%)
                  </div>
                </div>
                <div
                  className={`font-mono tabular-nums font-semibold shrink-0 ${
                    st.netPnl > 0
                      ? 'text-emerald-400'
                      : st.netPnl < 0
                        ? 'text-red-400'
                        : 'text-slate-400'
                  }`}
                >
                  {fmtMoney(st.netPnl)}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Market Condition Performance Breakdown (Trending vs Ranging vs High Volatility) */}
      <MarketConditionPanel
        conditions={marketConditions}
        engineName={result.engineName}
        lookback={lookback}
        historySpanLabel={metrics.historySpanLabel}
        autoSwitchEnabled={autoSwitchEnabled}
      />

      {/* Full Searchable Signal History Table */}
      <div className="bg-[#11151D] border border-white/[0.08] rounded-lg overflow-hidden">
        <div className="px-4 py-3 bg-[#151A25] border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h2 className="font-display text-sm font-bold text-white">All Completed Signals</h2>
            <span className="font-mono tabular-nums text-xs text-slate-400">
              ({filteredSignals.length})
            </span>
          </div>

          <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2 w-full sm:w-auto">
            <div className="grid grid-cols-3 sm:flex items-center gap-0.5 p-0.5 bg-[#0B0E14] border border-white/[0.08] rounded-md">
              {(['ALL', 'WIN', 'LOSS'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setFilter(tab)}
                  className={`px-2.5 py-2 sm:py-1 min-h-[38px] sm:min-h-0 text-xs sm:text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                    filter === tab
                      ? 'bg-[#E5B94E] text-[#0B0E14] font-semibold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {tab === 'ALL' ? 'All' : tab === 'WIN' ? 'Won (TP)' : 'Lost (SL)'}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 sm:left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search Mon, BUY, reason..."
                className="w-full sm:w-52 pl-9 sm:pl-8 pr-3 py-2 sm:py-1 min-h-[42px] sm:min-h-0 bg-[#0B0E14] border border-white/[0.08] rounded-md text-base sm:text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-[#E5B94E]"
              />
            </div>
          </div>
        </div>

        {/* Dedicated Mobile Card List (Zero Horizontal Table Scrolling on Phones) */}
        <div className="md:hidden divide-y divide-white/[0.06]">
          {filteredSignals.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400">
              No matching signals found.
            </div>
          ) : (
            filteredSignals.slice(0, visibleRows).map((s) => {
              const isWin = s.outcome === 'WIN';
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onInspectSignalOnChart(s)}
                  className="w-full text-left px-3.5 py-3 active:bg-white/[0.04] transition-colors space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono text-xs text-slate-500">#{s.id}</span>
                      <span
                        className={`text-xs font-bold ${
                          isWin ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {isWin ? 'WON (TP)' : 'LOST (SL)'}
                      </span>
                      <span className="text-slate-600">·</span>
                      <span
                        className={`text-xs font-semibold ${
                          s.direction === 'BUY' ? 'text-emerald-300' : 'text-red-300'
                        }`}
                      >
                        {s.direction === 'BUY' ? 'BUY' : 'SELL'}
                      </span>
                    </div>
                    <span
                      className={`font-mono tabular-nums text-sm font-bold shrink-0 ${
                        s.pnlDollars >= 0 ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {fmtMoney(s.pnlDollars)}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2 font-mono tabular-nums text-xs">
                    <div>
                      <span className="font-sans text-[10px] text-slate-500 block">Entry</span>
                      <span className="text-slate-200">${s.entryPrice.toFixed(2)}</span>
                    </div>
                    <div>
                      <span className="font-sans text-[10px] text-emerald-400/80 block">Take Profit</span>
                      <span className="text-emerald-300">${s.tpPrice.toFixed(2)}</span>
                    </div>
                    <div>
                      <span className="font-sans text-[10px] text-red-400/80 block">Stop Loss</span>
                      <span className="text-red-300">${s.slPrice.toFixed(2)}</span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span className="font-mono tabular-nums">
                      {s.weekday} · {fmtDate(s.entryTime)}
                    </span>
                    <span className="text-[#E5B94E] font-medium">View Chart →</span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-white/[0.08] text-[11px] text-slate-400 bg-[#0D1119]">
                <th className="py-2.5 px-4 font-medium">#</th>
                <th className="py-2.5 px-3 font-medium">Day &amp; Time</th>
                <th className="py-2.5 px-3 font-medium">Signal</th>
                <th className="py-2.5 px-3 font-medium">Result</th>
                <th className="py-2.5 px-3 font-medium text-right">Entry</th>
                <th className="py-2.5 px-3 font-medium text-right">Take Profit</th>
                <th className="py-2.5 px-3 font-medium text-right">Stop Loss</th>
                <th className="py-2.5 px-3 font-medium text-right">Exit</th>
                <th className="py-2.5 px-3 font-medium text-right">Profit / Loss</th>
                <th className="py-2.5 px-4 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05] font-mono tabular-nums">
              {filteredSignals.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-8 text-center font-sans text-slate-400">
                    No matching signals found.
                  </td>
                </tr>
              ) : (
                filteredSignals.slice(0, visibleRows).map((s) => {
                  const isWin = s.outcome === 'WIN';
                  return (
                    <tr key={s.id} className="hover:bg-white/[0.03] transition-colors">
                      <td className="py-2.5 px-4 text-slate-500">#{s.id}</td>
                      <td className="py-2.5 px-3 text-slate-300 whitespace-nowrap">
                        {s.weekday} · {fmtDate(s.entryTime)}
                      </td>
                      <td
                        className={`py-2.5 px-3 font-sans font-semibold ${
                          s.direction === 'BUY' ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {s.direction === 'BUY' ? 'BUY GOLD' : 'SELL GOLD'}
                      </td>
                      <td
                        className={`py-2.5 px-3 font-sans font-bold ${
                          isWin ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {isWin ? 'WON (TP)' : 'LOST (SL)'}
                      </td>
                      <td className="py-2.5 px-3 text-right text-slate-200">
                        ${s.entryPrice.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-emerald-300">
                        ${s.tpPrice.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-red-300">
                        ${s.slPrice.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-slate-300">
                        ${s.exitPrice.toFixed(2)}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-semibold ${
                          s.pnlDollars >= 0 ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {fmtMoney(s.pnlDollars)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-sans">
                        <button
                          type="button"
                          onClick={() => onInspectSignalOnChart(s)}
                          className="text-[#E5B94E] hover:text-[#F5D88B] font-medium text-xs"
                        >
                          View Chart
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {filteredSignals.length > visibleRows && (
          <div className="px-4 py-3 bg-[#0D1119] border-t border-white/[0.08] flex items-center justify-between text-xs">
            <span className="text-slate-400 font-mono tabular-nums">
              Showing {visibleRows} of {filteredSignals.length} verified trades
            </span>
            <button
              type="button"
              onClick={() => setVisibleRows((prev) => prev + 150)}
              className="px-3.5 py-1.5 rounded-md font-medium text-[#E5B94E] bg-[#181E2B] hover:bg-[#222B3D] border border-white/[0.1] transition-colors"
            >
              Show Older Trades ({filteredSignals.length - visibleRows} more)
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

interface MetricBoxProps {
  label: string;
  value: string;
  sub: string;
  tone: 'emerald' | 'red' | 'gold';
}

const MetricBox: React.FC<MetricBoxProps> = ({ label, value, sub, tone }) => (
  <div className="bg-[#11151D] border border-white/[0.08] rounded-lg px-4 py-3">
    <div className="text-[11px] text-slate-400">{label}</div>
    <div
      className={`font-mono tabular-nums text-lg font-bold mt-0.5 ${
        tone === 'emerald'
          ? 'text-emerald-400'
          : tone === 'red'
            ? 'text-red-400'
            : 'text-[#F5D88B]'
      }`}
    >
      {value}
    </div>
    <div className="text-[11px] text-slate-500 mt-0.5 truncate">{sub}</div>
  </div>
);

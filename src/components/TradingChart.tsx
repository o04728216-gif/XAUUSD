import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftToLine,
  Calendar,
  Clock,
  Eye,
  EyeOff,
  Maximize2,
  Minimize2,
  RefreshCw,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  Candle,
  MarketDataInfo,
  SignalRecord,
  SignalRunResult,
  Timeframe,
  Weekday,
} from '../types/strategy';

interface TradingChartProps {
  candles: Candle[];
  result: SignalRunResult;
  timeframe: Timeframe;
  onChangeTimeframe: (tf: Timeframe) => void;
  marketInfo: MarketDataInfo;
  isLoadingData: boolean;
  onRefreshData: () => void;
  countdownText: string;
  focusBarIndex: number | null;
  onSelectSignal: (signal: SignalRecord) => void;
  selectedSignalId: number | null;
}

const TIMEFRAMES: { id: Timeframe; label: string }[] = [
  { id: '1m', label: '1m' },
  { id: '5m', label: '5m' },
  { id: '15m', label: '15m' },
  { id: '30m', label: '30m' },
  { id: '1h', label: '1H' },
  { id: '4h', label: '4H' },
  { id: '1d', label: '1D' },
];

const NY_PARTS_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

interface NyDateParts {
  key: string; // YYYY-MM-DD in America/New_York
  weekday: Weekday;
  monthShort: string;
  monthNum: number;
  dayNum: number;
  dayPadded: string;
  shortDate: string; // e.g. "Dec 2"
  hourPadded: string;
  minutePadded: string;
}

function getNyDateParts(ts: number): NyDateParts {
  const parts = NY_PARTS_FMT.formatToParts(new Date(ts));
  let year = '2026';
  let month = '01';
  let day = '01';
  let weekday: Weekday = 'Mon';
  let hour = '00';
  let minute = '00';

  for (const p of parts) {
    if (p.type === 'year') year = p.value;
    else if (p.type === 'month') month = p.value.padStart(2, '0');
    else if (p.type === 'day') day = p.value.padStart(2, '0');
    else if (p.type === 'weekday') weekday = p.value.slice(0, 3) as Weekday;
    else if (p.type === 'hour') hour = String(parseInt(p.value, 10) % 24).padStart(2, '0');
    else if (p.type === 'minute') minute = p.value.padStart(2, '0');
  }

  const monthNum = Math.max(1, Math.min(12, parseInt(month, 10) || 1));
  const dayNum = Math.max(1, Math.min(31, parseInt(day, 10) || 1));
  const monthShort = MONTH_NAMES[monthNum - 1];

  return {
    key: `${year}-${month}-${day}`,
    weekday,
    monthShort,
    monthNum,
    dayNum,
    dayPadded: day,
    shortDate: `${monthShort} ${dayNum}`,
    hourPadded: hour,
    minutePadded: minute,
  };
}

function getNyDateKey(ts: number): string {
  return getNyDateParts(ts).key;
}

function formatCandleTime(c: Candle, tf: Timeframe): string {
  const ny = getNyDateParts(c.time);
  if (tf === '1d') return `${ny.weekday} · ${ny.monthShort} ${ny.dayPadded}`;
  return `${ny.weekday} · ${ny.monthShort} ${ny.dayPadded}, ${ny.hourPadded}:${ny.minutePadded} NY`;
}

function friendlySession(s: Candle['session']): string {
  if (s === 'LONDON') return 'London Hours';
  if (s === 'NY_OPEN') return 'New York Open';
  if (s === 'NY_PM') return 'New York PM';
  if (s === 'ASIAN') return 'Asia Hours';
  return 'Quiet Hours';
}

function formatMoney(val: number): string {
  const abs = Math.abs(val);
  const sign = val >= 0 ? '+' : '-';
  if (abs < 100) return `${sign}$${abs.toFixed(2)}`;
  return `${sign}$${abs.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

export const TradingChart: React.FC<TradingChartProps> = ({
  candles,
  result,
  timeframe,
  onChangeTimeframe,
  marketInfo,
  isLoadingData,
  onRefreshData,
  countdownText,
  focusBarIndex,
  onSelectSignal,
  selectedSignalId,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [viewportSize, setViewportSize] = useState({ width: 920, height: 540 });
  const [visibleCount, setVisibleCount] = useState(110);
  const [endIndex, setEndIndex] = useState(() => candles.length - 1 + 28);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [hoverY, setHoverY] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef<{ x: number; startEndIndex: number } | null>(null);
  const touchStateRef = useRef<{
    mode: 'idle' | 'pan' | 'pinch' | 'scroll';
    startX: number;
    startY: number;
    startEndIndex: number;
    startPinchDist: number;
    startVisibleCount: number;
  }>({
    mode: 'idle',
    startX: 0,
    startY: 0,
    startEndIndex: 0,
    startPinchDist: 0,
    startVisibleCount: 110,
  });

  const [showPositions, setShowPositions] = useState(true);
  const [showTrendLines, setShowTrendLines] = useState(true);
  const [showNewsBands, setShowNewsBands] = useState(true);
  const [showOverlays, setShowOverlays] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [activeDayJump, setActiveDayJump] = useState<string>('ALL');

  const maxRightOffset = Math.max(24, Math.round(visibleCount * 0.65));
  const defaultRightPadding = Math.max(20, Math.round(visibleCount * 0.24));

  // Include ALL closed signals + any active live open signal so every signal in Last 10/History appears on chart
  const allChartSignals = useMemo(() => {
    return result.activeSignal ? [...result.signals, result.activeSignal] : result.signals;
  }, [result.signals, result.activeSignal]);

  const todayNy = useMemo(() => {
    const refTs = candles.length > 0 ? candles[candles.length - 1].time : Date.now();
    return getNyDateParts(refTs);
  }, [candles]);

  const todayNyKey = todayNy.key;
  const todayNyShort = todayNy.shortDate;

  // Exact NY calendar-date buckets (newest first for the dropdown; counts ALWAYS sum to the exact chart total)
  const { dateBucketsDesc, todaySignals } = useMemo(() => {
    const byDate = new Map<
      string,
      { key: string; weekday: Weekday; shortDate: string; isToday: boolean; signals: SignalRecord[] }
    >();

    for (const s of allChartSignals) {
      const ny = getNyDateParts(s.entryTime);
      let bucket = byDate.get(ny.key);
      if (!bucket) {
        bucket = {
          key: ny.key,
          weekday: ny.weekday,
          shortDate: ny.shortDate,
          isToday: ny.key === todayNyKey,
          signals: [],
        };
        byDate.set(ny.key, bucket);
      }
      bucket.signals.push(s);
    }

    // Always include Today's live NY date option even if 0 trades have fired today yet
    if (!byDate.has(todayNyKey)) {
      byDate.set(todayNyKey, {
        key: todayNyKey,
        weekday: todayNy.weekday,
        shortDate: todayNyShort,
        isToday: true,
        signals: [],
      });
    }

    const sortedDesc = Array.from(byDate.values()).sort((a, b) => b.key.localeCompare(a.key));
    const todaySigs = byDate.get(todayNyKey)?.signals ?? [];

    return {
      dateBucketsDesc: sortedDesc,
      todaySignals: todaySigs,
    };
  }, [allChartSignals, todayNyKey, todayNyShort, todayNy.weekday]);

  useEffect(() => {
    if (!isFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsFullscreen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullscreen]);

  // Jump chart when user selects a signal
  useEffect(() => {
    if (focusBarIndex !== null && candles.length > 0) {
      const targetEnd = Math.min(
        candles.length - 1 + maxRightOffset,
        Math.max(visibleCount - 1, focusBarIndex + Math.floor(visibleCount * 0.56))
      );
      setEndIndex(targetEnd);
    }
  }, [focusBarIndex, candles.length, visibleCount, maxRightOffset]);

  // Reset position cleanly AFTER new timeframe candles finish loading or strategy switches (not on 1-second live price ticks)
  const prevLoadedTfRef = useRef<Timeframe | null>(null);
  const prevEngineRef = useRef(result.engineId);
  useEffect(() => {
    if (
      candles.length > 0 &&
      marketInfo.isLive &&
      (prevLoadedTfRef.current !== marketInfo.timeframe || prevEngineRef.current !== result.engineId)
    ) {
      prevLoadedTfRef.current = marketInfo.timeframe;
      prevEngineRef.current = result.engineId;
      setEndIndex(candles.length - 1 + defaultRightPadding);
      setActiveDayJump('ALL');
    }
  }, [marketInfo.isLive, marketInfo.timeframe, result.engineId, candles.length, defaultRightPadding]);

  const initialPositionedRef = useRef(false);
  useEffect(() => {
    if (marketInfo.isLive && !initialPositionedRef.current && candles.length > 30) {
      initialPositionedRef.current = true;
      setEndIndex(candles.length - 1 + defaultRightPadding);
    }
  }, [marketInfo.isLive, candles.length, defaultRightPadding]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 100 && height > 100) {
          setViewportSize({ width: Math.floor(width), height: Math.floor(height) });
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [isFullscreen]);

  const viewEnd = Math.max(
    Math.min(candles.length - 1, 10),
    Math.min(candles.length - 1 + maxRightOffset, endIndex)
  );
  const viewStart = viewEnd - visibleCount + 1;
  const dataStart = Math.max(0, viewStart);
  const dataEnd = Math.min(candles.length - 1, viewEnd);

  const activeCandle = useMemo(() => {
    if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < candles.length) {
      return candles[hoverIdx];
    }
    return candles[Math.max(0, Math.min(candles.length - 1, dataEnd))] ?? candles[candles.length - 1];
  }, [hoverIdx, candles, dataEnd]);

  // Draw High-Contrast Candlesticks + Exact Physical Green (TP) & Red (SL) Boxes + Non-Overlapping Badges
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || candles.length === 0) return;

    const dpr = window.devicePixelRatio || 1;
    const { width, height } = viewportSize;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    const padTop = 22;
    const padBottom = 28;
    const padLeft = 10;
    const padRight = 84;
    const plotW = Math.max(100, width - padLeft - padRight);
    const plotH = Math.max(100, height - padTop - padBottom);

    ctx.fillStyle = '#0C1017';
    ctx.fillRect(0, 0, width, height);

    if (dataEnd < dataStart || dataStart >= candles.length) return;
    const visibleCandles = candles.slice(dataStart, dataEnd + 1);
    if (visibleCandles.length === 0) return;

    let minPrice = Infinity;
    let maxPrice = -Infinity;
    for (const c of visibleCandles) {
      if (c.low < minPrice) minPrice = c.low;
      if (c.high > maxPrice) maxPrice = c.high;
    }

    const visibleSignals = allChartSignals.filter(
      (s) => s.exitBar >= dataStart - 1 && s.entryBar <= dataEnd + 1
    );
    if (showPositions) {
      for (const s of visibleSignals) {
        minPrice = Math.min(minPrice, s.slPrice, s.tpPrice);
        maxPrice = Math.max(maxPrice, s.slPrice, s.tpPrice);
      }
    }

    const priceSpan = Math.max(maxPrice - minPrice, 1.5);
    minPrice -= priceSpan * 0.1;
    maxPrice += priceSpan * 0.12;
    const totalSpan = maxPrice - minPrice;

    const barStep = plotW / visibleCount;
    const candleW = Math.max(2, Math.min(16, barStep * 0.68));
    const idxToX = (idx: number) => padLeft + (idx - viewStart + 0.5) * barStep;
    const priceToY = (p: number) => padTop + ((maxPrice - p) / totalSpan) * plotH;

    // 1. Horizontal price grid & right price scale
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
    ctx.lineWidth = 1;
    ctx.font = '11px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    const gridSteps = 7;
    for (let g = 0; g <= gridSteps; g++) {
      const p = minPrice + (totalSpan * g) / gridSteps;
      const y = Math.round(priceToY(p)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(width - padRight, y);
      ctx.stroke();

      ctx.fillStyle = '#7C879D';
      ctx.fillText(p.toFixed(2), width - padRight + 8, y);
    }

    // 2. Day Separator lines with exact New York date (matching dropdown 1-for-1)
    for (let k = 1; k < visibleCandles.length; k++) {
      const prev = visibleCandles[k - 1];
      const curr = visibleCandles[k];
      const currNy = getNyDateParts(curr.time);
      const prevNy = getNyDateParts(prev.time);
      if (currNy.key !== prevNy.key) {
        const sx = Math.round(idxToX(curr.index) - barStep / 2) + 0.5;
        ctx.strokeStyle = 'rgba(229, 185, 78, 0.15)';
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(sx, padTop);
        ctx.lineTo(sx, height - padBottom);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = 'rgba(229, 185, 78, 0.68)';
        ctx.font = '600 10px "DM Sans", sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(`${currNy.weekday.toUpperCase()} ${currNy.shortDate.toUpperCase()}`, sx + 5, padTop + 10);
      }
    }

    // 3. News Spike Blackout highlight columns
    if (showNewsBands && (timeframe === '1m' || timeframe === '5m' || timeframe === '15m' || timeframe === '30m')) {
      for (let i = dataStart; i <= dataEnd; i++) {
        const c = candles[i];
        const ind = result.indicators[i];
        const x = idxToX(i) - barStep / 2;
        if (c.isNewsWindow) {
          ctx.fillStyle = 'rgba(245, 158, 11, 0.075)';
          ctx.fillRect(x, padTop, barStep + 0.5, plotH);
        } else if (ind?.volatilityBlocked) {
          ctx.fillStyle = 'rgba(168, 85, 247, 0.055)';
          ctx.fillRect(x, padTop, barStep + 0.5, plotH);
        }
      }
    }

    // 4. EXACT PHYSICAL TP (Green) & SL (Red) POSITION BOXES
    // Boxes ALWAYS span physically from the exact entry candle (entryBar) to the exact candle that hit TP/SL (exitBar)
    // and NEVER resize or shrink after a win.
    if (showPositions) {
      for (let idx = 0; idx < visibleSignals.length; idx++) {
        const s = visibleSignals[idx];
        const isSelected = selectedSignalId === s.id;
        const isOpen = s.outcome === 'OPEN';

        const rawXStart = idxToX(s.entryBar);
        const rawXEnd = isOpen
          ? idxToX(candles.length - 1) + barStep * 2
          : idxToX(s.exitBar);

        const isSameBarExit = !isOpen && s.exitBar <= s.entryBar;
        const halfBarW = Math.max(4, candleW * 0.65);

        const xStart = Math.max(padLeft, isSameBarExit ? rawXStart - halfBarW : rawXStart);
        const xEnd = Math.min(
          width - padRight,
          isSameBarExit ? rawXStart + halfBarW : rawXEnd
        );
        const boxW = Math.max(6, xEnd - xStart);

        const yEntry = priceToY(s.entryPrice);
        const yTp = priceToY(s.tpPrice);
        const ySl = priceToY(s.slPrice);

        // GREEN TAKE PROFIT ZONE (Entry -> TP)
        const tpTop = Math.min(yEntry, yTp);
        const tpH = Math.max(4, Math.abs(yTp - yEntry));
        ctx.fillStyle =
          isSelected || isOpen ? 'rgba(16, 185, 129, 0.34)' : 'rgba(16, 185, 129, 0.21)';
        ctx.fillRect(xStart, tpTop, boxW, tpH);
        ctx.strokeStyle =
          isSelected || isOpen ? 'rgba(52, 211, 153, 1)' : 'rgba(16, 185, 129, 0.8)';
        ctx.lineWidth = isSelected || isOpen ? 1.8 : 1.1;
        ctx.strokeRect(xStart, tpTop, boxW, tpH);

        // RED STOP LOSS ZONE (Entry -> SL)
        const slTop = Math.min(yEntry, ySl);
        const slH = Math.max(4, Math.abs(ySl - yEntry));
        ctx.fillStyle =
          isSelected || isOpen ? 'rgba(239, 68, 68, 0.34)' : 'rgba(239, 68, 68, 0.21)';
        ctx.fillRect(xStart, slTop, boxW, slH);
        ctx.strokeStyle =
          isSelected || isOpen ? 'rgba(248, 113, 113, 1)' : 'rgba(239, 68, 68, 0.8)';
        ctx.lineWidth = isSelected || isOpen ? 1.8 : 1.1;
        ctx.strokeRect(xStart, slTop, boxW, slH);

        // CRISP ENTRY HORIZONTAL DIVIDER
        ctx.strokeStyle = isOpen ? '#F5D88B' : '#E2E8F0';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(xStart, Math.round(yEntry) + 0.5);
        ctx.lineTo(xStart + boxW, Math.round(yEntry) + 0.5);
        ctx.stroke();

        // Inline TP & SL labels inside boxes when wide enough
        if (boxW >= 54) {
          ctx.font = '600 9.5px "JetBrains Mono", monospace';
          ctx.textAlign = 'left';
          if (tpH >= 15) {
            ctx.fillStyle = '#A7F3D0';
            const tpLabelY = s.direction === 'BUY' ? tpTop + 9 : tpTop + tpH - 8;
            ctx.fillText(`TP ${s.tpPrice.toFixed(2)}`, xStart + 4, tpLabelY);
          }
          if (slH >= 15) {
            ctx.fillStyle = '#FECACA';
            const slLabelY = s.direction === 'BUY' ? slTop + slH - 8 : slTop + 9;
            ctx.fillText(`SL ${s.slPrice.toFixed(2)}`, xStart + 4, slLabelY);
          }
        }
      }
    }

    // 5. Trend Line (EMA 200) & Daily Average Line (VWAP)
    if (showTrendLines) {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.36)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      visibleCandles.forEach((c, k) => {
        const ema = result.indicators[c.index]?.ema200 ?? c.close;
        const x = idxToX(c.index);
        const y = priceToY(ema);
        if (k === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();

      ctx.strokeStyle = 'rgba(229, 185, 78, 0.72)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      let prevDay = -1;
      visibleCandles.forEach((c, k) => {
        const vwap = result.indicators[c.index]?.vwap ?? c.close;
        const day = Math.floor(c.time / 86_400_000);
        const x = idxToX(c.index);
        const y = priceToY(vwap);
        if (k === 0 || day !== prevDay) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
        prevDay = day;
      });
      ctx.stroke();
    }

    // 6. Candlesticks (Drawn cleanly ON TOP of boxes so every wick touch on TP/SL is 100% visible!)
    for (const c of visibleCandles) {
      const x = idxToX(c.index);
      const isUp = c.close >= c.open;
      const bodyColor = isUp ? '#10B981' : '#EF4444';
      const wickColor = isUp ? '#34D399' : '#F87171';

      const yHigh = priceToY(c.high);
      const yLow = priceToY(c.low);
      const yOpen = priceToY(c.open);
      const yClose = priceToY(c.close);

      ctx.strokeStyle = wickColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, yHigh);
      ctx.lineTo(Math.round(x) + 0.5, yLow);
      ctx.stroke();

      const bTop = Math.min(yOpen, yClose);
      const bH = Math.max(1.2, Math.abs(yClose - yOpen));
      ctx.fillStyle = bodyColor;
      ctx.fillRect(x - candleW / 2, bTop, candleW, bH);
    }

    // 7. Entry & Physical Exit Touch Markers + Collision-Free Badges
    if (showPositions) {
      const placedBoxes: { x1: number; y1: number; x2: number; y2: number }[] = [];
      const placeBadge = (
        cx: number,
        cy: number,
        w: number,
        h: number,
        preferUp: boolean
      ): { x: number; y: number } => {
        const clampedX = Math.max(padLeft + w / 2 + 2, Math.min(width - padRight - w / 2 - 2, cx));
        let y = Math.max(padTop + h / 2 + 2, Math.min(height - padBottom - h / 2 - 2, cy));
        const step = preferUp ? -18 : 18;

        for (let attempt = 0; attempt < 5; attempt++) {
          const x1 = clampedX - w / 2 - 2;
          const x2 = clampedX + w / 2 + 2;
          const y1 = y - h / 2 - 1;
          const y2 = y + h / 2 + 1;
          const collides = placedBoxes.some(
            (b) => x1 < b.x2 && x2 > b.x1 && y1 < b.y2 && y2 > b.y1
          );
          if (!collides) {
            placedBoxes.push({ x1, y1, x2, y2 });
            return { x: clampedX, y };
          }
          y = Math.max(padTop + h / 2 + 2, Math.min(height - padBottom - h / 2 - 2, y + step));
        }
        placedBoxes.push({ x1: clampedX - w / 2, y1: y - h / 2, x2: clampedX + w / 2, y2: y + h / 2 });
        return { x: clampedX, y };
      };

      ctx.font = '600 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';

      for (const s of visibleSignals) {
        // Draw Entry Badge
        if (s.entryBar >= dataStart && s.entryBar <= dataEnd) {
          const ex = idxToX(s.entryBar);
          const ySl = priceToY(s.slPrice);
          const rawTagY = s.direction === 'BUY' ? ySl + 13 : ySl - 13;
          const tagText = `${s.direction} @ ${s.entryPrice.toFixed(2)}`;
          const textW = ctx.measureText(tagText).width + 10;
          const pos = placeBadge(ex, rawTagY, textW, 16, s.direction === 'SELL');

          ctx.fillStyle = s.direction === 'BUY' ? '#065F46' : '#991B1B';
          ctx.fillRect(pos.x - textW / 2, pos.y - 8, textW, 16);
          ctx.strokeStyle = s.direction === 'BUY' ? '#34D399' : '#F87171';
          ctx.lineWidth = 1;
          ctx.strokeRect(pos.x - textW / 2, pos.y - 8, textW, 16);
          ctx.fillStyle = '#FFFFFF';
          ctx.fillText(tagText, pos.x, pos.y + 0.5);
        }

        // Draw Physical TP/SL Exit Dot & WON/LOST Badge right at the exact touch point!
        if (s.exitBar >= dataStart && s.exitBar <= dataEnd) {
          const ox = idxToX(s.exitBar);
          const yExit = priceToY(s.exitPrice);

          ctx.beginPath();
          ctx.arc(ox, yExit, 4, 0, Math.PI * 2);
          ctx.fillStyle =
            s.outcome === 'WIN' ? '#10B981' : s.outcome === 'LOSS' ? '#EF4444' : '#E5B94E';
          ctx.fill();
          ctx.strokeStyle = '#0B0E14';
          ctx.lineWidth = 1.4;
          ctx.stroke();

          const isAbove =
            (s.direction === 'BUY' && s.outcome === 'WIN') ||
            (s.direction === 'SELL' && s.outcome === 'LOSS');
          const rawOutY = isAbove ? yExit - 14 : yExit + 14;
          const outTxt =
            s.outcome === 'OPEN'
              ? `LIVE ${formatMoney(s.pnlDollars)}`
              : s.outcome === 'WIN'
                ? `WON ${formatMoney(s.pnlDollars)}`
                : `LOST ${formatMoney(s.pnlDollars)}`;
          const tw = ctx.measureText(outTxt).width + 10;
          const outPos = placeBadge(ox, rawOutY, tw, 16, isAbove);

          ctx.fillStyle =
            s.outcome === 'WIN' ? '#059669' : s.outcome === 'LOSS' ? '#DC2626' : '#B45309';
          ctx.fillRect(outPos.x - tw / 2, outPos.y - 8, tw, 16);
          ctx.fillStyle = '#FFFFFF';
          ctx.fillText(outTxt, outPos.x, outPos.y + 0.5);
        }
      }
    }

    // 8. Bottom Time Axis
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath();
    ctx.moveTo(padLeft, height - padBottom + 0.5);
    ctx.lineTo(width, height - padBottom + 0.5);
    ctx.stroke();

    ctx.fillStyle = '#7C879D';
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    const labelEvery = Math.max(8, Math.floor(visibleCount / 7));
    for (let k = 0; k < visibleCandles.length; k += labelEvery) {
      const c = visibleCandles[k];
      const x = idxToX(c.index);
      const ny = getNyDateParts(c.time);
      const label =
        timeframe === '1d'
          ? `${ny.weekday} ${ny.monthNum}/${ny.dayNum}`
          : `${ny.weekday} ${ny.hourPadded}:${ny.minutePadded}`;
      ctx.fillText(label, x, height - 12);
    }

    // 9. Right Price Axis Border + LIVE Price Tag + LIVE NEXT CANDLE COUNTDOWN
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath();
    ctx.moveTo(width - padRight + 0.5, 0);
    ctx.lineTo(width - padRight + 0.5, height - padBottom);
    ctx.stroke();

    const latestBar = candles[candles.length - 1];
    if (latestBar) {
      const lastY = Math.max(padTop + 14, Math.min(height - padBottom - 26, priceToY(latestBar.close)));
      const isUp = latestBar.close >= latestBar.open;

      ctx.strokeStyle = isUp ? 'rgba(16, 185, 129, 0.55)' : 'rgba(239, 68, 68, 0.55)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(idxToX(latestBar.index), Math.round(lastY) + 0.5);
      ctx.lineTo(width - padRight, Math.round(lastY) + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);

      const tagColor = isUp ? '#059669' : '#DC2626';
      ctx.fillStyle = tagColor;
      ctx.fillRect(width - padRight + 1, lastY - 10, padRight - 3, 33);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '600 11px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(latestBar.close.toFixed(2), width - padRight + 7, lastY);
      ctx.fillStyle = 'rgba(255,255,255,0.88)';
      ctx.font = '500 10px "JetBrains Mono", monospace';
      ctx.fillText(countdownText, width - padRight + 7, lastY + 14);
    }

    // 10. Interactive Crosshair
    if (hoverIdx !== null && hoverIdx >= viewStart && hoverIdx <= viewEnd && hoverY !== null) {
      const cx = Math.round(idxToX(hoverIdx)) + 0.5;
      const cy = Math.round(Math.max(padTop, Math.min(height - padBottom, hoverY))) + 0.5;

      ctx.strokeStyle = 'rgba(229, 185, 78, 0.45)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(cx, padTop);
      ctx.lineTo(cx, height - padBottom);
      ctx.moveTo(padLeft, cy);
      ctx.lineTo(width - padRight, cy);
      ctx.stroke();
      ctx.setLineDash([]);

      const hoverPrice = maxPrice - ((cy - padTop) / plotH) * totalSpan;
      ctx.fillStyle = '#E5B94E';
      ctx.fillRect(width - padRight + 1, cy - 9, padRight - 3, 18);
      ctx.fillStyle = '#0B0E14';
      ctx.font = '600 11px "JetBrains Mono", monospace';
      ctx.fillText(hoverPrice.toFixed(2), width - padRight + 7, cy + 0.5);
    }
  }, [
    candles,
    allChartSignals,
    result,
    timeframe,
    countdownText,
    viewportSize,
    viewStart,
    viewEnd,
    dataStart,
    dataEnd,
    visibleCount,
    hoverIdx,
    hoverY,
    showPositions,
    showTrendLines,
    showNewsBands,
    selectedSignalId,
  ]);

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const plotW = Math.max(100, viewportSize.width - 94);

    if (isDragging && dragStartRef.current) {
      const dx = x - dragStartRef.current.x;
      const barStep = plotW / visibleCount;
      const deltaBars = Math.round(dx / barStep);
      const minEnd = Math.min(candles.length - 1, Math.max(12, Math.floor(visibleCount * 0.35)));
      const maxEnd = candles.length - 1 + maxRightOffset;
      const nextEnd = Math.max(minEnd, Math.min(maxEnd, dragStartRef.current.startEndIndex - deltaBars));
      setEndIndex(nextEnd);
      return;
    }

    const rel = Math.max(0, Math.min(1, (x - 10) / plotW));
    const idx = viewStart + Math.floor(rel * visibleCount);
    setHoverIdx(idx);
    setHoverY(y);
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setIsDragging(true);
    dragStartRef.current = { x: e.clientX - rect.left, startEndIndex: viewEnd };
  };

  const handleMouseUp = () => {
    setIsDragging(false);
    dragStartRef.current = null;
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const zoomFactor = e.deltaY > 0 ? 1.15 : 0.85;
    setVisibleCount((prev) => Math.max(32, Math.min(340, Math.round(prev * zoomFactor))));
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      touchStateRef.current = {
        mode: 'pinch',
        startX: (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left,
        startY: (e.touches[0].clientY + e.touches[1].clientY) / 2 - rect.top,
        startEndIndex: viewEnd,
        startPinchDist: Math.hypot(dx, dy) || 1,
        startVisibleCount: visibleCount,
      };
      return;
    }

    if (e.touches.length === 1) {
      const t = e.touches[0];
      const x = t.clientX - rect.left;
      const y = t.clientY - rect.top;
      touchStateRef.current = {
        mode: 'idle',
        startX: x,
        startY: y,
        startEndIndex: viewEnd,
        startPinchDist: 0,
        startVisibleCount: visibleCount,
      };
      // Inspect tapped candle immediately on touch
      const plotW = Math.max(100, viewportSize.width - 94);
      const rel = Math.max(0, Math.min(1, (x - 10) / plotW));
      setHoverIdx(viewStart + Math.floor(rel * visibleCount));
      setHoverY(y);
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLCanvasElement>) => {
    const st = touchStateRef.current;
    const rect = e.currentTarget.getBoundingClientRect();

    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy) || 1;
      if (st.mode !== 'pinch') {
        st.mode = 'pinch';
        st.startPinchDist = dist;
        st.startVisibleCount = visibleCount;
      }
      const scale = st.startPinchDist / dist;
      setVisibleCount(Math.max(28, Math.min(340, Math.round(st.startVisibleCount * scale))));
      return;
    }

    if (e.touches.length === 1) {
      const t = e.touches[0];
      const x = t.clientX - rect.left;
      const y = t.clientY - rect.top;
      const dx = x - st.startX;
      const dy = y - st.startY;

      if (st.mode === 'idle' && (Math.abs(dx) > 6 || Math.abs(dy) > 6)) {
        // Horizontal swipe pans the chart; vertical swipe lets the user scroll the page naturally
        st.mode = Math.abs(dx) >= Math.abs(dy) * 0.9 ? 'pan' : 'scroll';
      }

      if (st.mode === 'pan') {
        const plotW = Math.max(100, viewportSize.width - 94);
        const barStep = plotW / visibleCount;
        const deltaBars = Math.round(dx / barStep);
        const minEnd = Math.min(candles.length - 1, Math.max(12, Math.floor(visibleCount * 0.35)));
        const maxEnd = candles.length - 1 + maxRightOffset;
        setEndIndex(Math.max(minEnd, Math.min(maxEnd, st.startEndIndex - deltaBars)));
      }
    }
  };

  const handleTouchEnd = () => {
    touchStateRef.current.mode = 'idle';
  };

  const zoomIn = () => setVisibleCount((prev) => Math.max(32, Math.round(prev * 0.78)));
  const zoomOut = () => setVisibleCount((prev) => Math.min(340, Math.round(prev * 1.28)));

  const shiftCandlesAwayFromRight = () => {
    const clearOffset = Math.max(32, Math.round(visibleCount * 0.44));
    setEndIndex(candles.length - 1 + clearOffset);
  };

  const resetView = () => {
    setHoverIdx(null);
    setHoverY(null);
    setVisibleCount(110);
    setEndIndex(candles.length - 1 + defaultRightPadding);
    setActiveDayJump('ALL');
  };

  const jumpToDateKey = (dateKey: string) => {
    setHoverIdx(null);
    setHoverY(null);
    if (dateKey === 'ALL') {
      resetView();
      return;
    }
    setActiveDayJump(dateKey);

    if (dateKey === todayNyKey) {
      setEndIndex(candles.length - 1 + defaultRightPadding);
      return;
    }

    // Locate the exact NY calendar day bounds [firstBarOfDay, lastBarOfDay] in candles
    let firstBarOfDay = -1;
    let lastBarOfDay = -1;
    for (let i = 0; i < candles.length; i++) {
      if (getNyDateKey(candles[i].time) === dateKey) {
        if (firstBarOfDay === -1) firstBarOfDay = i;
        lastBarOfDay = i;
      }
    }

    const bucket = dateBucketsDesc.find((b) => b.key === dateKey);
    if (bucket && bucket.signals.length > 0) {
      const lastSig = bucket.signals[bucket.signals.length - 1];
      // Verify exact candle index by timestamp so a live refresh can NEVER offset by even 1 bar
      let targetBar = lastSig.entryBar;
      if (candles[targetBar]?.time !== lastSig.entryTime) {
        const matchedIdx = candles.findIndex((c) => c.time === lastSig.entryTime);
        if (matchedIdx >= 0) targetBar = matchedIdx;
      }

      // Keep the rightmost visible candle (HUD main candle date) strictly ON this exact NY date!
      const rawEnd = targetBar + Math.floor(visibleCount * 0.35);
      if (firstBarOfDay >= 0 && lastBarOfDay >= firstBarOfDay) {
        const clampedEnd = Math.max(firstBarOfDay, Math.min(lastBarOfDay, rawEnd));
        setEndIndex(clampedEnd);
      } else {
        setEndIndex(Math.min(candles.length - 1, rawEnd));
      }
      return;
    }

    if (lastBarOfDay >= 0) {
      setEndIndex(lastBarOfDay);
      return;
    }
    resetView();
  };

  const { metrics, last10Signals } = result;
  const latestPrice = candles[candles.length - 1]?.close;

  return (
    <div
      className={`flex flex-col bg-[#0C1017] border border-white/[0.08] overflow-hidden ${
        isFullscreen ? 'fixed inset-0 z-50 rounded-none border-0 h-screen w-screen' : 'rounded-lg'
      }`}
    >
      {/* Toolbar Row 1: Live Gold Price, Countdown, 7 Timeframes & Full Screen */}
      <div className="flex flex-col lg:flex-row lg:flex-wrap lg:items-center lg:justify-between gap-2 px-3 sm:px-4 py-2.5 bg-[#11151D] border-b border-white/[0.08]">
        <div className="flex flex-wrap items-center justify-between lg:justify-start gap-2 sm:gap-3 text-xs min-w-0">
          <div className="flex items-center gap-2 whitespace-nowrap">
            <span className="font-display font-bold text-sm text-white">XAU/USD</span>
            {latestPrice !== undefined && (
              <span
                className="font-mono tabular-nums text-sm font-semibold text-[#F5D88B]"
                title="Live spot market price of 1 troy ounce of Gold in US Dollars"
              >
                ${latestPrice.toFixed(2)}
                <span className="font-sans text-[10px] font-normal text-slate-400 ml-1">/ oz</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 font-mono tabular-nums text-xs text-slate-200 whitespace-nowrap">
            <Clock className="w-3.5 h-3.5 text-[#E5B94E]" />
            <span className="hidden sm:inline font-sans text-[11px] text-slate-400">Next candle:</span>
            <span className="font-semibold text-white">{countdownText}</span>
            <button
              type="button"
              onClick={onRefreshData}
              disabled={isLoadingData}
              title="Refresh live gold candles"
              aria-label="Refresh live gold candles"
              className="p-2 sm:p-1.5 min-h-[36px] min-w-[36px] sm:min-h-0 sm:min-w-0 flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/[0.06] rounded transition-colors disabled:opacity-40"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingData ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <div className="w-full sm:w-auto flex items-center gap-0.5 p-0.5 bg-[#0B0E14] border border-white/[0.08] rounded-md overflow-x-auto no-scrollbar">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf.id}
                type="button"
                onClick={() => onChangeTimeframe(tf.id)}
                className={`flex-1 sm:flex-initial px-2.5 sm:px-2 py-2 sm:py-1 min-h-[36px] sm:min-h-0 text-xs sm:text-[11px] font-mono font-medium rounded transition-colors whitespace-nowrap ${
                  timeframe === tf.id
                    ? 'bg-[#E5B94E] text-[#0B0E14] font-semibold'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {tf.label}
              </button>
            ))}
          </div>
        </div>

        {/* Right Controls (Clean Horizontal Swipeable Strip on Mobile) */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5 lg:pb-0 shrink-0">
          <button
            type="button"
            onClick={() => setShowPositions((v) => !v)}
            className={`px-2.5 py-2 sm:py-1 min-h-[36px] sm:min-h-0 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              showPositions
                ? 'bg-emerald-500/20 text-emerald-300'
                : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]'
            }`}
          >
            TP/SL Boxes
          </button>
          <button
            type="button"
            onClick={() => setShowTrendLines((v) => !v)}
            className={`px-2.5 py-2 sm:py-1 min-h-[36px] sm:min-h-0 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              showTrendLines
                ? 'bg-[#E5B94E]/15 text-[#F5D88B]'
                : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]'
            }`}
          >
            Trend Line
          </button>
          <button
            type="button"
            onClick={() => setShowNewsBands((v) => !v)}
            className={`px-2.5 py-2 sm:py-1 min-h-[36px] sm:min-h-0 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              showNewsBands
                ? 'bg-[#E5B94E]/15 text-[#F5D88B]'
                : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]'
            }`}
          >
            News Hours
          </button>

          <span className="w-px h-4 bg-white/10 mx-0.5 shrink-0" aria-hidden="true" />

          <button
            type="button"
            onClick={shiftCandlesAwayFromRight}
            title="Shift candles left for extra right-side room"
            className="flex items-center gap-1 px-2.5 py-2 sm:py-1 min-h-[36px] sm:min-h-0 text-xs font-medium text-slate-200 bg-[#181F2E] hover:bg-[#232D42] rounded transition-colors whitespace-nowrap shrink-0"
          >
            <ArrowLeftToLine className="w-3.5 h-3.5 text-[#E5B94E]" />
            <span>Shift Left</span>
          </button>

          <button
            type="button"
            onClick={() => setShowOverlays((v) => !v)}
            className="flex items-center gap-1 px-2.5 py-2 sm:py-1 min-h-[36px] sm:min-h-0 text-xs font-medium text-slate-300 hover:text-white hover:bg-white/[0.06] rounded transition-colors whitespace-nowrap shrink-0"
          >
            {showOverlays ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            <span>{showOverlays ? 'Hide HUD' : 'HUD'}</span>
          </button>

          <button
            type="button"
            onClick={zoomIn}
            aria-label="Zoom in"
            className="p-2 sm:p-1.5 min-h-[36px] min-w-[36px] sm:min-h-0 sm:min-w-0 flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/[0.06] rounded transition-colors shrink-0"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={zoomOut}
            aria-label="Zoom out"
            className="p-2 sm:p-1.5 min-h-[36px] min-w-[36px] sm:min-h-0 sm:min-w-0 flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/[0.06] rounded transition-colors shrink-0"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={resetView}
            aria-label="Reset chart view"
            className="p-2 sm:p-1.5 min-h-[36px] min-w-[36px] sm:min-h-0 sm:min-w-0 flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/[0.06] rounded transition-colors shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setIsFullscreen((v) => !v)}
            className="flex items-center gap-1.5 px-3 py-2 sm:py-1 min-h-[36px] sm:min-h-0 text-xs font-semibold text-[#0B0E14] bg-[#E5B94E] hover:bg-[#F0C968] rounded transition-colors whitespace-nowrap ml-0.5 shrink-0"
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            <span>{isFullscreen ? 'Exit' : 'Full Screen'}</span>
          </button>
        </div>
      </div>

      {/* Toolbar Row 2: Compact NY-Date Dropdown + Today Quick Jump */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 sm:py-1.5 bg-[#0F131C] border-b border-white/[0.06] text-[11px]">
        <div className="flex items-center gap-2 w-full lg:w-auto">
          <div className="relative flex items-center flex-1 sm:flex-none min-w-0">
            <Calendar className="w-3.5 h-3.5 text-[#E5B94E] absolute left-2.5 pointer-events-none" />
            <select
              aria-label="Jump to trading date"
              value={activeDayJump}
              onChange={(e) => jumpToDateKey(e.target.value)}
              className="w-full sm:w-auto pl-8 pr-7 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 bg-[#141A26] hover:bg-[#192130] border border-white/[0.1] rounded-md text-xs sm:text-[11px] font-mono tabular-nums text-white focus:outline-none focus:border-[#E5B94E] cursor-pointer"
            >
              <option value="ALL">
                Latest · All {allChartSignals.length} Trades ({metrics.historySpanLabel} NY)
              </option>
              {dateBucketsDesc.map((b) => {
                const tradeWord = b.signals.length === 1 ? 'trade' : 'trades';
                const label = b.isToday
                  ? `Today · ${b.weekday} ${b.shortDate} (${b.signals.length} ${tradeWord})`
                  : b.weekday === 'Sun'
                    ? `${b.weekday} ${b.shortDate} · 6pm Open (${b.signals.length} ${tradeWord})`
                    : `${b.weekday} ${b.shortDate} (${b.signals.length} ${tradeWord})`;
                return (
                  <option key={b.key} value={b.key}>
                    {label}
                  </option>
                );
              })}
            </select>
          </div>

          <button
            type="button"
            onClick={() => jumpToDateKey(todayNyKey)}
            className={`px-3 sm:px-2.5 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 rounded-md font-mono tabular-nums text-xs sm:text-[11px] transition-colors whitespace-nowrap shrink-0 ${
              activeDayJump === todayNyKey
                ? 'bg-[#E5B94E] text-[#0B0E14] font-semibold'
                : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/25 font-medium'
            }`}
          >
            Today ({todaySignals.length})
          </button>
        </div>

        <div className="hidden sm:flex items-center gap-2 text-[11px]">
          <span className={marketInfo.isLive ? 'text-emerald-400' : 'text-amber-400'}>
            {isLoadingData ? 'Updating...' : marketInfo.source}
          </span>
          <span className="text-slate-600">·</span>
          <span className="text-slate-400">Strict TP/SL Touch: Only WON when candle hits Green TP</span>
        </div>
      </div>

      {/* Main Interactive Canvas Viewport (Touch-Pan + Pinch-Zoom Enabled!) */}
      <div
        ref={containerRef}
        className={`relative w-full select-none overflow-hidden ${
          isFullscreen ? 'flex-1' : 'h-[340px] sm:h-[440px] lg:h-[550px]'
        }`}
      >
        <canvas
          ref={canvasRef}
          onMouseMove={handleMouseMove}
          onMouseDown={handleMouseDown}
          onMouseUp={handleMouseUp}
          onMouseLeave={() => {
            setHoverIdx(null);
            setHoverY(null);
            handleMouseUp();
          }}
          onWheel={handleWheel}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onTouchCancel={handleTouchEnd}
          style={{ touchAction: 'pan-y' }}
          className={`block w-full h-full ${isDragging ? 'cursor-grabbing' : 'cursor-crosshair'}`}
        />

        {/* Top-Left Hover/Tap Candle Readout */}
        {activeCandle && (
          <div className="pointer-events-none absolute top-2 sm:top-3 left-2 sm:left-3 right-[78px] sm:right-auto flex flex-wrap items-center gap-x-2 gap-y-0.5 sm:gap-2.5 text-[10px] sm:text-[11px] bg-[#0B0E14]/84 backdrop-blur-xs px-2 sm:px-3 py-1 sm:py-1.5 rounded border border-white/[0.08] font-mono tabular-nums text-slate-300">
            <span className="font-sans text-slate-400">{formatCandleTime(activeCandle, timeframe)}</span>
            <span>O {activeCandle.open.toFixed(2)}</span>
            <span className="hidden xs:inline sm:inline">H {activeCandle.high.toFixed(2)}</span>
            <span className="hidden xs:inline sm:inline">L {activeCandle.low.toFixed(2)}</span>
            <span
              className={
                activeCandle.close >= activeCandle.open
                  ? 'text-emerald-400 font-semibold'
                  : 'text-red-400 font-semibold'
              }
            >
              C {activeCandle.close.toFixed(2)}
            </span>
            <span className="hidden sm:inline font-sans text-slate-400">· {friendlySession(activeCandle.session)}</span>
          </div>
        )}

        {/* Bottom-Left Scroll/Touch Hint */}
        <div className="pointer-events-none absolute bottom-8 sm:bottom-9 left-2 sm:left-3 text-[10px] sm:text-[11px] text-slate-400 bg-[#0B0E14]/78 px-2 sm:px-2.5 py-1 rounded border border-white/[0.07]">
          <span className="sm:hidden">Swipe left/right to pan · Pinch to zoom</span>
          <span className="hidden sm:inline">Drag left/right to scroll Mon–Fri green TP &amp; red SL boxes · Scroll wheel to zoom</span>
        </div>

        {/* Optional On-Chart HUD Overlays */}
        {(showOverlays || isFullscreen) && (
          <>
            <div className="absolute top-3 right-[90px] w-[196px] bg-[#0B0E14]/92 backdrop-blur-sm border border-white/[0.14] rounded overflow-hidden shadow-lg text-[11px] font-mono tabular-nums">
              <div className="px-2.5 py-1.5 bg-[#161C29] border-b border-white/[0.1] font-sans font-semibold text-slate-200 flex items-center justify-between">
                <span>Overall Stats</span>
                <span className="text-[10px] font-mono text-slate-400">{metrics.totalSignals} trades</span>
              </div>
              <div className="divide-y divide-white/[0.06]">
                <div className="flex justify-between px-2.5 py-1 bg-emerald-950/55 text-emerald-200">
                  <span>All Won (TP)</span>
                  <span className="font-semibold">{metrics.wins}</span>
                </div>
                <div className="flex justify-between px-2.5 py-1 bg-red-950/55 text-red-200">
                  <span>All Lost (SL)</span>
                  <span className="font-semibold">{metrics.losses}</span>
                </div>
                <div className="flex justify-between px-2.5 py-1 bg-sky-950/55 text-sky-200">
                  <span>Overall Win Rate</span>
                  <span className="font-semibold">{metrics.winRate.toFixed(1)}%</span>
                </div>
                <div
                  className={`flex justify-between px-2.5 py-1 ${
                    metrics.netProfit >= 0
                      ? 'bg-emerald-900/35 text-emerald-200'
                      : 'bg-red-900/35 text-red-200'
                  }`}
                >
                  <span>Money Made</span>
                  <span className="font-semibold">{formatMoney(metrics.netProfit)}</span>
                </div>
                <div className="flex justify-between px-2.5 py-1 bg-[#12161F]/90 text-[#F5D88B]">
                  <span>Balance</span>
                  <span className="font-semibold">${metrics.finalEquity.toFixed(2)}</span>
                </div>
              </div>
            </div>

            <div className="absolute bottom-[36px] right-[90px] w-[196px] bg-[#0B0E14]/92 backdrop-blur-sm border border-white/[0.14] rounded overflow-hidden shadow-lg text-[11px] font-mono tabular-nums">
              <div className="px-2.5 py-1.5 bg-[#161C29] border-b border-white/[0.1] font-sans font-semibold text-slate-200 flex items-center justify-between">
                <span>Last 10 Signals</span>
                <span className="text-[10px] font-sans text-emerald-300">
                  {metrics.last10Wins}W · {metrics.last10Losses}L
                </span>
              </div>
              <div className="divide-y divide-white/[0.05] max-h-[196px] overflow-y-auto">
                {last10Signals.map((s) => {
                  const isWin = s.outcome === 'WIN';
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => onSelectSignal(s)}
                      className={`w-full flex items-center justify-between px-2.5 py-1 text-left transition-colors ${
                        isWin
                          ? 'bg-emerald-950/45 hover:bg-emerald-900/55 text-emerald-200'
                          : 'bg-red-950/45 hover:bg-red-900/55 text-red-200'
                      }`}
                    >
                      <span className="font-semibold">
                        {isWin ? 'WON' : 'LOST'} · {s.direction}
                      </span>
                      <span>{formatMoney(s.pnlDollars)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

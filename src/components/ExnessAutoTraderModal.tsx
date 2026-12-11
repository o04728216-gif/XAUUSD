import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  OctagonAlert,
  Play,
  PlugZap,
  RotateCcw,
  Send,
  ShieldCheck,
  Square,
  X,
} from 'lucide-react';
import type { RrMode, SignalRecord, Timeframe } from '../types/strategy';
import { calculateEquityRiskLots } from '../engine/signalEngine';

export type ExecutionMode = 'live_exness' | 'practice';
export type BridgeMode = 'ea_bridge' | 'docker_sidecar' | 'practice' | 'waiting_ea';

export interface BrokerLiveQuote {
  symbol: string;
  bid: number;
  ask: number;
  updatedAt: number;
}

export interface BrokerAccountInfo {
  balance: number;
  equity: number;
  freeMargin: number;
  currency: string;
  leverage: number;
  broker: string;
  server: string;
  platform: 'mt5' | 'mt4';
  connected: boolean;
  isPractice?: boolean;
  updatedAt: number;
}

export interface OpenPositionInfo {
  ticket: string;
  symbol: string;
  direction: 'BUY' | 'SELL';
  lots: number;
  entryPrice: number;
  currentPrice: number;
  tpPrice: number;
  slPrice: number;
  floatingPnl: number;
  openedAt: number;
  engineName: string;
  timeframe: Timeframe;
  isPractice: boolean;
}

export interface ExecutionLogEntry {
  id: number;
  time: number;
  signalId: number;
  timeframe: Timeframe;
  direction: 'BUY' | 'SELL';
  symbol: string;
  lots: number;
  entryPrice: number;
  tpPrice: number;
  slPrice: number;
  trigger: 'AUTO' | 'MANUAL_PUSH';
  status: 'EXECUTED' | 'SKIPPED' | 'FAILED';
  orderId?: string;
  isPractice?: boolean;
  message: string;
}

export interface AutoTraderStatus {
  executionMode: ExecutionMode;
  bridgeMode?: BridgeMode;
  armed: boolean;
  connected: boolean;
  connectionLabel: string;
  passcodeRequired: boolean;
  hasExnessCreds: boolean;
  persistedOnDisk?: boolean;
  eaConnected?: boolean;
  eaLastSeenAt?: number | null;
  eaTradeAllowed?: boolean;
  eaQuote?: BrokerLiveQuote | null;
  eaBridgeKeyPreview?: string;
  sidecarConfigured?: boolean;
  maskedLogin: string;
  server: string;
  platform: 'mt5' | 'mt4';
  symbol: string;
  lotMode: 'strategy' | 'fixed';
  fixedLots: number;
  maxLots: number;
  maxOpenPositions: number;
  maxDailyTrades: number; // 0 = Unlimited
  dailyTradesCount: number;
  practiceStartingBalance: number;
  openPositions: OpenPositionInfo[];
  accountInfo: BrokerAccountInfo | null;
  lastError: string | null;
  executions: ExecutionLogEntry[];
  timeframe: Timeframe;
  rrMode: RrMode;
  engineId: string;
  resolvedEngineName: string;
  startingBalance?: number;
  riskPercent?: number;
  lotSizingMode?: 'auto_risk' | 'manual_lot';
  manualLotSize?: number;
  skipNewsSpikes?: boolean;
  autoCompound?: boolean;
  autoSwitchTimeframe?: boolean;
  minConfidence?: number;
  workerRunning: boolean;
  lastCheckedAt: number | null;
  lastPrice: number | null;
}

export interface ExnessFormState {
  executionMode: ExecutionMode;
  server: string;
  login: string;
  password: string;
  symbol: string;
  lotMode: 'strategy' | 'fixed';
  fixedLots: number;
  maxLots: number;
  maxOpenPositions: number;
  maxDailyTrades: number;
  practiceStartingBalance: number;
  adminPasscode: string;
}

interface ExnessAutoTraderModalProps {
  isOpen: boolean;
  onClose: () => void;
  form: ExnessFormState;
  onChangeForm: (next: ExnessFormState) => void;
  status: AutoTraderStatus;
  currentTimeframe: Timeframe;
  currentRrMode: RrMode;
  currentEngineName: string;
  autoSwitchTimeframe: boolean;
  onToggleAutoSwitch: (enabled: boolean) => void;
  minConfidence: number;
  onChangeMinConfidence: (val: number) => void;
  latestSignal: SignalRecord | null;
  riskPercent: number;
  lotSizingMode: 'auto_risk' | 'manual_lot';
  manualLotSize: number;
  startingBalance: number;
  onSwitchMode: (mode: ExecutionMode) => Promise<{ ok: boolean; error?: string }>;
  onConfirmConnection: () => Promise<{ ok: boolean; message?: string; error?: string }>;
  onDownloadEa: (platform: 'mt5' | 'mt4') => Promise<{ ok: boolean; error?: string }>;
  onRotateBridgeKey: () => Promise<{ ok: boolean; message?: string; error?: string }>;
  onManualPushTrade: (sig: SignalRecord) => Promise<{ ok: boolean; message?: string; error?: string }>;
  onClosePosition: (ticket: string) => Promise<{ ok: boolean; message?: string; error?: string }>;
  onResetPractice: (startingBalance: number) => Promise<{ ok: boolean; message?: string; error?: string }>;
  onArmAutoTrader: () => Promise<{ ok: boolean; error?: string }>;
  onDisarmAutoTrader: () => Promise<{ ok: boolean; error?: string }>;
  onKillSwitch: (closePositions: boolean) => Promise<{ ok: boolean; message?: string; error?: string }>;
}

const COMMON_EXNESS_SERVERS = [
  'Exness-MT5Trial10',
  'Exness-MT5Trial9',
  'Exness-MT5Trial8',
  'Exness-MT5Trial7',
  'Exness-MT5Real14',
  'Exness-MT5Real15',
  'Exness-MT5Real16',
  'Exness-MT4Trial',
  'Exness-MT4Real',
];

const GOLD_SYMBOLS = [
  { value: 'XAUUSDm', label: 'XAUUSDm (Standard)' },
  { value: 'XAUUSD', label: 'XAUUSD (Raw / Pro)' },
  { value: 'XAUUSDc', label: 'XAUUSDc (Cent)' },
];

const PRACTICE_BALANCES = [100, 1000, 10000];

export const ExnessAutoTraderModal: React.FC<ExnessAutoTraderModalProps> = ({
  isOpen,
  onClose,
  form,
  onChangeForm,
  status,
  currentTimeframe,
  currentRrMode,
  currentEngineName,
  autoSwitchTimeframe,
  onToggleAutoSwitch,
  minConfidence,
  onChangeMinConfidence,
  latestSignal,
  riskPercent,
  lotSizingMode,
  manualLotSize,
  startingBalance,
  onSwitchMode,
  onConfirmConnection,
  onDownloadEa,
  onRotateBridgeKey,
  onManualPushTrade,
  onClosePosition,
  onResetPractice,
  onArmAutoTrader,
  onDisarmAutoTrader,
  onKillSwitch,
}) => {
  const [showPassword, setShowPassword] = useState(false);
  const [showEaOption, setShowEaOption] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [busyAction, setBusyAction] = useState<
    'mode' | 'confirm' | 'download' | 'rotate' | 'push' | 'arm' | 'disarm' | 'kill' | 'close' | 'reset' | null
  >(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  if (!isOpen) return null;

  const isBusy = busyAction !== null;
  const isPractice = form.executionMode === 'practice';
  const appOrigin = typeof window !== 'undefined' ? window.location.origin : '';

  const handleCopyUrl = async () => {
    if (!appOrigin) return;
    try {
      await navigator.clipboard.writeText(appOrigin);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // Ignore clipboard permission fallback
    }
  };

  const handleDownload = async (platform: 'mt5' | 'mt4') => {
    setBusyAction('download');
    setFeedback(null);
    const res = await onDownloadEa(platform);
    setBusyAction(null);
    setFeedback({
      ok: res.ok,
      text: res.ok
        ? `Downloaded AurumExnessBridge.${platform === 'mt4' ? 'mq4' : 'mq5'} with your App URL & Bridge Key pre-filled! Drop it in ${platform.toUpperCase()} Experts folder to connect forever.`
        : res.error ?? 'Could not download connector file.',
    });
  };

  const handleRotateKey = async () => {
    setBusyAction('rotate');
    setFeedback(null);
    const res = await onRotateBridgeKey();
    setBusyAction(null);
    setFeedback({
      ok: res.ok,
      text: res.ok
        ? res.message ?? 'Bridge key rotated. Re-download the EA file.'
        : res.error ?? 'Could not rotate bridge key.',
    });
  };

  const handleModeChange = async (nextMode: ExecutionMode) => {
    onChangeForm({ ...form, executionMode: nextMode });
    setBusyAction('mode');
    setFeedback(null);
    const res = await onSwitchMode(nextMode);
    setBusyAction(null);
    if (!res.ok && res.error) {
      setFeedback({ ok: false, text: res.error });
    }
  };

  const handleConfirm = async () => {
    setBusyAction('confirm');
    setFeedback(null);
    const res = await onConfirmConnection();
    setBusyAction(null);
    setFeedback({
      ok: res.ok,
      text: res.ok
        ? res.message ?? 'Connected to your Exness account!'
        : res.error ?? 'Waiting for MetaTrader 5 EA heartbeat.',
    });
  };

  const handlePushNow = async () => {
    if (!latestSignal) return;
    setBusyAction('push');
    setFeedback(null);
    const res = await onManualPushTrade(latestSignal);
    setBusyAction(null);
    setFeedback({
      ok: res.ok,
      text: res.ok
        ? res.message ?? 'Trade placed with TP & SL!'
        : res.error ?? 'Could not place trade.',
    });
  };

  const handleCloseTicket = async (ticket: string) => {
    setBusyAction('close');
    setFeedback(null);
    const res = await onClosePosition(ticket);
    setBusyAction(null);
    setFeedback({
      ok: res.ok,
      text: res.message ?? res.error ?? 'Closed position.',
    });
  };

  const handleResetPracticeBal = async (bal: number) => {
    onChangeForm({ ...form, practiceStartingBalance: bal });
    setBusyAction('reset');
    setFeedback(null);
    const res = await onResetPractice(bal);
    setBusyAction(null);
    setFeedback({
      ok: res.ok,
      text: res.message ?? res.error ?? 'Practice balance updated.',
    });
  };

  const handleArm = async () => {
    setBusyAction('arm');
    setFeedback(null);
    const res = await onArmAutoTrader();
    setBusyAction(null);
    setFeedback({
      ok: res.ok,
      text: res.ok
        ? `${isPractice ? 'Practice' : 'Exness'} Auto-Trade is ON for ${currentTimeframe.toUpperCase()} (${currentEngineName}). Every new zero-repaint signal will open with TP & SL automatically.`
        : res.error ?? 'Could not turn on Auto-Trade.',
    });
  };

  const handleDisarm = async () => {
    setBusyAction('disarm');
    setFeedback(null);
    const res = await onDisarmAutoTrader();
    setBusyAction(null);
    setFeedback({
      ok: res.ok,
      text: res.ok ? 'Auto-Trade turned OFF.' : res.error ?? 'Could not turn off Auto-Trade.',
    });
  };

  const handleKill = async () => {
    setBusyAction('kill');
    setFeedback(null);
    const res = await onKillSwitch(true);
    setBusyAction(null);
    setFeedback({
      ok: res.ok,
      text: res.message ?? res.error ?? 'Stopped Auto-Trade.',
    });
  };

  const effectiveLots = (() => {
    if (!latestSignal) return form.fixedLots;
    if (form.lotMode === 'fixed') {
      return Math.min(form.maxLots, Math.max(0.01, form.fixedLots));
    }
    const brokerEq =
      status.connected && status.accountInfo
        ? status.accountInfo.equity > 0
          ? status.accountInfo.equity
          : status.accountInfo.balance
        : startingBalance;
    return calculateEquityRiskLots({
      equity: brokerEq,
      riskPercent,
      entryPrice: latestSignal.entryPrice,
      slPrice: latestSignal.slPrice,
      lotSizingMode,
      manualLotSize,
      maxLots: form.maxLots,
    }).lots;
  })();

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="exness-modal-title"
    >
      <div className="w-full max-w-xl bg-[#11151D] border-t sm:border border-white/[0.12] rounded-t-3xl sm:rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[92dvh]">
        {/* Mobile Bottom Sheet Drag Handle */}
        <div className="sm:hidden bg-[#151A25] pt-2.5 pb-0.5 flex justify-center shrink-0">
          <div className="w-10 h-1.5 rounded-full bg-white/20" aria-hidden="true" />
        </div>

        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 sm:py-4 bg-[#151A25] border-b border-white/[0.08] flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2 id="exness-modal-title" className="font-display text-base font-bold text-white">
              Exness Auto-Trader
            </h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Connect your Exness Trial or Real account using your Server, Login, and Password — 100% free forever with zero trials.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Exness settings"
            className="min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 p-2 sm:p-1.5 flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors shrink-0"
          >
            <X className="w-5 h-5 sm:w-4 sm:h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] space-y-4 overflow-y-auto text-xs">
          {/* Clean 2-Mode Switcher */}
          <div className="grid grid-cols-2 gap-1.5 p-1 bg-[#090C10] border border-white/[0.09] rounded-lg">
            <button
              type="button"
              onClick={() => handleModeChange('live_exness')}
              disabled={isBusy}
              className={`py-2.5 sm:py-2 px-3 min-h-[44px] sm:min-h-0 rounded-md text-xs font-semibold transition-colors ${
                !isPractice
                  ? 'bg-[#E5B94E] text-[#090C10]'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Exness MT5/MT4 (100% Free)
            </button>
            <button
              type="button"
              onClick={() => handleModeChange('practice')}
              disabled={isBusy}
              className={`py-2.5 sm:py-2 px-3 min-h-[44px] sm:min-h-0 rounded-md text-xs font-semibold transition-colors ${
                isPractice
                  ? 'bg-emerald-400 text-[#090C10]'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Built-In Practice
            </button>
          </div>

          {/* Connection Banner */}
          <div
            className={`px-3.5 py-3 rounded-lg border flex flex-wrap items-center justify-between gap-3 ${
              status.connected
                ? 'bg-emerald-950/30 border-emerald-500/35'
                : status.armed
                  ? 'bg-[#E5B94E]/10 border-[#E5B94E]/35'
                  : 'bg-[#0B0E14] border-white/[0.08]'
            }`}
          >
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 font-semibold text-white">
                <span
                  className={`w-2 h-2 rounded-full ${
                    status.connected
                      ? 'bg-emerald-400'
                      : status.armed
                        ? 'bg-[#E5B94E]'
                        : 'bg-slate-500'
                  }`}
                />
                <span>
                  {isPractice
                    ? 'Practice Account Connected · Live XAU/USD'
                    : status.connected
                      ? `Exness Connected (100% Free Forever) · ${status.accountInfo?.server ?? status.server}`
                      : status.connectionLabel}
                </span>
              </div>
              <div className="text-[11px] text-slate-400">
                {isPractice
                  ? `Simulated account on live Forex XAU/USD · Auto-Trade ${status.armed ? 'ON' : 'OFF'}`
                  : status.connected
                    ? `Account ${status.maskedLogin || 'Live'} · ${status.symbol} · Auto-Trade ${status.armed ? 'ON' : 'OFF'}`
                    : 'Enter your Exness Server, Login & Password below and click Confirm Exness Connection.'}
              </div>
            </div>

            <div className="font-mono tabular-nums text-[11px] text-slate-300">
              {status.maxDailyTrades === 0
                ? `Today: ${status.dailyTradesCount} trades · Unlimited`
                : `Today: ${status.dailyTradesCount}/${status.maxDailyTrades} trades`}
            </div>
          </div>

          {/* Algo Trading OFF warning if MT5 connected with button disabled */}
          {!isPractice && status.eaConnected && status.eaTradeAllowed === false && (
            <div className="px-3.5 py-2.5 rounded-md border bg-amber-950/35 border-amber-500/40 text-amber-200 flex items-start gap-2 text-xs">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
              <span>
                Your Exness MT5 is connected, but <strong>Algo Trading</strong> is turned OFF in MetaTrader 5. Click the green <strong>Algo Trading</strong> button at the top of MT5 so orders can execute.
              </span>
            </div>
          )}

          {/* Live Balance Strip (Real Exness Balance when connected, or Practice Balance) */}
          {status.accountInfo && status.connected && (
            <div className="bg-[#0B0E14] border border-emerald-500/25 rounded-lg p-3 space-y-2.5">
              <div className="grid grid-cols-3 gap-2.5 font-mono tabular-nums">
                <div>
                  <div className="font-sans text-[10px] text-slate-400">
                    {isPractice ? 'Practice Balance' : 'Exness Balance'}
                  </div>
                  <div className="text-sm font-bold text-emerald-400 mt-0.5">
                    ${status.accountInfo.balance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </div>
                </div>
                <div>
                  <div className="font-sans text-[10px] text-slate-400">Live Equity</div>
                  <div className="text-sm font-bold text-white mt-0.5">
                    ${status.accountInfo.equity.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </div>
                </div>
                <div>
                  <div className="font-sans text-[10px] text-slate-400">Free Margin</div>
                  <div className="text-sm font-bold text-[#F5D88B] mt-0.5">
                    ${status.accountInfo.freeMargin.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </div>
                </div>
              </div>

              {!isPractice && status.eaQuote && (
                <div className="pt-2 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-slate-300">
                  <span>
                    Live Broker Feed ({status.eaQuote.symbol}): Bid ${status.eaQuote.bid.toFixed(2)} · Ask ${status.eaQuote.ask.toFixed(2)}
                  </span>
                  <span className="text-emerald-400">
                    Spread ${(status.eaQuote.ask - status.eaQuote.bid).toFixed(2)}
                  </span>
                </div>
              )}

              {isPractice && (
                <div className="pt-2 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-400">Reset Practice Balance:</span>
                  <div className="flex items-center gap-1.5">
                    {PRACTICE_BALANCES.map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleResetPracticeBal(amt)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#151A25] hover:bg-[#202838] border border-white/[0.08] font-mono text-[11px] text-slate-200 transition-colors"
                      >
                        <RotateCcw className="w-2.5 h-2.5 text-[#E5B94E]" />
                        <span>${amt.toLocaleString()}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Open Positions (Works for BOTH Real Exness MT5 AND Practice Account!) */}
          {status.openPositions.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-400">
                {isPractice ? 'Open Practice Trades' : 'Open Live Exness Trades'} ({status.openPositions.length})
              </div>
              <div className="bg-[#0B0E14] border border-emerald-500/25 rounded-lg divide-y divide-white/[0.06]">
                {status.openPositions.map((pos) => (
                  <div
                    key={pos.ticket}
                    className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2 font-mono text-xs">
                        <span
                          className={
                            pos.direction === 'BUY'
                              ? 'text-emerald-400 font-bold'
                              : 'text-red-400 font-bold'
                          }
                        >
                          {pos.direction} {pos.lots.toFixed(2)} Lots ({pos.symbol})
                        </span>
                        <span className="text-slate-400">#{pos.ticket}</span>
                      </div>
                      <div className="font-mono text-[11px] text-slate-400">
                        Entry ${pos.entryPrice.toFixed(2)} · Now ${pos.currentPrice.toFixed(2)} · TP $
                        {pos.tpPrice.toFixed(2)} · SL ${pos.slPrice.toFixed(2)}
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5">
                      <span
                        className={`font-mono tabular-nums font-bold text-xs ${
                          pos.floatingPnl >= 0 ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {pos.floatingPnl >= 0 ? '+' : '-'}${Math.abs(pos.floatingPnl).toFixed(2)}
                      </span>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleCloseTicket(pos.ticket)}
                        className="px-2.5 py-1 rounded text-[11px] font-semibold bg-red-950/60 hover:bg-red-900/70 text-red-200 border border-red-500/30 transition-colors"
                      >
                        Close
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Direct 3-Field Exness Login (100% Free Forever Built-In MT5 Engine — Zero Paid APIs / Trials) */}
          {!isPractice && (
            <div className="space-y-3 bg-[#0D1119] border border-white/[0.08] rounded-lg p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[#E5B94E]">
                  Exness Account Details
                </div>
                <span
                  className={`text-[11px] font-medium ${
                    status.sidecarConfigured || status.eaConnected || status.hasExnessCreds
                      ? 'text-emerald-400'
                      : 'text-slate-400'
                  }`}
                >
                  {status.sidecarConfigured && status.connected
                    ? 'Built-In Free MT5 Connected'
                    : status.sidecarConfigured
                      ? 'Built-In Free MT5 Engine Active'
                      : status.eaConnected
                        ? 'Free Forever EA Connected'
                        : status.hasExnessCreds
                          ? 'Saved securely across deploys'
                          : '100% Free Forever · Zero Trials'}
                </span>
              </div>

              <div className="space-y-1">
                <label htmlFor="exness-server-input" className="text-slate-300 font-medium block">
                  Exness Server
                </label>
                <input
                  id="exness-server-input"
                  type="text"
                  list="exness-server-suggestions"
                  value={form.server}
                  onChange={(e) => onChangeForm({ ...form, server: e.target.value })}
                  placeholder="e.g. Exness-MT5Trial10 or Exness-MT5Real14"
                  autoComplete="off"
                  className="w-full px-3 py-2.5 sm:py-2 min-h-[44px] sm:min-h-0 bg-[#090C10] border border-white/[0.12] rounded-md text-base sm:text-xs text-white font-mono placeholder:text-slate-600 focus:outline-none focus:border-[#E5B94E]"
                />
                <datalist id="exness-server-suggestions">
                  {COMMON_EXNESS_SERVERS.map((srv) => (
                    <option key={srv} value={srv} />
                  ))}
                </datalist>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="exness-login-input" className="text-slate-300 font-medium block">
                    Account Login
                  </label>
                  <input
                    id="exness-login-input"
                    type="text"
                    inputMode="numeric"
                    value={form.login}
                    onChange={(e) => onChangeForm({ ...form, login: e.target.value })}
                    placeholder={status.maskedLogin ? `Saved (${status.maskedLogin})` : 'MT5 login number'}
                    autoComplete="off"
                    className="w-full px-3 py-2.5 sm:py-2 min-h-[44px] sm:min-h-0 bg-[#090C10] border border-white/[0.12] rounded-md text-base sm:text-xs text-white font-mono placeholder:text-slate-600 focus:outline-none focus:border-[#E5B94E]"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="exness-password-input" className="text-slate-300 font-medium block">
                    Trading Password
                  </label>
                  <div className="relative">
                    <input
                      id="exness-password-input"
                      type={showPassword ? 'text' : 'password'}
                      value={form.password}
                      onChange={(e) => onChangeForm({ ...form, password: e.target.value })}
                      placeholder={status.hasExnessCreds ? 'Saved securely' : 'Exness password'}
                      autoComplete="new-password"
                      className="w-full pl-3 pr-10 py-2.5 sm:py-2 min-h-[44px] sm:min-h-0 bg-[#090C10] border border-white/[0.12] rounded-md text-base sm:text-xs text-white font-mono placeholder:text-slate-600 focus:outline-none focus:border-[#E5B94E]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-1 top-1/2 -translate-y-1/2 p-2 sm:p-1.5 text-slate-500 hover:text-slate-300"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4 sm:w-3.5 sm:h-3.5" /> : <Eye className="w-4 h-4 sm:w-3.5 sm:h-3.5" />}
                    </button>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={handleConfirm}
                disabled={isBusy}
                className="w-full flex items-center justify-center gap-2 px-4 py-3 sm:py-2.5 min-h-[46px] sm:min-h-0 rounded-md font-semibold text-sm sm:text-xs bg-[#E5B94E] hover:bg-[#F0C968] text-[#090C10] transition-colors disabled:opacity-50"
              >
                {busyAction === 'confirm' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <PlugZap className="w-4 h-4" />
                )}
                <span>
                  {busyAction === 'confirm' ? 'Connecting to Exness...' : 'Confirm Exness Connection'}
                </span>
              </button>

              {/* Collapsible Fallback: Free Desktop / VPS MT5 EA (for single-container deploys without Docker Compose) */}
              <div className="pt-2 border-t border-white/[0.06]">
                <button
                  type="button"
                  onClick={() => setShowEaOption((v) => !v)}
                  className="w-full flex items-center justify-between gap-2 text-[11px] text-slate-400 hover:text-slate-200 transition-colors py-1"
                >
                  <span>Single-container deploy? Optional Desktop / VPS MT5 EA Connector</span>
                  {showEaOption ? (
                    <ChevronUp className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                  )}
                </button>

                {showEaOption && (
                  <div className="mt-2.5 space-y-2.5 pt-2 border-t border-white/[0.06]">
                    <div className="flex flex-col sm:flex-row gap-2">
                      <button
                        type="button"
                        onClick={() => handleDownload('mt5')}
                        disabled={isBusy}
                        className="flex-1 flex items-center justify-center gap-2 px-3 py-2 min-h-[42px] sm:min-h-0 rounded-md font-semibold text-xs bg-[#181E2B] hover:bg-[#222B3D] text-white border border-white/[0.12] transition-colors disabled:opacity-50"
                      >
                        {busyAction === 'download' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#E5B94E]" />
                        ) : (
                          <Download className="w-3.5 h-3.5 text-[#E5B94E]" />
                        )}
                        <span>Download Free MT5 Connector (.mq5)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDownload('mt4')}
                        disabled={isBusy}
                        className="px-3 py-2 min-h-[42px] sm:min-h-0 rounded-md font-semibold text-xs bg-[#090C10] hover:bg-[#181E2B] text-slate-300 border border-white/[0.1] transition-colors disabled:opacity-50"
                      >
                        MT4 (.mq4)
                      </button>
                      <button
                        type="button"
                        onClick={handleRotateKey}
                        disabled={isBusy}
                        title="Generate a fresh private Bridge Key"
                        className="inline-flex items-center justify-center gap-1 px-2.5 py-2 min-h-[42px] sm:min-h-0 rounded-md font-semibold text-xs bg-[#090C10] hover:bg-[#181E2B] text-slate-400 border border-white/[0.1] transition-colors disabled:opacity-50"
                      >
                        <KeyRound className="w-3 h-3" />
                        <span>New Key</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        readOnly
                        value={appOrigin}
                        aria-label="App URL for MT5 WebRequest allowlist"
                        className="flex-1 px-2.5 py-1.5 bg-[#090C10] border border-white/[0.1] rounded-md text-[11px] text-emerald-300 font-mono focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={handleCopyUrl}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#181E2B] hover:bg-[#222B3D] border border-white/[0.12] text-[11px] font-semibold text-white transition-colors shrink-0"
                      >
                        {copiedUrl ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-400" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3 text-[#E5B94E]" />
                            <span>Copy URL</span>
                          </>
                        )}
                      </button>
                    </div>

                    <p className="text-[11px] text-slate-400 leading-relaxed">
                      Allow the URL above in MT5 <strong className="text-slate-200">Tools → Options → Expert Advisors</strong>, drop{' '}
                      <code className="text-emerald-300">AurumExnessBridge.mq5</code> into <strong className="text-slate-200">MQL5 → Experts</strong>, press <strong className="text-slate-200">F7</strong>, and drag onto <strong className="text-slate-200">XAUUSDm</strong>.
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Simple Trade Size & Safety Controls */}
          <div className="bg-[#0D1119] border border-white/[0.08] rounded-lg p-4 space-y-3">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-300 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              <span>Gold Trade Size &amp; Safety</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="exness-symbol-select" className="text-slate-400 block">
                  Exness Gold Pair
                </label>
                <select
                  id="exness-symbol-select"
                  value={form.symbol}
                  onChange={(e) => onChangeForm({ ...form, symbol: e.target.value })}
                  className="w-full px-3 py-2.5 sm:py-2 min-h-[44px] sm:min-h-0 bg-[#090C10] border border-white/[0.12] rounded-md text-base sm:text-xs text-white focus:outline-none focus:border-[#E5B94E]"
                >
                  {GOLD_SYMBOLS.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label htmlFor="exness-lotmode-select" className="text-slate-400 block">
                  Lot Size Mode
                </label>
                <select
                  id="exness-lotmode-select"
                  value={form.lotMode}
                  onChange={(e) =>
                    onChangeForm({ ...form, lotMode: e.target.value as 'strategy' | 'fixed' })
                  }
                  className="w-full px-3 py-2.5 sm:py-2 min-h-[44px] sm:min-h-0 bg-[#090C10] border border-white/[0.12] rounded-md text-base sm:text-xs text-white focus:outline-none focus:border-[#E5B94E]"
                >
                  <option value="strategy">Auto Risk Lots (Min 0.01)</option>
                  <option value="fixed">Fixed Lot Size</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              {form.lotMode === 'fixed' ? (
                <div className="space-y-1">
                  <label htmlFor="exness-fixed-lots" className="text-slate-400 text-[11px] block">
                    Fixed Lots
                  </label>
                  <input
                    id="exness-fixed-lots"
                    type="number"
                    inputMode="decimal"
                    min={0.01}
                    max={10}
                    step={0.01}
                    value={form.fixedLots}
                    onChange={(e) =>
                      onChangeForm({
                        ...form,
                        fixedLots: Math.max(0.01, Number(e.target.value) || 0.01),
                      })
                    }
                    className="w-full px-2.5 py-2 sm:py-1.5 min-h-[44px] sm:min-h-0 bg-[#090C10] border border-white/[0.12] rounded-md text-base sm:text-xs text-white font-mono focus:outline-none focus:border-[#E5B94E]"
                  />
                </div>
              ) : (
                <div className="space-y-1">
                  <label htmlFor="exness-max-lots" className="text-slate-400 text-[11px] block">
                    Max Lots Cap
                  </label>
                  <input
                    id="exness-max-lots"
                    type="number"
                    inputMode="decimal"
                    min={0.01}
                    max={20}
                    step={0.01}
                    value={form.maxLots}
                    onChange={(e) =>
                      onChangeForm({
                        ...form,
                        maxLots: Math.max(0.01, Number(e.target.value) || 20),
                      })
                    }
                    className="w-full px-2.5 py-2 sm:py-1.5 min-h-[44px] sm:min-h-0 bg-[#090C10] border border-white/[0.12] rounded-md text-base sm:text-xs text-white font-mono focus:outline-none focus:border-[#E5B94E]"
                  />
                </div>
              )}

              <div className="space-y-1">
                <label htmlFor="exness-max-open" className="text-slate-400 text-[11px] block">
                  Max Open Trades
                </label>
                <input
                  id="exness-max-open"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={10}
                  step={1}
                  value={form.maxOpenPositions}
                  onChange={(e) =>
                    onChangeForm({
                      ...form,
                      maxOpenPositions: Math.max(1, Math.min(10, Number(e.target.value) || 1)),
                    })
                  }
                  className="w-full px-2.5 py-2 sm:py-1.5 min-h-[44px] sm:min-h-0 bg-[#090C10] border border-white/[0.12] rounded-md text-base sm:text-xs text-white font-mono focus:outline-none focus:border-[#E5B94E]"
                />
              </div>

              <div className="space-y-1 col-span-2 sm:col-span-1">
                <div className="flex items-center justify-between gap-1">
                  <label htmlFor="exness-max-daily" className="text-slate-400 text-[11px] block">
                    Max Trades / Day
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      onChangeForm({
                        ...form,
                        maxDailyTrades: form.maxDailyTrades === 0 ? 15 : 0,
                      })
                    }
                    className={`text-[11px] sm:text-[10px] font-semibold transition-colors py-0.5 ${
                      form.maxDailyTrades === 0
                        ? 'text-emerald-400 hover:text-emerald-300'
                        : 'text-[#E5B94E] hover:text-[#F5D88B]'
                    }`}
                  >
                    {form.maxDailyTrades === 0 ? 'Set Cap' : 'Set Unlimited'}
                  </button>
                </div>
                {form.maxDailyTrades === 0 ? (
                  <button
                    id="exness-max-daily"
                    type="button"
                    onClick={() => onChangeForm({ ...form, maxDailyTrades: 15 })}
                    className="w-full px-2.5 py-2 sm:py-1.5 min-h-[44px] sm:min-h-0 bg-emerald-950/35 border border-emerald-500/35 rounded-md text-sm sm:text-xs text-emerald-300 font-mono font-semibold text-left hover:bg-emerald-950/55 transition-colors"
                  >
                    Unlimited
                  </button>
                ) : (
                  <input
                    id="exness-max-daily"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={10000}
                    step={1}
                    value={form.maxDailyTrades}
                    onChange={(e) => {
                      const raw = e.target.value.trim();
                      if (raw === '' || Number(raw) <= 0) {
                        onChangeForm({ ...form, maxDailyTrades: 0 });
                        return;
                      }
                      onChangeForm({
                        ...form,
                        maxDailyTrades: Math.max(0, Math.min(10000, Math.floor(Number(raw)))),
                      });
                    }}
                    className="w-full px-2.5 py-2 sm:py-1.5 min-h-[44px] sm:min-h-0 bg-[#090C10] border border-white/[0.12] rounded-md text-base sm:text-xs text-white font-mono focus:outline-none focus:border-[#E5B94E]"
                  />
                )}
              </div>
            </div>

            {/* Smart Multi-Timeframe Auto-Switch & Confidence Gate */}
            <div className="mt-2 pt-3 border-t border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-white font-semibold">Smart Multi-Timeframe Auto-Switch</span>
                  <span
                    className={`text-[10px] font-mono font-bold uppercase px-1.5 py-0.5 rounded ${
                      autoSwitchTimeframe
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-white/[0.08] text-slate-400'
                    }`}
                  >
                    {autoSwitchTimeframe ? 'All 7 TFs Active' : `Locked ${currentTimeframe.toUpperCase()}`}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400">
                  Scans 1M–1D 24/7, auto-switches to the #1 profitable timeframe, and only fires HTF-aligned signals above your confidence gate.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                <select
                  aria-label="Minimum signal confidence"
                  value={minConfidence}
                  onChange={(e) => onChangeMinConfidence(Number(e.target.value))}
                  className="flex-1 sm:flex-none bg-[#090C10] border border-white/[0.12] rounded-md px-2.5 py-2 sm:px-2 sm:py-1 min-h-[42px] sm:min-h-0 text-base sm:text-[11px] font-mono text-white focus:outline-none focus:border-[#E5B94E]"
                >
                  <option value={65}>Gate: 65%+ Conf</option>
                  <option value={72}>Gate: 72%+ Conf (Rec)</option>
                  <option value={80}>Gate: 80%+ Sniper</option>
                </select>
                <button
                  type="button"
                  onClick={() => onToggleAutoSwitch(!autoSwitchTimeframe)}
                  className={`flex-1 sm:flex-none px-3 py-2 sm:py-1 min-h-[42px] sm:min-h-0 rounded-md text-xs sm:text-[11px] font-semibold border transition-colors ${
                    autoSwitchTimeframe
                      ? 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40'
                      : 'bg-[#181E2B] text-slate-300 border-white/[0.12]'
                  }`}
                >
                  {autoSwitchTimeframe ? 'Auto-Switch ON' : 'Enable Auto-Switch'}
                </button>
              </div>
            </div>

            {status.passcodeRequired && (
              <div className="space-y-1 pt-1">
                <label htmlFor="exness-passcode" className="text-slate-300 font-medium block">
                  Admin Passcode
                </label>
                <input
                  id="exness-passcode"
                  type="password"
                  value={form.adminPasscode}
                  onChange={(e) => onChangeForm({ ...form, adminPasscode: e.target.value })}
                  placeholder="Enter your protection passcode"
                  className="w-full px-3 py-2.5 sm:py-2 min-h-[44px] sm:min-h-0 bg-[#090C10] border border-white/[0.12] rounded-md text-base sm:text-xs text-white focus:outline-none focus:border-[#E5B94E]"
                />
              </div>
            )}
          </div>

          {/* One-Push Manual Trade Card */}
          {latestSignal && (
            <div className="bg-[#0B0E14] border border-emerald-500/25 rounded-lg p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] text-slate-400">
                    {autoSwitchTimeframe ? 'Smart Auto-Switched' : 'Selected Strategy'} · {currentTimeframe.toUpperCase()} ·{' '}
                    {currentRrMode === 'positive_rr' ? 'Extended (1.6:1+ R:R)' : 'Max Win Rate (1.1:1+ R:R)'}
                  </div>
                  <div className="font-semibold text-white mt-0.5">
                    {currentEngineName} —{' '}
                    <span
                      className={
                        latestSignal.direction === 'BUY' ? 'text-emerald-400' : 'text-red-400'
                      }
                    >
                      {latestSignal.direction === 'BUY' ? 'BUY GOLD' : 'SELL GOLD'}
                    </span>
                  </div>
                </div>
                <div className="font-mono tabular-nums text-[11px] text-slate-300">
                  {effectiveLots.toFixed(2)} Lots · TP ${latestSignal.tpPrice.toFixed(2)} · SL $
                  {latestSignal.slPrice.toFixed(2)}
                </div>
              </div>

              <button
                type="button"
                onClick={handlePushNow}
                disabled={isBusy}
                className="w-full min-h-[48px] sm:min-h-0 flex items-center justify-center gap-2 px-4 py-3 sm:py-2.5 rounded-lg sm:rounded-md font-semibold text-sm sm:text-xs bg-emerald-400 hover:bg-emerald-300 active:scale-[0.99] text-[#090C10] transition-all disabled:opacity-50"
              >
                {busyAction === 'push' ? (
                  <Loader2 className="w-4 h-4 sm:w-3.5 sm:h-3.5 animate-spin" />
                ) : (
                  <Send className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                )}
                <span>
                  {busyAction === 'push'
                    ? 'Sending Order...'
                    : isPractice
                      ? `Take ${latestSignal.direction} Practice Trade Now (${effectiveLots.toFixed(2)} Lots)`
                      : `Take ${latestSignal.direction} Trade on Exness Now (${effectiveLots.toFixed(2)} Lots)`}
                </span>
              </button>
            </div>
          )}

          {/* Feedback Banner */}
          {feedback && (
            <div
              className={`px-3.5 py-2.5 rounded-md border flex items-start gap-2 text-xs ${
                feedback.ok
                  ? 'bg-emerald-950/35 border-emerald-500/35 text-emerald-200'
                  : 'bg-red-950/35 border-red-500/35 text-red-200'
              }`}
            >
              {feedback.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
              )}
              <span className="leading-relaxed">{feedback.text}</span>
            </div>
          )}

          {/* 24/7 Auto-Trade Controls */}
          <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5">
            {status.armed ? (
              <button
                type="button"
                onClick={handleDisarm}
                disabled={isBusy}
                className="flex-1 flex items-center justify-center gap-1.5 px-4 py-3 sm:py-2.5 min-h-[48px] sm:min-h-0 rounded-md font-semibold text-sm sm:text-xs bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/35 transition-colors disabled:opacity-50"
              >
                <Square className="w-3.5 h-3.5" />
                <span>{busyAction === 'disarm' ? 'Turning Off...' : 'Turn Off Auto-Trade'}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleArm}
                disabled={isBusy}
                className="flex-1 flex items-center justify-center gap-1.5 px-4 py-3 sm:py-2.5 min-h-[48px] sm:min-h-0 rounded-md font-semibold text-sm sm:text-xs bg-[#E5B94E] hover:bg-[#F0C968] text-[#090C10] transition-colors disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5" />
                <span>
                  {busyAction === 'arm'
                    ? 'Starting...'
                    : isPractice
                      ? 'Turn On Practice Auto-Trade'
                      : 'Turn On 24/7 Auto-Trade'}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={handleKill}
              disabled={isBusy}
              className="flex items-center justify-center gap-1.5 px-3.5 py-3 sm:py-2.5 min-h-[44px] sm:min-h-0 rounded-md font-semibold text-xs bg-red-950/50 hover:bg-red-900/60 text-red-200 border border-red-500/35 transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              <OctagonAlert className="w-3.5 h-3.5 text-red-400" />
              <span>Stop &amp; Close Open Gold Trades</span>
            </button>
          </div>

          {/* Recent Orders */}
          {status.executions.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <div className="text-[11px] font-medium text-slate-400">Recent Trade Orders</div>
              <div className="bg-[#0B0E14] border border-white/[0.08] rounded-md divide-y divide-white/[0.06] max-h-40 overflow-y-auto">
                {status.executions.slice(0, 10).map((ex) => (
                  <div key={ex.id} className="px-3 py-2 flex items-center justify-between gap-2 text-[11px]">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-mono">
                        <span
                          className={
                            ex.direction === 'BUY'
                              ? 'text-emerald-400 font-semibold'
                              : 'text-red-400 font-semibold'
                          }
                        >
                          {ex.direction}
                        </span>
                        <span className="text-slate-300">
                          {ex.lots.toFixed(2)} Lots · {ex.symbol}
                        </span>
                        <span className="text-slate-500">
                          ({ex.isPractice ? 'Practice' : 'Exness'} · {ex.trigger === 'MANUAL_PUSH' ? 'One-Push' : 'Auto'})
                        </span>
                      </div>
                      <div className="text-slate-400 truncate mt-0.5">{ex.message}</div>
                    </div>
                    <span
                      className={`font-semibold shrink-0 ${
                        ex.status === 'EXECUTED'
                          ? 'text-emerald-400'
                          : ex.status === 'SKIPPED'
                            ? 'text-amber-300'
                            : 'text-red-400'
                      }`}
                    >
                      {ex.status === 'EXECUTED' ? 'FILLED' : ex.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <p className="text-[11px] text-slate-500 leading-relaxed">
            Your Exness credentials are encrypted on the server and automatically retained across restarts and Coolify deploys. Always verify on a Demo/Trial server before trading with real funds.
          </p>
        </div>
      </div>
    </div>
  );
};

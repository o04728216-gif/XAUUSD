import React, { useState } from 'react';
import { Bell, CheckCircle2, Eye, EyeOff, Power, Send, Server, X, XCircle } from 'lucide-react';
import { LookbackWindow, RrMode, SignalEngineId, SignalRecord, Timeframe } from '../types/strategy';

export interface TelegramDeliveryLog {
  id: number;
  time: number;
  kind: 'TEST' | 'NEW_SIGNAL' | 'HIT_TP' | 'HIT_SL' | 'MANUAL';
  summary: string;
  ok: boolean;
  error?: string;
}

export interface ServerWorkerStatus {
  serverConfigured: boolean;
  hasActiveCreds: boolean;
  persistedOnDisk?: boolean;
  maskedChatId?: string;
  running: boolean;
  timeframe: Timeframe;
  rrMode: RrMode;
  engineId: SignalEngineId;
  resolvedEngineName: string;
  startingBalance: number;
  riskPercent: number;
  lotSizingMode?: 'auto_risk' | 'manual_lot';
  manualLotSize?: number;
  skipNewsSpikes?: boolean;
  skipWeekends?: boolean;
  lookback?: LookbackWindow;
  autoCompound?: boolean;
  autoSwitchTimeframe?: boolean;
  minConfidence?: number;
  notifyNewSignal: boolean;
  notifyOutcome: boolean;
  lastCheckedAt: number | null;
  lastPrice: number | null;
  lastError: string | null;
  releaseHash?: string;
  logs: TelegramDeliveryLog[];
}

export interface TelegramFormState {
  botToken: string;
  chatId: string;
  notifyNewSignal: boolean;
  notifyOutcome: boolean;
}

interface TelegramAlertModalProps {
  isOpen: boolean;
  onClose: () => void;
  form: TelegramFormState;
  onChangeForm: (next: TelegramFormState) => void;
  workerStatus: ServerWorkerStatus;
  currentTimeframe: Timeframe;
  currentRrMode: RrMode;
  currentEngineName: string;
  latestSignal: SignalRecord | null;
  onStartOrUpdateWorker: () => Promise<{ ok: boolean; error?: string }>;
  onStopWorker: () => Promise<{ ok: boolean; error?: string }>;
  onSendTest: () => Promise<{ ok: boolean; error?: string }>;
  onSendCurrentSignal: () => Promise<{ ok: boolean; error?: string }>;
}

export const TelegramAlertModal: React.FC<TelegramAlertModalProps> = ({
  isOpen,
  onClose,
  form,
  onChangeForm,
  workerStatus,
  currentTimeframe,
  currentRrMode,
  currentEngineName,
  latestSignal,
  onStartOrUpdateWorker,
  onStopWorker,
  onSendTest,
  onSendCurrentSignal,
}) => {
  const [showToken, setShowToken] = useState(false);
  const [busy, setBusy] = useState<'worker' | 'stop' | 'test' | 'current' | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  if (!isOpen) return null;

  const hasCredentials =
    workerStatus.serverConfigured ||
    workerStatus.hasActiveCreds ||
    (form.botToken.trim().length > 10 && form.chatId.trim().length >= 5);

  const handleStartWorker = async () => {
    setBusy('worker');
    setFeedback(null);
    const res = await onStartOrUpdateWorker();
    setFeedback(
      res.ok
        ? {
            ok: true,
            text: `24/7 Server Monitor is now RUNNING on ${currentTimeframe.toUpperCase()} (${currentEngineName}). It keeps sending alerts even when your laptop is off!`,
          }
        : { ok: false, text: res.error ?? 'Could not start 24/7 server monitor.' }
    );
    setBusy(null);
  };

  const handleStopWorker = async () => {
    setBusy('stop');
    setFeedback(null);
    const res = await onStopWorker();
    setFeedback(
      res.ok
        ? { ok: true, text: '24/7 Server Monitor stopped.' }
        : { ok: false, text: res.error ?? 'Could not stop monitor.' }
    );
    setBusy(null);
  };

  const handleTest = async () => {
    setBusy('test');
    setFeedback(null);
    const res = await onSendTest();
    setFeedback(
      res.ok
        ? { ok: true, text: 'Test alert sent! Check your Telegram chat.' }
        : { ok: false, text: res.error ?? 'Failed to send test alert.' }
    );
    setBusy(null);
  };

  const handleSendCurrent = async () => {
    setBusy('current');
    setFeedback(null);
    const res = await onSendCurrentSignal();
    setFeedback(
      res.ok
        ? { ok: true, text: 'Latest XAU/USD signal sent to your Telegram!' }
        : { ok: false, text: res.error ?? 'Failed to send signal.' }
    );
    setBusy(null);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="telegram-modal-title"
    >
      <div className="w-full max-w-lg bg-[#11151D] border-t sm:border border-white/[0.12] rounded-t-3xl sm:rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[92dvh]">
        {/* Mobile Bottom Sheet Drag Handle */}
        <div className="sm:hidden bg-[#0D1119] pt-2.5 pb-0.5 flex justify-center shrink-0">
          <div className="w-10 h-1.5 rounded-full bg-white/20" aria-hidden="true" />
        </div>

        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 sm:py-4 bg-[#0D1119] border-b border-white/[0.08] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Bell className="w-4 h-4 text-[#E5B94E] shrink-0" />
            <div className="min-w-0">
              <h2 id="telegram-modal-title" className="font-display text-base font-bold text-white">
                24/7 Server Telegram Alerts
              </h2>
              <p className="text-[11px] text-slate-400">
                Runs directly on your VPS/Coolify server—alerts fire even when your phone or laptop is off.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Telegram settings"
            className="min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 p-2 sm:p-1.5 flex items-center justify-center text-slate-400 hover:text-white rounded-lg hover:bg-white/[0.06] transition-colors shrink-0"
          >
            <X className="w-5 h-5 sm:w-4 sm:h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] space-y-4 overflow-y-auto">
          {/* Live 24/7 Server Status Card */}
          <div
            className={`rounded-md px-3.5 py-3 border ${
              workerStatus.running
                ? 'bg-emerald-500/10 border-emerald-500/30'
                : 'bg-[#0B0E14] border-white/[0.08]'
            }`}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Server
                  className={`w-4 h-4 ${
                    workerStatus.running ? 'text-emerald-400' : 'text-slate-400'
                  }`}
                />
                <span className="text-xs font-semibold text-white">
                  {workerStatus.running
                    ? '24/7 Server Monitor: RUNNING (Works with PC Off)'
                    : '24/7 Server Monitor: Stopped'}
                </span>
              </div>
              {workerStatus.running && (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={handleStopWorker}
                  className="flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium bg-red-500/15 hover:bg-red-500/25 text-red-300 border border-red-500/30 transition-colors"
                >
                  <Power className="w-3 h-3" />
                  <span>{busy === 'stop' ? 'Stopping...' : 'Stop'}</span>
                </button>
              )}
            </div>

            {workerStatus.running ? (
              <div className="mt-2 text-[11px] text-slate-300 space-y-0.5 font-mono tabular-nums">
                <div>
                  Monitoring:{' '}
                  {workerStatus.autoSwitchTimeframe !== false
                    ? `SMART AUTO-SWITCH (Best: ${workerStatus.timeframe.toUpperCase()} · ${workerStatus.minConfidence ?? 72}%+ Conf)`
                    : `XAU/USD ${workerStatus.timeframe.toUpperCase()}`}{' '}
                  ·{' '}
                  {workerStatus.rrMode === 'positive_rr' ? 'Extended R:R (1.6:1+)' : 'Max Win Rate (1.1:1+ R:R)'} ·{' '}
                  {workerStatus.resolvedEngineName || 'Locking #1 Strategy...'}
                </div>
                <div className="text-slate-400">
                  {workerStatus.lastPrice ? `Last Spot: $${workerStatus.lastPrice.toFixed(2)}` : 'Connecting...'}
                  {workerStatus.lastCheckedAt
                    ? ` · Checked ${new Date(workerStatus.lastCheckedAt).toLocaleTimeString()}`
                    : ''}
                </div>
                {workerStatus.lastError && (
                  <div className="text-amber-300 font-sans">{workerStatus.lastError}</div>
                )}
              </div>
            ) : (
              <p className="mt-1.5 text-[11px] text-slate-400">
                Click <span className="text-slate-200 font-medium">Start 24/7 Server Monitor</span>{' '}
                below to watch{' '}
                <span className="text-white font-mono">
                  {currentTimeframe.toUpperCase()} ·{' '}
                  {currentRrMode === 'positive_rr' ? 'Extended (1.6:1+)' : 'Max WR (1.1:1+)'} · {currentEngineName}
                </span>{' '}
                continuously on the server.
              </p>
            )}
          </div>

          {workerStatus.hasActiveCreds && (
            <div className="px-3.5 py-2 rounded-md bg-emerald-500/10 border border-emerald-500/25 text-[11px] text-emerald-300">
              {workerStatus.serverConfigured
                ? 'Coolify Server Secrets detected. Credentials are retained automatically on every deploy and boot.'
                : `Telegram credentials encrypted on server${workerStatus.maskedChatId ? ` (Chat ${workerStatus.maskedChatId})` : ''} and retained automatically across restarts & deploys.`}
            </div>
          )}

          {/* Bot Token & Chat ID Inputs */}
          <div className="space-y-3">
            <div>
              <label htmlFor="tg-bot-token" className="block text-xs font-medium text-slate-300 mb-1">
                Telegram Bot Token
              </label>
              <div className="relative">
                <input
                  id="tg-bot-token"
                  type={showToken ? 'text' : 'password'}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={
                    workerStatus.serverConfigured || workerStatus.hasActiveCreds
                      ? 'Already configured on server (leave blank to keep)'
                      : '123456789:ABCdefGHIjklMNOpqrsTUVwxyz'
                  }
                  value={form.botToken}
                  onChange={(e) => onChangeForm({ ...form, botToken: e.target.value })}
                  className="w-full bg-[#0B0E14] border border-white/[0.12] rounded-md pl-3 pr-11 py-2.5 sm:py-2 min-h-[44px] sm:min-h-0 text-base sm:text-xs font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-[#E5B94E]"
                />
                <button
                  type="button"
                  onClick={() => setShowToken((v) => !v)}
                  aria-label={showToken ? 'Hide token' : 'Show token'}
                  className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-200"
                >
                  {showToken ? <EyeOff className="w-4 h-4 sm:w-3.5 sm:h-3.5" /> : <Eye className="w-4 h-4 sm:w-3.5 sm:h-3.5" />}
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="tg-chat-id" className="block text-xs font-medium text-slate-300 mb-1">
                Telegram Chat ID
              </label>
              <input
                id="tg-chat-id"
                type="text"
                autoComplete="off"
                spellCheck={false}
                placeholder={
                  workerStatus.maskedChatId
                    ? `Saved (${workerStatus.maskedChatId}) — leave blank to keep`
                    : workerStatus.serverConfigured || workerStatus.hasActiveCreds
                      ? 'Already configured on server (leave blank to keep)'
                      : 'e.g. 987654321 or -1001234567890'
                }
                value={form.chatId}
                onChange={(e) => onChangeForm({ ...form, chatId: e.target.value })}
                className="w-full bg-[#0B0E14] border border-white/[0.12] rounded-md pl-3 pr-3 py-2.5 sm:py-2 min-h-[44px] sm:min-h-0 text-base sm:text-xs font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-[#E5B94E]"
              />
            </div>

            <p className="text-[11px] text-slate-500 leading-relaxed">
              Credentials saved here are encrypted on the server and retained across deploys. You can
              also optionally set{' '}
              <span className="font-mono text-slate-300">TELEGRAM_BOT_TOKEN</span> and{' '}
              <span className="font-mono text-slate-300">TELEGRAM_CHAT_ID</span> in Coolify
              Environment Variables (default{' '}
              <span className="font-mono text-slate-300">ALERT_RR_MODE=high_winrate</span>).
            </p>
          </div>

          {/* Alert Event Filters */}
          <div className="space-y-2 pt-1">
            <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={form.notifyNewSignal}
                onChange={(e) => onChangeForm({ ...form, notifyNewSignal: e.target.checked })}
                className="accent-[#E5B94E] rounded"
              />
              <span>Instant New Signal Opened (BUY/SELL, Entry, TP, SL, Lot Size)</span>
            </label>
            <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={form.notifyOutcome}
                onChange={(e) => onChangeForm({ ...form, notifyOutcome: e.target.checked })}
                className="accent-[#E5B94E] rounded"
              />
              <span>Instant Result Alert (HIT TP / HIT SL + Exact $ Won or Lost)</span>
            </label>
          </div>

          {/* Primary 24/7 Server Start / Sync Button */}
          <button
            type="button"
            disabled={!hasCredentials || busy !== null}
            onClick={handleStartWorker}
            className="w-full flex items-center justify-center gap-2 px-4 py-3 sm:py-2.5 min-h-[48px] sm:min-h-0 rounded-md text-sm sm:text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-[#090C10] transition-colors"
          >
            <Server className="w-4 h-4 sm:w-3.5 sm:h-3.5 shrink-0" />
            <span>
              {busy === 'worker'
                ? 'Starting 24/7 Server Monitor...'
                : workerStatus.running
                  ? `Update 24/7 Monitor (${currentTimeframe.toUpperCase()})`
                  : `Start 24/7 Server Monitor (${currentTimeframe.toUpperCase()})`}
            </span>
          </button>

          {/* Secondary Test & Manual Push Buttons */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={!hasCredentials || busy !== null}
              onClick={handleTest}
              className="flex items-center justify-center gap-1.5 px-3.5 py-2.5 sm:py-2 min-h-[44px] sm:min-h-0 rounded-md text-xs font-semibold bg-[#E5B94E] hover:bg-[#F0C968] disabled:opacity-40 text-[#090C10] transition-colors"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{busy === 'test' ? 'Sending Test...' : 'Send Test Alert'}</span>
            </button>

            <button
              type="button"
              disabled={!hasCredentials || !latestSignal || busy !== null}
              onClick={handleSendCurrent}
              className="flex items-center justify-center gap-1.5 px-3.5 py-2.5 sm:py-2 min-h-[44px] sm:min-h-0 rounded-md text-xs font-medium bg-[#181E2B] hover:bg-[#222B3D] disabled:opacity-40 text-slate-100 border border-white/[0.1] transition-colors"
            >
              <Send className="w-3.5 h-3.5 text-emerald-400" />
              <span>{busy === 'current' ? 'Sending...' : 'Send Latest Signal Now'}</span>
            </button>
          </div>

          {feedback && (
            <div
              className={`flex items-center gap-2 px-3 py-2 rounded-md text-xs ${
                feedback.ok
                  ? 'bg-emerald-500/10 border border-emerald-500/30 text-emerald-300'
                  : 'bg-red-500/10 border border-red-500/30 text-red-300'
              }`}
            >
              {feedback.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <XCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          {/* Server 24/7 Delivery Log */}
          {workerStatus.logs.length > 0 && (
            <div className="pt-2 border-t border-white/[0.08] space-y-1.5">
              <div className="text-[11px] font-medium text-slate-400">
                Server 24/7 Telegram Delivery Log
              </div>
              <div className="space-y-1 max-h-36 overflow-y-auto">
                {workerStatus.logs.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 text-[11px] px-2.5 py-1.5 rounded bg-[#0B0E14] border border-white/[0.05]"
                  >
                    <span className="text-slate-300 truncate">{item.summary}</span>
                    <span
                      className={`font-mono shrink-0 ${
                        item.ok ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {item.ok ? 'Sent' : 'Failed'} ·{' '}
                      {new Date(item.time).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

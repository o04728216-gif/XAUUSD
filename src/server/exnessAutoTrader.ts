import crypto from 'crypto';
import type { SignalRecord, Timeframe } from '../types/strategy.ts';
import { calculateEquityRiskLots } from '../engine/signalEngine.ts';
import { loadVault, saveExnessVault } from './persistentConfig.ts';

export interface LiveRiskSizingInput {
  riskPercent: number;
  lotSizingMode?: 'auto_risk' | 'manual_lot';
  manualLotSize?: number;
  fallbackEquity?: number;
}

export type ExnessPlatform = 'mt5' | 'mt4';
export type ExecutionMode = 'live_exness' | 'practice';

export interface BrokerAccountInfo {
  balance: number;
  equity: number;
  freeMargin: number;
  currency: string;
  leverage: number;
  broker: string;
  server: string;
  platform: ExnessPlatform;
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

export interface PublicAutoTraderStatus {
  executionMode: ExecutionMode;
  armed: boolean;
  connected: boolean;
  connectionLabel: string;
  passcodeRequired: boolean;
  hasExnessCreds: boolean;
  persistedOnDisk: boolean;
  maskedLogin: string;
  server: string;
  platform: ExnessPlatform;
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
}

const MT5_DIRECT_BASE = 'https://mt5.mtapi.io';
const MT4_DIRECT_BASE = 'https://mt4.mtapi.io';

const EXNESS_LOGIN_RE = /^\d{4,14}$/;
const EXNESS_SERVER_RE = /^[A-Za-z0-9._-]{3,64}$/;
const EXNESS_SYMBOL_RE = /^[A-Za-z0-9._#-]{3,24}$/;
const MAGIC_NUMBER = 77088;

function timingSafeMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function maskLogin(login: string): string {
  const clean = login.trim();
  if (clean.length <= 4) return clean ? '****' : '';
  return `${'*'.repeat(clean.length - 4)}${clean.slice(-4)}`;
}

function roundLot(raw: number): number {
  const clamped = Math.max(0.01, Math.min(50, Math.round(raw * 100) / 100));
  return Number(clamped.toFixed(2));
}

function todayUtcKey(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Resolves optional private Coolify MT5 sidecar URL strictly from server process.env (never user input).
 */
function getInternalSidecarBase(): string | null {
  const raw = (process.env.MT5_BRIDGE_URL ?? '').trim().replace(/\/+$/, '');
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (host === 'mt5-bridge' || host === 'exness-mt5' || host === '127.0.0.1' || host === 'localhost') {
      return `${parsed.protocol}//${parsed.host}`;
    }
    return null;
  } catch {
    return null;
  }
}

function parseMtApiError(rawText: string, fallback: string): string {
  try {
    const parsed = JSON.parse(rawText) as { message?: string; code?: string };
    const code = String(parsed.code ?? '').toUpperCase();
    const msg = String(parsed.message ?? '').trim();
    if (code.includes('INVALID_ACCOUNT') || msg.includes('INVALID_ACCOUNT')) {
      return 'Exness rejected your Account Login or Trading Password. Double-check your Exness Server, Login, and Trading Password (not Investor Password).';
    }
    if (code.includes('NO_CONNECTION') || msg.includes('NO_CONNECTION')) {
      return 'Could not reach that Exness server right now. Check the exact Exness Server name and try again.';
    }
    if (msg) {
      // Strip internal parenthetical debug codes or stack traces
      return msg.split('\n')[0].slice(0, 220);
    }
  } catch {
    // Plain text response
  }
  const clean = rawText.trim().split('\n')[0];
  return clean && clean.length < 200 ? clean : fallback;
}

function isGoldSymbol(sym: string): boolean {
  const u = sym.toUpperCase();
  return u.includes('XAU') || u.includes('GOLD');
}

class ExnessAutoTraderManager {
  // Credentials live strictly in server memory, encrypted vault, or process.env — NEVER hardcoded, NEVER returned to browser
  private login = '';
  private password = '';
  private server = '';
  private platform: ExnessPlatform = 'mt5';
  private symbol = 'XAUUSDm';

  private sidecarSecret = (process.env.MT5_BRIDGE_SECRET ?? '').trim();

  // Direct MT5/MT4 session token (never exposed to browser)
  private mtApiSessionId = '';
  private lastLiveRefreshAt = 0;
  private isRefreshingLive = false;
  private lastKeepAliveAttemptAt = 0;
  private keepAliveInFlight = false;

  private executionMode: ExecutionMode = 'live_exness';
  private armed = false;
  private connected = false;
  private connectionLabel = 'Not Connected';
  private persistedOnDisk = false;

  private lotMode: 'strategy' | 'fixed' = 'strategy';
  private fixedLots = 0.01;
  private maxLots = 20;
  private maxLotsCustomized = false;
  private maxOpenPositions = 1;
  // 0 = Unlimited trades per day
  private maxDailyTrades = 0;

  private dailyKey = todayUtcKey();
  private dailyTradesCount = 0;

  // Live Exness open positions synced directly from broker
  private liveOpenPositions: OpenPositionInfo[] = [];

  // Built-in Live XAU/USD Practice Account (simulated option)
  private practiceStartingBalance = 10_000;
  private practiceBalance = 10_000;
  private practiceOpenPositions: OpenPositionInfo[] = [];
  private practiceTicketSeq = 900100;

  private accountInfo: BrokerAccountInfo | null = null;
  private lastError: string | null = null;
  private executions: ExecutionLogEntry[] = [];
  private nextLogId = 1;
  private executedSignalKeys = new Set<string>();

  constructor() {
    // 1. Hydrate from encrypted persistent server vault (survives every restart & Coolify deploy)
    const saved = loadVault().exness;
    if (saved) {
      if (typeof saved.login === 'string' && EXNESS_LOGIN_RE.test(saved.login.trim())) {
        this.login = saved.login.trim();
      }
      if (typeof saved.password === 'string' && saved.password.trim().length >= 4) {
        this.password = saved.password.trim();
      }
      if (typeof saved.server === 'string' && EXNESS_SERVER_RE.test(saved.server.trim())) {
        this.server = saved.server.trim();
      }
      if (saved.platform === 'mt4' || saved.platform === 'mt5') {
        this.platform = saved.platform;
      }
      if (typeof saved.symbol === 'string' && EXNESS_SYMBOL_RE.test(saved.symbol.trim())) {
        this.symbol = saved.symbol.trim();
      }
      if (saved.executionMode === 'live_exness' || saved.executionMode === 'practice') {
        this.executionMode = saved.executionMode;
      }
      if (saved.lotMode === 'strategy' || saved.lotMode === 'fixed') {
        this.lotMode = saved.lotMode;
      }
      if (typeof saved.fixedLots === 'number' && Number.isFinite(saved.fixedLots)) {
        this.fixedLots = roundLot(saved.fixedLots);
      }
      if (typeof saved.maxLots === 'number' && Number.isFinite(saved.maxLots)) {
        const legacyUnmodifiedCap = saved.maxLots <= 0.05 && saved.maxLotsCustomized !== true;
        if (legacyUnmodifiedCap) {
          // Auto-upgrade old buggy 0.05 default cap so auto-risk lots (e.g. 0.13) are never silently chopped to 0.05
          this.maxLots = 20;
          this.maxLotsCustomized = false;
        } else {
          this.maxLots = roundLot(saved.maxLots);
          this.maxLotsCustomized = saved.maxLotsCustomized === true;
        }
      }
      if (typeof saved.maxOpenPositions === 'number' && Number.isFinite(saved.maxOpenPositions)) {
        this.maxOpenPositions = Math.max(1, Math.min(10, Math.floor(saved.maxOpenPositions)));
      }
      if (typeof saved.maxDailyTrades === 'number' && Number.isFinite(saved.maxDailyTrades)) {
        this.maxDailyTrades = Math.max(0, Math.min(10_000, Math.floor(saved.maxDailyTrades)));
      }
      if (
        typeof saved.practiceStartingBalance === 'number' &&
        Number.isFinite(saved.practiceStartingBalance)
      ) {
        const b = Math.max(100, Math.min(1_000_000, Math.round(saved.practiceStartingBalance)));
        this.practiceStartingBalance = b;
        this.practiceBalance = b;
      }
      if (typeof saved.armed === 'boolean') {
        this.armed = saved.armed;
      }
      if (this.hasExnessCreds()) {
        this.persistedOnDisk = true;
      }
    }

    // 2. Apply non-empty Coolify/server env vars as overrides (never erasing saved vault credentials!)
    const envLogin = (process.env.EXNESS_LOGIN ?? '').trim();
    const envPass = (process.env.EXNESS_PASSWORD ?? '').trim();
    const envServer = (process.env.EXNESS_SERVER ?? '').trim();
    const envSymbol = (process.env.EXNESS_SYMBOL ?? '').trim();
    const envPlatform = (process.env.EXNESS_PLATFORM ?? '').trim().toLowerCase();

    if (envLogin && EXNESS_LOGIN_RE.test(envLogin)) this.login = envLogin;
    if (envPass && envPass.length >= 4) this.password = envPass;
    if (envServer && EXNESS_SERVER_RE.test(envServer)) {
      this.server = envServer;
      this.platform = envServer.toLowerCase().includes('mt4') ? 'mt4' : 'mt5';
    }
    if (envPlatform === 'mt4' || envPlatform === 'mt5') this.platform = envPlatform;
    if (envSymbol && EXNESS_SYMBOL_RE.test(envSymbol)) this.symbol = envSymbol;

    if (Number(process.env.AUTOTRADER_FIXED_LOTS) >= 0.01) {
      this.lotMode = 'fixed';
      this.fixedLots = roundLot(Number(process.env.AUTOTRADER_FIXED_LOTS));
    }
    if (Number(process.env.AUTOTRADER_MAX_LOTS) >= 0.01) {
      this.maxLots = roundLot(Number(process.env.AUTOTRADER_MAX_LOTS));
    }
    if (Number(process.env.AUTOTRADER_MAX_OPEN) >= 1) {
      this.maxOpenPositions = Math.max(1, Math.min(10, Math.floor(Number(process.env.AUTOTRADER_MAX_OPEN))));
    }
    const rawDaily = (process.env.AUTOTRADER_MAX_DAILY_TRADES ?? '').trim().toLowerCase();
    if (rawDaily === '0' || rawDaily === 'unlimited') {
      this.maxDailyTrades = 0;
    } else if (rawDaily && Number.isFinite(Number(rawDaily)) && Number(rawDaily) > 0) {
      this.maxDailyTrades = Math.max(0, Math.min(10_000, Math.floor(Number(rawDaily))));
    }

    const envHasAllExness =
      Boolean(envLogin && EXNESS_LOGIN_RE.test(envLogin)) &&
      Boolean(envPass && envPass.length >= 4) &&
      Boolean(envServer && EXNESS_SERVER_RE.test(envServer));
    const envAutoTradeFlag = (process.env.AUTOTRADER_ENABLED ?? '').trim().toLowerCase();

    if (envAutoTradeFlag === 'true' && (this.executionMode === 'practice' || this.hasExnessCreds())) {
      this.armed = true;
    } else if (envAutoTradeFlag !== 'false' && envHasAllExness && saved?.armed === undefined) {
      // Single-deploy out-of-the-box: auto-arm when Exness credentials are configured via Coolify env vars
      this.armed = true;
    }

    if (this.executionMode === 'practice') {
      this.connected = true;
      this.connectionLabel = 'Practice Connected · Live XAU/USD';
      this.accountInfo = this.buildPracticeAccountInfo();
    } else if (this.hasExnessCreds()) {
      this.connectionLabel = `Saved · ${this.server}`;
    }
  }

  private persistConfig(): void {
    const saved = saveExnessVault({
      server: this.server,
      login: this.login,
      password: this.password,
      platform: this.platform,
      symbol: this.symbol,
      executionMode: this.executionMode,
      lotMode: this.lotMode,
      fixedLots: this.fixedLots,
      maxLots: this.maxLots,
      maxLotsCustomized: this.maxLotsCustomized,
      maxOpenPositions: this.maxOpenPositions,
      maxDailyTrades: this.maxDailyTrades,
      practiceStartingBalance: this.practiceStartingBalance,
      armed: this.armed,
    });
    if (saved && this.hasExnessCreds()) {
      this.persistedOnDisk = true;
    }
  }

  public isArmed(): boolean {
    return this.armed;
  }

  public isPasscodeRequired(): boolean {
    return (process.env.AUTOTRADER_ADMIN_PASSCODE ?? '').trim().length > 0;
  }

  public verifyAdminPasscode(provided: string | undefined): boolean {
    const required = (process.env.AUTOTRADER_ADMIN_PASSCODE ?? '').trim();
    if (!required) return true;
    return timingSafeMatch((provided ?? '').trim(), required);
  }

  public hasExnessCreds(): boolean {
    return (
      EXNESS_LOGIN_RE.test(this.login) &&
      this.password.length >= 4 &&
      EXNESS_SERVER_RE.test(this.server)
    );
  }

  private getDirectBase(): string {
    return this.platform === 'mt4' ? MT4_DIRECT_BASE : MT5_DIRECT_BASE;
  }

  private resetDailyCounterIfNeeded(): void {
    const today = todayUtcKey();
    if (today !== this.dailyKey) {
      this.dailyKey = today;
      this.dailyTradesCount = 0;
    }
  }

  private pushExecution(entry: Omit<ExecutionLogEntry, 'id' | 'time'>): ExecutionLogEntry {
    const record: ExecutionLogEntry = {
      id: this.nextLogId++,
      time: Date.now(),
      ...entry,
    };
    this.executions.unshift(record);
    if (this.executions.length > 50) this.executions.pop();
    return record;
  }

  private buildPracticeAccountInfo(): BrokerAccountInfo {
    const floating = this.practiceOpenPositions.reduce((acc, p) => acc + p.floatingPnl, 0);
    const equity = Number((this.practiceBalance + floating).toFixed(2));
    const usedMargin = this.practiceOpenPositions.reduce(
      (acc, p) => acc + (p.lots * 100 * p.currentPrice) / 2000,
      0
    );
    return {
      balance: Number(this.practiceBalance.toFixed(2)),
      equity,
      freeMargin: Number(Math.max(0, equity - usedMargin).toFixed(2)),
      currency: 'USD',
      leverage: 2000,
      broker: 'Practice Account (Live XAU/USD)',
      server: this.server || 'Practice-LiveFeed',
      platform: this.platform,
      connected: true,
      isPractice: true,
      updatedAt: Date.now(),
    };
  }

  public updatePracticeMarkToMarket(livePrice: number | null): Array<{
    ticket: string;
    direction: 'BUY' | 'SELL';
    lots: number;
    entryPrice: number;
    exitPrice: number;
    outcome: 'WIN' | 'LOSS';
    pnlDollars: number;
    newBalance: number;
    engineName: string;
    timeframe: Timeframe;
  }> {
    if (!livePrice || !Number.isFinite(livePrice) || livePrice < 100) return [];
    const closedEvents: Array<{
      ticket: string;
      direction: 'BUY' | 'SELL';
      lots: number;
      entryPrice: number;
      exitPrice: number;
      outcome: 'WIN' | 'LOSS';
      pnlDollars: number;
      newBalance: number;
      engineName: string;
      timeframe: Timeframe;
    }> = [];

    const remaining: OpenPositionInfo[] = [];
    for (const pos of this.practiceOpenPositions) {
      const ounces = pos.lots * 100;
      const hitTp = pos.direction === 'BUY' ? livePrice >= pos.tpPrice : livePrice <= pos.tpPrice;
      const hitSl = pos.direction === 'BUY' ? livePrice <= pos.slPrice : livePrice >= pos.slPrice;

      if (hitTp || hitSl) {
        const exitPrice = hitTp ? pos.tpPrice : pos.slPrice;
        const pnl =
          pos.direction === 'BUY'
            ? (exitPrice - pos.entryPrice) * ounces
            : (pos.entryPrice - exitPrice) * ounces;
        const pnlRounded = Number(pnl.toFixed(2));
        this.practiceBalance = Number((this.practiceBalance + pnlRounded).toFixed(2));
        const outcome: 'WIN' | 'LOSS' = hitTp ? 'WIN' : 'LOSS';
        closedEvents.push({
          ticket: pos.ticket,
          direction: pos.direction,
          lots: pos.lots,
          entryPrice: pos.entryPrice,
          exitPrice,
          outcome,
          pnlDollars: pnlRounded,
          newBalance: this.practiceBalance,
          engineName: pos.engineName,
          timeframe: pos.timeframe,
        });
        this.pushExecution({
          signalId: 0,
          timeframe: pos.timeframe,
          direction: pos.direction,
          symbol: pos.symbol,
          lots: pos.lots,
          entryPrice: pos.entryPrice,
          tpPrice: pos.tpPrice,
          slPrice: pos.slPrice,
          trigger: 'AUTO',
          status: 'EXECUTED',
          orderId: pos.ticket,
          isPractice: true,
          message: `Practice ${hitTp ? 'HIT TP' : 'HIT SL'} @ $${exitPrice.toFixed(2)} (${pnlRounded >= 0 ? '+' : '-'}$${Math.abs(pnlRounded).toFixed(2)})`,
        });
      } else {
        const floating =
          pos.direction === 'BUY'
            ? (livePrice - pos.entryPrice) * ounces
            : (pos.entryPrice - livePrice) * ounces;
        remaining.push({
          ...pos,
          currentPrice: Number(livePrice.toFixed(2)),
          floatingPnl: Number(floating.toFixed(2)),
        });
      }
    }

    this.practiceOpenPositions = remaining;
    if (this.executionMode === 'practice') {
      this.accountInfo = this.buildPracticeAccountInfo();
      this.connected = true;
      this.connectionLabel = 'Practice Connected · Live XAU/USD';
    }
    return closedEvents;
  }

  public async closePositionByTicket(
    ticket: string,
    livePrice: number | null
  ): Promise<{ ok: boolean; message: string; error?: string }> {
    // 1. Practice mode ticket
    if (this.executionMode === 'practice' || ticket.startsWith('SIM-')) {
      const idx = this.practiceOpenPositions.findIndex((p) => p.ticket === ticket);
      if (idx === -1) {
        return { ok: false, message: 'Position not found.', error: 'Open practice position not found.' };
      }
      const pos = this.practiceOpenPositions[idx];
      const closePx =
        livePrice && Number.isFinite(livePrice) && livePrice > 100 ? livePrice : pos.currentPrice;
      const ounces = pos.lots * 100;
      const pnl =
        pos.direction === 'BUY'
          ? (closePx - pos.entryPrice) * ounces
          : (pos.entryPrice - closePx) * ounces;
      const pnlRounded = Number(pnl.toFixed(2));
      this.practiceOpenPositions.splice(idx, 1);
      this.practiceBalance = Number((this.practiceBalance + pnlRounded).toFixed(2));
      if (this.executionMode === 'practice') {
        this.accountInfo = this.buildPracticeAccountInfo();
      }
      const sign = pnlRounded >= 0 ? '+' : '-';
      const msg = `Closed Practice #${pos.ticket} @ $${closePx.toFixed(2)} (${sign}$${Math.abs(pnlRounded).toFixed(2)})`;
      this.pushExecution({
        signalId: 0,
        timeframe: pos.timeframe,
        direction: pos.direction,
        symbol: pos.symbol,
        lots: pos.lots,
        entryPrice: pos.entryPrice,
        tpPrice: pos.tpPrice,
        slPrice: pos.slPrice,
        trigger: 'MANUAL_PUSH',
        status: 'EXECUTED',
        orderId: pos.ticket,
        isPractice: true,
        message: msg,
      });
      return { ok: true, message: msg };
    }

    // 2. Live Exness MT5 / MT4 ticket via Direct Gateway
    if (!/^\d{1,20}$/.test(ticket)) {
      return { ok: false, message: 'Invalid ticket number.', error: 'Invalid Exness ticket number.' };
    }

    try {
      const sessionId = await this.ensureDirectMtApiSession();
      const base = this.getDirectBase();
      const closePath = this.platform === 'mt4' ? '/OrderClose' : '/OrderCloseSafe';
      const qs = new URLSearchParams({
        id: sessionId,
        ticket,
        slippage: '30',
        comment: 'Aurum Close',
      });
      const resp = await fetch(`${base}${closePath}?${qs.toString()}`, {
        signal: AbortSignal.timeout(15_000),
      });
      const text = await resp.text();
      if (resp.status !== 200) {
        const err = parseMtApiError(text, `Could not close Exness ticket #${ticket}`);
        return { ok: false, message: err, error: err };
      }
      await this.refreshLiveAccountState(true);
      return { ok: true, message: `Closed live Exness position #${ticket}.` };
    } catch (err) {
      const msg = err instanceof Error ? err.message : `Failed to close Exness position #${ticket}`;
      return { ok: false, message: msg, error: msg };
    }
  }

  public resetPracticeAccount(startingBalance?: number): { ok: boolean; message: string } {
    if (typeof startingBalance === 'number' && Number.isFinite(startingBalance)) {
      this.practiceStartingBalance = Math.max(100, Math.min(1_000_000, Math.round(startingBalance)));
    }
    this.practiceOpenPositions = [];
    this.practiceBalance = this.practiceStartingBalance;
    if (this.executionMode === 'practice') {
      this.accountInfo = this.buildPracticeAccountInfo();
      this.connected = true;
      this.connectionLabel = 'Practice Connected · Live XAU/USD';
    }
    this.persistConfig();
    return {
      ok: true,
      message: `Practice balance reset to $${this.practiceStartingBalance.toLocaleString()}.`,
    };
  }

  public getPublicStatus(): PublicAutoTraderStatus {
    this.resetDailyCounterIfNeeded();
    const isPractice = this.executionMode === 'practice';
    return {
      executionMode: this.executionMode,
      armed: this.armed,
      connected: isPractice ? true : this.connected,
      connectionLabel: isPractice ? 'Practice Connected · Live XAU/USD' : this.connectionLabel,
      passcodeRequired: this.isPasscodeRequired(),
      hasExnessCreds: this.hasExnessCreds(),
      persistedOnDisk: this.persistedOnDisk,
      maskedLogin: maskLogin(this.login),
      server: this.server,
      platform: this.platform,
      symbol: this.symbol,
      lotMode: this.lotMode,
      fixedLots: this.fixedLots,
      maxLots: this.maxLots,
      maxOpenPositions: this.maxOpenPositions,
      maxDailyTrades: this.maxDailyTrades,
      dailyTradesCount: this.dailyTradesCount,
      practiceStartingBalance: this.practiceStartingBalance,
      openPositions: isPractice ? this.practiceOpenPositions : this.liveOpenPositions,
      accountInfo: isPractice ? this.buildPracticeAccountInfo() : this.accountInfo,
      lastError: isPractice ? null : this.lastError,
      executions: this.executions,
    };
  }

  public configure(input: Record<string, unknown>): { ok: boolean; error?: string } {
    let credsChanged = false;

    if (typeof input.login === 'string' && input.login.trim()) {
      const clean = input.login.trim();
      if (!EXNESS_LOGIN_RE.test(clean)) {
        return { ok: false, error: 'Exness Login must be numbers only (e.g. 123456789).' };
      }
      if (clean !== this.login) {
        this.login = clean;
        credsChanged = true;
      }
    }

    if (typeof input.password === 'string' && input.password.trim()) {
      const clean = input.password.trim();
      if (clean.length < 4 || clean.length > 128) {
        return { ok: false, error: 'Please enter your Exness trading password.' };
      }
      if (clean !== this.password) {
        this.password = clean;
        credsChanged = true;
      }
    }

    if (typeof input.server === 'string' && input.server.trim()) {
      const clean = input.server.trim();
      if (!EXNESS_SERVER_RE.test(clean)) {
        return { ok: false, error: 'Please enter a valid Exness server (e.g. Exness-MT5Trial10).' };
      }
      if (clean !== this.server) {
        this.server = clean;
        this.platform = clean.toLowerCase().includes('mt4') ? 'mt4' : 'mt5';
        credsChanged = true;
      }
    }

    if (credsChanged) {
      this.mtApiSessionId = '';
      this.accountInfo = null;
      this.liveOpenPositions = [];
      this.connected = false;
      this.connectionLabel = 'Saved · Click Confirm Connection';
    }

    if (input.platform === 'mt5' || input.platform === 'mt4') {
      this.platform = input.platform;
    }

    if (typeof input.symbol === 'string' && input.symbol.trim()) {
      const clean = input.symbol.trim();
      if (!EXNESS_SYMBOL_RE.test(clean)) {
        return { ok: false, error: 'Please select a valid Gold symbol (XAUUSDm, XAUUSD, or XAUUSDc).' };
      }
      this.symbol = clean;
    }

    if (input.lotMode === 'strategy' || input.lotMode === 'fixed') {
      this.lotMode = input.lotMode;
    }
    if (typeof input.fixedLots === 'number' && Number.isFinite(input.fixedLots)) {
      this.fixedLots = roundLot(Math.max(0.01, Math.min(10, input.fixedLots)));
      if (this.lotMode === 'fixed' && this.fixedLots > this.maxLots) {
        this.maxLots = this.fixedLots;
      }
    }
    if (typeof input.maxLots === 'number' && Number.isFinite(input.maxLots)) {
      const nextMax = roundLot(Math.max(0.01, Math.min(20, input.maxLots)));
      if (nextMax !== this.maxLots) {
        this.maxLotsCustomized = true;
      }
      this.maxLots = nextMax;
    }
    if (typeof input.maxOpenPositions === 'number' && Number.isFinite(input.maxOpenPositions)) {
      this.maxOpenPositions = Math.max(1, Math.min(10, Math.floor(input.maxOpenPositions)));
    }
    if (typeof input.maxDailyTrades === 'number' && Number.isFinite(input.maxDailyTrades)) {
      // 0 = Unlimited trades per day
      this.maxDailyTrades = Math.max(0, Math.min(10_000, Math.floor(input.maxDailyTrades)));
    }

    if (input.executionMode === 'live_exness' || input.executionMode === 'practice') {
      this.executionMode = input.executionMode;
      if (this.executionMode === 'practice') {
        this.connected = true;
        this.connectionLabel = 'Practice Connected · Live XAU/USD';
        this.accountInfo = this.buildPracticeAccountInfo();
        this.lastError = null;
      } else if (this.accountInfo?.isPractice) {
        this.accountInfo = null;
        this.connected = Boolean(this.mtApiSessionId);
        this.connectionLabel = this.connected
          ? `Connected · ${this.server}`
          : this.hasExnessCreds()
            ? 'Saved · Click Confirm Connection'
            : 'Not Connected';
      }
    }

    if (
      typeof input.practiceStartingBalance === 'number' &&
      Number.isFinite(input.practiceStartingBalance)
    ) {
      const nextBal = Math.max(100, Math.min(1_000_000, Math.round(input.practiceStartingBalance)));
      if (nextBal !== this.practiceStartingBalance && this.practiceOpenPositions.length === 0) {
        this.practiceStartingBalance = nextBal;
        this.practiceBalance = nextBal;
      }
    }

    if (typeof input.armed === 'boolean') {
      if (input.armed) {
        if (this.executionMode === 'live_exness' && !this.hasExnessCreds()) {
          return {
            ok: false,
            error: 'Enter your Exness Server, Login Number, and Password first.',
          };
        }
        this.armed = true;
        this.lastError = null;
      } else {
        this.armed = false;
      }
    }

    // Persist encrypted credentials & settings so every restart/redeploy retains them automatically
    this.persistConfig();
    return { ok: true };
  }

  private sidecarHeaders(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.sidecarSecret) h['X-Bridge-Secret'] = this.sidecarSecret;
    return h;
  }

  /**
   * Connects directly to Exness MT5 / MT4 using ONLY Server + Login + Password via Direct MT5/MT4 Gateway.
   * Works immediately right here on this platform with zero sign-up and zero third-party tokens!
   */
  private async ensureDirectMtApiSession(forceNew = false): Promise<string> {
    if (!this.hasExnessCreds()) {
      throw new Error('Enter your Exness Server, Account Login, and Trading Password first.');
    }

    const base = this.getDirectBase();
    if (!forceNew && this.mtApiSessionId) {
      try {
        const chk = await fetch(
          `${base}/CheckConnect?id=${encodeURIComponent(this.mtApiSessionId)}`,
          { signal: AbortSignal.timeout(6000) }
        );
        if (chk.status === 200) {
          const txt = (await chk.text()).trim();
          if (!txt.includes('Exception') && !txt.includes('Not connected')) {
            return this.mtApiSessionId;
          }
        }
      } catch {
        // Reconnect below
      }
    }

    const qs = new URLSearchParams({
      user: this.login,
      password: this.password,
      server: this.server,
      connectTimeoutSeconds: '18',
      connectToNearestByPing: 'true',
      errorReplyStatusCode: '400',
    });

    const resp = await fetch(`${base}/ConnectEx?${qs.toString()}`, {
      signal: AbortSignal.timeout(22_000),
    });
    const raw = (await resp.text()).trim();

    if (resp.status !== 200 || !raw || raw.startsWith('{')) {
      this.mtApiSessionId = '';
      this.connected = false;
      const errMsg = parseMtApiError(
        raw,
        `Could not log in to ${this.server}. Check your Exness Server, Login, and Trading Password.`
      );
      throw new Error(errMsg);
    }

    const cleanToken = raw.replace(/^"+|"+$/g, '').trim();
    if (cleanToken.length < 8) {
      throw new Error(`Unexpected response from ${this.server}. Please try again.`);
    }

    this.mtApiSessionId = cleanToken;
    return cleanToken;
  }

  private async fetchDirectAccountSummary(sessionId: string): Promise<{
    balance: number;
    equity: number;
    freeMargin: number;
    leverage: number;
    currency: string;
    isInvestor: boolean;
    accountType: string;
  }> {
    const base = this.getDirectBase();
    let lastSummary: Record<string, unknown> | null = null;

    for (let attempt = 0; attempt < 4; attempt++) {
      const resp = await fetch(
        `${base}/AccountSummary?id=${encodeURIComponent(sessionId)}`,
        { signal: AbortSignal.timeout(8000) }
      );
      if (resp.status === 200) {
        const data = (await resp.json().catch(() => null)) as Record<string, unknown> | null;
        if (data && typeof data.balance === 'number') {
          lastSummary = data;
          if (data.synced !== false) break;
        }
      }
      await new Promise((r) => setTimeout(r, 450));
    }

    if (!lastSummary) {
      throw new Error('Connected to Exness, but could not read account balance yet. Try again in a moment.');
    }

    return {
      balance: Number(lastSummary.balance ?? 0),
      equity: Number(lastSummary.equity ?? lastSummary.balance ?? 0),
      freeMargin: Number(lastSummary.freeMargin ?? lastSummary.equity ?? 0),
      leverage: Number(lastSummary.leverage ?? 0),
      currency: String(lastSummary.currency ?? 'USD') || 'USD',
      isInvestor: lastSummary.isInvestor === true,
      accountType: String(lastSummary.type ?? ''),
    };
  }

  private async autoResolveGoldSymbol(sessionId: string): Promise<void> {
    try {
      const base = this.getDirectBase();
      const resp = await fetch(
        `${base}/SymbolList?id=${encodeURIComponent(sessionId)}`,
        { signal: AbortSignal.timeout(7000) }
      );
      if (resp.status !== 200) return;
      const list = (await resp.json().catch(() => null)) as unknown;
      if (!Array.isArray(list) || list.length === 0) return;

      const names = list.map((x) => String(x)).filter(Boolean);
      if (names.includes(this.symbol)) return;

      const preferred = ['XAUUSDm', 'XAUUSD', 'XAUUSDc', 'GOLDm', 'GOLD'];
      for (const candidate of preferred) {
        if (names.includes(candidate)) {
          this.symbol = candidate;
          return;
        }
      }
      const anyGold = names.find((n) => isGoldSymbol(n));
      if (anyGold) this.symbol = anyGold;
    } catch {
      // Keep user-selected symbol if SymbolList is slow
    }
  }

  private async fetchDirectOpenPositions(sessionId: string): Promise<OpenPositionInfo[]> {
    try {
      const base = this.getDirectBase();
      const resp = await fetch(
        `${base}/OpenedOrders?id=${encodeURIComponent(sessionId)}`,
        { signal: AbortSignal.timeout(7000) }
      );
      if (resp.status !== 200) return this.liveOpenPositions;
      const raw = (await resp.json().catch(() => null)) as unknown;
      if (!Array.isArray(raw)) return [];

      const positions: OpenPositionInfo[] = [];
      for (const item of raw) {
        const o = item as Record<string, unknown>;
        const sym = String(o.symbol ?? '');
        const rawType = String(o.orderType ?? o.dealType ?? '').toLowerCase();
        // Only active market Buy/Sell positions (ignore pending orders)
        const isBuy = rawType === 'buy' || rawType === '0';
        const isSell = rawType === 'sell' || rawType === '1';
        if (!isBuy && !isSell) continue;

        const ticket = String(o.ticket ?? '');
        if (!ticket) continue;
        const lots = Number(o.lots ?? o.volume ?? 0.01);
        const entryPrice = Number(o.openPrice ?? 0);
        const currentPrice = Number(o.closePrice ?? entryPrice);
        const tpPrice = Number(o.takeProfit ?? 0);
        const slPrice = Number(o.stopLoss ?? 0);
        const profit = Number(o.profit ?? 0) + Number(o.swap ?? 0) + Number(o.commission ?? 0);

        positions.push({
          ticket,
          symbol: sym || this.symbol,
          direction: isBuy ? 'BUY' : 'SELL',
          lots: Number(lots.toFixed(2)),
          entryPrice: Number(entryPrice.toFixed(2)),
          currentPrice: Number(currentPrice.toFixed(2)),
          tpPrice: Number(tpPrice.toFixed(2)),
          slPrice: Number(slPrice.toFixed(2)),
          floatingPnl: Number(profit.toFixed(2)),
          openedAt: o.openTime ? new Date(String(o.openTime)).getTime() || Date.now() : Date.now(),
          engineName: String(o.comment ?? 'Exness MT5') || 'Exness MT5',
          timeframe: '5m',
          isPractice: false,
        });
      }
      return positions;
    } catch {
      return this.liveOpenPositions;
    }
  }

  /**
   * Keeps live Exness Balance, Equity, Free Margin, and Open Gold Positions refreshed automatically.
   */
  public async refreshLiveAccountState(force = false): Promise<void> {
    if (this.executionMode !== 'live_exness' || !this.mtApiSessionId || !this.connected) return;
    if (this.isRefreshingLive) return;
    if (!force && Date.now() - this.lastLiveRefreshAt < 5000) return;

    this.isRefreshingLive = true;
    try {
      const [summary, positions] = await Promise.all([
        this.fetchDirectAccountSummary(this.mtApiSessionId),
        this.fetchDirectOpenPositions(this.mtApiSessionId),
      ]);
      this.liveOpenPositions = positions;
      this.accountInfo = {
        balance: summary.balance,
        equity: summary.equity,
        freeMargin: summary.freeMargin,
        currency: summary.currency,
        leverage: summary.leverage,
        broker: 'Exness',
        server: this.server,
        platform: this.platform,
        connected: true,
        isPractice: false,
        updatedAt: Date.now(),
      };
      this.lastLiveRefreshAt = Date.now();
    } catch {
      // Clear stale session so ensureKeepAlive() or the next order immediately reconnects cleanly
      this.mtApiSessionId = '';
      this.connected = false;
    } finally {
      this.isRefreshingLive = false;
    }
  }

  /**
   * 24/7 Keep-Alive & Auto-Reconnect for the built-in Direct Exness MT5/MT4 Gateway.
   * Ensures single-deploy Coolify/Railpack instances stay connected to Exness forever:
   * - Automatically retries connection if boot had a transient network blip or session dropped.
   * - Periodically pings & refreshes active MT5/MT4 sessions so they never go idle.
   */
  public async ensureKeepAlive(): Promise<void> {
    if (this.executionMode !== 'live_exness' || !this.hasExnessCreds()) return;
    if (this.keepAliveInFlight) return;

    const now = Date.now();
    const usingSidecar = Boolean(getInternalSidecarBase());

    if (!this.connected || (!usingSidecar && !this.mtApiSessionId)) {
      if (now - this.lastKeepAliveAttemptAt < 45_000) return;
      this.keepAliveInFlight = true;
      this.lastKeepAliveAttemptAt = now;
      try {
        const res = await this.confirmExnessConnection();
        if (res.ok) {
          console.log(`[Exness 24/7] Connected live to ${this.server} (${this.symbol})`);
        }
      } catch {
        // Retry cleanly on next keep-alive interval
      } finally {
        this.keepAliveInFlight = false;
      }
      return;
    }

    if (!usingSidecar && now - this.lastLiveRefreshAt >= 45_000) {
      this.keepAliveInFlight = true;
      this.lastKeepAliveAttemptAt = now;
      try {
        const sid = await this.ensureDirectMtApiSession(false);
        this.mtApiSessionId = sid;
        await this.refreshLiveAccountState(true);
      } catch {
        this.mtApiSessionId = '';
        this.connected = false;
      } finally {
        this.keepAliveInFlight = false;
      }
    }
  }

  /**
   * Confirms live Exness connection directly using ONLY Server + Login + Password!
   */
  public async confirmExnessConnection(): Promise<{
    ok: boolean;
    accountInfo?: BrokerAccountInfo;
    message?: string;
    error?: string;
  }> {
    if (this.executionMode === 'practice') {
      const info = this.buildPracticeAccountInfo();
      this.accountInfo = info;
      this.connected = true;
      this.connectionLabel = 'Practice Connected · Live XAU/USD';
      this.lastError = null;
      return {
        ok: true,
        accountInfo: info,
        message: `Instant Practice Account Connected (Live XAU/USD) · Balance $${info.balance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD`,
      };
    }

    if (!this.hasExnessCreds()) {
      return {
        ok: false,
        error: 'Please enter your Exness Server, Account Login, and Trading Password.',
      };
    }

    // Priority 1: Private Coolify MT5 Sidecar (automatically used when deployed via docker-compose.yml)
    const sidecarBase = getInternalSidecarBase();
    if (sidecarBase) {
      try {
        const resp = await fetch(`${sidecarBase}/connect`, {
          method: 'POST',
          headers: this.sidecarHeaders(),
          body: JSON.stringify({
            login: this.login,
            password: this.password,
            server: this.server,
            symbol: this.symbol,
          }),
          signal: AbortSignal.timeout(15_000),
        });
        const data = (await resp.json().catch(() => null)) as {
          ok?: boolean;
          error?: string;
          balance?: number;
          equity?: number;
          freeMargin?: number;
          leverage?: number;
          currency?: string;
          broker?: string;
          server?: string;
        } | null;

        if (!resp.ok || !data?.ok) {
          this.connected = false;
          this.connectionLabel = 'Connection Failed';
          this.lastError = data?.error ?? `Exness rejected login on ${this.server}.`;
          return { ok: false, error: this.lastError };
        }

        const info: BrokerAccountInfo = {
          balance: Number(data.balance ?? 0),
          equity: Number(data.equity ?? data.balance ?? 0),
          freeMargin: Number(data.freeMargin ?? data.equity ?? 0),
          currency: String(data.currency ?? 'USD'),
          leverage: Number(data.leverage ?? 0),
          broker: String(data.broker ?? 'Exness'),
          server: String(data.server ?? this.server),
          platform: this.platform,
          connected: true,
          isPractice: false,
          updatedAt: Date.now(),
        };
        this.accountInfo = info;
        this.connected = true;
        this.connectionLabel = `Connected · ${info.server}`;
        this.lastError = null;
        return {
          ok: true,
          accountInfo: info,
          message: `Connected to Exness (${info.server}) · Balance $${info.balance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${info.currency}`,
        };
      } catch {
        // Fall through to Direct MT5/MT4 Gateway if local sidecar isn't reachable
      }
    }

    // Priority 2: Direct Exness MT5 / MT4 Gateway (works right here immediately with ONLY Server + Login + Password!)
    try {
      const sessionId = await this.ensureDirectMtApiSession(true);
      const [summary, positions] = await Promise.all([
        this.fetchDirectAccountSummary(sessionId),
        this.fetchDirectOpenPositions(sessionId),
        this.autoResolveGoldSymbol(sessionId),
      ]);

      const info: BrokerAccountInfo = {
        balance: summary.balance,
        equity: summary.equity,
        freeMargin: summary.freeMargin,
        currency: summary.currency,
        leverage: summary.leverage,
        broker: 'Exness',
        server: this.server,
        platform: this.platform,
        connected: true,
        isPractice: false,
        updatedAt: Date.now(),
      };
      this.accountInfo = info;
      this.liveOpenPositions = positions;
      this.connected = true;
      this.lastLiveRefreshAt = Date.now();
      this.connectionLabel = `Connected · ${this.server}`;
      this.lastError = summary.isInvestor
        ? 'Connected in Read-Only (Investor Password) mode. Enter your Trading Password to place trades.'
        : null;

      return {
        ok: true,
        accountInfo: info,
        message: summary.isInvestor
          ? `Connected to ${this.server} (Read-Only Investor Mode) · Balance $${info.balance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${info.currency}. Use your Trading Password to place orders.`
          : `Connected live to Exness (${this.server}) · Balance $${info.balance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${info.currency} · Gold Pair ${this.symbol}`,
      };
    } catch (err) {
      this.connected = false;
      this.connectionLabel = 'Connection Failed';
      this.lastError =
        err instanceof Error
          ? err.message
          : `Could not connect to ${this.server}. Check your Exness Server, Login, and Trading Password.`;
      return { ok: false, error: this.lastError };
    }
  }

  /**
   * Computes exact execution lot size from live connected MT5/Practice equity + user risk settings
   * so MT5 opens the EXACT same lot size calculated on screen (never choked by an outdated cap or
   * backtest-compounded balance).
   */
  private async resolveLiveExecutionLots(params: {
    entryPrice: number;
    slPrice: number;
    fallbackSignalLots: number;
    riskSettings?: LiveRiskSizingInput;
  }): Promise<number> {
    if (this.lotMode === 'fixed') {
      return roundLot(Math.min(this.maxLots, Math.max(0.01, this.fixedLots)));
    }

    const rs = params.riskSettings;
    if (rs?.lotSizingMode === 'manual_lot' && typeof rs.manualLotSize === 'number' && rs.manualLotSize >= 0.01) {
      return roundLot(Math.min(this.maxLots, Math.max(0.01, rs.manualLotSize)));
    }

    // Refresh real Exness MT5 equity right before sizing if cached summary is >15s old
    if (this.executionMode === 'live_exness' && this.hasExnessCreds()) {
      const stale = !this.accountInfo || this.accountInfo.isPractice || Date.now() - this.lastLiveRefreshAt > 15_000;
      if (stale) {
        try {
          if (!this.mtApiSessionId) {
            await this.ensureDirectMtApiSession(false);
          }
          await this.refreshLiveAccountState(true);
        } catch {
          // Fall back cleanly to last known equity or configured balance
        }
      }
    }

    let liveEquity: number | null = null;
    if (this.executionMode === 'practice') {
      liveEquity = this.buildPracticeAccountInfo().equity;
    } else if (this.accountInfo && !this.accountInfo.isPractice) {
      const eq = this.accountInfo.equity > 0 ? this.accountInfo.equity : this.accountInfo.balance;
      if (Number.isFinite(eq) && eq > 0) liveEquity = eq;
    }
    if ((!liveEquity || liveEquity <= 0) && rs?.fallbackEquity && rs.fallbackEquity > 0) {
      liveEquity = rs.fallbackEquity;
    }

    if (liveEquity && liveEquity > 0 && rs && Number.isFinite(rs.riskPercent) && rs.riskPercent > 0) {
      const sized = calculateEquityRiskLots({
        equity: liveEquity,
        riskPercent: rs.riskPercent,
        entryPrice: params.entryPrice,
        slPrice: params.slPrice,
        lotSizingMode: 'auto_risk',
        maxLots: this.maxLots,
      });
      return sized.lots;
    }

    return roundLot(Math.min(this.maxLots, Math.max(0.01, params.fallbackSignalLots)));
  }

  /**
   * Automatic zero-repaint signal execution when Auto-Trade is ON.
   */
  public async executeSignal(
    sig: SignalRecord,
    timeframe: Timeframe,
    engineName: string,
    liveSpotPrice: number | null,
    signalKey: string,
    riskSettings?: LiveRiskSizingInput
  ): Promise<ExecutionLogEntry | null> {
    if (!this.armed) return null;
    if (this.executedSignalKeys.has(signalKey)) return null;
    this.executedSignalKeys.add(signalKey);

    this.resetDailyCounterIfNeeded();
    const refPrice = liveSpotPrice && liveSpotPrice > 100 ? liveSpotPrice : sig.entryPrice;
    const lots = await this.resolveLiveExecutionLots({
      entryPrice: refPrice,
      slPrice: sig.slPrice,
      fallbackSignalLots: sig.standardLots,
      riskSettings,
    });

    if (this.maxDailyTrades > 0 && this.dailyTradesCount >= this.maxDailyTrades) {
      return this.pushExecution({
        signalId: sig.id,
        timeframe,
        direction: sig.direction,
        symbol: this.symbol,
        lots,
        entryPrice: refPrice,
        tpPrice: sig.tpPrice,
        slPrice: sig.slPrice,
        trigger: 'AUTO',
        status: 'SKIPPED',
        isPractice: this.executionMode === 'practice',
        message: `Daily trade limit reached (${this.maxDailyTrades}/${this.maxDailyTrades}).`,
      });
    }

    const validGeometry =
      sig.direction === 'BUY'
        ? sig.tpPrice > refPrice && sig.slPrice < refPrice
        : sig.tpPrice < refPrice && sig.slPrice > refPrice;

    if (!validGeometry) {
      return this.pushExecution({
        signalId: sig.id,
        timeframe,
        direction: sig.direction,
        symbol: this.symbol,
        lots,
        entryPrice: refPrice,
        tpPrice: sig.tpPrice,
        slPrice: sig.slPrice,
        trigger: 'AUTO',
        status: 'SKIPPED',
        isPractice: this.executionMode === 'practice',
        message: `Live price ($${refPrice.toFixed(2)}) already moved past SL/TP; skipped safely.`,
      });
    }

    return this.placeOrderOnExness({
      signalId: sig.id,
      timeframe,
      direction: sig.direction,
      lots,
      entryPrice: refPrice,
      tpPrice: Number(sig.tpPrice.toFixed(2)),
      slPrice: Number(sig.slPrice.toFixed(2)),
      comment: `Aurum ${timeframe} #${sig.id}`.slice(0, 31),
      engineName,
      trigger: 'AUTO',
    });
  }

  /**
   * One-Push Manual Trade Button: sends the selected strategy's BUY/SELL, Lot Size, TP, and SL
   * directly to Exness right now (ideal when manually switching strategies!).
   */
  public async executeManualPush(params: {
    signalId: number;
    timeframe: Timeframe;
    direction: 'BUY' | 'SELL';
    entryPrice: number;
    tpPrice: number;
    slPrice: number;
    standardLots: number;
    engineName: string;
    liveSpotPrice: number | null;
    riskSettings?: LiveRiskSizingInput;
  }): Promise<{ ok: boolean; execution: ExecutionLogEntry; error?: string }> {
    if (this.executionMode === 'live_exness' && !this.hasExnessCreds()) {
      const entry = this.pushExecution({
        signalId: params.signalId,
        timeframe: params.timeframe,
        direction: params.direction,
        symbol: this.symbol,
        lots: roundLot(params.standardLots),
        entryPrice: params.liveSpotPrice ?? params.entryPrice,
        tpPrice: params.tpPrice,
        slPrice: params.slPrice,
        trigger: 'MANUAL_PUSH',
        status: 'FAILED',
        message: 'Enter your Exness Server, Account Login, and Trading Password first.',
      });
      return { ok: false, execution: entry, error: entry.message };
    }

    const spot = params.liveSpotPrice && params.liveSpotPrice > 100 ? params.liveSpotPrice : params.entryPrice;
    const lots = await this.resolveLiveExecutionLots({
      entryPrice: spot,
      slPrice: params.slPrice,
      fallbackSignalLots: params.standardLots,
      riskSettings: params.riskSettings,
    });

    // Preserve exact strategy TP & SL if still valid around live spot; otherwise anchor same TP/SL distances to live spot so Exness never rejects stops
    let tp = Number(params.tpPrice.toFixed(2));
    let sl = Number(params.slPrice.toFixed(2));
    const tpDist = Math.max(1.0, Math.abs(params.tpPrice - params.entryPrice));
    const slDist = Math.max(1.0, Math.abs(params.entryPrice - params.slPrice));

    const validNow =
      params.direction === 'BUY' ? tp > spot + 0.5 && sl < spot - 0.5 : tp < spot - 0.5 && sl > spot + 0.5;

    if (!validNow) {
      tp = Number((params.direction === 'BUY' ? spot + tpDist : spot - tpDist).toFixed(2));
      sl = Number((params.direction === 'BUY' ? spot - slDist : spot + slDist).toFixed(2));
    }

    const execution = await this.placeOrderOnExness({
      signalId: params.signalId,
      timeframe: params.timeframe,
      direction: params.direction,
      lots,
      entryPrice: spot,
      tpPrice: tp,
      slPrice: sl,
      comment: `Aurum Manual ${params.timeframe}`.slice(0, 31),
      engineName: params.engineName,
      trigger: 'MANUAL_PUSH',
    });

    return {
      ok: execution.status === 'EXECUTED',
      execution,
      error: execution.status === 'EXECUTED' ? undefined : execution.message,
    };
  }

  private async placeOrderOnExness(order: {
    signalId: number;
    timeframe: Timeframe;
    direction: 'BUY' | 'SELL';
    lots: number;
    entryPrice: number;
    tpPrice: number;
    slPrice: number;
    comment: string;
    engineName: string;
    trigger: 'AUTO' | 'MANUAL_PUSH';
  }): Promise<ExecutionLogEntry> {
    // Path 0: Instant Practice Account (live XAU/USD simulated option)
    if (this.executionMode === 'practice') {
      if (this.practiceOpenPositions.length >= this.maxOpenPositions) {
        return this.pushExecution({
          ...order,
          symbol: this.symbol,
          status: 'SKIPPED',
          isPractice: true,
          message: `Max open Gold trades (${this.maxOpenPositions}) already active in Practice Account.`,
        });
      }
      const ticket = `SIM-${this.practiceTicketSeq++}`;
      const pos: OpenPositionInfo = {
        ticket,
        symbol: this.symbol,
        direction: order.direction,
        lots: order.lots,
        entryPrice: Number(order.entryPrice.toFixed(2)),
        currentPrice: Number(order.entryPrice.toFixed(2)),
        tpPrice: order.tpPrice,
        slPrice: order.slPrice,
        floatingPnl: 0,
        openedAt: Date.now(),
        engineName: order.engineName,
        timeframe: order.timeframe,
        isPractice: true,
      };
      this.practiceOpenPositions.unshift(pos);
      this.dailyTradesCount++;
      this.accountInfo = this.buildPracticeAccountInfo();
      this.connected = true;
      this.lastError = null;
      return this.pushExecution({
        ...order,
        symbol: this.symbol,
        status: 'EXECUTED',
        orderId: ticket,
        isPractice: true,
        message: `Practice Order Filled @ $${pos.entryPrice.toFixed(2)} · TP $${order.tpPrice.toFixed(2)} · SL $${order.slPrice.toFixed(2)} (#${ticket})`,
      });
    }

    // Path 1: Private Coolify MT5 Sidecar
    const sidecarBase = getInternalSidecarBase();
    if (sidecarBase) {
      try {
        const resp = await fetch(`${sidecarBase}/trade`, {
          method: 'POST',
          headers: this.sidecarHeaders(),
          body: JSON.stringify({
            login: this.login,
            password: this.password,
            server: this.server,
            symbol: this.symbol,
            action: order.direction,
            volume: order.lots,
            stopLoss: order.slPrice,
            takeProfit: order.tpPrice,
            maxOpenPositions: this.maxOpenPositions,
            magic: MAGIC_NUMBER,
            comment: order.comment,
          }),
          signal: AbortSignal.timeout(15_000),
        });

        const data = (await resp.json().catch(() => null)) as {
          ok?: boolean;
          orderId?: string | number;
          fillPrice?: number;
          error?: string;
          skipped?: boolean;
        } | null;

        if (data?.skipped) {
          return this.pushExecution({
            ...order,
            symbol: this.symbol,
            status: 'SKIPPED',
            message: data.error ?? `Max open Gold trades (${this.maxOpenPositions}) already active.`,
          });
        }

        if (resp.ok && data?.ok) {
          this.dailyTradesCount++;
          this.connected = true;
          this.lastError = null;
          const ticket = String(data.orderId ?? 'FILLED');
          return this.pushExecution({
            ...order,
            entryPrice:
              typeof data.fillPrice === 'number' && data.fillPrice > 100
                ? data.fillPrice
                : order.entryPrice,
            symbol: this.symbol,
            status: 'EXECUTED',
            orderId: ticket,
            message: `Filled on Exness (${this.server}) · Ticket #${ticket}`,
          });
        }
      } catch {
        // Fall through to Direct MT5/MT4 Gateway
      }
    }

    // Path 2: Direct Exness MT5 / MT4 Gateway (works right here immediately!)
    try {
      let sessionId = await this.ensureDirectMtApiSession();
      await this.autoResolveGoldSymbol(sessionId);

      // Enforce max open Gold positions for automatic trades
      if (order.trigger === 'AUTO') {
        const openNow = await this.fetchDirectOpenPositions(sessionId);
        this.liveOpenPositions = openNow;
        const openGold = openNow.filter((p) => isGoldSymbol(p.symbol));
        if (openGold.length >= this.maxOpenPositions) {
          return this.pushExecution({
            ...order,
            symbol: this.symbol,
            status: 'SKIPPED',
            message: `Max open Gold trades (${this.maxOpenPositions}) already active on Exness.`,
          });
        }
      }

      const base = this.getDirectBase();
      const sendPath = this.platform === 'mt4' ? '/OrderSend' : '/OrderSendSafe';

      const sendOnce = async (sid: string) => {
        const qs = new URLSearchParams({
          id: sid,
          symbol: this.symbol,
          operation: order.direction === 'BUY' ? 'Buy' : 'Sell',
          volume: order.lots.toFixed(2),
          stoploss: order.slPrice.toFixed(2),
          takeprofit: order.tpPrice.toFixed(2),
          slippage: '30',
          comment: order.comment,
          expertID: String(MAGIC_NUMBER),
        });
        const resp = await fetch(`${base}${sendPath}?${qs.toString()}`, {
          signal: AbortSignal.timeout(18_000),
        });
        const raw = await resp.text();
        return { status: resp.status, raw };
      };

      let result = await sendOnce(sessionId);
      // Auto-reconnect once if MT5 session timed out
      if (result.status !== 200 && /not connected|timeout|invalid id/i.test(result.raw)) {
        sessionId = await this.ensureDirectMtApiSession(true);
        result = await sendOnce(sessionId);
      }

      if (result.status !== 200) {
        const errMsg = parseMtApiError(result.raw, `Exness rejected order on ${this.symbol}.`);
        this.lastError = errMsg;
        return this.pushExecution({
          ...order,
          symbol: this.symbol,
          status: 'FAILED',
          message: errMsg,
        });
      }

      const filled = JSON.parse(result.raw) as {
        ticket?: string | number;
        openPrice?: number;
        lots?: number;
        stopLoss?: number;
        takeProfit?: number;
      };

      this.dailyTradesCount++;
      this.connected = true;
      this.connectionLabel = `Connected · ${this.server}`;
      this.lastError = null;
      const ticket = String(filled.ticket ?? 'FILLED');
      const fillPx =
        typeof filled.openPrice === 'number' && filled.openPrice > 100
          ? Number(filled.openPrice.toFixed(2))
          : order.entryPrice;

      // Refresh live balance & open positions immediately in background
      void this.refreshLiveAccountState(true);

      return this.pushExecution({
        ...order,
        entryPrice: fillPx,
        tpPrice:
          typeof filled.takeProfit === 'number' && filled.takeProfit > 100
            ? Number(filled.takeProfit.toFixed(2))
            : order.tpPrice,
        slPrice:
          typeof filled.stopLoss === 'number' && filled.stopLoss > 100
            ? Number(filled.stopLoss.toFixed(2))
            : order.slPrice,
        symbol: this.symbol,
        status: 'EXECUTED',
        orderId: ticket,
        isPractice: false,
        message: `Live Exness Order Filled @ $${fillPx.toFixed(2)} · Ticket #${ticket} (${this.server})`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Exness order error';
      this.lastError = msg;
      return this.pushExecution({
        ...order,
        symbol: this.symbol,
        status: 'FAILED',
        message: msg,
      });
    }
  }

  public async emergencyKillSwitch(closePositions: boolean): Promise<{
    ok: boolean;
    closedCount: number;
    message: string;
  }> {
    this.armed = false;
    this.persistConfig();
    if (!closePositions) {
      return { ok: true, closedCount: 0, message: 'Auto-Trade turned off.' };
    }

    if (this.executionMode === 'practice') {
      const openTickets = this.practiceOpenPositions.map((p) => p.ticket);
      let closedCount = 0;
      for (const t of openTickets) {
        const res = await this.closePositionByTicket(t, null);
        if (res.ok) closedCount++;
      }
      return {
        ok: true,
        closedCount,
        message: `Auto-Trade stopped. Closed ${closedCount} open Practice Gold position(s).`,
      };
    }

    const sidecarBase = getInternalSidecarBase();
    if (sidecarBase && this.hasExnessCreds()) {
      try {
        const resp = await fetch(`${sidecarBase}/close-all`, {
          method: 'POST',
          headers: this.sidecarHeaders(),
          body: JSON.stringify({
            login: this.login,
            password: this.password,
            server: this.server,
            symbol: this.symbol,
          }),
          signal: AbortSignal.timeout(12_000),
        });
        const data = (await resp.json().catch(() => null)) as { closedCount?: number } | null;
        if (resp.ok) {
          const closedCount = Number(data?.closedCount ?? 0);
          return {
            ok: true,
            closedCount,
            message: `Auto-Trade stopped. Closed ${closedCount} open Exness Gold position(s).`,
          };
        }
      } catch {
        // Fall through to Direct Gateway
      }
    }

    if (this.hasExnessCreds()) {
      try {
        const sessionId = await this.ensureDirectMtApiSession();
        const openNow = await this.fetchDirectOpenPositions(sessionId);
        const goldPositions = openNow.filter((p) => isGoldSymbol(p.symbol));
        let closedCount = 0;
        for (const pos of goldPositions) {
          const res = await this.closePositionByTicket(pos.ticket, null);
          if (res.ok) closedCount++;
        }
        await this.refreshLiveAccountState(true);
        return {
          ok: true,
          closedCount,
          message: `Auto-Trade stopped. Closed ${closedCount} open Exness Gold position(s).`,
        };
      } catch {
        return {
          ok: true,
          closedCount: 0,
          message: 'Auto-Trade stopped. Check your Exness app to confirm open trades are closed.',
        };
      }
    }

    return { ok: true, closedCount: 0, message: 'Auto-Trade turned off.' };
  }
}

export const exnessAutoTrader = new ExnessAutoTraderManager();

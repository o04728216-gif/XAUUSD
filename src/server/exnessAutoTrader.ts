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
export type BridgeMode = 'ea_bridge' | 'docker_sidecar' | 'practice' | 'waiting_ea';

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

export interface BrokerLiveQuote {
  symbol: string;
  bid: number;
  ask: number;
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
  bridgeMode: BridgeMode;
  armed: boolean;
  connected: boolean;
  connectionLabel: string;
  passcodeRequired: boolean;
  hasExnessCreds: boolean;
  persistedOnDisk: boolean;
  eaConnected: boolean;
  eaLastSeenAt: number | null;
  eaTradeAllowed: boolean;
  eaQuote: BrokerLiveQuote | null;
  eaBridgeKeyPreview: string;
  sidecarConfigured: boolean;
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

export interface EaCommandPayload {
  commandId: string;
  type: 'OPEN' | 'CLOSE' | 'CLOSE_ALL';
  symbol?: string;
  direction?: 'BUY' | 'SELL';
  lots?: number;
  tpPrice?: number;
  slPrice?: number;
  targetTpDist?: number;
  targetSlDist?: number;
  maxOpenPositions?: number;
  isAuto?: number;
  magic?: number;
  comment?: string;
  ticket?: string;
  createdAt: number;
  expiresAt: number;
}

export interface EaAckResult {
  commandId: string;
  ok: boolean;
  ticket: string;
  fillPrice: number;
  tpPrice: number;
  slPrice: number;
  closedCount: number;
  message: string;
}

interface QueuedEaCommand {
  payload: EaCommandPayload;
  dispatched: boolean;
  resolve: (ack: EaAckResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

const EXNESS_LOGIN_RE = /^\d{4,14}$/;
const EXNESS_SERVER_RE = /^[A-Za-z0-9._-]{3,64}$/;
const EXNESS_SYMBOL_RE = /^[A-Za-z0-9._#-]{3,24}$/;
const MAGIC_NUMBER = 77088;
const EA_HEARTBEAT_TTL_MS = 18_000;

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

function maskBridgeKey(key: string): string {
  if (key.length <= 10) return '••••••••';
  return `${key.slice(0, 6)}••••••••${key.slice(-4)}`;
}

function roundLot(raw: number): number {
  const clamped = Math.max(0.01, Math.min(50, Math.round(raw * 100) / 100));
  return Number(clamped.toFixed(2));
}

function todayUtcKey(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Resolves optional private self-hosted Docker MT5 sidecar URL strictly from server process.env (never user input).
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

function sanitizeShortText(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.replace(/[\r\n\t]/g, ' ').trim().slice(0, maxLen);
}

class ExnessAutoTraderManager {
  // Optional self-hosted sidecar credentials (live strictly in server memory, encrypted vault, or process.env)
  private login = '';
  private password = '';
  private server = '';
  private platform: ExnessPlatform = 'mt5';
  private symbol = 'XAUUSDm';

  // 100% Free Forever Self-Hosted EA Direct Bridge key (persisted across every deploy in encrypted vault)
  private eaBridgeKey = '';
  private eaLastHeartbeatAt: number | null = null;
  private eaTradeAllowed = true;
  private eaQuote: BrokerLiveQuote | null = null;
  private pendingCommands = new Map<string, QueuedEaCommand>();

  private sidecarSecret = (process.env.MT5_BRIDGE_SECRET ?? '').trim();
  private lastLiveRefreshAt = 0;
  private isRefreshingLive = false;
  private lastKeepAliveAttemptAt = 0;
  private keepAliveInFlight = false;

  private executionMode: ExecutionMode = 'live_exness';
  private armed = false;
  private connected = false;
  private connectionLabel = 'Ready · Connect Free MT5 EA';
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

  // Live Exness open positions synced directly from user's MT5 terminal or self-hosted sidecar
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
      if (typeof saved.eaBridgeKey === 'string' && /^[A-Za-z0-9_-]{24,128}$/.test(saved.eaBridgeKey.trim())) {
        this.eaBridgeKey = saved.eaBridgeKey.trim();
      }
      if (this.hasExnessCreds() || Boolean(this.eaBridgeKey)) {
        this.persistedOnDisk = true;
      }
    }

    // 2. Apply non-empty Coolify/server env vars as overrides (never erasing saved vault credentials!)
    const envBridgeKey = (process.env.EXNESS_EA_BRIDGE_KEY ?? '').trim();
    if (envBridgeKey.length >= 24) {
      this.eaBridgeKey = envBridgeKey;
    }

    if (!this.eaBridgeKey) {
      this.eaBridgeKey = crypto.randomBytes(24).toString('hex');
      this.persistConfig();
    }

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

    const envAutoTradeFlag = (process.env.AUTOTRADER_ENABLED ?? '').trim().toLowerCase();
    if (envAutoTradeFlag === 'true') {
      this.armed = true;
    } else if (envAutoTradeFlag === 'false' && saved?.armed === undefined) {
      this.armed = false;
    }

    if (this.executionMode === 'practice') {
      this.connected = true;
      this.connectionLabel = 'Practice Connected · Live XAU/USD';
      this.accountInfo = this.buildPracticeAccountInfo();
    } else if (getInternalSidecarBase() && this.hasExnessCreds()) {
      this.connectionLabel = `Self-Hosted Sidecar Ready · ${this.server}`;
    } else {
      this.connectionLabel = 'Waiting for Free MT5 EA Bridge';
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
      eaBridgeKey: this.eaBridgeKey,
    });
    if (saved) {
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

  public verifyEaBridgeKey(provided: string | undefined): boolean {
    if (!this.eaBridgeKey) return false;
    return timingSafeMatch((provided ?? '').trim(), this.eaBridgeKey);
  }

  public getEaBridgeKey(): string {
    return this.eaBridgeKey;
  }

  public rotateEaBridgeKey(): string {
    this.eaBridgeKey = crypto.randomBytes(24).toString('hex');
    this.eaLastHeartbeatAt = null;
    this.eaQuote = null;
    if (this.executionMode === 'live_exness' && !getInternalSidecarBase()) {
      this.connected = false;
      this.connectionLabel = 'Bridge Key Rotated · Re-download EA';
    }
    this.persistConfig();
    return this.eaBridgeKey;
  }

  public isEaBridgeLive(): boolean {
    return (
      this.eaLastHeartbeatAt !== null &&
      Date.now() - this.eaLastHeartbeatAt <= EA_HEARTBEAT_TTL_MS
    );
  }

  public hasExnessCreds(): boolean {
    return (
      EXNESS_LOGIN_RE.test(this.login) &&
      this.password.length >= 4 &&
      EXNESS_SERVER_RE.test(this.server)
    );
  }

  public hasActiveLiveConnection(): boolean {
    if (this.executionMode === 'practice') return true;
    if (this.isEaBridgeLive()) return true;
    if (getInternalSidecarBase() && this.hasExnessCreds() && this.connected) return true;
    return false;
  }

  private resolveBridgeMode(): BridgeMode {
    if (this.executionMode === 'practice') return 'practice';
    if (this.isEaBridgeLive()) return 'ea_bridge';
    if (getInternalSidecarBase() && this.hasExnessCreds()) return 'docker_sidecar';
    return 'waiting_ea';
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

  /**
   * Receives 1-second live telemetry from the user's 100% Free Forever AurumExnessBridge.mq5/.mq4 EA
   * and returns any queued trade/close commands immediately in the same HTTP round-trip!
   */
  public handleEaHeartbeat(raw: Record<string, unknown>): {
    ok: true;
    serverTime: number;
    commands: EaCommandPayload[];
  } {
    const now = Date.now();
    this.eaLastHeartbeatAt = now;

    const platform = raw.platform === 'mt4' ? 'mt4' : 'mt5';
    const loginStr = sanitizeShortText(raw.login, 20);
    const serverStr = sanitizeShortText(raw.server, 64);
    const brokerStr = sanitizeShortText(raw.broker, 64) || 'Exness';
    const currencyStr = sanitizeShortText(raw.currency, 12) || 'USD';
    const symbolStr = sanitizeShortText(raw.symbol, 24);

    if (EXNESS_LOGIN_RE.test(loginStr)) this.login = loginStr;
    if (EXNESS_SERVER_RE.test(serverStr)) this.server = serverStr;
    this.platform = platform;
    if (EXNESS_SYMBOL_RE.test(symbolStr)) {
      this.symbol = symbolStr;
    }

    const balance = Number(raw.balance);
    const equity = Number(raw.equity);
    const freeMargin = Number(raw.freeMargin);
    const leverage = Number(raw.leverage);

    const safeBal = Number.isFinite(balance) && balance >= 0 ? Number(balance.toFixed(2)) : 0;
    const safeEq = Number.isFinite(equity) && equity >= 0 ? Number(equity.toFixed(2)) : safeBal;
    const safeFree = Number.isFinite(freeMargin) && freeMargin >= 0 ? Number(freeMargin.toFixed(2)) : safeEq;
    const safeLev = Number.isFinite(leverage) && leverage >= 0 ? Math.floor(leverage) : 0;

    this.eaTradeAllowed = raw.tradeAllowed !== false;

    const bid = Number(raw.bid);
    const ask = Number(raw.ask);
    if (Number.isFinite(bid) && bid > 100 && Number.isFinite(ask) && ask > 100) {
      this.eaQuote = {
        symbol: this.symbol,
        bid: Number(bid.toFixed(3)),
        ask: Number(ask.toFixed(3)),
        updatedAt: now,
      };
    }

    const parsedPositions: OpenPositionInfo[] = [];
    if (Array.isArray(raw.positions)) {
      for (const item of raw.positions.slice(0, 50)) {
        if (!item || typeof item !== 'object') continue;
        const p = item as Record<string, unknown>;
        const ticket = sanitizeShortText(String(p.ticket ?? ''), 24);
        const dir = p.direction === 'SELL' ? 'SELL' : p.direction === 'BUY' ? 'BUY' : null;
        if (!ticket || !dir) continue;
        const sym = sanitizeShortText(p.symbol, 24) || this.symbol;
        const lots = Number(p.lots);
        const entryPrice = Number(p.entryPrice);
        const currentPrice = Number(p.currentPrice);
        const tpPrice = Number(p.tpPrice);
        const slPrice = Number(p.slPrice);
        const floatingPnl = Number(p.floatingPnl);
        const openedAt = Number(p.openedAt);

        parsedPositions.push({
          ticket,
          symbol: sym,
          direction: dir,
          lots: Number.isFinite(lots) ? Number(lots.toFixed(2)) : 0.01,
          entryPrice: Number.isFinite(entryPrice) ? Number(entryPrice.toFixed(2)) : 0,
          currentPrice: Number.isFinite(currentPrice) ? Number(currentPrice.toFixed(2)) : 0,
          tpPrice: Number.isFinite(tpPrice) ? Number(tpPrice.toFixed(2)) : 0,
          slPrice: Number.isFinite(slPrice) ? Number(slPrice.toFixed(2)) : 0,
          floatingPnl: Number.isFinite(floatingPnl) ? Number(floatingPnl.toFixed(2)) : 0,
          openedAt: Number.isFinite(openedAt) && openedAt > 0 ? openedAt : now,
          engineName: sanitizeShortText(p.comment, 40) || 'Exness MT5',
          timeframe: '1m',
          isPractice: false,
        });
      }
    }

    this.liveOpenPositions = parsedPositions;
    this.accountInfo = {
      balance: safeBal,
      equity: safeEq,
      freeMargin: safeFree,
      currency: currencyStr,
      leverage: safeLev,
      broker: brokerStr,
      server: this.server || 'Exness-MT5',
      platform,
      connected: true,
      isPractice: false,
      updatedAt: now,
    };
    this.lastLiveRefreshAt = now;

    if (this.executionMode === 'live_exness') {
      this.connected = true;
      this.connectionLabel = `Connected (Free Forever EA) · ${this.server || 'Exness'}`;
      this.lastError = this.eaTradeAllowed
        ? null
        : 'MT5 is connected, but "Algo Trading" is OFF in MetaTrader 5. Click the green Algo Trading button in MT5 toolbar so trades can execute.';
    }

    // Collect unexpired, undispatched commands for immediate execution by EA
    const toDispatch: EaCommandPayload[] = [];
    for (const [id, entry] of this.pendingCommands.entries()) {
      if (now > entry.payload.expiresAt) {
        clearTimeout(entry.timer);
        this.pendingCommands.delete(id);
        entry.resolve({
          commandId: id,
          ok: false,
          ticket: '',
          fillPrice: 0,
          tpPrice: 0,
          slPrice: 0,
          closedCount: 0,
          message: 'Command expired before MT5 terminal picked it up.',
        });
        continue;
      }
      if (!entry.dispatched) {
        entry.dispatched = true;
        toDispatch.push(entry.payload);
      }
    }

    return { ok: true, serverTime: now, commands: toDispatch };
  }

  /**
   * Receives immediate execution confirmation from AurumExnessBridge.mq5/.mq4 right after OrderSend/PositionClose.
   */
  public handleEaAck(raw: Record<string, unknown>): { ok: boolean } {
    const commandId = sanitizeShortText(raw.commandId, 64);
    if (!commandId) return { ok: false };

    const pending = this.pendingCommands.get(commandId);
    if (!pending) return { ok: true };

    clearTimeout(pending.timer);
    this.pendingCommands.delete(commandId);

    const ok = raw.ok === true;
    const ticket = sanitizeShortText(String(raw.ticket ?? ''), 32);
    const fillPrice = Number(raw.fillPrice);
    const tpPrice = Number(raw.tpPrice);
    const slPrice = Number(raw.slPrice);
    const closedCount = Number(raw.closedCount);
    const message = sanitizeShortText(raw.message, 220) || (ok ? 'Executed on Exness MT5' : 'Execution failed');

    pending.resolve({
      commandId,
      ok,
      ticket,
      fillPrice: Number.isFinite(fillPrice) ? Number(fillPrice.toFixed(2)) : 0,
      tpPrice: Number.isFinite(tpPrice) ? Number(tpPrice.toFixed(2)) : 0,
      slPrice: Number.isFinite(slPrice) ? Number(slPrice.toFixed(2)) : 0,
      closedCount: Number.isFinite(closedCount) ? Math.max(0, Math.floor(closedCount)) : 0,
      message,
    });
    return { ok: true };
  }

  private dispatchEaCommand(
    cmd: Omit<EaCommandPayload, 'commandId' | 'createdAt' | 'expiresAt'>,
    timeoutMs = 12_000
  ): Promise<EaAckResult> {
    const commandId = `cmd_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const now = Date.now();
    const payload: EaCommandPayload = {
      ...cmd,
      commandId,
      createdAt: now,
      expiresAt: now + timeoutMs,
    };

    return new Promise<EaAckResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingCommands.delete(commandId);
        resolve({
          commandId,
          ok: false,
          ticket: '',
          fillPrice: 0,
          tpPrice: 0,
          slPrice: 0,
          closedCount: 0,
          message:
            'Timed out waiting for Exness MT5 EA Bridge. Make sure MetaTrader 5 is open with AurumExnessBridge attached and Algo Trading ON.',
        });
      }, timeoutMs);

      this.pendingCommands.set(commandId, {
        payload,
        dispatched: false,
        resolve,
        timer,
      });
    });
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

    if (!/^\d{1,20}$/.test(ticket)) {
      return { ok: false, message: 'Invalid ticket number.', error: 'Invalid Exness ticket number.' };
    }

    // 2. 100% Free Forever EA Bridge
    if (this.isEaBridgeLive()) {
      const ack = await this.dispatchEaCommand({ type: 'CLOSE', ticket }, 12_000);
      if (!ack.ok) {
        return { ok: false, message: ack.message, error: ack.message };
      }
      this.liveOpenPositions = this.liveOpenPositions.filter((p) => p.ticket !== ticket);
      return { ok: true, message: ack.message || `Closed live Exness position #${ticket}.` };
    }

    // 3. Optional Self-Hosted Docker Sidecar
    const sidecarBase = getInternalSidecarBase();
    if (sidecarBase && this.hasExnessCreds()) {
      try {
        const resp = await fetch(`${sidecarBase}/close`, {
          method: 'POST',
          headers: this.sidecarHeaders(),
          body: JSON.stringify({
            login: this.login,
            password: this.password,
            server: this.server,
            symbol: this.symbol,
            ticket,
          }),
          signal: AbortSignal.timeout(12_000),
        });
        const data = (await resp.json().catch(() => null)) as { ok?: boolean; error?: string; message?: string } | null;
        if (resp.ok && data?.ok) {
          this.liveOpenPositions = this.liveOpenPositions.filter((p) => p.ticket !== ticket);
          return { ok: true, message: data.message ?? `Closed live Exness position #${ticket}.` };
        }
        return { ok: false, message: data?.error ?? `Could not close #${ticket}`, error: data?.error };
      } catch {
        // Fall through
      }
    }

    return {
      ok: false,
      message: 'Exness MT5 Bridge is offline. Open MetaTrader 5 with AurumExnessBridge attached.',
      error: 'Exness MT5 Bridge is offline.',
    };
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
    const eaLive = this.isEaBridgeLive();
    const sidecarConfigured = Boolean(getInternalSidecarBase());
    const liveConnected = eaLive || (sidecarConfigured && this.connected);

    if (!isPractice && !eaLive && !sidecarConfigured && this.connected) {
      this.connected = false;
      this.connectionLabel = 'Waiting for Free MT5 EA Bridge';
    }

    const label = isPractice
      ? 'Practice Connected · Live XAU/USD'
      : sidecarConfigured && this.connected
        ? `Connected (Built-In Free MT5) · ${this.server}`
        : eaLive
          ? `Connected (Free Forever EA) · ${this.server || 'Exness'}`
          : sidecarConfigured
            ? this.hasExnessCreds()
              ? `Built-In Free MT5 Ready · ${this.server}`
              : 'Built-In Free MT5 Ready · Enter Exness Login'
            : this.hasExnessCreds()
              ? 'Saved · Enable Docker Compose MT5 (or EA)'
              : 'Enter Exness Server, Login & Password';

    const freshQuote =
      this.eaQuote && Date.now() - this.eaQuote.updatedAt <= 25_000 ? this.eaQuote : null;

    return {
      executionMode: this.executionMode,
      bridgeMode: this.resolveBridgeMode(),
      armed: this.armed,
      connected: isPractice ? true : liveConnected,
      connectionLabel: label,
      passcodeRequired: this.isPasscodeRequired(),
      hasExnessCreds: this.hasExnessCreds(),
      persistedOnDisk: this.persistedOnDisk,
      eaConnected: eaLive,
      eaLastSeenAt: this.eaLastHeartbeatAt,
      eaTradeAllowed: this.eaTradeAllowed,
      eaQuote: liveConnected ? freshQuote : null,
      eaBridgeKeyPreview: maskBridgeKey(this.eaBridgeKey),
      sidecarConfigured,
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
      accountInfo: isPractice ? this.buildPracticeAccountInfo() : liveConnected ? this.accountInfo : null,
      lastError: isPractice ? null : this.lastError,
      executions: this.executions,
    };
  }

  public configure(input: Record<string, unknown>): { ok: boolean; error?: string } {
    if (typeof input.login === 'string' && input.login.trim()) {
      const clean = input.login.trim();
      if (!EXNESS_LOGIN_RE.test(clean)) {
        return { ok: false, error: 'Exness Login must be numbers only (e.g. 123456789).' };
      }
      this.login = clean;
    }

    if (typeof input.password === 'string' && input.password.trim()) {
      const clean = input.password.trim();
      if (clean.length < 4 || clean.length > 128) {
        return { ok: false, error: 'Please enter your Exness trading password.' };
      }
      this.password = clean;
    }

    if (typeof input.server === 'string' && input.server.trim()) {
      const clean = input.server.trim();
      if (!EXNESS_SERVER_RE.test(clean)) {
        return { ok: false, error: 'Please enter a valid Exness server (e.g. Exness-MT5Real14).' };
      }
      this.server = clean;
      this.platform = clean.toLowerCase().includes('mt4') ? 'mt4' : 'mt5';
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
      } else {
        const eaLive = this.isEaBridgeLive();
        const sidecarLive = Boolean(getInternalSidecarBase()) && this.connected && !this.accountInfo?.isPractice;
        this.connected = eaLive || sidecarLive;
        if (!this.connected && this.accountInfo?.isPractice) {
          this.accountInfo = null;
        }
        this.connectionLabel = sidecarLive
          ? `Connected (Built-In Free MT5) · ${this.server}`
          : eaLive
            ? `Connected (Free Forever EA) · ${this.server || 'Exness'}`
            : getInternalSidecarBase()
              ? 'Built-In Free MT5 Ready · Enter Exness Login'
              : 'Enter Exness Server, Login & Password';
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
        this.armed = true;
        this.lastError = null;
      } else {
        this.armed = false;
      }
    }

    this.persistConfig();
    return { ok: true };
  }

  private sidecarHeaders(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.sidecarSecret) h['X-Bridge-Secret'] = this.sidecarSecret;
    return h;
  }

  public async refreshLiveAccountState(force = false): Promise<void> {
    if (this.executionMode !== 'live_exness') return;
    // EA Bridge pushes fresh state automatically every 1 second!
    if (this.isEaBridgeLive()) return;

    const sidecarBase = getInternalSidecarBase();
    if (!sidecarBase || !this.hasExnessCreds() || this.isRefreshingLive) return;
    if (!force && Date.now() - this.lastLiveRefreshAt < 8_000) return;

    this.isRefreshingLive = true;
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
        signal: AbortSignal.timeout(10_000),
      });
      const data = (await resp.json().catch(() => null)) as {
        ok?: boolean;
        balance?: number;
        equity?: number;
        freeMargin?: number;
        leverage?: number;
        currency?: string;
        broker?: string;
        server?: string;
        symbol?: string;
        positions?: OpenPositionInfo[];
        bid?: number;
        ask?: number;
      } | null;
      if (resp.ok && data?.ok) {
        if (typeof data.symbol === 'string' && EXNESS_SYMBOL_RE.test(data.symbol.trim())) {
          this.symbol = data.symbol.trim();
        }
        this.connected = true;
        this.accountInfo = {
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
        if (Array.isArray(data.positions)) {
          this.liveOpenPositions = data.positions;
        }
        if (typeof data.bid === 'number' && data.bid > 100 && typeof data.ask === 'number' && data.ask > 100) {
          this.eaQuote = { symbol: this.symbol, bid: data.bid, ask: data.ask, updatedAt: Date.now() };
        }
        this.lastLiveRefreshAt = Date.now();
        this.lastError = null;
      }
    } catch {
      // Sidecar temporarily unreachable
    } finally {
      this.isRefreshingLive = false;
    }
  }

  public async ensureKeepAlive(): Promise<void> {
    if (this.executionMode !== 'live_exness') return;
    if (this.isEaBridgeLive()) return;
    if (this.keepAliveInFlight) return;

    const sidecarBase = getInternalSidecarBase();
    if (!sidecarBase || !this.hasExnessCreds()) return;

    const now = Date.now();
    if (now - this.lastKeepAliveAttemptAt < 45_000) return;
    this.keepAliveInFlight = true;
    this.lastKeepAliveAttemptAt = now;
    try {
      await this.refreshLiveAccountState(true);
    } finally {
      this.keepAliveInFlight = false;
    }
  }

  /**
   * Confirms live 100% Free Forever Exness connection (via Free MT5/MT4 EA Bridge or Self-Hosted Docker Sidecar).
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

    // Priority 1: Built-In 100% Free Forever Self-Hosted MT5 Docker Engine (Server + Login + Password out of the box!)
    const sidecarBase = getInternalSidecarBase();
    if (sidecarBase) {
      if (!this.hasExnessCreds()) {
        if (this.isEaBridgeLive() && this.accountInfo) {
          // Fall through to live EA bridge below
        } else {
          const err = 'Please enter your Exness Server, Account Login, and Trading Password.';
          this.lastError = err;
          return { ok: false, error: err };
        }
      } else {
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
            signal: AbortSignal.timeout(25_000),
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
            symbol?: string;
            bid?: number;
            ask?: number;
            positions?: OpenPositionInfo[];
          } | null;

          if (!resp.ok || !data?.ok) {
            this.connected = false;
            this.connectionLabel = 'Exness Login Rejected';
            this.lastError = data?.error ?? `Exness rejected login on ${this.server}. Verify Server, Login, and Trading Password.`;
            return { ok: false, error: this.lastError };
          }

          if (typeof data.symbol === 'string' && EXNESS_SYMBOL_RE.test(data.symbol.trim())) {
            this.symbol = data.symbol.trim();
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
          if (Array.isArray(data.positions)) this.liveOpenPositions = data.positions;
          if (typeof data.bid === 'number' && data.bid > 100 && typeof data.ask === 'number' && data.ask > 100) {
            this.eaQuote = { symbol: this.symbol, bid: data.bid, ask: data.ask, updatedAt: Date.now() };
          }
          this.lastLiveRefreshAt = Date.now();
          this.connected = true;
          this.connectionLabel = `Connected (Built-In Free MT5) · ${info.server}`;
          this.lastError = null;
          this.persistConfig();
          const spreadTxt =
            typeof data.bid === 'number' && typeof data.ask === 'number' && data.ask > data.bid
              ? ` · Spread $${(data.ask - data.bid).toFixed(2)}`
              : '';
          return {
            ok: true,
            accountInfo: info,
            message: `Connected to Exness (${info.server}) · Balance $${info.balance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${info.currency} · ${this.symbol}${spreadTxt}`,
          };
        } catch {
          if (!this.isEaBridgeLive()) {
            const msg =
              'Built-in Free MT5 Engine is still starting up (takes ~30–60s on first Coolify deploy). Wait a moment and click Confirm Exness Connection again.';
            this.connected = false;
            this.connectionLabel = 'Starting Built-In Free MT5...';
            this.lastError = msg;
            return { ok: false, error: msg };
          }
        }
      }
    }

    // Priority 2: 100% Free Forever Direct MT5/MT4 EA Bridge (if running on Desktop/VPS)
    if (this.isEaBridgeLive() && this.accountInfo) {
      this.connected = true;
      this.connectionLabel = `Connected (Free Forever EA) · ${this.accountInfo.server}`;
      const spreadTxt =
        this.eaQuote && this.eaQuote.ask > this.eaQuote.bid
          ? ` · Spread $${(this.eaQuote.ask - this.eaQuote.bid).toFixed(2)}`
          : '';
      if (!this.eaTradeAllowed) {
        this.lastError =
          'Connected to MetaTrader 5, but Algo Trading is OFF. Click the green "Algo Trading" button in MT5 toolbar.';
        return {
          ok: true,
          accountInfo: this.accountInfo,
          message: `Connected to Exness #${maskLogin(this.login)} (${this.accountInfo.server}) · Balance $${this.accountInfo.balance.toFixed(2)} — enable "Algo Trading" in MT5 to place orders.`,
        };
      }
      this.lastError = null;
      return {
        ok: true,
        accountInfo: this.accountInfo,
        message: `Connected to Exness (${this.accountInfo.server}) · Balance $${this.accountInfo.balance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${this.accountInfo.currency} · ${this.symbol}${spreadTxt}`,
      };
    }

    // Single-container deployment without Docker Compose MT5 engine or EA active yet
    this.connected = false;
    if (!this.hasExnessCreds()) {
      this.connectionLabel = 'Enter Exness Server, Login & Password';
      const msg = 'Please enter your Exness Server, Account Login, and Trading Password above.';
      this.lastError = msg;
      return { ok: false, error: msg };
    }

    this.connectionLabel = 'Saved · Enable Docker Compose MT5 (or EA)';
    const msg =
      'Your Exness login details are saved securely. To connect out-of-the-box with Server, Login & Password for $0 forever (zero mtapi.online trial), switch your Coolify deployment Build Pack to Docker Compose so the built-in Free MT5 Engine starts automatically — or expand "Desktop / VPS MT5 EA" below to connect right now.';
    this.lastError = msg;
    return { ok: false, error: msg };
  }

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

  private getFreshBrokerFillPrice(direction: 'BUY' | 'SELL'): number | null {
    if (!this.eaQuote) return null;
    if (Date.now() - this.eaQuote.updatedAt > 12_000) return null;
    const px = direction === 'BUY' ? this.eaQuote.ask : this.eaQuote.bid;
    return Number.isFinite(px) && px > 100 ? px : null;
  }

  /**
   * Automatic zero-repaint signal execution when Auto-Trade is ON.
   * Enforces strict freshness, anti-chase protection, and full positive R:R preservation on MT5.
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

    const origTpDist = Math.max(1.0, Math.abs(sig.tpPrice - sig.entryPrice));
    const origSlDist = Math.max(1.0, Math.abs(sig.entryPrice - sig.slPrice));

    // 1. Signal Freshness Guard: never chase an already-played-out candle on MT5
    const maxAgeMs =
      timeframe === '1m'
        ? 50_000
        : timeframe === '5m'
          ? 120_000
          : timeframe === '15m'
            ? 240_000
            : 360_000;
    const signalAgeMs = Math.max(0, Date.now() - sig.entryTime);
    if (signalAgeMs > maxAgeMs) {
      return this.pushExecution({
        signalId: sig.id,
        timeframe,
        direction: sig.direction,
        symbol: this.symbol,
        lots: roundLot(sig.standardLots),
        entryPrice: liveSpotPrice && liveSpotPrice > 100 ? liveSpotPrice : sig.entryPrice,
        tpPrice: sig.tpPrice,
        slPrice: sig.slPrice,
        trigger: 'AUTO',
        status: 'SKIPPED',
        isPractice: this.executionMode === 'practice',
        message: `Signal was ${Math.round(signalAgeMs / 1000)}s old on ${timeframe.toUpperCase()}; skipped to prevent late/chased MT5 entry.`,
      });
    }

    // 2. Refresh live broker quote/equity from Built-In Free MT5 Engine if active and stale (>5s)
    if (
      this.executionMode === 'live_exness' &&
      !this.isEaBridgeLive() &&
      getInternalSidecarBase() &&
      this.hasExnessCreds() &&
      Date.now() - this.lastLiveRefreshAt > 5_000
    ) {
      await this.refreshLiveAccountState(true);
    }

    // Resolve true live execution price (prefer real-time Exness MT5 Ask/Bid)
    const brokerFillEst = this.executionMode === 'live_exness' ? this.getFreshBrokerFillPrice(sig.direction) : null;
    const refPrice =
      brokerFillEst && brokerFillEst > 100
        ? brokerFillEst
        : liveSpotPrice && liveSpotPrice > 100
          ? liveSpotPrice
          : sig.entryPrice;

    // 3. Anti-Chase Guard: NEVER enter if price already moved >35% toward TP or >45% toward SL
    const movedTowardTp =
      sig.direction === 'BUY' ? refPrice - sig.entryPrice : sig.entryPrice - refPrice;
    const movedTowardSl = -movedTowardTp;

    if (movedTowardTp > origTpDist * 0.35) {
      const pctUsed = Math.round((movedTowardTp / origTpDist) * 100);
      return this.pushExecution({
        signalId: sig.id,
        timeframe,
        direction: sig.direction,
        symbol: this.symbol,
        lots: roundLot(sig.standardLots),
        entryPrice: Number(refPrice.toFixed(2)),
        tpPrice: sig.tpPrice,
        slPrice: sig.slPrice,
        trigger: 'AUTO',
        status: 'SKIPPED',
        isPractice: this.executionMode === 'practice',
        message: `Skipped chased entry: live price ($${refPrice.toFixed(2)}) already moved ${pctUsed}% toward TP ($${sig.tpPrice.toFixed(2)}).`,
      });
    }

    if (movedTowardSl > origSlDist * 0.45) {
      const pctSl = Math.round((movedTowardSl / origSlDist) * 100);
      return this.pushExecution({
        signalId: sig.id,
        timeframe,
        direction: sig.direction,
        symbol: this.symbol,
        lots: roundLot(sig.standardLots),
        entryPrice: Number(refPrice.toFixed(2)),
        tpPrice: sig.tpPrice,
        slPrice: sig.slPrice,
        trigger: 'AUTO',
        status: 'SKIPPED',
        isPractice: this.executionMode === 'practice',
        message: `Skipped adverse drift: live price ($${refPrice.toFixed(2)}) already moved ${pctSl}% toward SL ($${sig.slPrice.toFixed(2)}).`,
      });
    }

    // 4. Preserve exact full strategy positive R:R anchored cleanly to real live Exness execution price
    const finalTp = Number(
      (sig.direction === 'BUY' ? refPrice + origTpDist : refPrice - origTpDist).toFixed(2)
    );
    const finalSl = Number(
      (sig.direction === 'BUY' ? refPrice - origSlDist : refPrice + origSlDist).toFixed(2)
    );

    const lots = await this.resolveLiveExecutionLots({
      entryPrice: refPrice,
      slPrice: finalSl,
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
        entryPrice: Number(refPrice.toFixed(2)),
        tpPrice: finalTp,
        slPrice: finalSl,
        trigger: 'AUTO',
        status: 'SKIPPED',
        isPractice: this.executionMode === 'practice',
        message: `Daily trade limit reached (${this.maxDailyTrades}/${this.maxDailyTrades}).`,
      });
    }

    return this.placeOrderOnExness({
      signalId: sig.id,
      timeframe,
      direction: sig.direction,
      lots,
      entryPrice: Number(refPrice.toFixed(2)),
      tpPrice: finalTp,
      slPrice: finalSl,
      targetTpDist: origTpDist,
      targetSlDist: origSlDist,
      comment: `Aurum ${timeframe} #${sig.id}`.slice(0, 31),
      engineName,
      trigger: 'AUTO',
    });
  }

  /**
   * One-Push Manual Trade Button: sends BUY/SELL, Lot Size, TP, and SL straight to Exness right now.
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
    if (
      this.executionMode === 'live_exness' &&
      !this.isEaBridgeLive() &&
      !(getInternalSidecarBase() && this.hasExnessCreds())
    ) {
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
        message:
          'Exness MT5 Engine is not connected yet. Switch Coolify Build Pack to Docker Compose to connect out-of-the-box with Server, Login & Password ($0 forever), or connect via the optional MT5 EA.',
      });
      return { ok: false, execution: entry, error: entry.message };
    }

    if (
      this.executionMode === 'live_exness' &&
      !this.isEaBridgeLive() &&
      getInternalSidecarBase() &&
      this.hasExnessCreds() &&
      Date.now() - this.lastLiveRefreshAt > 5_000
    ) {
      await this.refreshLiveAccountState(true);
    }

    const brokerPx = this.executionMode === 'live_exness' ? this.getFreshBrokerFillPrice(params.direction) : null;
    const spot =
      brokerPx && brokerPx > 100
        ? brokerPx
        : params.liveSpotPrice && params.liveSpotPrice > 100
          ? params.liveSpotPrice
          : params.entryPrice;

    const tpDist = Math.max(1.0, Math.abs(params.tpPrice - params.entryPrice));
    const slDist = Math.max(1.0, Math.abs(params.entryPrice - params.slPrice));
    const origRr = tpDist / slDist;

    let tp = Number(params.tpPrice.toFixed(2));
    let sl = Number(params.slPrice.toFixed(2));
    const remTp = params.direction === 'BUY' ? tp - spot : spot - tp;
    const remSl = params.direction === 'BUY' ? spot - sl : sl - spot;
    const validFullRr =
      remTp >= tpDist * 0.85 && remSl >= slDist * 0.5 && remTp / Math.max(0.1, remSl) >= origRr * 0.92;

    if (!validFullRr) {
      tp = Number((params.direction === 'BUY' ? spot + tpDist : spot - tpDist).toFixed(2));
      sl = Number((params.direction === 'BUY' ? spot - slDist : spot + slDist).toFixed(2));
    }

    const lots = await this.resolveLiveExecutionLots({
      entryPrice: spot,
      slPrice: sl,
      fallbackSignalLots: params.standardLots,
      riskSettings: params.riskSettings,
    });

    const execution = await this.placeOrderOnExness({
      signalId: params.signalId,
      timeframe: params.timeframe,
      direction: params.direction,
      lots,
      entryPrice: Number(spot.toFixed(2)),
      tpPrice: tp,
      slPrice: sl,
      targetTpDist: tpDist,
      targetSlDist: slDist,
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
    targetTpDist?: number;
    targetSlDist?: number;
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

    // Path 1: 100% Free Forever Exness MT5/MT4 EA Direct Bridge (Primary — ZERO paid APIs, ZERO trials!)
    if (this.isEaBridgeLive()) {
      if (!this.eaTradeAllowed) {
        return this.pushExecution({
          ...order,
          symbol: this.symbol,
          status: 'FAILED',
          isPractice: false,
          message: 'Algo Trading is OFF in MetaTrader 5. Click the green "Algo Trading" button in MT5.',
        });
      }

      const ack = await this.dispatchEaCommand(
        {
          type: 'OPEN',
          symbol: this.symbol,
          direction: order.direction,
          lots: order.lots,
          tpPrice: order.tpPrice,
          slPrice: order.slPrice,
          targetTpDist: order.targetTpDist ?? Math.abs(order.tpPrice - order.entryPrice),
          targetSlDist: order.targetSlDist ?? Math.abs(order.entryPrice - order.slPrice),
          maxOpenPositions: this.maxOpenPositions,
          isAuto: order.trigger === 'AUTO' ? 1 : 0,
          magic: MAGIC_NUMBER,
          comment: order.comment,
        },
        12_000
      );

      if (!ack.ok) {
        const isSkipped = /^SKIPPED:/i.test(ack.message);
        if (!isSkipped) this.lastError = ack.message;
        return this.pushExecution({
          ...order,
          symbol: this.symbol,
          status: isSkipped ? 'SKIPPED' : 'FAILED',
          isPractice: false,
          message: ack.message.replace(/^SKIPPED:\s*/i, ''),
        });
      }

      this.dailyTradesCount++;
      this.connected = true;
      this.lastError = null;
      const fillPx = ack.fillPrice > 100 ? ack.fillPrice : order.entryPrice;
      const appliedTp = ack.tpPrice > 100 ? ack.tpPrice : order.tpPrice;
      const appliedSl = ack.slPrice > 100 ? ack.slPrice : order.slPrice;
      const ticket = ack.ticket || 'FILLED';

      return this.pushExecution({
        ...order,
        entryPrice: fillPx,
        tpPrice: appliedTp,
        slPrice: appliedSl,
        symbol: this.symbol,
        status: 'EXECUTED',
        orderId: ticket,
        isPractice: false,
        message: `Live Exness Filled @ $${fillPx.toFixed(2)} · TP $${appliedTp.toFixed(2)} · SL $${appliedSl.toFixed(2)} · Ticket #${ticket}`,
      });
    }

    // Path 2: Self-Hosted Free Docker MT5 Sidecar (docker-compose.yml)
    const sidecarBase = getInternalSidecarBase();
    if (sidecarBase && this.hasExnessCreds()) {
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
            targetTpDist: order.targetTpDist ?? Math.abs(order.tpPrice - order.entryPrice),
            targetSlDist: order.targetSlDist ?? Math.abs(order.entryPrice - order.slPrice),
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
          tpPrice?: number;
          slPrice?: number;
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
          const fillPx =
            typeof data.fillPrice === 'number' && data.fillPrice > 100 ? data.fillPrice : order.entryPrice;
          return this.pushExecution({
            ...order,
            entryPrice: fillPx,
            tpPrice: typeof data.tpPrice === 'number' && data.tpPrice > 100 ? data.tpPrice : order.tpPrice,
            slPrice: typeof data.slPrice === 'number' && data.slPrice > 100 ? data.slPrice : order.slPrice,
            symbol: this.symbol,
            status: 'EXECUTED',
            orderId: ticket,
            message: `Filled on Exness (${this.server}) via Free Sidecar · Ticket #${ticket}`,
          });
        }

        const errMsg = data?.error ?? 'Self-hosted MT5 sidecar rejected order.';
        this.lastError = errMsg;
        return this.pushExecution({
          ...order,
          symbol: this.symbol,
          status: 'FAILED',
          message: errMsg,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Self-hosted MT5 sidecar unreachable';
        this.lastError = msg;
        return this.pushExecution({
          ...order,
          symbol: this.symbol,
          status: 'FAILED',
          message: msg,
        });
      }
    }

    const offlineMsg =
      'Exness MT5 Bridge is offline. Attach AurumExnessBridge.mq5 to MetaTrader 5 (100% Free Forever) to execute live trades.';
    this.lastError = offlineMsg;
    return this.pushExecution({
      ...order,
      symbol: this.symbol,
      status: 'FAILED',
      message: offlineMsg,
    });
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

    if (this.isEaBridgeLive()) {
      const ack = await this.dispatchEaCommand({ type: 'CLOSE_ALL' }, 12_000);
      if (ack.ok) {
        this.liveOpenPositions = [];
        return {
          ok: true,
          closedCount: ack.closedCount,
          message: `Auto-Trade stopped. ${ack.message}`,
        };
      }
      return {
        ok: true,
        closedCount: 0,
        message: `Auto-Trade stopped. ${ack.message}`,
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
        // Ignore if unreachable
      }
    }

    return { ok: true, closedCount: 0, message: 'Auto-Trade turned off.' };
  }
}

export const exnessAutoTrader = new ExnessAutoTraderManager();

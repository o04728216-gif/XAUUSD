import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { LookbackWindow, RrMode, SignalEngineId, Timeframe } from '../types/strategy.ts';

export interface PersistedExnessConfig {
  server: string;
  login: string;
  password: string;
  platform: 'mt5' | 'mt4';
  symbol: string;
  executionMode: 'live_exness' | 'practice';
  lotMode: 'strategy' | 'fixed';
  fixedLots: number;
  maxLots: number;
  maxLotsCustomized?: boolean;
  maxOpenPositions: number;
  maxDailyTrades: number; // 0 = Unlimited
  practiceStartingBalance: number;
  armed: boolean;
  eaBridgeKey?: string;
}

export interface PersistedTelegramConfig {
  botToken: string;
  chatId: string;
  telegramEnabled: boolean;
  timeframe: Timeframe;
  rrMode: RrMode;
  engineId: SignalEngineId;
  startingBalance: number;
  riskPercent: number;
  lotSizingMode?: 'auto_risk' | 'manual_lot';
  manualLotSize?: number;
  autoSwitchTimeframe?: boolean;
  minConfidence?: number;
  skipNewsSpikes: boolean;
  skipWeekends?: boolean;
  lookback?: LookbackWindow;
  autoCompound: boolean;
  notifyNewSignal: boolean;
  notifyOutcome: boolean;
  releaseHash?: string;
}

export interface EncryptedVaultData {
  version: 1;
  updatedAt: number;
  exness?: Partial<PersistedExnessConfig>;
  telegram?: Partial<PersistedTelegramConfig>;
}

const VAULT_FILENAME = 'vault.enc';
const KEY_FILENAME = '.vault.key';
const KEY_SALT = Buffer.from('aurum-signals-vault-salt-v1', 'utf8');

function resolveDataDir(): string {
  const envDir = (process.env.AURUM_DATA_DIR ?? '').trim();
  let base: string;
  if (envDir) {
    base = path.resolve(envDir);
  } else {
    // Auto-detect Coolify / Docker persistent volume mounted at /app/data
    let hasAppData = false;
    try {
      if (fs.existsSync('/app/data') && fs.statSync('/app/data').isDirectory()) {
        fs.accessSync('/app/data', fs.constants.W_OK);
        hasAppData = true;
      }
    } catch {
      hasAppData = false;
    }
    base = hasAppData ? '/app/data' : path.resolve(process.cwd(), '.aurum-data');
  }
  try {
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  } catch {
    // Directory may already exist with container volume permissions
  }
  return base;
}

function getVaultFilePath(): string {
  const dir = resolveDataDir();
  const target = path.resolve(dir, VAULT_FILENAME);
  if (!target.startsWith(dir + path.sep)) {
    throw new Error('Invalid vault path');
  }
  return target;
}

function getKeyFilePath(): string {
  const dir = resolveDataDir();
  const target = path.resolve(dir, KEY_FILENAME);
  if (!target.startsWith(dir + path.sep)) {
    throw new Error('Invalid key path');
  }
  return target;
}

/**
 * Derives a 32-byte AES-256-GCM encryption key.
 * Uses AURUM_ENCRYPTION_KEY env var when provided; otherwise persists an auto-generated
 * 32-byte random key inside the private data directory (mode 0600, outside git) so saved
 * credentials survive every server restart and Docker/Coolify redeploy automatically.
 */
function getMasterKey(): Buffer {
  const envSecret = (process.env.AURUM_ENCRYPTION_KEY ?? '').trim();
  if (envSecret.length >= 8) {
    return crypto.scryptSync(envSecret, KEY_SALT, 32);
  }

  const keyPath = getKeyFilePath();
  try {
    if (fs.existsSync(keyPath)) {
      const hex = fs.readFileSync(keyPath, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        return Buffer.from(hex, 'hex');
      }
    }
  } catch {
    // Fall through to generate a fresh key
  }

  const freshKey = crypto.randomBytes(32);
  try {
    const tmpPath = `${keyPath}.tmp.${process.pid}`;
    fs.writeFileSync(tmpPath, freshKey.toString('hex'), { mode: 0o600 });
    fs.renameSync(tmpPath, keyPath);
  } catch {
    // If filesystem is read-only, still return valid key for process lifetime
  }
  return freshKey;
}

let cachedVault: EncryptedVaultData | null = null;

export function loadVault(): EncryptedVaultData {
  if (cachedVault) return cachedVault;

  const fallback: EncryptedVaultData = { version: 1, updatedAt: 0 };
  try {
    const vaultPath = getVaultFilePath();
    if (!fs.existsSync(vaultPath)) {
      cachedVault = fallback;
      return fallback;
    }

    const raw = fs.readFileSync(vaultPath, 'utf8').trim();
    const parsed = JSON.parse(raw) as {
      v?: number;
      iv?: string;
      tag?: string;
      data?: string;
    };
    if (!parsed.iv || !parsed.tag || !parsed.data) {
      cachedVault = fallback;
      return fallback;
    }

    const key = getMasterKey();
    const iv = Buffer.from(parsed.iv, 'base64');
    const tag = Buffer.from(parsed.tag, 'base64');
    const ciphertext = Buffer.from(parsed.data, 'base64');

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const decrypted = JSON.parse(plaintext) as EncryptedVaultData;

    if (decrypted && typeof decrypted === 'object') {
      cachedVault = {
        version: 1,
        updatedAt: typeof decrypted.updatedAt === 'number' ? decrypted.updatedAt : Date.now(),
        exness: decrypted.exness && typeof decrypted.exness === 'object' ? decrypted.exness : undefined,
        telegram:
          decrypted.telegram && typeof decrypted.telegram === 'object' ? decrypted.telegram : undefined,
      };
      return cachedVault;
    }
  } catch {
    // Corrupted file or changed encryption key — start cleanly without crashing server
  }

  cachedVault = fallback;
  return fallback;
}

function writeVault(next: EncryptedVaultData): boolean {
  try {
    const vaultPath = getVaultFilePath();
    const key = getMasterKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const plaintext = Buffer.from(JSON.stringify(next), 'utf8');
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();

    const envelope = JSON.stringify({
      v: 1,
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      data: encrypted.toString('base64'),
    });

    const tmpPath = `${vaultPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, envelope, { mode: 0o600 });
    fs.renameSync(tmpPath, vaultPath);
    cachedVault = next;
    return true;
  } catch {
    return false;
  }
}

export function saveExnessVault(partial: Partial<PersistedExnessConfig>): boolean {
  const current = loadVault();
  const mergedExness: Partial<PersistedExnessConfig> = {
    ...(current.exness ?? {}),
    ...partial,
  };
  return writeVault({
    version: 1,
    updatedAt: Date.now(),
    exness: mergedExness,
    telegram: current.telegram,
  });
}

export function saveTelegramVault(partial: Partial<PersistedTelegramConfig>): boolean {
  const current = loadVault();
  const mergedTelegram: Partial<PersistedTelegramConfig> = {
    ...(current.telegram ?? {}),
    ...partial,
  };
  return writeVault({
    version: 1,
    updatedAt: Date.now(),
    exness: current.exness,
    telegram: mergedTelegram,
  });
}

export function hasPersistedVaultFile(): boolean {
  try {
    return fs.existsSync(getVaultFilePath());
  } catch {
    return false;
  }
}

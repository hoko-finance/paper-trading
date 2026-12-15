import { createHash } from 'node:crypto';
import {
  keyFor,
  type MasterKeyring,
  open,
  openJson,
  seal,
  sealJson,
} from './envelope';

export { type MasterKeyring, UnknownMasterKeyError } from './envelope';
export {
  decryptMarketDataCredentials,
  encryptMarketDataCredentials,
  type MarketDataCredentialsOwner,
  type MarketDataCredentialsRow,
  rewrapMarketDataDek,
} from './market-data';

export function parseMasterKey(base64: string, name: string): Buffer {
  const key = Buffer.from(base64, 'base64');
  if (key.length !== 32) throw new Error(`${name} 必须是 base64 的 32 字节`);
  return key;
}

export function devDerivedMasterKey(): Buffer {
  return createHash('sha256').update('hoko-dev-master-key').digest();
}

const KEY_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

export function parseRetiredKeys(spec: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (const part of spec.split(',')) {
    const item = part.trim();
    if (!item) continue;
    const sep = item.indexOf(':');
    const id = sep > 0 ? item.slice(0, sep).trim() : '';
    if (!KEY_ID_RE.test(id)) {
      throw new Error(
        'CREDENTIALS_RETIRED_KEYS 格式应为 `id:base64,id:base64`，id 限 [A-Za-z0-9._-]',
      );
    }
    if (out.has(id)) {
      throw new Error(`CREDENTIALS_RETIRED_KEYS 里 id "${id}" 重复`);
    }
    out.set(
      id,
      parseMasterKey(
        item.slice(sep + 1).trim(),
        `CREDENTIALS_RETIRED_KEYS[${id}]`,
      ),
    );
  }
  return out;
}

export function retiredKeySecretForms(spec: string): string[] {
  let parsed: Map<string, Buffer>;
  try {
    parsed = parseRetiredKeys(spec);
  } catch {
    return [];
  }
  const forms = new Set<string>();
  for (const part of spec.split(',')) {
    const sep = part.indexOf(':');
    if (sep > 0) forms.add(part.slice(sep + 1).trim());
  }
  for (const key of parsed.values()) forms.add(key.toString('base64'));
  forms.delete('');
  return [...forms];
}

export function buildKeyring(opts: {
  currentId: string;
  current: Buffer;
  retired?: ReadonlyMap<string, Buffer>;
}): MasterKeyring {
  if (!KEY_ID_RE.test(opts.currentId)) {
    throw new Error('KMS_KEY_ID 限 [A-Za-z0-9._-]、1–64 位');
  }
  const retired = opts.retired ?? new Map<string, Buffer>();
  if (retired.has(opts.currentId)) {
    throw new Error(
      `KMS_KEY_ID "${opts.currentId}" 同时出现在 CREDENTIALS_RETIRED_KEYS 里`,
    );
  }
  return { currentId: opts.currentId, current: opts.current, retired };
}

export function keyringConfigIssues(cfg: {
  CREDENTIALS_MASTER_KEY: string;
  KMS_KEY_ID: string;
  CREDENTIALS_RETIRED_KEYS: string;
}): { path: string; message: string }[] {
  const issues: { path: string; message: string }[] = [];
  const check = (path: string, fn: () => unknown) => {
    try {
      fn();
    } catch (err) {
      issues.push({ path, message: (err as Error).message });
    }
  };
  if (cfg.CREDENTIALS_MASTER_KEY) {
    check('CREDENTIALS_MASTER_KEY', () =>
      parseMasterKey(cfg.CREDENTIALS_MASTER_KEY, 'CREDENTIALS_MASTER_KEY'),
    );
  }
  let retired: Map<string, Buffer> | undefined;
  check('CREDENTIALS_RETIRED_KEYS', () => {
    retired = parseRetiredKeys(cfg.CREDENTIALS_RETIRED_KEYS);
  });
  if (retired) {
    const ids = retired;
    check('KMS_KEY_ID', () =>
      buildKeyring({
        currentId: cfg.KMS_KEY_ID || 'local-dev',
        current: Buffer.alloc(32),
        retired: ids,
      }),
    );
  }
  return issues;
}

const aadFor = (owner: CredentialsOwner): Buffer =>
  Buffer.from(
    `hoko:exchange-credentials:v4:user:${owner.userId}:ex:${owner.exchange}:acct:${owner.accountId}`,
  );

const aadOfRow = (row: EncryptedCredentialsRow): Buffer =>
  aadFor({ userId: row.userId, exchange: row.exchange, accountId: row.id });

function withDek<R>(
  key: Buffer,
  row: EncryptedCredentialsRow,
  use: (dek: Buffer, aad: Buffer) => R,
): R {
  const aad = aadOfRow(row);
  const dek = open(key, row.dekCiphertext, aad);
  try {
    return use(dek, aad);
  } finally {
    dek.fill(0);
  }
}

export interface EncryptedCredentials {
  credentialsCiphertext: string;
  dekCiphertext: string;
  kmsKeyId: string;
}

export interface EncryptedCredentialsRow {
  credentialsCiphertext: string;
  dekCiphertext: string;
  kmsKeyId: string;
  userId: string;
  exchange: string;
  id: string;
}

export interface CredentialsOwner {
  userId: string;
  exchange: string;
  accountId: string;
}

export function encryptCredentials(
  keyring: MasterKeyring,
  credentials: unknown,
  owner: CredentialsOwner,
): EncryptedCredentials {
  return sealJson(keyring, credentials, aadFor(owner));
}

export function decryptCredentials<T>(
  keyring: MasterKeyring,
  row: EncryptedCredentialsRow,
): T {
  return openJson<T>(keyring, row, aadOfRow(row));
}

export function rewrapDek(
  keyring: MasterKeyring,
  row: EncryptedCredentialsRow,
): { dekCiphertext: string; kmsKeyId: string } | null {
  if (row.kmsKeyId === keyring.currentId) return null;
  return withDek(keyFor(keyring, row.kmsKeyId), row, (dek, aad) => {
    open(dek, row.credentialsCiphertext, aad).fill(0);
    return {
      dekCiphertext: seal(keyring.current, dek, aad),
      kmsKeyId: keyring.currentId,
    };
  });
}

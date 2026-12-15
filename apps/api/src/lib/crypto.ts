import {
  buildKeyring,
  type CredentialsOwner,
  decryptMarketDataCredentials as decryptMarketDataWith,
  decryptCredentials as decryptWith,
  devDerivedMasterKey,
  type EncryptedCredentials,
  type EncryptedCredentialsRow,
  encryptMarketDataCredentials as encryptMarketDataWith,
  encryptCredentials as encryptWith,
  type MarketDataCredentialsOwner,
  type MarketDataCredentialsRow,
  type MasterKeyring,
  parseMasterKey,
  parseRetiredKeys,
  rewrapDek,
  rewrapMarketDataDek,
} from '@hoko/credential-crypto';
import { registerSecretsIn } from '@hoko/telemetry';
import { devFallbacksEnabled, env } from './env';

export type { EncryptedCredentials };

let ring: MasterKeyring | undefined;

function keyring(): MasterKeyring {
  if (ring) return ring;
  let current: Buffer;
  if (env.CREDENTIALS_MASTER_KEY) {
    current = parseMasterKey(
      env.CREDENTIALS_MASTER_KEY,
      'CREDENTIALS_MASTER_KEY',
    );
  } else if (devFallbacksEnabled) {
    current = devDerivedMasterKey();
  } else {
    throw new Error(
      'CREDENTIALS_MASTER_KEY 未配置（派生密钥仅限 ALLOW_DEV_FALLBACKS=1 的本地开发）',
    );
  }
  ring = buildKeyring({
    currentId: env.KMS_KEY_ID || 'local-dev',
    current,
    retired: parseRetiredKeys(env.CREDENTIALS_RETIRED_KEYS),
  });
  return ring;
}

export function encryptCredentials(
  credentials: unknown,
  owner: CredentialsOwner,
): EncryptedCredentials {
  registerSecretsIn(credentials);
  return encryptWith(keyring(), credentials, owner);
}

export function decryptCredentials<T>(row: EncryptedCredentialsRow): T {
  const credentials = decryptWith<T>(keyring(), row);
  registerSecretsIn(credentials);
  return credentials;
}

export function masterKeyring(): MasterKeyring {
  return keyring();
}

export function currentMasterKeyId(): string {
  return keyring().currentId;
}

export function rewrapCredentialsDek(
  row: EncryptedCredentialsRow,
): { dekCiphertext: string; kmsKeyId: string } | null {
  return rewrapDek(keyring(), row);
}

export function encryptMarketDataCredentials(
  credentials: unknown,
  owner: MarketDataCredentialsOwner,
): EncryptedCredentials {
  registerSecretsIn(credentials);
  return encryptMarketDataWith(keyring(), credentials, owner);
}

export function decryptMarketDataCredentials<T>(
  row: MarketDataCredentialsRow,
): T {
  const credentials = decryptMarketDataWith<T>(keyring(), row);
  registerSecretsIn(credentials);
  return credentials;
}

export function rewrapMarketDataCredentialsDek(
  row: MarketDataCredentialsRow,
): { dekCiphertext: string; kmsKeyId: string } | null {
  return rewrapMarketDataDek(keyring(), row);
}

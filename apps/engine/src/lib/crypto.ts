import {
  buildKeyring,
  decryptCredentials as decryptWith,
  devDerivedMasterKey,
  type EncryptedCredentialsRow,
  type MasterKeyring,
  parseMasterKey,
  parseRetiredKeys,
} from '@hoko/credential-crypto';
import { registerSecretsIn } from '@hoko/telemetry';
import { devFallbacksEnabled, env } from './env';

export type { EncryptedCredentialsRow };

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

export function decryptCredentials<T>(row: EncryptedCredentialsRow): T {
  const credentials = decryptWith<T>(keyring(), row);
  registerSecretsIn(credentials);
  return credentials;
}

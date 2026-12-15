import {
  keyFor,
  type MasterKeyring,
  open,
  openJson,
  type SealedCredentials,
  seal,
  sealJson,
} from './envelope';

export interface MarketDataCredentialsOwner {
  userId: string;
  provider: string;
  rowId: string;
}

export interface MarketDataCredentialsRow extends SealedCredentials {
  userId: string;
  provider: string;
  id: string;
}

const aadFor = (owner: MarketDataCredentialsOwner): Buffer =>
  Buffer.from(
    `hoko:market-data-credentials:v1:user:${owner.userId}:provider:${owner.provider}:row:${owner.rowId}`,
  );

const aadOfRow = (row: MarketDataCredentialsRow): Buffer =>
  aadFor({ userId: row.userId, provider: row.provider, rowId: row.id });

export function encryptMarketDataCredentials(
  keyring: MasterKeyring,
  credentials: unknown,
  owner: MarketDataCredentialsOwner,
): SealedCredentials {
  return sealJson(keyring, credentials, aadFor(owner));
}

export function decryptMarketDataCredentials<T>(
  keyring: MasterKeyring,
  row: MarketDataCredentialsRow,
): T {
  return openJson<T>(keyring, row, aadOfRow(row));
}

export function rewrapMarketDataDek(
  keyring: MasterKeyring,
  row: MarketDataCredentialsRow,
): { dekCiphertext: string; kmsKeyId: string } | null {
  if (row.kmsKeyId === keyring.currentId) return null;
  const aad = aadOfRow(row);
  const dek = open(keyFor(keyring, row.kmsKeyId), row.dekCiphertext, aad);
  try {
    open(dek, row.credentialsCiphertext, aad).fill(0);
    return {
      dekCiphertext: seal(keyring.current, dek, aad),
      kmsKeyId: keyring.currentId,
    };
  } finally {
    dek.fill(0);
  }
}

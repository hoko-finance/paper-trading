import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export interface MasterKeyring {
  readonly currentId: string;
  readonly current: Buffer;
  readonly retired: ReadonlyMap<string, Buffer>;
}

export class UnknownMasterKeyError extends Error {
  constructor(readonly kmsKeyId: string) {
    super(`master key "${kmsKeyId}" is not configured (current or retired)`);
    this.name = 'UnknownMasterKeyError';
  }
}

export function keyFor(keyring: MasterKeyring, kmsKeyId: string): Buffer {
  if (kmsKeyId === keyring.currentId) return keyring.current;
  const key = keyring.retired.get(kmsKeyId);
  if (!key) throw new UnknownMasterKeyError(kmsKeyId);
  return key;
}

const IV_LEN = 12;
const TAG_LEN = 16;

export function seal(key: Buffer, plaintext: Buffer, aad: Buffer): string {
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', key, iv, {
    authTagLength: TAG_LEN,
  }).setAAD(aad);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return [iv, cipher.getAuthTag(), ct]
    .map((b) => b.toString('base64'))
    .join(':');
}

export function open(key: Buffer, sealed: string, aad: Buffer): Buffer {
  const [iv, tag, ct] = sealed.split(':').map((s) => Buffer.from(s, 'base64'));
  if (!iv || !tag || !ct) throw new Error('malformed ciphertext');
  if (iv.length !== IV_LEN || tag.length !== TAG_LEN) {
    throw new Error('malformed ciphertext: unexpected iv / tag length');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, iv, {
    authTagLength: TAG_LEN,
  })
    .setAAD(aad)
    .setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

export interface SealedCredentials {
  credentialsCiphertext: string;
  dekCiphertext: string;
  kmsKeyId: string;
}

export function sealJson(
  keyring: MasterKeyring,
  credentials: unknown,
  aad: Buffer,
): SealedCredentials {
  const dek = randomBytes(32);
  try {
    return {
      credentialsCiphertext: seal(
        dek,
        Buffer.from(JSON.stringify(credentials)),
        aad,
      ),
      dekCiphertext: seal(keyring.current, dek, aad),
      kmsKeyId: keyring.currentId,
    };
  } finally {
    dek.fill(0);
  }
}

export function openJson<T>(
  keyring: MasterKeyring,
  row: SealedCredentials,
  aad: Buffer,
): T {
  const dek = open(keyFor(keyring, row.kmsKeyId), row.dekCiphertext, aad);
  try {
    return JSON.parse(
      open(dek, row.credentialsCiphertext, aad).toString('utf8'),
    ) as T;
  } finally {
    dek.fill(0);
  }
}

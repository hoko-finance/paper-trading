const TOKEN_RE = /([A-Za-z0-9+/_-]{24,})(={0,2})/g;

const HOKO_API_KEY_RE = /\bhk_[A-Za-z0-9_-]{20,}/g;

const HOKO_OAUTH_TOKEN_RE = /\bhko[acr]_[A-Za-z0-9_-]{20,}/g;

const SNAKE_IDENT_RE =
  /^([a-z][a-z0-9]*(_[a-z0-9]+)+|[A-Z][A-Z0-9]*(_[A-Z0-9]+)+)$/;

const HEX_SEGMENT_RE = /^[0-9a-fA-F]{12,}$/;

function isOwnIdentifier(body: string): boolean {
  return (
    SNAKE_IDENT_RE.test(body) &&
    !body.split('_').some((seg) => HEX_SEGMENT_RE.test(seg))
  );
}

const SENSITIVE_KEY_RE =
  /key|secret|passphrase|token|password|credential|signature|sign$|authorization|cookie|bearer|mnemonic|seed_?phrase|^client_id$/i;

const SAFE_KEY_SET: ReadonlySet<string> = new Set(['trace_id', 'error_type']);

const SAFE_VALUE_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function isSafeProperty(key: string, value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (key === 'account_id') return UUID_VALUE_RE.test(value);
  return SAFE_KEY_SET.has(key) && SAFE_VALUE_RE.test(value);
}

const SAFE_FIELD_SET: ReadonlySet<string> = new Set([
  'user',
  'owner',
  'account',
  'order',
  'orderId',
  'localOrder',
  'openOrder',
  'exOrdId',
  'clOrdId',
  'planOrdId',
  'clientRef',
  'conditional',
  'position',
  'template',
  'group',
  'leg',
  'lot',
  'ledger',
  'entry',
  'fill',
  'match',
  'run',
  'id',
  'referrer',
  'referred',
]);

const UUID_VALUE_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

const FIELD_NAME_RE = /([A-Za-z][A-Za-z0-9_]{0,39})=$/;
const FIELD_LOOKBEHIND = 41;

function isSafeFieldValue(
  text: string,
  offset: number,
  body: string,
  pad: string,
): boolean {
  if (pad || !UUID_VALUE_RE.test(body)) return false;
  const field = FIELD_NAME_RE.exec(
    text.slice(Math.max(0, offset - FIELD_LOOKBEHIND), offset),
  )?.[1];
  return (
    field !== undefined &&
    SAFE_FIELD_SET.has(field) &&
    !SENSITIVE_KEY_RE.test(field)
  );
}

const MIN_SECRET_LEN = 6;
const MAX_SECRETS = 1024;
const secretValues = new Set<string>();
let secretRe: RegExp | undefined;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function variantsOf(value: string): string[] {
  const out = new Set<string>([value]);
  out.add(JSON.stringify(value).slice(1, -1));
  try {
    out.add(encodeURIComponent(value));
  } catch {}
  return [...out];
}

export function registerSecret(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length < MIN_SECRET_LEN) return;
  if (secretValues.has(value)) {
    secretValues.delete(value);
    secretValues.add(value);
    return;
  }
  if (secretValues.size >= MAX_SECRETS) {
    const oldest = secretValues.values().next();
    if (!oldest.done) secretValues.delete(oldest.value);
  }
  secretValues.add(value);
  secretRe = undefined;
  return value;
}

export function registerSecretsIn(value: unknown, depth = 0): string[] {
  const added: string[] = [];
  if (depth > 4 || value === null || typeof value !== 'object') return added;
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'string') {
      if (SENSITIVE_KEY_RE.test(k)) {
        const a = registerSecret(v);
        if (a !== undefined) added.push(a);
      }
    } else added.push(...registerSecretsIn(v, depth + 1));
  }
  return added;
}

export function forgetSecret(value: string): void {
  if (secretValues.delete(value)) secretRe = undefined;
}

export function forgetSecrets(): void {
  secretValues.clear();
  secretRe = undefined;
}

export function hasRegisteredSecrets(): boolean {
  return secretValues.size > 0;
}

export function scrubSecrets(text: string): string {
  if (secretValues.size === 0) return text;
  if (!secretRe) {
    const alts = [...new Set([...secretValues].flatMap(variantsOf))]
      .sort((a, b) => b.length - a.length)
      .map(escapeRe);
    secretRe = new RegExp(alts.join('|'), 'g');
  }
  return text.replace(secretRe, '***');
}

export function scrubTokens(raw: string): string {
  const text = scrubSecrets(raw)
    .replace(HOKO_API_KEY_RE, '***')
    .replace(HOKO_OAUTH_TOKEN_RE, '***');
  return text.replace(
    TOKEN_RE,
    (match, body: string, pad: string, offset: number) => {
      if (isOwnIdentifier(body)) return match;
      if (isSafeFieldValue(text, offset, body, pad)) return match;
      return '***';
    },
  );
}

export function scrubMeta(meta: unknown, depth = 0): unknown {
  if (depth > 6) return '[depth-limit]';
  if (typeof meta === 'string') return scrubTokens(meta);
  if (Array.isArray(meta)) return meta.map((v) => scrubMeta(v, depth + 1));
  if (meta !== null && typeof meta === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(meta)) {
      if (SENSITIVE_KEY_RE.test(k)) out[k] = '***';
      else if (isSafeProperty(k, v)) out[k] = v;
      else out[k] = scrubMeta(v, depth + 1);
    }
    return out;
  }
  return meta;
}

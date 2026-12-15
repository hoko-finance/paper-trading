import { schema } from '@hoko/db';
import {
  type AlpacaCredentials,
  MARKET_DATA_KEY_HINT_LEN,
  MARKET_DATA_PROVIDERS,
  type MarketDataProvider,
  type MarketDataRouting,
  type MarketDataSettings,
  type MassiveCredentials,
  marketDataRouting,
  type PutMarketDataCredentials,
} from '@hoko/schemas';
import { and, eq } from 'drizzle-orm';
import {
  decryptMarketDataCredentials,
  encryptMarketDataCredentials,
} from '../crypto';
import { db } from '../db';

const t = schema.marketDataCredentials;
const s = schema.marketDataSettings;

export interface MarketDataCredentialsOf {
  alpaca: AlpacaCredentials;
  massive: MassiveCredentials;
}

export function keyHintOf(input: PutMarketDataCredentials): string {
  const id =
    input.provider === 'alpaca'
      ? input.credentials.keyId
      : input.credentials.apiKey;
  return id.slice(-MARKET_DATA_KEY_HINT_LEN);
}

export async function readMarketDataSettings(
  userId: string,
): Promise<MarketDataSettings> {
  const [rows, [settings]] = await Promise.all([
    db
      .select({
        provider: t.provider,
        keyHint: t.keyHint,
        verifiedAt: t.verifiedAt,
      })
      .from(t)
      .where(eq(t.userId, userId)),
    db.select({ routing: s.routing }).from(s).where(eq(s.userId, userId)),
  ]);
  const byProvider = new Map(rows.map((r) => [r.provider, r]));
  const routing = marketDataRouting.safeParse(settings?.routing ?? {});
  return {
    providers: MARKET_DATA_PROVIDERS.map((provider) => {
      const r = byProvider.get(provider);
      return {
        provider,
        configured: r !== undefined,
        keyHint: r?.keyHint ?? null,
        verifiedAt: r?.verifiedAt.toISOString() ?? null,
      };
    }),
    routing: routing.success ? routing.data : {},
  };
}

export async function saveMarketDataCredentials(
  userId: string,
  input: PutMarketDataCredentials,
  now = new Date(),
): Promise<void> {
  const { provider, credentials } = input;
  const keyHint = keyHintOf(input);
  const sealFor = (rowId: string) =>
    encryptMarketDataCredentials(credentials, { userId, provider, rowId });
  const updateRow = (rowId: string) =>
    db
      .update(t)
      .set({ ...sealFor(rowId), keyHint, verifiedAt: now, updatedAt: now })
      .where(eq(t.id, rowId));

  const existingId = await idOf(userId, provider);
  if (existingId) {
    await updateRow(existingId);
    return;
  }
  const id = crypto.randomUUID();
  const inserted = await db
    .insert(t)
    .values({
      id,
      userId,
      provider,
      ...sealFor(id),
      keyHint,
      verifiedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: [t.userId, t.provider] })
    .returning({ id: t.id });
  if (inserted.length) return;
  const winner = await idOf(userId, provider);
  if (winner) await updateRow(winner);
}

async function idOf(
  userId: string,
  provider: MarketDataProvider,
): Promise<string | undefined> {
  const [row] = await db
    .select({ id: t.id })
    .from(t)
    .where(and(eq(t.userId, userId), eq(t.provider, provider)));
  return row?.id;
}

export async function deleteMarketDataCredentials(
  userId: string,
  provider: MarketDataProvider,
): Promise<boolean> {
  const gone = await db
    .delete(t)
    .where(and(eq(t.userId, userId), eq(t.provider, provider)))
    .returning({ id: t.id });
  return gone.length > 0;
}

export async function saveMarketDataRouting(
  userId: string,
  routing: MarketDataRouting,
  now = new Date(),
): Promise<void> {
  await db
    .insert(s)
    .values({ userId, routing, updatedAt: now })
    .onConflictDoUpdate({
      target: s.userId,
      set: { routing, updatedAt: now },
    });
}

export async function loadMarketDataCredentials<P extends MarketDataProvider>(
  userId: string,
  provider: P,
): Promise<MarketDataCredentialsOf[P] | null> {
  const [row] = await db
    .select()
    .from(t)
    .where(and(eq(t.userId, userId), eq(t.provider, provider)));
  if (!row) return null;
  return decryptMarketDataCredentials<MarketDataCredentialsOf[P]>(row);
}

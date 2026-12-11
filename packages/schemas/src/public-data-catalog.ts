import { z } from 'zod';
import { exchangeId, marketType } from './exchange';

export const PUBLIC_DATA_CATEGORIES = [
  'instruments',
  'ticker',
  'orderbook',
  'candles',
  'recentTrades',
  'fundingRate',
  'fundingRateHistory',
  'openInterest',
  'markPrice',
  'indexPrice',
  'optionChain',
  'ivGreeks',
  'deliveryExerciseHistory',
] as const;
export const publicDataCategory = z.enum(PUBLIC_DATA_CATEGORIES);
export type PublicDataCategory = z.infer<typeof publicDataCategory>;

export const publicEndpointParam = z.strictObject({
  name: z.string().min(1),
  required: z.boolean(),
  description: z.string().min(1),
});

export const publicResponseField = z.strictObject({
  path: z.string().regex(/^[A-Za-z_][\w]*(\.[A-Za-z_]\w*|\[\d*\])*$/),
  description: z.string().min(1),
});

export const publicPagination = z.strictObject({
  style: z.enum([
    'none',
    'time_cursor',
    'id_cursor',
    'page',
    'offset',
    'continuation_token',
    'time_range',
  ]),
  description: z.string().min(1),
});

export const publicRestEndpoint = z.strictObject({
  id: z.string().regex(/^[a-z][a-zA-Z0-9]*$/),
  method: z.literal('GET'),
  path: z.string().startsWith('/'),
  summary: z.string().min(1),
  marketTypes: z.array(marketType).min(1),
  params: z.array(publicEndpointParam),
  example: z.record(z.string(), z.string()),
  responseFields: z.array(publicResponseField).min(1),
  pagination: publicPagination,
  rateLimit: z.string().min(1),
  docsUrl: z.url(),
  notes: z.array(z.string()).optional(),
});
export type PublicRestEndpoint = z.infer<typeof publicRestEndpoint>;

export const publicWsChannel = z.strictObject({
  connection: z.string().min(1),
  channel: z.string().min(1),
  subscribe: z.string().min(1),
  summary: z.string().min(1),
});

export const publicDataCategoryEntry = z.discriminatedUnion('provided', [
  z.strictObject({
    provided: z.literal(true),
    rest: z.array(publicRestEndpoint).min(1),
    ws: z.array(publicWsChannel),
    notes: z.array(z.string()).optional(),
  }),
  z.strictObject({
    provided: z.literal(false),
    reason: z.string().min(1),
    alternatives: z.array(z.string()).optional(),
  }),
]);
export type PublicDataCategoryEntry = z.infer<typeof publicDataCategoryEntry>;

export const symbolConversionRule = z.strictObject({
  marketType,
  variant: z.string().min(1),
  hokoFormat: z.string().min(1),
  nativeFormat: z.string().min(1),
  rule: z.string().min(1),
  examples: z
    .array(
      z.strictObject({
        hoko: z.string().min(1),
        native: z.string().min(1),
        nativeParams: z.record(z.string(), z.string()),
      }),
    )
    .min(1),
});
export type SymbolConversionRule = z.infer<typeof symbolConversionRule>;

const categoryEntries = z.strictObject(
  Object.fromEntries(
    PUBLIC_DATA_CATEGORIES.map((c) => [c, publicDataCategoryEntry]),
  ) as Record<PublicDataCategory, typeof publicDataCategoryEntry>,
);

export const exchangePublicDataCatalog = z.strictObject({
  exchange: exchangeId,
  displayName: z.string().min(1),
  apiVersion: z.string().min(1),
  docsUrl: z.url(),
  docsCheckedAt: z.iso.date(),
  rest: z.strictObject({
    production: z.url(),
    demo: z
      .strictObject({
        baseUrl: z.url(),
        headers: z.record(z.string(), z.string()),
        notes: z.string().min(1),
      })
      .nullable(),
    envelope: z.string().min(1),
  }),
  ws: z.strictObject({
    production: z.record(z.string(), z.url()),
    demo: z.record(z.string(), z.url()).nullable(),
    notes: z.array(z.string()),
  }),
  rateLimits: z.strictObject({
    summary: z.string().min(1),
    details: z.array(z.string()),
  }),
  marketTypes: z.array(marketType).min(1),
  symbolRules: z.array(symbolConversionRule).min(1),
  categories: categoryEntries,
  notes: z.array(z.string()),
});
export type ExchangePublicDataCatalog = z.infer<
  typeof exchangePublicDataCatalog
>;

export const publicDataCatalogList = z.strictObject({
  exchanges: z.array(exchangePublicDataCatalog),
});
export type PublicDataCatalogList = z.infer<typeof publicDataCatalogList>;

export const resolvedPublicLink = z.strictObject({
  category: publicDataCategory,
  endpointId: z.string().min(1),
  method: z.literal('GET'),
  url: z.url(),
  adjustableParams: z.array(z.string()),
});
export type ResolvedPublicLink = z.infer<typeof resolvedPublicLink>;

export const resolvedPublicInstrument = z.strictObject({
  exchange: exchangeId,
  symbol: z.string(),
  marketType,
  nativeId: z.string(),
  nativeParams: z.record(z.string(), z.string()),
  links: z.array(resolvedPublicLink).min(1),
  notes: z.array(z.string()),
});
export type ResolvedPublicInstrument = z.infer<typeof resolvedPublicInstrument>;

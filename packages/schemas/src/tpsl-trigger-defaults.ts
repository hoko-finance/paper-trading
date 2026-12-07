export const PERP_SINGLE_LEG_TRIGGER_SOURCE = 'mark' as const;

export const PERP_RULES_DEFAULT_TRIGGER_SOURCE = 'last' as const;

export const PERP_NEW_RULE_DEFAULTS = {
  tp: {
    fixed: { src: 'last', exec: 'limit' },
    trailing: { src: 'last', exec: 'market' },
  },
  sl: {
    fixed: { src: 'mark', exec: 'market' },
    trailing: { src: 'last', exec: 'market' },
  },
} as const;

export const OPTION_NEW_RULE_DEFAULTS = {
  tp: {
    fixed: { exec: 'limit', offsetPct: '2' },
    trailing: { exec: 'market', offsetPct: '' },
  },
  sl: {
    fixed: { exec: 'market', offsetPct: '' },
    trailing: { exec: 'market', offsetPct: '' },
  },
} as const;

export const OPTION_LIMIT_OFFSET_PREFILL = '2';

import { describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import {
  entryTriggerSource,
  PAPER_ONLY_BUILD,
  templateTriggerPriceSource,
} from '@hoko/schemas';
import { messages } from '../apps/web/src/i18n/messages';
import type { Messages } from '../apps/web/src/i18n/messages/types';
import {
  entrySourceLabel,
  foldLegacyOptionSource,
  isTpslTriggerSource,
  labelOf,
  OPTION_TRIGGER_SOURCES,
  optionSourceLabel,
  optionSourceOfTrigger,
  optionSourceTip,
  planTriggerSources,
  tipOf,
  tpslTriggerSources,
} from '../apps/web/src/lib/trigger-source-labels';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CORE = 'apps/web/src/lib/trigger-source-labels.ts';
const MESSAGES_DIR = 'apps/web/src/i18n/messages/';

async function read(rel: string): Promise<string> {
  return Bun.file(`${ROOT}${rel}`).text();
}
const strip = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

async function* webSources(): AsyncGenerator<[string, string]> {
  const glob = new Bun.Glob('apps/web/src/**/*.{ts,tsx}');
  for await (const rel of glob.scan({ cwd: ROOT })) {
    if (rel.includes('node_modules')) continue;
    yield [rel, await read(rel)];
  }
}

const premiumLastInSchema = (
  templateTriggerPriceSource.options as readonly string[]
).includes('premium_last');

describe.skipIf(PAPER_ONLY_BUILD)(
  'two entries: the same table, each with its own order',
  () => {
    test('plan orders: underlying index price, underlying last price, option mark price, (after #297) option last price; no mark', () => {
      const ids: string[] = planTriggerSources().map((s) => s.id);
      const want = ['index', 'last', 'premium'];
      if (
        (entryTriggerSource.options as readonly string[]).includes(
          'premium_last',
        )
      )
        want.push('premium_last');
      expect(ids).toEqual(want);
      expect(entryTriggerSource.options).not.toContain('mark');
      expect(ids).not.toContain('mark');
    });

    test('TP/SL: option last price (after #297), option mark price, underlying index price, underlying last price; no spot / perp_mark', () => {
      const ids: string[] = tpslTriggerSources();
      const want = premiumLastInSchema
        ? ['premium_last', 'premium', 'underlying', 'perp']
        : ['premium', 'underlying', 'perp'];
      expect(ids).toEqual(want);
      expect(templateTriggerPriceSource.options).toContain('spot');
      expect(templateTriggerPriceSource.options).toContain('perp_mark');
    });

    test('premium_last is shown only per the schema: the server accepts every dropdown option', () => {
      for (const s of planTriggerSources())
        expect(entryTriggerSource.options).toContain(s.id);
      for (const s of tpslTriggerSources())
        expect(templateTriggerPriceSource.options).toContain(s);
      expect(OPTION_TRIGGER_SOURCES.premium_last.label.trim()).not.toBe('');
    });

    test("paper host (epic #1997): the option's own mark / last only, both entries", () => {
      const plan: string[] = planTriggerSources(true).map((s) => s.id);
      const tpsl: string[] = tpslTriggerSources(true);
      expect(plan).toEqual(
        premiumLastInSchema ? ['premium', 'premium_last'] : ['premium'],
      );
      expect(tpsl).toEqual(
        premiumLastInSchema ? ['premium_last', 'premium'] : ['premium'],
      );
      expect(planTriggerSources(false).length).toBeGreaterThan(plan.length);
      expect(tpslTriggerSources(false).length).toBeGreaterThan(tpsl.length);
    });

    test('the four options each have their own name, the same for plan orders and TP/SL', () => {
      const labels = Object.values(OPTION_TRIGGER_SOURCES).map((s) => s.label);
      expect(new Set(labels).size).toBe(4);
      const keyOf = (id: string): keyof typeof OPTION_TRIGGER_SOURCES => {
        if (id === 'index') return 'underlying';
        if (id === 'last') return 'perp';
        if (id === 'premium' || id === 'premium_last') return id;
        throw new Error(`计划委托下拉出现了表外的值：${id}`);
      };
      for (const s of planTriggerSources()) {
        const key = keyOf(s.id);
        expect(s.label).toBe(OPTION_TRIGGER_SOURCES[key].label);
        expect(s.tip).toBe(OPTION_TRIGGER_SOURCES[key].tip);
      }
    });
  },
);

describe('retired values must still display (legacy legs / templates do not report unknown sources)', () => {
  test('spot and the underlying index price are the same number, and share a name too', () => {
    expect(optionSourceLabel('spot')).toBe(optionSourceLabel('underlying'));
  });

  test('form prefill: spot folds into underlying (same number), perp_mark does not (a different price track)', () => {
    expect(foldLegacyOptionSource('spot')).toBe('underlying');
    expect(foldLegacyOptionSource('perp_mark')).toBe('perp_mark');
    expect(foldLegacyOptionSource('premium')).toBe('premium');
    expect(foldLegacyOptionSource('underlying')).toBe('underlying');
  });

  test('perp_mark / perp+basis:mark are both "underlying mark price", distinct from all four options', () => {
    const legacy = optionSourceLabel('perp_mark');
    expect(legacy.trim()).not.toBe('');
    expect(labelOf({ source: 'perp', basis: 'mark' })).toBe(legacy);
    expect(tipOf({ source: 'perp', basis: 'mark' })).toBe(
      optionSourceTip('perp_mark'),
    );
    for (const s of Object.values(OPTION_TRIGGER_SOURCES))
      expect(s.label).not.toBe(legacy);
  });

  test('labelOf: option sources print per the table, last/mark/index of perp legs untouched, basis overrides source', () => {
    expect(labelOf({ source: 'premium' })).toBe(
      OPTION_TRIGGER_SOURCES.premium.label,
    );
    expect(labelOf({ source: 'underlying' })).toBe(
      OPTION_TRIGGER_SOURCES.underlying.label,
    );
    expect(labelOf({ source: 'spot' })).toBe(
      OPTION_TRIGGER_SOURCES.underlying.label,
    );
    expect(labelOf({ source: 'perp' })).toBe(OPTION_TRIGGER_SOURCES.perp.label);
    expect(labelOf({ source: 'mark', basis: 'mark' })).not.toBe(
      labelOf({ source: 'perp', basis: 'mark' }),
    );
    const perp = ['last', 'mark', 'index'].map((s) => labelOf({ source: s }));
    expect(new Set(perp).size).toBe(3);
    for (const p of perp)
      for (const s of Object.values(OPTION_TRIGGER_SOURCES))
        expect(p).not.toBe(s.label);
  });

  test('unknown source codes pass through as is, no name invented', () => {
    expect(labelOf({ source: 'brand_new' })).toBe('brand_new');
    expect(optionSourceLabel('brand_new')).toBe('brand_new');
    expect(entrySourceLabel('brand_new')).toBe('brand_new');
  });

  test('plan order request values → table: index = underlying index price, last = underlying last price, premium = option mark price', () => {
    expect(entrySourceLabel('index')).toBe(
      OPTION_TRIGGER_SOURCES.underlying.label,
    );
    expect(entrySourceLabel('last')).toBe(OPTION_TRIGGER_SOURCES.perp.label);
    expect(entrySourceLabel('premium')).toBe(
      OPTION_TRIGGER_SOURCES.premium.label,
    );
  });
});

describe('source: source names live only here', () => {
  test('entries for the two new source names are referenced only in trigger-source-labels.ts', async () => {
    const slugs = ['tpsl-option-mark-price', 'tpsl-option-last-price'];
    for (const s of slugs) expect(s in messages).toBe(true);
    const hits: string[] = [];
    let scanned = 0;
    for await (const [rel, src] of webSources()) {
      scanned++;
      if (rel === CORE || rel.startsWith(MESSAGES_DIR)) continue;
      const code = strip(src);
      for (const n of slugs) {
        if (code.includes(`'${n}'`) || code.includes(`"${n}"`))
          hits.push(`${rel}: '${n}'`);
      }
    }
    expect(scanned).toBeGreaterThan(100);
    expect(hits).toEqual([]);
  });

  test('the three old source names are no longer the Chinese text of any entry', () => {
    const retired = new Set(['权利金价格', '标的市场价', '现货价格']);
    const back = Object.entries(messages as Messages)
      .filter(([, e]) => retired.has(e.zh))
      .map(([k, e]) => `${k}: ${e.zh}`);
    expect(back).toEqual([]);
  });

  test('the table and resolver are defined only once in web', async () => {
    const names = [
      'OPTION_TRIGGER_SOURCES',
      'labelOf',
      'optionSourceLabel',
      'entrySourceLabel',
      'foldLegacyOptionSource',
      'planTriggerSources',
      'tpslTriggerSources',
      'optionSourceOfTrigger',
      'isTpslTriggerSource',
      'optionSourceTip',
      'tipOf',
    ];
    const defs: Record<string, string[]> = {};
    for await (const [rel, src] of webSources()) {
      const code = strip(src);
      for (const n of names) {
        if (!code.includes(n)) continue;
        const re = new RegExp(
          `(?:^|\\n)(?:export\\s+)?(?:async\\s+)?(?:function\\s+${n}\\b|(?:const|let|var)\\s+${n}\\s*(?::[^=]*)?=)`,
        );
        if (!re.test(code)) continue;
        const list = defs[n] ?? [];
        list.push(rel);
        defs[n] = list;
      }
    }
    for (const n of names) expect(defs[n], n).toEqual([CORE]);
  });

  test('every consumer imports from that module (not each copying a same-named one)', async () => {
    const consumers = [
      'apps/web/src/components/pro-order/plan-trigger-fields.tsx',
      'apps/web/src/components/tpsl/option-custom-rules-form.tsx',
      'apps/web/src/lib/option-custom-rules.ts',
      'apps/web/src/components/tpsl/option-protection-set-pane.tsx',
      'apps/web/src/components/tpsl/template-form-v3-sheet.tsx',
      'apps/web/src/lib/tpsl-templates.ts',
      'apps/web/src/components/tpsl/position-tpsl-rule-card.tsx',
      'apps/web/src/lib/conditional-rows.ts',
      'apps/web/src/pages/options-pro.tsx',
      'apps/web/src/lib/option-orders.tsx',
      'apps/web/src/lib/tpsl-summary.ts',
    ];
    for (const rel of consumers) {
      const code = strip(await read(rel));
      expect(
        /import\s*\{[^}]*\}\s*from\s*'(?:@\/lib|\.\.?\/(?:lib)?)\/?trigger-source-labels'/.test(
          code,
        ) || /from\s*'\.\/trigger-source-labels'/.test(code),
        `${rel} 没有从 lib/trigger-source-labels 导入`,
      ).toBe(true);
    }
  });

  test('defaults: TP/SL premium, plan orders index (premium on paper)', async () => {
    const pane = strip(
      await read('apps/web/src/components/tpsl/option-protection-set-pane.tsx'),
    );
    expect(pane).toMatch(/newRuleInit:\s*optionNewRuleInit\(/);
    const draft = strip(await read('apps/web/src/lib/option-custom-rules.ts'));
    expect(
      draft.slice(draft.indexOf('export function optionNewRuleInit')),
    ).toMatch(/src:\s*inheritedSource\(/);
    expect(draft).toMatch(/DEFAULT_OPTION_SOURCE[^=]*=\s*'premium'/);
    expect(
      draft.slice(draft.indexOf('export function inheritedSource')),
    ).toMatch(/:\s*DEFAULT_OPTION_SOURCE;/);
    const proForm = strip(
      await read('apps/web/src/components/pro-order/use-pro-order-form.ts'),
    );
    expect(proForm).toMatch(
      /DEFAULT_TRIGGER_SOURCE(?::\s*EntryTriggerSource)?\s*=\s*IS_PAPER_HOST\s*\?\s*'premium'\s*:\s*'index'/,
    );
  });
});

describe('the same leg has the same name in three places', () => {
  const OPTION_TRIGGERS: { source: string; basis?: 'index' | 'mark' }[] = [
    { source: 'premium' },
    { source: 'premium_last' },
    { source: 'underlying' },
    { source: 'spot' },
    { source: 'perp' },
    { source: 'perp', basis: 'mark' },
    { source: 'spot', basis: 'index' },
    { source: 'underlying', basis: 'index' },
    { source: 'perp', basis: 'index' },
  ];

  test('the name printed in the list === the name of the source prefilled by the amend dialog', () => {
    for (const tr of OPTION_TRIGGERS) {
      const where = `${tr.source}${tr.basis ? `+${tr.basis}` : ''}`;
      const id = optionSourceOfTrigger(tr);
      expect(id, where).toBeDefined();
      expect(optionSourceLabel(id as string), where).toBe(labelOf(tr));
    }
  });

  test('prefill does not change the source: premium_last does not collapse to premium, perp+mark does not collapse to perp', () => {
    expect(optionSourceOfTrigger({ source: 'premium_last' })).toBe(
      'premium_last',
    );
    expect(optionSourceOfTrigger({ source: 'premium' })).toBe('premium');
    expect(optionSourceOfTrigger({ source: 'perp', basis: 'mark' })).toBe(
      'perp_mark',
    );
    expect(optionSourceOfTrigger({ source: 'perp' })).toBe('perp');
    expect(optionSourceOfTrigger({ source: 'spot' })).toBe('underlying');
    expect(optionSourceOfTrigger({ source: 'underlying' })).toBe('underlying');
    expect(optionSourceOfTrigger({ source: 'spot', basis: 'index' })).toBe(
      'underlying',
    );
    expect(optionSourceOfTrigger({ source: 'perp', basis: 'index' })).toBe(
      'perp',
    );
    expect(optionSourceOfTrigger({ source: 'brand_new' })).toBeUndefined();
    expect(optionSourceOfTrigger(undefined)).toBeUndefined();
  });

  test('legacy perp_mark / spot legs still print "underlying mark price" / "underlying index price" after prefill', () => {
    expect(labelOf({ source: 'perp', basis: 'mark' })).toBe(
      optionSourceLabel('perp_mark'),
    );
    expect(labelOf({ source: 'spot' })).toBe(
      OPTION_TRIGGER_SOURCES.underlying.label,
    );
    expect(labelOf({ source: 'spot', basis: 'index' })).toBe(
      OPTION_TRIGGER_SOURCES.underlying.label,
    );
  });

  test('isTpslTriggerSource follows the schema; premium_last allowed by #297', () => {
    for (const v of templateTriggerPriceSource.options)
      expect(isTpslTriggerSource(v), v).toBe(true);
    expect(isTpslTriggerSource('premium_last')).toBe(premiumLastInSchema);
    for (const v of ['last', 'mark', 'index'])
      expect(isTpslTriggerSource(v), v).toBe(false);
  });

  test('the component no longer takes a "source display name override" prop', async () => {
    const hits: string[] = [];
    for await (const [rel, src] of webSources()) {
      if (strip(src).includes('sourceLabelOf')) hits.push(rel);
    }
    expect(hits).toEqual([]);
  });
});

describe('description of the selected source (the ⓘ copy)', () => {
  test('every dropdown option has a description: an option without one = no ⓘ = that option exposed with no explanation', () => {
    const KEY_OF: Record<string, string> = {
      index: 'underlying',
      last: 'perp',
      premium: 'premium',
      premium_last: 'premium_last',
    };
    for (const s of planTriggerSources()) {
      expect(s.tip.trim(), s.id).not.toBe('');
      expect(optionSourceTip(KEY_OF[s.id] as string), s.id).toBe(s.tip);
    }
    for (const id of tpslTriggerSources())
      expect(optionSourceTip(id)?.trim(), id).not.toBe('');
  });

  test('retired legacy values have descriptions too: "underlying mark price" is exactly the one most easily misread', () => {
    const legacy = optionSourceTip('perp_mark');
    expect(legacy?.trim()).not.toBe('');
    expect(legacy).not.toBe(OPTION_TRIGGER_SOURCES.premium.tip);
    expect(optionSourceTip('spot')).toBe(OPTION_TRIGGER_SOURCES.underlying.tip);
    expect(optionSourceTip('brand_new')).toBeUndefined();
  });

  test('tipOf and labelOf share one dispatch: any form whose name is recognized also gets its description', () => {
    for (const tr of [
      { source: 'premium' },
      { source: 'premium_last' },
      { source: 'underlying' },
      { source: 'spot' },
      { source: 'perp' },
      { source: 'perp', basis: 'mark' as const },
      { source: 'spot', basis: 'index' as const },
    ]) {
      const where = `${tr.source}${tr.basis ? `+${tr.basis}` : ''}`;
      expect(tipOf(tr), where).toBeTypeOf('string');
      const id = optionSourceOfTrigger(tr) as string;
      expect(tipOf(tr), where).toBe(optionSourceTip(id));
      expect(labelOf(tr), where).toBe(optionSourceLabel(id));
    }
  });

  test('the three own sources of perp legs show no ⓘ (the option basis does not apply to the price of this contract)', () => {
    for (const source of ['last', 'mark', 'index'])
      expect(tipOf({ source }), source).toBeUndefined();
    expect(labelOf({ source: 'mark' })).not.toBe(
      optionSourceLabel('perp_mark'),
    );
  });

  test('all four source dropdowns use TriggerSourceSelect (one component, which provides the descriptions)', async () => {
    const entries = [
      'apps/web/src/components/pro-order/plan-trigger-fields.tsx',
      'apps/web/src/components/tpsl/position-tpsl-rule-card.tsx',
      'apps/web/src/components/tpsl/template-form-v3-sheet.tsx',
    ];
    for (const rel of entries) {
      const code = strip(await read(rel));
      expect(
        /import\s*\{[^}]*TriggerSourceSelect[^}]*\}\s*from\s*'@\/components\/trigger-source-select'/.test(
          code,
        ),
        `${rel} 没有接 TriggerSourceSelect`,
      ).toBe(true);
      expect(code.includes('<TriggerSourceSelect'), rel).toBe(true);
    }
    const defs: string[] = [];
    for await (const [rel, src] of webSources()) {
      const re =
        /(?:^|\n)(?:export\s+)?(?:function\s+TriggerSourceSelect\b|(?:const|let|var)\s+TriggerSourceSelect\s*(?::[^=]*)?=)/;
      if (re.test(strip(src))) defs.push(rel);
    }
    expect(defs).toEqual(['apps/web/src/components/trigger-source-select.tsx']);
  });

  test('plan orders no longer print the tip permanently', async () => {
    const code = strip(
      await read('apps/web/src/components/pro-order/plan-trigger-fields.tsx'),
    );
    expect(code).not.toMatch(/\{\s*active\.tip\s*\}/);
    expect(code).not.toMatch(/\.find\(\(s\) => s\.id === source\)/);
  });
});

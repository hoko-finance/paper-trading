import { describe, expect, spyOn, test } from 'bun:test';
import type {
  OptionTpslRule,
  PerpTpslRule,
  PerpTriggerPriceType,
  TpslTemplate,
} from '@hoko/schemas';
import {
  digestCases,
  genReaderOptionRules,
  genReaderRules,
  OPTION_SOURCES,
  PERP_PRICES,
  type Rng,
} from '../../../../packages/schemas/src/planners/rules-test-gen';
import { optionTemplateRules } from '../components/tpsl/template-form-v3-sheet';
import { draftsFromUpsert, draftsToRuleList } from './option-custom-rules';
import {
  perpPlanTemplateCarrier,
  perpTemplateUnusableReason,
} from './perp-orders';
import { describeTemplate } from './tpsl-summary';
import {
  perpSubLotStages,
  previewTpslLegs,
  rulesUseLimitExec,
  rulesUsePremiumSource,
  slUncoveredNotice,
} from './tpsl-templates';

const N = 1_000;
const CHUNK = 250;

const PINNED: Record<string, readonly string[]> = {
  option: [
    'f17da033c8931b78',
    'a48eb946463da5d4',
    '3ccdb4551dd82d05',
    'e3e85689278f9b4d',
  ],
  perp: [
    '5e7a53c589024282',
    'a2b1e232b02b246f',
    '68f6e53fe789f1ff',
    '76b779a8df851ec8',
  ],
  optionGates: [
    '7d7c85e6488106ee',
    'd451a2637333102c',
    '876a225bcb294c46',
    '8467ae3f0209014b',
  ],
};

const BASE = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 't',
  mode: 'all' as const,
  trailingStop: false,
  laddered: false,
  isDefault: false,
  version: 1,
};

function optionTemplate(optionRules: OptionTpslRule[]): TpslTemplate {
  return { ...BASE, scope: 'option', optionRules };
}

function perpTemplate(
  rules: PerpTpslRule[],
  triggerPriceType: PerpTriggerPriceType,
): TpslTemplate {
  return { ...BASE, scope: 'perp', rules, triggerPriceType };
}

const fmt = (n: number) => n.toFixed(4);

function optionCase(g: Rng) {
  const tpl = optionTemplate(genReaderOptionRules(g));
  return {
    desc: describeTemplate(tpl),
    preview: previewTpslLegs(tpl, {
      anchorPremium: g.pick([undefined, 0.05, 120]),
      optionType: g.pick(['call', 'put'] as const),
      refPrices: g.pick([
        {},
        { underlying: 90_000, spot: 90_010, perp: 90_050, perp_mark: 90_040 },
      ]),
      ...(g.rnd() < 0.2 ? { premiumAnchorPerOrder: true } : {}),
      fmtPremium: fmt,
      fmtUsd: fmt,
      ...(g.rnd() < 0.5 ? { premiumSize: 2, fmtPnl: fmt } : {}),
    }),
    slUncovered: slUncoveredNotice(tpl),
    premium: rulesUsePremiumSource(tpl),
    limit: rulesUseLimitExec(tpl),
  };
}

function perpCase(g: Rng) {
  const tpl = perpTemplate(
    genReaderRules(g, PERP_PRICES),
    g.pick(['last', 'mark', 'index'] as const),
  );
  return {
    desc: describeTemplate(tpl),
    preview: previewTpslLegs(tpl, {
      perp: {
        side: g.pick(['buy', 'sell'] as const),
        ...(g.rnd() < 0.85 ? { anchorPrice: g.pick([84_000.5, 2.5]) } : {}),
        ...(g.rnd() < 0.7 ? { tickSize: g.pick([0.1, 0.0001]) } : {}),
        ...(g.rnd() < 0.7 ? { leverage: g.pick([3, 20]) } : {}),
        ...(g.rnd() < 0.6 ? { quantity: g.pick([0.01, 2]) } : {}),
      },
      fmtPrice: fmt,
      ...(g.rnd() < 0.5 ? { fmtPnl: fmt } : {}),
    }),
    slUncovered: slUncoveredNotice(tpl),
    unusable: perpTemplateUnusableReason(tpl),
    carrier: [
      perpPlanTemplateCarrier(tpl, 'okx'),
      perpPlanTemplateCarrier(tpl, 'bitget'),
      perpPlanTemplateCarrier(tpl, undefined),
    ],
    subLot: perpSubLotStages(tpl, g.pick([0.002, 0.05, 3]), 0.001, 0.001),
  };
}

function optionGatesCase(g: Rng) {
  const listed = genReaderOptionRules(g);
  const plain = listed.map((r): PerpTpslRule => {
    if (r.kind === 'breakeven') return r;
    const { source: _s, ...rest } = r;
    return rest;
  });
  const seed = draftsFromUpsert({
    breakevenAfterTp: false,
    optionRules: listed,
  });
  let custom: unknown;
  try {
    custom = draftsToRuleList(seed.rules, seed.breakevenAfterTp);
  } catch (e) {
    custom = { threw: e instanceof Error ? e.message : String(e) };
  }
  return {
    template: optionTemplateRules(plain, g.pick(OPTION_SOURCES)),
    custom,
  };
}

describe('web rule-list readers (#1619 pin)', () => {
  test('option templates: summary, preview, notes', () => {
    const quiet = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const got = digestCases(1619_31, N, CHUNK, optionCase);
      expect(got).toEqual([...(PINNED.option ?? [])]);
    } finally {
      quiet.mockRestore();
    }
  });

  test('perp templates: summary, preview, carrier, usability, sub-lot', () => {
    const got = digestCases(1619_32, N, CHUNK, perpCase);
    expect(got).toEqual([...(PINNED.perp ?? [])]);
  });

  test('option save gates', () => {
    const got = digestCases(1619_33, N, CHUNK, optionGatesCase);
    expect(got).toEqual([...(PINNED.optionGates ?? [])]);
  });
});

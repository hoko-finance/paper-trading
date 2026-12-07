import { describe, expect, test } from 'bun:test';
import { render } from '@testing-library/react';
import { useState } from 'react';
import { t } from '../../i18n';
import {
  newRule,
  type PositionCtx,
  type PositionRuleDraft,
  type RuleScale,
  type RuleSide,
} from '../../lib/position-tpsl-rules';
import { setupDom, typeInto } from '../../test/dom';
import { PositionTpslEditor } from './position-tpsl-editor';

setupDom();

const CTX: PositionCtx = { entry: 100, lev: 10, qty: 1, long: true };

function Harness(props: {
  side: RuleSide;
  scale?: RuleScale;
  locked?: boolean;
  onRules?: (r: PositionRuleDraft[]) => void;
}) {
  const rel = props.scale === 'relative';
  const [rules, setRules] = useState<PositionRuleDraft[]>([
    newRule(props.side, 'fixed', {
      id: 'r1',
      open: true,
      ...(rel ? { src: 'premium', basis: 'change' } : {}),
    }),
  ]);
  return (
    <PositionTpslEditor
      rules={rules}
      ctx={CTX}
      base='BTC'
      quote='USDT'
      priceDp={2}
      {...(rel ? { scale: 'relative', limitMode: 'offsetPct' } : {})}
      sources={rel ? ['premium'] : ['mark']}
      kinds={['fixed']}
      addKinds={['fixed']}
      sides={[props.side]}
      {...(props.locked ? { locksOf: () => ({ trigger: true }) } : {})}
      onChange={(next) => {
        setRules(next);
        props.onRules?.(next);
      }}
    />
  );
}

function pctInput(container: HTMLElement): HTMLInputElement {
  const inputs = [...container.querySelectorAll('input')];
  const el = inputs.find(
    (i) => i.nextElementSibling?.textContent === '%' && i.placeholder === '—',
  );
  if (!el) throw new Error('找不到口径值输入框');
  return el;
}

describe('SL basis values default to a minus sign', () => {
  test('empty SL shows `-`, TP does not', () => {
    const sl = render(<Harness side='sl' />);
    expect(pctInput(sl.container).value).toBe('-');
    sl.unmount();
    const tp = render(<Harness side='tp' />);
    expect(pctInput(tp.container).value).toBe('');
  });

  test('a locked SL field shows no `-`, only the placeholder', () => {
    const sl = render(<Harness side='sl' locked />);
    const el = pctInput(sl.container);
    expect(el.readOnly).toBe(true);
    expect(el.value).toBe('');
  });

  test('typing digits after `-` gives a negative number, the trigger price lands on the loss side', () => {
    let last: PositionRuleDraft[] = [];
    const { container } = render(
      <Harness side='sl' onRules={(r) => (last = r)} />,
    );
    typeInto(pctInput(container), '-20');
    expect(pctInput(container).value).toBe('-20');
    expect(last[0]?.pct).toBe('-20');
    expect(last[0]?.trigger).toBe('98');
  });

  test('with the cursor before `-`, typing gives `5-` and is normalized to `-5`', () => {
    let last: PositionRuleDraft[] = [];
    const { container } = render(
      <Harness side='sl' onRules={(r) => (last = r)} />,
    );
    typeInto(pctInput(container), '5-');
    expect(last[0]?.pct).toBe('-5');
  });

  test('once the user deletes the `-` it is not added back, positive numbers allowed', () => {
    let last: PositionRuleDraft[] = [];
    const { container } = render(
      <Harness side='sl' onRules={(r) => (last = r)} />,
    );
    typeInto(pctInput(container), '');
    expect(pctInput(container).value).toBe('');
    typeInto(pctInput(container), '20');
    expect(last[0]?.pct).toBe('20');
    expect(last[0]?.trigger).toBe('102');
  });
});

describe('option custom (relative tier): SL has a fixed − prefix', () => {
  const relInput = (container: HTMLElement): HTMLInputElement => {
    const el = container.querySelector<HTMLInputElement>(
      `input[aria-label="${t('tpsl-trigger-distance')}"]`,
    );
    if (!el) throw new Error('找不到触发涨跌幅输入框');
    return el;
  };
  const prefixOf = (input: HTMLInputElement) =>
    input.previousElementSibling?.textContent ?? null;

  test('SL has a −, TP does not', () => {
    const sl = render(<Harness side='sl' scale='relative' />);
    expect(prefixOf(relInput(sl.container))).toBe('−');
    sl.unmount();
    const tp = render(<Harness side='tp' scale='relative' />);
    expect(
      relInput(tp.container).previousElementSibling?.getAttribute('role'),
    ).toBe('combobox');
  });

  test('the entered value is still positive, the − does not go into pct', () => {
    let last: PositionRuleDraft[] = [];
    const { container } = render(
      <Harness side='sl' scale='relative' onRules={(r) => (last = r)} />,
    );
    typeInto(relInput(container), '30');
    expect(last[0]?.pct).toBe('30');
    expect(relInput(container).value).toBe('30');
    expect(prefixOf(relInput(container))).toBe('−');
  });
});

describe('option custom (relative tier): entered by price', () => {
  function PriceHarness(props: {
    side: RuleSide;
    onRules?: (r: PositionRuleDraft[]) => void;
  }) {
    const [rules, setRules] = useState<PositionRuleDraft[]>([
      newRule(props.side, 'fixed', {
        id: 'r1',
        open: true,
        src: 'premium',
        basis: 'change',
        byPrice: true,
      }),
    ]);
    return (
      <PositionTpslEditor
        rules={rules}
        ctx={CTX}
        base='BTC'
        quote='USDT'
        priceDp={2}
        scale='relative'
        limitMode='offsetPct'
        sources={['premium']}
        kinds={['fixed']}
        addKinds={['fixed']}
        sides={[props.side]}
        onChange={(next) => {
          setRules(next);
          props.onRules?.(next);
        }}
      />
    );
  }
  const priceInput = (container: HTMLElement): HTMLInputElement => {
    const el = container.querySelector<HTMLInputElement>(
      `input[aria-label="${t('positions-trigger-price')}"]`,
    );
    if (!el) throw new Error('找不到触发价输入框');
    return el;
  };

  test('shows the "Trigger price" field: the dropdown reads "By price", no % suffix, and no − on the SL either', () => {
    const { container } = render(<PriceHarness side='sl' />);
    const input = priceInput(container);
    expect(input.previousElementSibling?.getAttribute('role')).toBe('combobox');
    expect(input.nextElementSibling).toBeNull();
    expect(
      container.querySelector(
        `input[aria-label="${t('tpsl-trigger-distance')}"]`,
      ),
    ).toBeNull();
  });

  test('the entered number goes into trigger, pct is only a display value converted from the anchor', () => {
    let last: PositionRuleDraft[] = [];
    const { container } = render(
      <PriceHarness side='tp' onRules={(r) => (last = r)} />,
    );
    typeInto(priceInput(container), '130');
    expect(last[0]?.trigger).toBe('130');
    expect(last[0]?.byPrice).toBe(true);
    expect(last[0]?.pct).toBe('30');
  });
});

import { afterEach, describe, expect, test } from 'bun:test';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@hoko/ui';
import { act, render } from '@testing-library/react';
import { setupDom } from '../test/dom';

setupDom();

let realMatches: Element['matches'] | null = null;
function stubFocusVisible(value: boolean) {
  if (!realMatches) realMatches = Element.prototype.matches;
  const real = realMatches;
  Element.prototype.matches = function (this: Element, sel: string) {
    if (sel === ':focus-visible') return value;
    return real.call(this, sel);
  } as Element['matches'];
}
afterEach(() => {
  if (realMatches) Element.prototype.matches = realMatches;
});

function renderTip() {
  const view = render(
    <TooltipProvider delayDuration={0}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button type='button'>?</button>
        </TooltipTrigger>
        <TooltipContent>help text</TooltipContent>
      </Tooltip>
    </TooltipProvider>,
  );
  const trigger = view.getByRole('button');
  const open = () => trigger.getAttribute('data-state') !== 'closed';
  return { trigger, open };
}

describe('Tooltip opening on focus', () => {
  test('focus moved by script (dialog auto-focus) leaves it closed', () => {
    stubFocusVisible(false);
    const { trigger, open } = renderTip();
    act(() => {
      trigger.focus();
    });
    expect(open()).toBe(false);
  });

  test('keyboard focus still opens it', () => {
    stubFocusVisible(true);
    const { trigger, open } = renderTip();
    act(() => {
      trigger.focus();
    });
    expect(open()).toBe(true);
  });
});

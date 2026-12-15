import { afterEach, describe, expect, test } from 'bun:test';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@hoko/ui';
import { act, fireEvent, render } from '@testing-library/react';
import { createPortal } from 'react-dom';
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

describe('Tooltip closing on a press', () => {
  function renderPreventing() {
    const view = render(
      <Tooltip defaultOpen>
        <TooltipTrigger asChild>
          <span>
            <button type='button' onPointerDown={(e) => e.preventDefault()}>
              pick
            </button>
          </span>
        </TooltipTrigger>
        <TooltipContent>hint</TooltipContent>
      </Tooltip>,
    );
    const span = view.getByRole('button').parentElement as HTMLElement;
    return {
      button: view.getByRole('button'),
      span,
      open: () => span.getAttribute('data-state') !== 'closed',
    };
  }

  test('a mouse press closes it even when the child prevented it', () => {
    const { button, open } = renderPreventing();
    expect(open()).toBe(true);
    act(() => {
      fireEvent.pointerDown(button, { pointerType: 'mouse' });
    });
    expect(open()).toBe(false);
  });

  test('and keeps it closed until the pointer leaves', () => {
    stubFocusVisible(true);
    const { button, span, open } = renderPreventing();
    act(() => {
      fireEvent.pointerDown(button, { pointerType: 'mouse' });
    });
    act(() => {
      span.focus();
    });
    expect(open()).toBe(false);
    act(() => {
      fireEvent.pointerLeave(span, { pointerType: 'mouse' });
    });
    act(() => {
      span.blur();
      span.focus();
    });
    expect(open()).toBe(true);
  });
});

describe('Tooltip and portaled descendants', () => {
  function renderWithPortal() {
    const view = render(
      <Tooltip delayDuration={0}>
        <TooltipTrigger asChild>
          <span>
            <button type='button'>pick</button>
            {createPortal(
              <div role='option' aria-selected='false' tabIndex={-1}>
                OKX
              </div>,
              document.body,
            )}
          </span>
        </TooltipTrigger>
        <TooltipContent>hint</TooltipContent>
      </Tooltip>,
    );
    const button = view.getByRole('button');
    const span = button.parentElement as HTMLElement;
    return {
      button,
      span,
      option: view.getByRole('option'),
      open: () => span.getAttribute('data-state') !== 'closed',
    };
  }

  const settle = () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

  test('a pointer moving over the portaled list does not open it', async () => {
    const { button, span, option, open } = renderWithPortal();
    act(() => {
      fireEvent.pointerDown(button, { pointerType: 'mouse' });
      fireEvent.pointerLeave(span, { pointerType: 'mouse' });
    });
    act(() => {
      fireEvent.pointerMove(option, { pointerType: 'mouse' });
    });
    await settle();
    expect(open()).toBe(false);
  });

  test('a touch tap on the portaled list does not toggle it', async () => {
    const { option, open } = renderWithPortal();
    act(() => {
      fireEvent.pointerDown(option, { pointerType: 'touch' });
      fireEvent.click(option);
    });
    await settle();
    expect(open()).toBe(false);
  });

  test('keyboard focus moving through the portaled list does not open it', () => {
    stubFocusVisible(true);
    const { option, open } = renderWithPortal();
    act(() => {
      option.focus();
    });
    expect(open()).toBe(false);
  });

  test('hovering the trigger itself still opens it', async () => {
    const { button, open } = renderWithPortal();
    act(() => {
      fireEvent.pointerMove(button, { pointerType: 'mouse' });
    });
    await settle();
    expect(open()).toBe(true);
  });
});

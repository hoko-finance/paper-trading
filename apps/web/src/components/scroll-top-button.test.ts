import { expect, test } from 'bun:test';
import { scrollTopShown } from './scroll-top-button';

const narrow = { wide: false, shown: false };

test('small screens: shows scrolling up, hides scrolling down', () => {
  expect(scrollTopShown({ ...narrow, y: 1200, lastY: 1500 })).toBe(true);
  expect(
    scrollTopShown({ wide: false, shown: true, y: 1500, lastY: 1200 }),
  ).toBe(false);
});

test('an event without movement keeps the state (browsers send one after a scroll)', () => {
  expect(
    scrollTopShown({ wide: false, shown: true, y: 1500, lastY: 1500 }),
  ).toBe(true);
  expect(scrollTopShown({ ...narrow, y: 1500, lastY: 1500 })).toBe(false);
});

test('within the first 400px it never shows, scrolling up or not', () => {
  expect(scrollTopShown({ ...narrow, y: 300, lastY: 900 })).toBe(false);
  expect(scrollTopShown({ wide: false, shown: true, y: 300, lastY: 300 })).toBe(
    false,
  );
  expect(scrollTopShown({ wide: true, shown: false, y: 400, lastY: 400 })).toBe(
    false,
  );
});

test('wide screens: unchanged, shown whenever past 400px', () => {
  for (const [y, lastY] of [
    [1500, 1200],
    [1500, 1500],
    [1200, 1500],
  ] as const) {
    expect(scrollTopShown({ wide: true, shown: false, y, lastY })).toBe(true);
  }
});

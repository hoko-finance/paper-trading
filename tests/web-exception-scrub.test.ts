import { beforeEach, describe, expect, mock, test } from 'bun:test';

Object.assign(globalThis, {
  __POSTHOG_TOKEN__: '',
  __POSTHOG_HOST__: '',
  __TELEMETRY_DISABLED__: '1',
});
mock.module('posthog-js', () => ({
  default: { init: () => {}, capture: () => {} },
}));

const { scrubExceptionList } = await import('../apps/web/src/lib/telemetry');
const { forgetSecrets, registerSecret } = await import(
  '../packages/telemetry/src/redact'
);

beforeEach(() => forgetSecrets());

describe('$exception_list must be redacted', () => {
  test('long token shapes in exception messages are masked', () => {
    const props = {
      $exception_list: [
        {
          type: 'Error',
          value: 'okx auth failed: key=0123456789abcdef0123456789abcdef',
        },
      ],
    };
    scrubExceptionList(props);
    expect(props.$exception_list[0]?.value).toBe('okx auth failed: key=***');
  });

  test('registered credential material is masked (short passphrases miss the 24-char threshold; only this layer catches them)', () => {
    registerSecret('Hoko2026!');
    const props = {
      $exception_list: [{ type: 'Error', value: 'bad passphrase Hoko2026!' }],
    };
    scrubExceptionList(props);
    expect(props.$exception_list[0]?.value).toBe('bad passphrase ***');
  });

  test('stack frames are untouched — redacting the whole thing would turn file names into ***', () => {
    const frames = [
      { filename: 'https://app.hoko.finance/assets/index-Chphai9M.js' },
    ];
    const props = {
      $exception_list: [
        { type: 'Error', value: 'boom', stacktrace: { frames } },
      ],
    };
    scrubExceptionList(props);
    expect(props.$exception_list[0]?.stacktrace.frames[0]?.filename).toBe(
      'https://app.hoko.finance/assets/index-Chphai9M.js',
    );
  });

  test('does nothing without $exception_list (regular analytics events as usual)', () => {
    const props: Record<string, unknown> = { exchange: 'okx' };
    scrubExceptionList(props);
    expect(props).toEqual({ exchange: 'okx' });
  });
});

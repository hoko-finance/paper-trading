import { describe, expect, test } from 'bun:test';
import { t } from '@/i18n';
import { monitorIndicator, monitorTone } from './monitor-status';

describe('monitor status indicator (#1856)', () => {
  test('ok / down come straight from the api', () => {
    expect(monitorTone({ data: { monitor: 'ok' }, isError: false })).toBe('ok');
    expect(monitorTone({ data: { monitor: 'down' }, isError: false })).toBe(
      'down',
    );
  });

  test('anything we cannot vouch for is unknown, never down', () => {
    expect(monitorTone({ isError: false })).toBe('unknown');
    expect(monitorTone({ isError: true })).toBe('unknown');
    expect(monitorTone({ data: { monitor: 'unknown' }, isError: false })).toBe(
      'unknown',
    );
    expect(monitorTone({ data: { monitor: 'ok' }, isError: true })).toBe(
      'unknown',
    );
    expect(monitorTone({ data: { monitor: 'down' }, isError: true })).toBe(
      'unknown',
    );
  });

  test('each state has its own words and tooltip', () => {
    const ok = monitorIndicator({ data: { monitor: 'ok' }, isError: false });
    const down = monitorIndicator({
      data: { monitor: 'down' },
      isError: false,
    });
    const unknown = monitorIndicator({ isError: true });
    expect(ok).toEqual({
      tone: 'ok',
      name: t('shell-monitor-name'),
      label: t('shell-monitor-ok'),
      tooltip: t('shell-monitor-ok-tooltip'),
    });
    expect(down).toEqual({
      tone: 'down',
      name: t('shell-monitor-name'),
      label: t('shell-monitor-down'),
      tooltip: t('shell-monitor-down-tooltip'),
    });
    expect(unknown).toEqual({
      tone: 'unknown',
      name: t('shell-monitor-name'),
      label: t('shell-monitor-unknown'),
      tooltip: t('shell-monitor-unknown-tooltip'),
    });
  });
});

import type { MonitorStatus, PlatformStatus } from '@hoko/schemas';
import { type MessageKey, t } from '@/i18n';

export type MonitorTone = MonitorStatus;

export interface MonitorIndicator {
  tone: MonitorTone;
  name: string;
  label: string;
  tooltip: string;
}

export interface MonitorQuery {
  data?: PlatformStatus;
  isError: boolean;
}

export function monitorTone(query: MonitorQuery): MonitorTone {
  if (query.isError || !query.data) return 'unknown';
  return query.data.monitor;
}

const LABEL = {
  ok: 'shell-monitor-ok',
  down: 'shell-monitor-down',
  unknown: 'shell-monitor-unknown',
} as const satisfies Record<MonitorTone, MessageKey>;

const TOOLTIP = {
  ok: 'shell-monitor-ok-tooltip',
  down: 'shell-monitor-down-tooltip',
  unknown: 'shell-monitor-unknown-tooltip',
} as const satisfies Record<MonitorTone, MessageKey>;

export function monitorIndicator(query: MonitorQuery): MonitorIndicator {
  const tone = monitorTone(query);
  return {
    tone,
    name: t('shell-monitor-name'),
    label: t(LABEL[tone]),
    tooltip: t(TOOLTIP[tone]),
  };
}

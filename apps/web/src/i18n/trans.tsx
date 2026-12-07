import { Fragment, type ReactNode } from 'react';
import { type MessageKey, t } from '.';

const PLACEHOLDER = /\{(\w+)\}/g;

export function tNodes(
  key: MessageKey,
  slots: Record<string, ReactNode>,
): ReactNode[] {
  const text = t(key);
  const out: ReactNode[] = [];
  let cursor = 0;
  let slot = 0;
  PLACEHOLDER.lastIndex = 0;
  let m = PLACEHOLDER.exec(text);
  while (m) {
    if (m.index > cursor) out.push(text.slice(cursor, m.index));
    const name = m[1] ?? '';
    const node = name in slots ? slots[name] : undefined;
    out.push(
      name in slots ? <Fragment key={`s${slot}`}>{node}</Fragment> : m[0],
    );
    slot += 1;
    cursor = m.index + m[0].length;
    m = PLACEHOLDER.exec(text);
  }
  if (cursor < text.length) out.push(text.slice(cursor));
  return out;
}

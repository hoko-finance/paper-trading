const BASE_WINDOW_MS = 60_000;
const MAX_WINDOW_MS = 60 * 60_000;
const QUIET_RESET_MS = 60 * 60_000;
const GLOBAL_LIMIT_PER_MIN = 120;
const MAX_FINGERPRINTS = 500;
const MAX_SUBJECTS_PER_FINGERPRINT = 1_000;

interface Entry {
  sentAt: number;
  suppressed: number;
  windowMs: number;
  lastSeenAt: number;
  subjects: Map<string, number>;
}

const seen = new Map<string, Entry>();
let windowStart = 0;
let windowCount = 0;
let globalDropped = 0;

export interface ThrottleDecision {
  send: boolean;
  suppressed: number;
  globalDropped: number;
  windowMs: number;
  firstForSubject: boolean;
}

export function fingerprintMessage(message: string): string {
  return message
    .replace(/["'`][^"'`]*["'`]/g, '"…"')
    .replace(/\b[0-9a-fA-F]{8,}\b/g, '#')
    .replace(/\b\d+(?:\.\d+)?\b/g, 'N')
    .slice(0, 200);
}

export function shouldSend(
  fingerprint: string,
  now: number,
  subject?: string,
): ThrottleDecision {
  if (now - windowStart >= 60_000) {
    windowStart = now;
    windowCount = 0;
  }

  const entry = seen.get(fingerprint);
  const subjectLastSeen =
    subject === undefined ? undefined : entry?.subjects.get(subject);
  const newSubject =
    subject !== undefined &&
    (subjectLastSeen === undefined || now - subjectLastSeen >= QUIET_RESET_MS);
  const inWindow = entry !== undefined && now - entry.sentAt < entry.windowMs;

  if (inWindow && !newSubject) {
    entry.suppressed += 1;
    entry.lastSeenAt = now;
    if (subject !== undefined) touchSubject(entry, subject, now);
    return NOT_SENT;
  }

  if (windowCount >= GLOBAL_LIMIT_PER_MIN) {
    globalDropped += 1;
    if (entry) entry.lastSeenAt = now;
    return NOT_SENT;
  }
  windowCount += 1;
  const dropped = globalDropped;
  globalDropped = 0;

  if (inWindow) {
    const suppressed = entry.suppressed;
    entry.suppressed = 0;
    entry.lastSeenAt = now;
    if (subject !== undefined) touchSubject(entry, subject, now);
    return {
      send: true,
      suppressed,
      globalDropped: dropped,
      windowMs: entry.windowMs,
      firstForSubject: true,
    };
  }

  const recurring =
    entry !== undefined && now - entry.lastSeenAt < QUIET_RESET_MS;
  const windowMs = recurring
    ? Math.min(entry.windowMs * 2, MAX_WINDOW_MS)
    : BASE_WINDOW_MS;

  if (entry) seen.delete(fingerprint);
  else if (seen.size >= MAX_FINGERPRINTS) {
    const oldest = seen.keys().next();
    if (!oldest.done) seen.delete(oldest.value);
  }
  const next: Entry = {
    sentAt: now,
    suppressed: 0,
    windowMs,
    lastSeenAt: now,
    subjects: entry?.subjects ?? new Map(),
  };
  if (subject !== undefined) touchSubject(next, subject, now);
  seen.set(fingerprint, next);

  return {
    send: true,
    suppressed: entry?.suppressed ?? 0,
    globalDropped: dropped,
    windowMs,
    firstForSubject: newSubject,
  };
}

const NOT_SENT: ThrottleDecision = {
  send: false,
  suppressed: 0,
  globalDropped: 0,
  windowMs: 0,
  firstForSubject: false,
};

function touchSubject(entry: Entry, subject: string, now: number): void {
  entry.subjects.delete(subject);
  if (entry.subjects.size >= MAX_SUBJECTS_PER_FINGERPRINT) {
    const oldest = entry.subjects.keys().next();
    if (!oldest.done) entry.subjects.delete(oldest.value);
  }
  entry.subjects.set(subject, now);
}

export function resetThrottle(): void {
  seen.clear();
  windowStart = 0;
  windowCount = 0;
  globalDropped = 0;
}

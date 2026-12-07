import { inspect } from 'node:util';
import {
  captureError,
  setTelemetryProcessProperties,
  setTelemetryService,
} from './capture';
import { shutdownTelemetryClient, telemetryClient } from './client';
import { type TelemetryService, telemetryConfig } from './config';
import { hasRegisteredSecrets, scrubSecrets } from './redact';
import { isReportingSuppressed } from './reported';

let installed = false;
let stdoutScrubbed = false;

let inHook = false;

export interface InstallOptions {
  service: TelemetryService;
  processHandlers?: boolean;
  properties?: Record<string, unknown>;
}

function parseSource(message: string): string | undefined {
  const m = /^\[([a-z0-9:_-]{1,40})\]/i.exec(message.trimStart());
  return m?.[1];
}

function formatArg(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) return arg.stack || `${arg.name}: ${arg.message}`;
  if (arg === null) return 'null';
  if (arg === undefined) return 'undefined';
  if (typeof arg === 'object') {
    try {
      return JSON.stringify(arg);
    } catch {
      return '[unserializable]';
    }
  }
  return String(arg);
}

function syntheticError(message: string): Error {
  const err = new Error(message);
  err.name = 'ConsoleError';
  if (err.stack) {
    const lines = err.stack.split('\n');
    err.stack = lines
      .filter((line, i) => i === 0 || !line.includes('packages/telemetry/src/'))
      .join('\n');
  }
  return err;
}

function captureConsole(level: 'error' | 'warning', args: unknown[]): void {
  const message = args.map(formatArg).join(' ');
  if (!message) return;
  if (message.includes('[PostHog]') || message.includes('[telemetry]')) return;

  const first = args.find((a): a is Error => a instanceof Error);
  const textArgs = args.filter((a) => !(a instanceof Error));
  const text = textArgs.map(formatArg).join(' ');
  captureError(first ?? syntheticError(message), {
    level,
    source: parseSource(text || message),
    console_message: text || message,
    via: 'console',
  });
}

const inspectArg: (v: unknown) => string =
  typeof Bun !== 'undefined' ? (v) => Bun.inspect(v) : (v) => inspect(v);

export function scrubConsoleArgs(args: unknown[]): unknown[] {
  if (!hasRegisteredSecrets()) return args;
  return args.map((a) => {
    if (typeof a === 'string') return scrubSecrets(a);
    if (a === null || (typeof a !== 'object' && typeof a !== 'function')) {
      return a;
    }
    let text: string;
    try {
      text = inspectArg(a);
    } catch {
      return a;
    }
    const scrubbed = scrubSecrets(text);
    return scrubbed === text ? a : scrubbed;
  });
}

function hookStdoutScrub(): void {
  if (stdoutScrubbed) return;
  stdoutScrubbed = true;
  for (const level of ['log', 'info', 'debug', 'warn', 'error'] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]): void => {
      original(...scrubConsoleArgs(args));
    };
  }
}

function hookConsole(): void {
  const original = { error: console.error, warn: console.warn };

  const wrap =
    (level: 'error' | 'warning', fn: (...a: unknown[]) => void) =>
    (...args: unknown[]): void => {
      fn(...args);
      if (inHook || isReportingSuppressed()) return;
      inHook = true;
      try {
        captureConsole(level, args);
      } catch {
      } finally {
        inHook = false;
      }
    };

  console.error = wrap('error', original.error.bind(console));
  console.warn = wrap('warning', original.warn.bind(console));
}

function hookProcess(service: TelemetryService): void {
  const fatal = (kind: string) => (err: unknown) => {
    captureError(err, {
      level: 'error',
      source: service,
      via: kind,
      fatal: true,
    });
    console.error(`[${service}] ${kind}:`, err);
    void shutdownTelemetryClient(2_000).finally(() => process.exit(1));
  };

  process.on('uncaughtException', fatal('uncaughtException'));
  process.on('unhandledRejection', fatal('unhandledRejection'));
}

export function installErrorTelemetry(options: InstallOptions): void {
  if (installed) return;
  installed = true;
  setTelemetryService(options.service);
  if (options.properties) setTelemetryProcessProperties(options.properties);

  hookStdoutScrub();
  if (options.processHandlers !== false) hookProcess(options.service);

  const cfg = telemetryConfig();
  if (!cfg.enabled) return;
  telemetryClient();

  hookConsole();
  console.log(
    `[telemetry] error reporting → ${cfg.apiHost} (service=${options.service}, env=${cfg.environment})`,
  );
}

export async function flushErrorTelemetry(timeoutMs = 3_000): Promise<void> {
  await shutdownTelemetryClient(timeoutMs);
}

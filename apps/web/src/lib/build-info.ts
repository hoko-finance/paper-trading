export const DEV_VERSION = 'dev';

const FULL_SHA = /^[0-9a-f]{40}$/;

export function buildInfoDefines(input: {
  command: 'build' | 'serve';
  readHead: () => string;
  now: () => Date;
}): Record<'__BUILD_COMMIT__' | '__BUILD_TIME__', string> {
  let commit = '';
  let time = '';
  if (input.command === 'build') {
    try {
      const head = input.readHead().trim();
      if (FULL_SHA.test(head)) commit = head;
    } catch {}
    time = input.now().toISOString();
  }
  return {
    __BUILD_COMMIT__: JSON.stringify(commit),
    __BUILD_TIME__: JSON.stringify(time),
  };
}

export type ExecFileSync = (
  file: string,
  args: string[],
  options: {
    cwd: string;
    encoding: 'utf8';
    stdio: ['ignore', 'pipe', 'ignore'];
  },
) => string;

export function readGitHead(exec: ExecFileSync, cwd: string): string {
  return exec('git', ['rev-parse', 'HEAD'], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

declare const __BUILD_COMMIT__: string | undefined;
declare const __BUILD_TIME__: string | undefined;

export interface BuildVersion {
  short: string;
  commit: string;
  builtAt: number | null;
}

export function buildVersionOf(commit: string, builtAt: string): BuildVersion {
  const sha = FULL_SHA.test(commit) ? commit : '';
  const ms = builtAt ? Date.parse(builtAt) : Number.NaN;
  return {
    short: sha ? sha.slice(0, 7) : DEV_VERSION,
    commit: sha,
    builtAt: Number.isFinite(ms) ? ms : null,
  };
}

export const BUILD_VERSION: BuildVersion = buildVersionOf(
  typeof __BUILD_COMMIT__ === 'string' ? __BUILD_COMMIT__ : '',
  typeof __BUILD_TIME__ === 'string' ? __BUILD_TIME__ : '',
);

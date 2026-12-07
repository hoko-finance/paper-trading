import { describe, expect, test } from 'bun:test';

describe('env: literal retired keys enter the redaction table (#701)', () => {
  test('unpadded retired keys are scrubbed from outbound text', async () => {
    const unpadded = Buffer.alloc(32, 0x5a)
      .toString('base64')
      .replace(/=+$/, '');
    const proc = Bun.spawn(
      [
        'bun',
        '-e',
        `await import('${import.meta.dir}/env.ts');
const { scrubSecrets } = await import('@hoko/telemetry');
console.log('OUT=' + scrubSecrets('k=${unpadded}'));
process.exit(0);`,
      ],
      {
        cwd: import.meta.dir,
        env: {
          ...process.env,
          NODE_ENV: 'development',
          TELEMETRY_DISABLED: '1',
          KMS_KEY_ID: 'mk-701',
          CREDENTIALS_RETIRED_KEYS: `old-701:${unpadded}`,
        },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    const [out, err] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(out.split('\n').find((l) => l.startsWith('OUT='))).toBe('OUT=k=***');
    expect(err).not.toContain(unpadded);
  }, 30_000);
});

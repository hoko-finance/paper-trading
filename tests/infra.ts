export const INFRA_PROBE_TIMEOUT_MS = 10_000;

export function infraRequired(): boolean {
  return process.env.REQUIRE_TEST_INFRA === '1';
}

export async function infraUp(params: {
  tag: string;
  probe: (() => Promise<unknown>) | undefined;
  what: string;
  group: string;
}): Promise<boolean> {
  const { tag, probe, what, group } = params;
  const oneLine = (e: unknown): string => {
    const raw = e instanceof Error ? e.message : String(e);
    const first = raw.split('\n')[0]?.trim() ?? '';
    return first.length > 120 ? `${first.slice(0, 117)}…` : first;
  };
  let why: string;
  if (!probe) {
    why = `${what} 未配置`;
  } else {
    try {
      await Promise.race([
        probe(),
        new Promise((_, rej) =>
          setTimeout(
            () => rej(new Error(`探测超时（${INFRA_PROBE_TIMEOUT_MS}ms）`)),
            INFRA_PROBE_TIMEOUT_MS,
          ),
        ),
      ]);
      return true;
    } catch (e) {
      why = `${what} 不可达（${oneLine(e)}）`;
    }
  }
  if (infraRequired()) {
    throw new Error(
      `[${tag}] REQUIRE_TEST_INFRA=1，但 ${why}，${group}无法运行。` +
        '请先起 docker-compose 的 postgres / redis，或去掉 REQUIRE_TEST_INFRA 以跳过。',
    );
  }
  console.warn(
    `[${tag}] ${why}，跳过${group}（起 docker-compose 的 postgres / redis 后重跑）。` +
      '要让这种情况直接失败而不是静默跳过：REQUIRE_TEST_INFRA=1 bun test。',
  );
  return false;
}

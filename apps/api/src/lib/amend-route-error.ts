export function amendUpstreamErrorResponse<S>(schema: S) {
  return {
    description:
      '上游交易所不可用；ackUnknown=true 时为「改单已送出但结果未知」，' +
      '交易所可能已改，前端须刷新核对而不是提示没改上',
    content: { 'application/json': { schema } },
  };
}

export function amendErrorBody(r: { error: string; ackUnknown?: boolean }): {
  error: string;
  ackUnknown?: true;
} {
  return { error: r.error, ...(r.ackUnknown ? { ackUnknown: true } : {}) };
}

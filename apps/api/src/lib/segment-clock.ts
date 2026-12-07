export function segmentClock() {
  const start = performance.now();
  let last = start;
  const segs: string[] = [];
  const ms = (from: number) => Math.round(performance.now() - from);
  return {
    lap(name: string, note?: string): void {
      segs.push(`${name}=${ms(last)}${note ? `(${note})` : ''}`);
      last = performance.now();
    },
    async time<T>(name: string, p: Promise<T>): Promise<T> {
      const from = performance.now();
      try {
        return await p;
      } finally {
        segs.push(`${name}=${ms(from)}`);
      }
    },
    total: () => ms(start),
    summary: () => segs.join(' '),
  };
}

export type SegmentClock = ReturnType<typeof segmentClock>;

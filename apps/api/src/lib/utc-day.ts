export function utcDay(at: Date = new Date()): string {
  return at.toISOString().slice(0, 10);
}

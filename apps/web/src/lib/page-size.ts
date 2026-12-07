export const PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;

export const DEFAULT_PAGE_SIZE = 10;

export function isPageSize(n: unknown): n is number {
  return (PAGE_SIZE_OPTIONS as readonly unknown[]).includes(n);
}

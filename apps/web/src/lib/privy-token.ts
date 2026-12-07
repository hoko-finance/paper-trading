type TokenSource = () => Promise<string | null>;

let resolveSource: (source: TokenSource | null) => void = () => {};
const source = new Promise<TokenSource | null>((resolve) => {
  resolveSource = resolve;
});

export function providePrivyTokenSource(next: TokenSource | null): void {
  resolveSource(next);
}

export async function getAccessToken(): Promise<string | null> {
  const get = await source;
  return get ? get() : null;
}

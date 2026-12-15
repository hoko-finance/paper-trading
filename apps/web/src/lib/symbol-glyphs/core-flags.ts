export const CORE_FLAGS: Readonly<Record<string, string>> = {
  jp: '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><mask id="a"><circle cx="256" cy="256" r="256" fill="#fff"/></mask><g mask="url(#a)"><path fill="#eee" d="M0 0h512v512H0z"/><circle cx="256" cy="256" r="111.3" fill="#d80027"/></g></svg>',
};

export function coreFlag(currency: string): string | undefined {
  if (!/^[A-Z]{3}$/.test(currency)) return undefined;
  return CORE_FLAGS[currency.slice(0, 2).toLowerCase()];
}

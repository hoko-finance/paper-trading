import type { Lang } from '../lang';

export type Messages = Readonly<Record<string, Readonly<Record<Lang, string>>>>;

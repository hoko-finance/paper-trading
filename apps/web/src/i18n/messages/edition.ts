import type { Messages } from './types';

export const editionMessages = {} as const satisfies Messages;

export const EDITION_MESSAGE_MODULES: Readonly<Record<string, Messages>> = {};

import { describe, expect, test } from 'bun:test';
import { ACCOUNT_EVENTS_ALIAS, accountEventsChannel } from '@hoko/schemas';
import { aliasOf, channelAllowed } from '../apps/api/src/ws/hub';

describe('acct events channel contract (engine / api → hub → web)', () => {
  const did = 'did:privy:test-2060';

  test('a user may subscribe to their own events channel, not another user’s', () => {
    expect(channelAllowed(accountEventsChannel(did), did)).toBe(true);
    expect(
      channelAllowed(accountEventsChannel('did:privy:someone-else'), did),
    ).toBe(false);
  });

  test('outgoing frames are renamed to the alias the page listens on', () => {
    expect(aliasOf(accountEventsChannel(did))).toBe(ACCOUNT_EVENTS_ALIAS);
  });

  test('control: orders / positions keep their aliases', () => {
    expect(aliasOf(`acct:${did}:orders`)).toBe('acct:me:orders');
    expect(aliasOf(`acct:${did}:positions`)).toBe('acct:me:positions');
  });
});

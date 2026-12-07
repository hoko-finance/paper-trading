import { describe, expect, test } from 'bun:test';
import { perpTifBadge } from '../apps/web/src/lib/perp-format';

describe('perpTifBadge', () => {
  test('each of the three advanced limit types gets a short badge (terms verbatim, written the same in both languages)', () => {
    expect(perpTifBadge('postOnly')).toBe('Post Only');
    expect(perpTifBadge('ioc')).toBe('IOC');
    expect(perpTifBadge('fok')).toBe('FOK');
  });

  test('neither gtc nor default shows a badge', () => {
    expect(perpTifBadge('gtc')).toBeUndefined();
    expect(perpTifBadge(undefined)).toBeUndefined();
  });
});

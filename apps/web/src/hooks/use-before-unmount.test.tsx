import { describe, expect, test } from 'bun:test';
import { render } from '@testing-library/react';
import { useEffect, useRef } from 'react';
import { setupDom } from '../test/dom';
import { useBeforeUnmount } from './use-before-unmount';

setupDom();

describe('useBeforeUnmount', () => {
  test('runs on unmount with the DOM still attached, where a useEffect cleanup sees it detached', () => {
    const seen: Record<string, boolean | undefined> = {};
    function Probe() {
      const node = useRef<HTMLDivElement>(null);
      useBeforeUnmount(() => {
        seen.before = node.current?.isConnected;
      });
      useEffect(() => {
        const el = node.current;
        return () => {
          seen.effect = el?.isConnected;
        };
      }, []);
      return <div ref={node} />;
    }
    const view = render(<Probe />);
    expect(seen).toEqual({});
    view.unmount();
    expect(seen.before).toBe(true);
    expect(seen.effect).toBe(false);
  });

  test('not on re-renders, and the latest fn is the one that runs', () => {
    const calls: string[] = [];
    function Probe({ tag }: { tag: string }) {
      useBeforeUnmount(() => calls.push(tag));
      return null;
    }
    const view = render(<Probe tag='first' />);
    view.rerender(<Probe tag='latest' />);
    expect(calls).toEqual([]);
    view.unmount();
    expect(calls).toEqual(['latest']);
  });
});

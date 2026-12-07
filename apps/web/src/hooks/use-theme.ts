import { useEffect } from 'react';
import { useUiStore } from '@/stores/ui';

export function useApplyTheme(): void {
  const theme = useUiStore((s) => s.theme);
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', theme === 'dark' ? '#0C1014' : '#F4F6F8');
  }, [theme]);
}

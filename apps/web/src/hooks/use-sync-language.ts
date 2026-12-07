import { useEffect, useRef } from 'react';
import { currentLang, setLang } from '@/i18n';
import { useSetUserLanguage, useUserPreferences } from '@/lib/user-preferences';

export function useSyncLanguage(): void {
  const { data } = useUserPreferences();
  const { mutate: save } = useSetUserLanguage();
  const pushed = useRef(false);

  useEffect(() => {
    if (!data) return;
    const local = currentLang();
    if (data.lang === null) {
      if (pushed.current) return;
      pushed.current = true;
      save(local);
      return;
    }
    setLang(data.lang);
  }, [data, save]);
}

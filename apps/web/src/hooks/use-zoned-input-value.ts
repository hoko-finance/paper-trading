import { useState } from 'react';
import {
  fmtInputValue,
  parseInputValue,
  resolveTimeZone,
} from '@/lib/display-time';
import { useDisplayTimeZoneChoice } from '@/stores/display-prefs';

export function useZonedInputValue(
  initial = '',
): [string, (value: string) => void] {
  const [value, setValue] = useState(initial);
  const zone = useDisplayTimeZoneChoice();
  const [seenZone, setSeenZone] = useState(zone);
  if (zone !== seenZone) {
    setSeenZone(zone);
    if (value) {
      const ms = parseInputValue(value, resolveTimeZone(seenZone));
      if (Number.isFinite(ms)) setValue(fmtInputValue(ms));
    }
  }
  return [value, setValue];
}

import type { CloudHooks } from './cloud-seam-types';

export const newUserValues = ((privyDid: string) => ({
  privyDid,
})) satisfies CloudHooks['newUserValues'];

export const enrichBindCheck: CloudHooks['enrichBindCheck'] = async (
  _req,
  check,
) => check;

export const enrichRefreshedCheck: CloudHooks['enrichRefreshedCheck'] = (
  _exchange,
  check,
) => check;

export const boundAccountValues: CloudHooks['boundAccountValues'] = () => ({});

export const refreshedAccountValues: CloudHooks['refreshedAccountValues'] =
  () => ({});

export const bindRefusal: CloudHooks['bindRefusal'] = async () => null;

export const bindRefusalLocked: CloudHooks['bindRefusalLocked'] = async () =>
  null;

export const onAccountBoundLocked: CloudHooks['onAccountBoundLocked'] =
  async () => 0;

export const collectUserSignals: CloudHooks['collectUserSignals'] =
  async () => {};

export const collectDailyUserSignals: CloudHooks['collectDailyUserSignals'] =
  async () => {};

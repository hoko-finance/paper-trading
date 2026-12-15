import { windowCounter } from '../../middleware/rate-limit';
import { MarketDataError } from './types';

const MASSIVE_PER_MINUTE = 5;
const massiveWindow = windowCounter(60_000, MASSIVE_PER_MINUTE);

export async function spendMassiveCall(userId: string): Promise<void> {
  const retryMs = await massiveWindow(`md:massive:${userId}`, true);
  if (retryMs >= 0) {
    throw new MarketDataError('rate_limited', `retry in ${retryMs}ms`);
  }
}

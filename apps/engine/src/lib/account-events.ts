import { type AccountEvent, accountEventsChannel } from '@hoko/schemas';
import { publisher } from './redis';
import { privyDidOf } from './telemetry-context';

export async function publishAccountEvent(
  userId: string,
  event: AccountEvent,
): Promise<void> {
  try {
    const did = await privyDidOf(userId);
    if (!did) return;
    await publisher.publish(accountEventsChannel(did), JSON.stringify(event));
  } catch (error) {
    console.warn(
      `[account-events] publish failed type=${event.type} id=${event.id}: ${
        error instanceof Error ? error.message : error
      }`,
    );
  }
}

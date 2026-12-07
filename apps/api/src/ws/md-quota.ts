export class UserChannelQuota {
  private readonly byUser = new Map<string, Map<string, number>>();
  private readonly usersByChannel = new Map<string, number>();

  constructor(private readonly max: number) {}

  tryAcquire(userId: string, channel: string): boolean {
    let channels = this.byUser.get(userId);
    const held = channels?.get(channel);
    if (held === undefined && (channels?.size ?? 0) >= this.max) return false;
    if (!channels) {
      channels = new Map();
      this.byUser.set(userId, channels);
    }
    channels.set(channel, (held ?? 0) + 1);
    if (held === undefined) {
      this.usersByChannel.set(
        channel,
        (this.usersByChannel.get(channel) ?? 0) + 1,
      );
    }
    return true;
  }

  release(userId: string, channel: string): void {
    const channels = this.byUser.get(userId);
    const held = channels?.get(channel);
    if (!channels || held === undefined) return;
    if (held > 1) {
      channels.set(channel, held - 1);
      return;
    }
    channels.delete(channel);
    if (channels.size === 0) this.byUser.delete(userId);
    const users = this.usersByChannel.get(channel) ?? 0;
    if (users > 1) this.usersByChannel.set(channel, users - 1);
    else this.usersByChannel.delete(channel);
  }

  watchers(channel: string): number {
    return this.usersByChannel.get(channel) ?? 0;
  }

  size(userId: string): number {
    return this.byUser.get(userId)?.size ?? 0;
  }
}

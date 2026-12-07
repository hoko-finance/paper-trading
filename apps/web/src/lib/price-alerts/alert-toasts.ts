export const PRICE_ALERT_TOAST_CONTAINER = 'price-alerts';

export function maxAlertToasts(isMobile: boolean): number {
  return isMobile ? 2 : 4;
}

export interface AlertToastPlacement {
  toastId: string;
  update: boolean;
  evict: string[];
}

export class AlertToastSlots {
  private readonly byAlert = new Map<string, string>();
  private order: string[] = [];
  private seq = 0;

  place(alertId: string, maxShown: number): AlertToastPlacement {
    const existing = this.byAlert.get(alertId);
    if (existing) {
      this.order = [...this.order.filter((id) => id !== existing), existing];
      return { toastId: existing, update: true, evict: [] };
    }
    const evict: string[] = [];
    while (this.order.length >= Math.max(1, maxShown)) {
      const oldest = this.order.shift();
      if (oldest) {
        evict.push(oldest);
        this.forget(oldest);
      }
    }
    const toastId = `price-alert:${alertId}:${++this.seq}`;
    this.order.push(toastId);
    this.byAlert.set(alertId, toastId);
    return { toastId, update: false, evict };
  }

  closed(toastId: string): void {
    this.order = this.order.filter((id) => id !== toastId);
    this.forget(toastId);
  }

  shown(): readonly string[] {
    return this.order;
  }

  private forget(toastId: string): void {
    for (const [alertId, id] of this.byAlert) {
      if (id === toastId) this.byAlert.delete(alertId);
    }
  }
}

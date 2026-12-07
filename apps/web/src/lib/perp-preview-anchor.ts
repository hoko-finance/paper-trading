import { tpslAnchorPrice } from '@hoko/schemas';

export type PerpPreviewAnchorFrom = 'order' | 'trigger' | 'bbo' | 'last';

export function perpPreviewAnchor(p: {
  plan: boolean;
  planLimit: boolean;
  bboMode: boolean;
  needsPrice: boolean;
  price: number;
  triggerPrice: number;
  bboBuy: number;
  bboSell: number;
  lastPrice: number;
}): { price: number; from: PerpPreviewAnchorFrom } {
  if (p.plan) {
    if (p.planLimit && p.price > 0) return { price: p.price, from: 'order' };
    if (p.triggerPrice > 0) return { price: p.triggerPrice, from: 'trigger' };
    return { price: p.lastPrice, from: 'last' };
  }
  if (p.bboMode) {
    const bbo = Math.max(p.bboBuy, p.bboSell);
    return bbo > 0
      ? { price: bbo, from: 'bbo' }
      : { price: p.lastPrice, from: 'last' };
  }
  if (p.needsPrice && p.price > 0) return { price: p.price, from: 'order' };
  return { price: p.lastPrice, from: 'last' };
}

export type PerpTpslPreviewAnchorFrom = PerpPreviewAnchorFrom | 'mark';

export function perpTpslPreviewAnchor(p: {
  side: 'buy' | 'sell';
  plan: boolean;
  planLimit: boolean;
  bboMode: boolean;
  needsPrice: boolean;
  price: number;
  triggerPrice: number;
  bboBuy: number;
  bboSell: number;
  lastPrice: number;
  markPrice: number;
}): { price: number; from: PerpTpslPreviewAnchorFrom } {
  const converge = (
    order: number,
    orderFrom: PerpTpslPreviewAnchorFrom,
    reference: number,
    referenceFrom: PerpTpslPreviewAnchorFrom,
  ) => {
    const price = tpslAnchorPrice(p.side, order, reference);
    return { price, from: price === order ? orderFrom : referenceFrom };
  };
  if (p.plan) {
    if (p.planLimit && p.price > 0)
      return converge(p.price, 'order', p.triggerPrice, 'trigger');
    if (p.triggerPrice > 0) return { price: p.triggerPrice, from: 'trigger' };
    return { price: p.lastPrice, from: 'last' };
  }
  if (p.bboMode) {
    const bbo = p.side === 'buy' ? p.bboBuy : p.bboSell;
    return bbo > 0
      ? converge(bbo, 'bbo', p.markPrice, 'mark')
      : { price: p.lastPrice, from: 'last' };
  }
  if (p.needsPrice && p.price > 0)
    return converge(p.price, 'order', p.markPrice, 'mark');
  return { price: p.lastPrice, from: 'last' };
}

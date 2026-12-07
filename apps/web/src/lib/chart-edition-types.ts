import type {
  ActivityOrder,
  ExchangeId,
  Fill,
  PerpPlanOrder,
} from '@hoko/schemas';
import type { ComponentType } from 'react';
import type { PriceLevel } from '@/lib/chart-overlays';
import type { DraggableOrderSource } from '@/lib/vela/order-lines';
import type { ChartTimeframe } from '@/lib/vela/timeframes';

export interface PerpTvChartProps {
  exchange: ExchangeId;
  simulated: boolean;
  symbol: string;
  tick: string | undefined;
  interval: ChartTimeframe;
  onIntervalChange: (v: ChartTimeframe) => void;
  onFallback: () => void;
  expanded: boolean;
  onToggleExpanded: () => void;
  fills?: Fill[];
  levels?: readonly PriceLevel[];
  protection?: readonly PriceLevel[];
  orders?: readonly (DraggableOrderSource &
    Pick<Partial<ActivityOrder>, 'perpTpsl'>)[];
  planOrders?: readonly PerpPlanOrder[];
  base?: string;
  symbolWatermark?: boolean;
  paperWatermark?: boolean;
  onSymbolWatermarkChange?: (on: boolean) => void;
}

export interface ChartEdition {
  TV_AVAILABLE: boolean;
  PerpTvChart: ComponentType<PerpTvChartProps> | null;
}

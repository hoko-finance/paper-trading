// Hoko — generated declarations; the source is not public. Elastic License 2.0, see LICENSE at the repository root.
import { type PickOrder, type PickSizeText, type PriceBand } from './pick-orders';
import { type TouchPickSource } from './touch-pick';
export declare function AxisPlusButton({ chartKey, refPrice, tick, sizeText, band, touchSource, onPick, onDrawHline, onAddAlert, }: {
    chartKey: string;
    refPrice: () => number | undefined;
    tick: string | undefined;
    sizeText?: PickSizeText;
    band?: PriceBand;
    touchSource?: TouchPickSource | null;
    onPick: (order: PickOrder, price: number, touch: boolean) => void;
    onDrawHline?: (price: number) => void;
    onAddAlert?: (price: number) => void;
}): import("react").JSX.Element;

// Hoko — generated declarations; the source is not public. Elastic License 2.0, see LICENSE at the repository root.
export interface Point {
    x: number;
    y: number;
}
export interface Size {
    width: number;
    height: number;
}
export declare const BAR_MARGIN_PX = 8;
export declare function defaultBarPos(box: Size, bar: Size, below: number, toolbar?: LeftToolbar, vertical?: boolean): Point;
export interface LeftToolbar {
    top: number;
    right: number;
}
export declare function clampBarPos(pos: Point, box: Size, bar: Size, toolbar?: LeftToolbar): Point;
export declare function storedBarPos(stored: unknown): Point | null;
export declare function favoritesBarShown(stored: unknown): boolean;

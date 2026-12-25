/** A picture: four numbers (red, green, blue, how solid) for each point. */
export interface Picture {
    width: number;
    height: number;
    data: Uint8ClampedArray;
}
/** Reads a PNG, JPEG, GIF (its first picture) or BMP. Fails for anything else. */
export function decodeImage(bytes: ArrayBuffer | ArrayBufferView): Picture;
/** Loads a picture from an address or from bytes. */
export function loadImage(source: string | ArrayBuffer | ArrayBufferView | { data: ArrayBuffer | ArrayBufferView; }): Promise<Picture>;
/**
 * A picture to draw on.
 * @example
 * const canvas = new Canvas(128, 128);
 * canvas.drawImage(await loadImage(url), 0, 0, 128, 128);
 */
export class Canvas implements Picture {
    constructor(width: number, height: number);
    width: number;
    height: number;
    data: Uint8ClampedArray;
    clearRect(x?: number, y?: number, width?: number, height?: number): void;
    drawImage(image: Picture, x: number, y: number, width?: number, height?: number): void;
    getImageData(x: number, y: number, width: number, height: number): Picture;
}

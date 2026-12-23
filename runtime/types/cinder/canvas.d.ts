// Cinder only: a small 2D canvas, for plugins that draw pictures.

/** RGBA bytes, as on the web. */
export interface ImageData { width: number; height: number; data: Uint8ClampedArray; }
type Bytes = ArrayBuffer | ArrayBufferView;
/** A PNG, JPEG, GIF (its first frame) or BMP; WebP on Linux with libwebp. Throws for anything else. */
export function decodeImage(bytes: Bytes): ImageData;
export function loadImage(source: string | Bytes | { data: Bytes }): Promise<ImageData>;
export class Canvas {
    constructor(width: number, height: number);
    width: number;
    height: number;
    data: Uint8ClampedArray;
    clearRect(x?: number, y?: number, width?: number, height?: number): void;
    drawImage(image: ImageData | Canvas, x: number, y: number, width?: number, height?: number): void;
    getImageData(x: number, y: number, width: number, height: number): ImageData;
}

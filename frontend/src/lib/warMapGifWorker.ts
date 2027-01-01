import { applyPalette, quantize, type GifPalette } from "gifenc";

export interface GifWorkerRequest {
  frameIndex: number;
  buffer: ArrayBuffer;
}

export interface GifWorkerResponse {
  frameIndex: number;
  palette: GifPalette;
  indexed: ArrayBuffer;
}

self.onmessage = (event: MessageEvent<GifWorkerRequest>) => {
  const { frameIndex, buffer } = event.data;
  const rgba = new Uint8ClampedArray(buffer);
  const palette = quantize(rgba, 256, { format: "rgb565" });
  const indexed = applyPalette(rgba, palette, "rgb565");
  const indexedBuffer =
    indexed.byteOffset === 0 && indexed.byteLength === indexed.buffer.byteLength
      ? (indexed.buffer as ArrayBuffer)
      : (indexed.buffer.slice(
          indexed.byteOffset,
          indexed.byteOffset + indexed.byteLength,
        ) as ArrayBuffer);

  const response: GifWorkerResponse = {
    frameIndex,
    palette,
    indexed: indexedBuffer,
  };
  (self as unknown as Worker).postMessage(response, [indexedBuffer]);
};

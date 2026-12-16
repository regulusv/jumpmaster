import { deflateSync } from "node:zlib";

/** Tiny RGB raster with a PNG encoder. Used by the fake device; no native dependencies. */
export class Raster {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;

  constructor(width: number, height: number, fill: [number, number, number] = [236, 236, 240]) {
    this.width = Math.max(1, Math.round(width));
    this.height = Math.max(1, Math.round(height));
    this.data = new Uint8Array(this.width * this.height * 3);
    for (let i = 0; i < this.data.length; i += 3) {
      this.data[i] = fill[0];
      this.data[i + 1] = fill[1];
      this.data[i + 2] = fill[2];
    }
  }

  fillRect(x: number, y: number, w: number, h: number, rgb: [number, number, number]): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.ceil(x + w));
    const y1 = Math.min(this.height, Math.ceil(y + h));
    for (let yy = y0; yy < y1; yy++) {
      let o = (yy * this.width + x0) * 3;
      for (let xx = x0; xx < x1; xx++) {
        this.data[o++] = rgb[0];
        this.data[o++] = rgb[1];
        this.data[o++] = rgb[2];
      }
    }
  }

  strokeRect(x: number, y: number, w: number, h: number, rgb: [number, number, number], t = 2): void {
    this.fillRect(x, y, w, t, rgb);
    this.fillRect(x, y + h - t, w, t, rgb);
    this.fillRect(x, y, t, h, rgb);
    this.fillRect(x + w - t, y, t, h, rgb);
  }

  toPng(): Buffer {
    const rowLen = this.width * 3 + 1;
    const raw = Buffer.alloc(rowLen * this.height);
    for (let y = 0; y < this.height; y++) {
      raw[y * rowLen] = 0; // filter: none
      Buffer.from(this.data.buffer, this.data.byteOffset + y * this.width * 3, this.width * 3).copy(raw, y * rowLen + 1);
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(this.width, 0);
    ihdr.writeUInt32BE(this.height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 2; // color type: RGB
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;
    return Buffer.concat([
      PNG_SIGNATURE,
      chunk("IHDR", ihdr),
      chunk("IDAT", deflateSync(raw, { level: 6 })),
      chunk("IEND", Buffer.alloc(0)),
    ]);
  }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, body: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length, 0);
  const tb = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tb, body])), 0);
  return Buffer.concat([len, tb, body, crc]);
}

/** Read width/height from a PNG header. */
export function pngSize(png: Buffer): { width: number; height: number } {
  if (png.length < 24 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error("not a PNG");
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

/** Fit (w,h) inside a long-edge and total-pixel budget. Never upscales. */
export function fitWithin(w: number, h: number, maxLongEdge: number, maxPixels?: number): { width: number; height: number; scale: number } {
  let scale = Math.min(1, maxLongEdge / Math.max(w, h));
  if (maxPixels && w * h * scale * scale > maxPixels) scale = Math.sqrt(maxPixels / (w * h));
  return { width: Math.max(1, Math.floor(w * scale)), height: Math.max(1, Math.floor(h * scale)), scale };
}

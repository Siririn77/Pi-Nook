/**
 * Vision QA pixel diff — pure Node PNG decode/encode for screenshots captured by
 * the embedded browser. No native deps, no network; bounded by the bridge.
 */
import zlib from "node:zlib";

export interface DecodedPng {
  width: number;
  height: number;
  data: Uint8Array; // RGBA 8-bit, 4 bytes per pixel
}

export interface VisionDiffOptions {
  threshold?: number;
  includeDiffImage?: boolean;
  maxDimension?: number;
}

export interface VisionDiffResult {
  ok: boolean;
  width?: number;
  height?: number;
  changedPixels?: number;
  totalPixels?: number;
  changedPercent?: number;
  meanDelta?: number;
  bbox?: { x: number; y: number; width: number; height: number } | null;
  diffPngBase64?: string;
  error?: string;
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
let crcTable: Uint32Array | null = null;

function getCrcTable(): Uint32Array {
  if (crcTable) return crcTable;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  crcTable = table;
  return table;
}

function crc32(buf: Uint8Array): number {
  const table = getCrcTable();
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodePng(buffer: Buffer): DecodedPng {
  if (!Buffer.isBuffer(buffer) || buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Not a PNG image");
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat: Buffer[] = [];
  let sawIhdr = false;
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) throw new Error("Truncated PNG chunk");
    if (type === "IHDR") {
      if (length < 13) throw new Error("Invalid PNG IHDR");
      width = buffer.readUInt32BE(dataStart);
      height = buffer.readUInt32BE(dataStart + 4);
      bitDepth = buffer[dataStart + 8];
      colorType = buffer[dataStart + 9];
      const compression = buffer[dataStart + 10];
      const filterMethod = buffer[dataStart + 11];
      interlace = buffer[dataStart + 12];
      if (compression !== 0 || filterMethod !== 0) throw new Error("Unsupported PNG compression/filter method");
      sawIhdr = true;
    } else if (type === "IDAT") {
      idat.push(buffer.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }
  if (!sawIhdr || !width || !height) throw new Error("PNG missing IHDR");
  if (bitDepth !== 8) throw new Error(`Unsupported PNG bit depth: ${bitDepth}`);
  if (colorType !== 0 && colorType !== 2 && colorType !== 4 && colorType !== 6) throw new Error(`Unsupported PNG color type: ${colorType}`);
  if (interlace !== 0) throw new Error("Interlaced PNG is not supported");
  if (width * height > 40_000_000) throw new Error("PNG is too large to compare");
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const expected = (stride + 1) * height;
  if (raw.length < expected) throw new Error("PNG pixel data is truncated");
  const out = new Uint8Array(width * height * 4);
  let prev = new Uint8Array(stride);
  let cur = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    cur = new Uint8Array(raw.subarray(rowStart + 1, rowStart + 1 + stride));
    for (let x = 0; x < stride; x += 1) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let value = cur[x];
      if (filter === 1) value = (value + a) & 0xff;
      else if (filter === 2) value = (value + b) & 0xff;
      else if (filter === 3) value = (value + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) value = (value + paeth(a, b, c)) & 0xff;
      else if (filter !== 0) throw new Error(`Unsupported PNG filter: ${filter}`);
      cur[x] = value;
    }
    const outRow = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      const src = x * bpp;
      const dst = outRow + x * 4;
      if (colorType === 6) {
        out[dst] = cur[src];
        out[dst + 1] = cur[src + 1];
        out[dst + 2] = cur[src + 2];
        out[dst + 3] = cur[src + 3];
      } else if (colorType === 2) {
        out[dst] = cur[src];
        out[dst + 1] = cur[src + 1];
        out[dst + 2] = cur[src + 2];
        out[dst + 3] = 255;
      } else if (colorType === 4) {
        const g = cur[src];
        out[dst] = g;
        out[dst + 1] = g;
        out[dst + 2] = g;
        out[dst + 3] = cur[src + 1];
      } else {
        const g = cur[src];
        out[dst] = g;
        out[dst + 1] = g;
        out[dst + 2] = g;
        out[dst + 3] = 255;
      }
    }
    prev = cur;
  }
  return { width, height, data: out };
}

function chunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

export function encodePng(image: DecodedPng): Buffer {
  const { width, height, data } = image;
  if (!width || !height || data.length !== width * height * 4) throw new Error("Invalid RGBA image for PNG encode");
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(data.buffer, data.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  return Buffer.concat([PNG_SIGNATURE, chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 6 })), chunk("IEND", Buffer.alloc(0))]);
}

export function comparePngBuffers(before: Buffer, after: Buffer, options: VisionDiffOptions = {}): VisionDiffResult {
  try {
    const a = decodePng(before);
    const b = decodePng(after);
    if (a.width !== b.width || a.height !== b.height) {
      return { ok: false, width: a.width, height: a.height, error: `Screenshot dimensions changed: ${a.width}x${a.height} → ${b.width}x${b.height}` };
    }
    const threshold = Math.max(0, Math.min(255 * 4, Number(options.threshold) || 24));
    const totalPixels = a.width * a.height;
    let changedPixels = 0;
    let deltaSum = 0;
    let minX = a.width;
    let minY = a.height;
    let maxX = -1;
    let maxY = -1;
    const includeImage = options.includeDiffImage !== false;
    const out = includeImage ? new Uint8Array(totalPixels * 4) : null;
    for (let i = 0; i < totalPixels; i += 1) {
      const p = i * 4;
      const dr = Math.abs(a.data[p] - b.data[p]);
      const dg = Math.abs(a.data[p + 1] - b.data[p + 1]);
      const db = Math.abs(a.data[p + 2] - b.data[p + 2]);
      const da = Math.abs(a.data[p + 3] - b.data[p + 3]);
      const delta = dr + dg + db + da;
      deltaSum += delta;
      const changed = delta > threshold;
      if (changed) {
        changedPixels += 1;
        const x = i % a.width;
        const y = Math.floor(i / a.width);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      if (out) {
        if (changed) {
          out[p] = 255;
          out[p + 1] = 122;
          out[p + 2] = 144;
          out[p + 3] = 255;
        } else {
          const luma = Math.round((a.data[p] * 0.299 + a.data[p + 1] * 0.587 + a.data[p + 2] * 0.114) * 0.28) + 14;
          out[p] = luma;
          out[p + 1] = luma + 4;
          out[p + 2] = luma + 12;
          out[p + 3] = 255;
        }
      }
    }
    const result: VisionDiffResult = {
      ok: true,
      width: a.width,
      height: a.height,
      changedPixels,
      totalPixels,
      changedPercent: totalPixels > 0 ? Math.round((changedPixels / totalPixels) * 100000) / 1000 : 0,
      meanDelta: totalPixels > 0 ? Math.round((deltaSum / (totalPixels * 4)) * 100) / 100 : 0,
      bbox: changedPixels > 0 ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null,
    };
    if (out) result.diffPngBase64 = encodePng({ width: a.width, height: a.height, data: out }).toString("base64");
    return result;
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

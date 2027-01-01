/** Largest QR image file the send screen will read (10 MiB). */
export const MAX_QR_IMAGE_BYTES = 10 * 1024 * 1024;

/** Largest width or height accepted for a QR image (normal phone photos). */
export const MAX_QR_IMAGE_DIMENSION = 12_000;

/** Largest pixel count accepted for a QR image (64 million). */
export const MAX_QR_IMAGE_PIXELS = 64_000_000;

/** Longest canvas side used for jsQR after a decoded bitmap is downscaled. */
export const MAX_QR_SCAN_CANVAS_DIMENSION = 2048;

export type QrImageSize = { width: number; height: number };

export type QrImageRejectReason = "too_large" | "too_many_pixels" | "unreadable";

/** True when the file length is missing or larger than `MAX_QR_IMAGE_BYTES`. */
export function qrImageFileTooLarge(byteLength: number): boolean {
  return !Number.isFinite(byteLength) || byteLength > MAX_QR_IMAGE_BYTES;
}

/**
 * True when width/height are missing, non-positive, above 12000, or above 64M pixels.
 * Checks each side before multiplying so a huge header cannot overflow the product.
 */
export function qrImageDimensionsTooLarge(width: number, height: number): boolean {
  if (!Number.isInteger(width) || !Number.isInteger(height)) return true;
  if (width < 1 || height < 1) return true;
  if (width > MAX_QR_IMAGE_DIMENSION || height > MAX_QR_IMAGE_DIMENSION) return true;
  return width * height > MAX_QR_IMAGE_PIXELS;
}

/**
 * Fit a decoded bitmap onto a canvas whose longest side is at most 2048.
 * Small images keep their original size so jsQR still sees every module.
 */
export function qrScanCanvasSize(width: number, height: number): QrImageSize {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    return { width: 1, height: 1 };
  }
  const longest = Math.max(width, height);
  if (longest <= MAX_QR_SCAN_CANVAS_DIMENSION) return { width, height };
  const scale = MAX_QR_SCAN_CANVAS_DIMENSION / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function u16be(bytes: Uint8Array, offset: number): number | null {
  if (offset + 1 >= bytes.length) return null;
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function u16le(bytes: Uint8Array, offset: number): number | null {
  if (offset + 1 >= bytes.length) return null;
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function u32be(bytes: Uint8Array, offset: number): number | null {
  if (offset + 3 >= bytes.length) return null;
  return (
    ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>>
    0
  );
}

function u32le(bytes: Uint8Array, offset: number): number | null {
  if (offset + 3 >= bytes.length) return null;
  return (
    (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>>
    0
  );
}

function u24le(bytes: Uint8Array, offset: number): number | null {
  if (offset + 2 >= bytes.length) return null;
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

function startsWith(bytes: Uint8Array, sig: number[]): boolean {
  if (bytes.length < sig.length) return false;
  return sig.every((b, i) => bytes[i] === b);
}

function asciiAt(bytes: Uint8Array, offset: number, text: string): boolean {
  if (offset + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

function fourccAt(bytes: Uint8Array, offset: number): string | null {
  if (offset + 4 > bytes.length) return null;
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

/** Keep the larger canvas so a later header cannot hide an oversized decode. */
function largerSize(a: QrImageSize | null, b: QrImageSize | null): QrImageSize | null {
  if (!a) return b;
  if (!b) return a;
  return {
    width: Math.max(a.width, b.width),
    height: Math.max(a.height, b.height),
  };
}

/** PNG IHDR width and height, or null when the header is truncated. */
function pngSize(bytes: Uint8Array): QrImageSize | null {
  if (bytes.length < 24) return null;
  if (!asciiAt(bytes, 12, "IHDR")) return null;
  const width = u32be(bytes, 16);
  const height = u32be(bytes, 20);
  if (width === null || height === null) return null;
  return { width, height };
}

/** Skip a GIF data sub-block chain. Returns the offset after the terminator. */
function skipGifSubBlocks(bytes: Uint8Array, offset: number): number | null {
  while (offset < bytes.length) {
    const size = bytes[offset];
    offset++;
    if (size === 0) return offset;
    if (offset + size > bytes.length) return null;
    offset += size;
  }
  return null;
}

/**
 * GIF canvas size: logical screen expanded to every frame, including a first
 * frame larger than a tiny logical screen.
 */
function gifSize(bytes: Uint8Array): QrImageSize | null {
  if (bytes.length < 13) return null;
  const logicalW = u16le(bytes, 6);
  const logicalH = u16le(bytes, 8);
  if (logicalW === null || logicalH === null) return null;
  const packed = bytes[10];
  let offset = 13;
  if (packed & 0x80) {
    offset += 3 * (1 << ((packed & 0x07) + 1));
    if (offset > bytes.length) return null;
  }
  let width = logicalW;
  let height = logicalH;
  let sawFrame = false;
  while (offset < bytes.length) {
    const introducer = bytes[offset];
    if (introducer === 0x3b) break;
    if (introducer === 0x21) {
      if (offset + 2 > bytes.length) return sawFrame ? { width, height } : null;
      const next = skipGifSubBlocks(bytes, offset + 2);
      if (next === null) return sawFrame ? { width, height } : null;
      offset = next;
      continue;
    }
    if (introducer === 0x2c) {
      if (offset + 10 > bytes.length) return sawFrame ? { width, height } : null;
      const left = u16le(bytes, offset + 1);
      const top = u16le(bytes, offset + 3);
      const frameW = u16le(bytes, offset + 5);
      const frameH = u16le(bytes, offset + 7);
      const framePacked = bytes[offset + 9];
      if (left === null || top === null || frameW === null || frameH === null) return null;
      sawFrame = true;
      width = Math.max(width, frameW, left + frameW);
      height = Math.max(height, frameH, top + frameH);
      offset += 10;
      if (framePacked & 0x80) {
        offset += 3 * (1 << ((framePacked & 0x07) + 1));
        if (offset > bytes.length) return { width, height };
      }
      if (offset >= bytes.length) return { width, height };
      offset += 1;
      const next = skipGifSubBlocks(bytes, offset);
      if (next === null) return { width, height };
      offset = next;
      continue;
    }
    return sawFrame ? { width, height } : null;
  }
  if (!sawFrame) return null;
  return { width, height };
}

/** BMP DIB width and height. Height may be negative (top-down). */
function bmpSize(bytes: Uint8Array): QrImageSize | null {
  const width = u32le(bytes, 18);
  const rawHeight = u32le(bytes, 22);
  if (width === null || rawHeight === null) return null;
  const height = rawHeight > 0x7fffffff ? (0x100000000 - rawHeight) >>> 0 : rawHeight;
  return { width, height };
}

function isJpegSof(marker: number): boolean {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  );
}

/** JPEG SOF width and height, skipping APPn and other length-prefixed segments. */
function jpegSize(bytes: Uint8Array): QrImageSize | null {
  let offset = 2;
  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) return null;
    const marker = bytes[offset];
    offset++;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      continue;
    }
    if (marker === 0xda || marker === 0xd9) return null;
    const length = u16be(bytes, offset);
    if (length === null || length < 2) return null;
    if (isJpegSof(marker)) {
      if (length < 7) return null;
      const height = u16be(bytes, offset + 3);
      const width = u16be(bytes, offset + 5);
      if (width === null || height === null) return null;
      return { width, height };
    }
    offset += length;
  }
  return null;
}

/** WebP VP8 / VP8L / VP8X canvas size. */
function webpSize(bytes: Uint8Array): QrImageSize | null {
  if (bytes.length < 20 || !asciiAt(bytes, 8, "WEBP")) return null;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const fourcc = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
    const chunkSize = u32le(bytes, offset + 4);
    if (chunkSize === null) return null;
    const payload = offset + 8;
    if (fourcc === "VP8X") {
      const wMinus = u24le(bytes, payload + 4);
      const hMinus = u24le(bytes, payload + 7);
      if (wMinus === null || hMinus === null) return null;
      return { width: wMinus + 1, height: hMinus + 1 };
    }
    if (fourcc === "VP8L") {
      if (payload + 5 > bytes.length || bytes[payload] !== 0x2f) return null;
      const bits =
        bytes[payload + 1] |
        (bytes[payload + 2] << 8) |
        (bytes[payload + 3] << 16) |
        (bytes[payload + 4] << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (fourcc === "VP8 ") {
      if (payload + 10 > bytes.length) return null;
      if (bytes[payload + 3] !== 0x9d || bytes[payload + 4] !== 0x01 || bytes[payload + 5] !== 0x2a) {
        return null;
      }
      const width = u16le(bytes, payload + 6);
      const height = u16le(bytes, payload + 8);
      if (width === null || height === null) return null;
      return { width: width & 0x3fff, height: height & 0x3fff };
    }
    const padded = chunkSize + (chunkSize & 1);
    offset = payload + padded;
  }
  return null;
}

type BmffBox = {
  type: string;
  start: number;
  headerSize: number;
  payloadStart: number;
  end: number;
};

/** Read one ISO BMFF box, including size 0 (to end) and size 1 (64-bit). */
function readBmffBox(bytes: Uint8Array, offset: number, limit: number): BmffBox | null {
  if (offset + 8 > limit) return null;
  let size = u32be(bytes, offset);
  const type = fourccAt(bytes, offset + 4);
  if (size === null || type === null) return null;
  let headerSize = 8;
  if (size === 1) {
    if (offset + 16 > limit) return null;
    const hi = u32be(bytes, offset + 8);
    const lo = u32be(bytes, offset + 12);
    if (hi === null || lo === null || hi !== 0) return null;
    size = lo;
    headerSize = 16;
  } else if (size === 0) {
    size = limit - offset;
  }
  if (size < headerSize || offset + size > limit) return null;
  return {
    type,
    start: offset,
    headerSize,
    payloadStart: offset + headerSize,
    end: offset + size,
  };
}

function forEachBmffBox(
  bytes: Uint8Array,
  start: number,
  end: number,
  visit: (box: BmffBox) => void,
): void {
  let offset = start;
  let seen = 0;
  while (offset + 8 <= end && seen < 4096) {
    const box = readBmffBox(bytes, offset, end);
    if (!box) return;
    visit(box);
    if (box.end <= offset) return;
    offset = box.end;
    seen++;
  }
}

const HEIF_BRANDS = new Set([
  "heic",
  "heix",
  "hevc",
  "hevx",
  "heim",
  "heis",
  "hevm",
  "hevs",
  "mif1",
  "msf1",
  "miaf",
  "MiHE",
  "MiHB",
  "MiPr",
  "MiAn",
  "MiAB",
  "MiAC",
  "avif",
  "avis",
  "avio",
]);

function ftypBrands(bytes: Uint8Array, box: BmffBox): string[] {
  const brands: string[] = [];
  const major = fourccAt(bytes, box.payloadStart);
  if (major) brands.push(major);
  for (let offset = box.payloadStart + 8; offset + 4 <= box.end; offset += 4) {
    const brand = fourccAt(bytes, offset);
    if (brand) brands.push(brand);
  }
  return brands;
}

function isHeifBrandList(brands: string[]): boolean {
  return brands.some((brand) => HEIF_BRANDS.has(brand));
}

function isJxlBrandList(brands: string[]): boolean {
  return brands.some((brand) => brand === "jxl ");
}

/** ispe FullBox: version/flags, then width and height. */
function ispeSize(bytes: Uint8Array, box: BmffBox): QrImageSize | null {
  const width = u32be(bytes, box.payloadStart + 4);
  const height = u32be(bytes, box.payloadStart + 8);
  if (width === null || height === null) return null;
  return { width, height };
}

function collectIspe(bytes: Uint8Array, start: number, end: number): QrImageSize | null {
  let size: QrImageSize | null = null;
  forEachBmffBox(bytes, start, end, (box) => {
    if (box.type === "ispe") size = largerSize(size, ispeSize(bytes, box));
    if (box.type === "ipco" || box.type === "iprp") {
      size = largerSize(size, collectIspe(bytes, box.payloadStart, box.end));
    }
  });
  return size;
}

type IlocExtent = { offset: number; length: number };
type IlocItem = { id: number; method: number; extents: IlocExtent[] };

function readUintN(bytes: Uint8Array, offset: number, size: number, limit: number): number | null {
  if (size === 0) return 0;
  if (offset + size > limit) return null;
  if (size === 1) return bytes[offset];
  if (size === 2) return u16be(bytes, offset);
  if (size === 4) return u32be(bytes, offset);
  if (size === 8) {
    const hi = u32be(bytes, offset);
    const lo = u32be(bytes, offset + 4);
    if (hi === null || lo === null || hi !== 0) return null;
    return lo;
  }
  return null;
}

/** Parse an iloc FullBox into item locations. */
function parseIloc(bytes: Uint8Array, box: BmffBox): IlocItem[] | null {
  let offset = box.payloadStart;
  if (offset + 6 > box.end) return null;
  const version = bytes[offset];
  offset += 4;
  const sizes = bytes[offset];
  const offsetSize = sizes >> 4;
  const lengthSize = sizes & 0x0f;
  offset++;
  const more = bytes[offset];
  const baseOffsetSize = more >> 4;
  const indexSize = version === 1 || version === 2 ? more & 0x0f : 0;
  offset++;
  let itemCount: number | null;
  if (version < 2) {
    itemCount = u16be(bytes, offset);
    offset += 2;
  } else {
    itemCount = u32be(bytes, offset);
    offset += 4;
  }
  if (itemCount === null || itemCount > 4096) return null;
  const items: IlocItem[] = [];
  for (let i = 0; i < itemCount; i++) {
    let id: number | null;
    if (version < 2) {
      id = u16be(bytes, offset);
      offset += 2;
    } else {
      id = u32be(bytes, offset);
      offset += 4;
    }
    if (id === null) return null;
    let method = 0;
    if (version === 1 || version === 2) {
      const methodWord = u16be(bytes, offset);
      if (methodWord === null) return null;
      method = methodWord & 0x0f;
      offset += 2;
    }
    offset += 2; // data_reference_index
    const base = readUintN(bytes, offset, baseOffsetSize, box.end);
    if (base === null) return null;
    offset += baseOffsetSize;
    const extentCount = u16be(bytes, offset);
    if (extentCount === null || extentCount > 1024) return null;
    offset += 2;
    const extents: IlocExtent[] = [];
    for (let e = 0; e < extentCount; e++) {
      if ((version === 1 || version === 2) && indexSize > 0) offset += indexSize;
      const extentOffset = readUintN(bytes, offset, offsetSize, box.end);
      if (extentOffset === null) return null;
      offset += offsetSize;
      const extentLength = readUintN(bytes, offset, lengthSize, box.end);
      if (extentLength === null) return null;
      offset += lengthSize;
      extents.push({ offset: base + extentOffset, length: extentLength });
    }
    items.push({ id, method, extents });
  }
  return items;
}

function parseInfeGridIds(bytes: Uint8Array, box: BmffBox, ids: Set<number>): void {
  if (box.payloadStart + 4 > box.end) return;
  const version = bytes[box.payloadStart];
  let offset = box.payloadStart + 4;
  let id: number | null;
  if (version >= 3) {
    id = u32be(bytes, offset);
    offset += 4;
  } else {
    id = u16be(bytes, offset);
    offset += 2;
  }
  offset += 2; // protection index
  const itemType = fourccAt(bytes, offset);
  if (id !== null && itemType === "grid") ids.add(id);
}

function collectGridIds(bytes: Uint8Array, iinf: BmffBox): Set<number> {
  const ids = new Set<number>();
  if (iinf.payloadStart + 4 > iinf.end) return ids;
  const version = bytes[iinf.payloadStart];
  const childrenStart = iinf.payloadStart + 4 + (version === 0 ? 2 : 4);
  forEachBmffBox(bytes, childrenStart, iinf.end, (box) => {
    if (box.type === "infe") parseInfeGridIds(bytes, box, ids);
  });
  return ids;
}

/**
 * ImageGrid payload (ISO/IEC 23008-12 and Apple ImageIO): version, flags,
 * rows_minus_one, columns_minus_one, then output_width and output_height.
 * flags bit 0 selects 32-bit output size; otherwise the size fields are 16-bit.
 */
function gridPayloadSize(bytes: Uint8Array, offset: number, length: number): QrImageSize | null {
  if (length < 8 || offset + 8 > bytes.length) return null;
  if (bytes[offset] !== 0) return null;
  const flags = bytes[offset + 1];
  if (flags & 1) {
    if (length < 12 || offset + 12 > bytes.length) return null;
    const width = u32be(bytes, offset + 4);
    const height = u32be(bytes, offset + 8);
    if (width === null || height === null) return null;
    return { width, height };
  }
  const width = u16be(bytes, offset + 4);
  const height = u16be(bytes, offset + 6);
  if (width === null || height === null) return null;
  return { width, height };
}

function itemPayloadOffset(
  item: IlocItem,
  idat: BmffBox | null,
): { offset: number; length: number } | null {
  const extent = item.extents[0];
  if (!extent || extent.length <= 0) return null;
  if (item.method === 0) return { offset: extent.offset, length: extent.length };
  if (item.method === 1 && idat) {
    return { offset: idat.payloadStart + extent.offset, length: extent.length };
  }
  return null;
}

function collectGridSize(
  bytes: Uint8Array,
  gridIds: Set<number>,
  iloc: IlocItem[] | null,
  idat: BmffBox | null,
): QrImageSize | null {
  if (!iloc || gridIds.size === 0) return null;
  let size: QrImageSize | null = null;
  for (const item of iloc) {
    if (!gridIds.has(item.id)) continue;
    const loc = itemPayloadOffset(item, idat);
    if (!loc) continue;
    size = largerSize(size, gridPayloadSize(bytes, loc.offset, loc.length));
  }
  return size;
}

/**
 * HEIC / HEIF / AVIF canvas from ispe boxes and grid output size.
 * iPhone photos store tiles plus a grid whose output is the decoded bitmap.
 */
function heifSize(bytes: Uint8Array): QrImageSize | null {
  if (bytes.length < 16 || !asciiAt(bytes, 4, "ftyp")) return null;
  let brands: string[] = [];
  let meta: BmffBox | null = null;
  forEachBmffBox(bytes, 0, bytes.length, (box) => {
    if (box.type === "ftyp") brands = ftypBrands(bytes, box);
    if (box.type === "meta") meta = box;
  });
  if (!isHeifBrandList(brands) || !meta) return null;
  const metaBox: BmffBox = meta;
  if (metaBox.payloadStart + 4 > metaBox.end) return null;
  const childrenStart = metaBox.payloadStart + 4;
  let ispe: QrImageSize | null = null;
  let gridIds = new Set<number>();
  let ilocItems: IlocItem[] | null = null;
  let idat: BmffBox | null = null;
  forEachBmffBox(bytes, childrenStart, metaBox.end, (box) => {
    if (box.type === "iprp" || box.type === "ipco") {
      ispe = largerSize(ispe, collectIspe(bytes, box.payloadStart, box.end));
    }
    if (box.type === "iinf") gridIds = collectGridIds(bytes, box);
    if (box.type === "iloc") ilocItems = parseIloc(bytes, box);
    if (box.type === "idat") idat = box;
  });
  return largerSize(ispe, collectGridSize(bytes, gridIds, ilocItems, idat));
}

/** JPEG XL LSB-first bit reader over a byte slice. */
class JxlBits {
  private bitPos = 0;
  overflow = false;
  private bytes: Uint8Array;
  private start: number;

  constructor(bytes: Uint8Array, start: number) {
    this.bytes = bytes;
    this.start = start;
  }

  bits(count: number): number {
    let value = 0;
    for (let i = 0; i < count; i++) {
      const abs = this.start * 8 + this.bitPos;
      const byteIndex = abs >> 3;
      if (byteIndex >= this.bytes.length) {
        this.overflow = true;
        return 0;
      }
      const bit = (this.bytes[byteIndex] >> (abs & 7)) & 1;
      value |= bit << i;
      this.bitPos++;
    }
    return value;
  }

  u32Size(): number {
    const sel = this.bits(2);
    const width = [9, 13, 18, 30][sel];
    return this.bits(width) + 1;
  }
}

const JXL_RATIOS: Array<[number, number]> = [
  [1, 1],
  [12, 10],
  [4, 3],
  [3, 2],
  [16, 9],
  [5, 4],
  [2, 1],
];

/** JPEG XL SizeHeader width and height from a naked codestream. */
function jxlCodestreamSize(bytes: Uint8Array, offset: number): QrImageSize | null {
  if (offset + 2 > bytes.length || bytes[offset] !== 0xff || bytes[offset + 1] !== 0x0a) return null;
  const reader = new JxlBits(bytes, offset + 2);
  const small = reader.bits(1) === 1;
  const height = small ? (reader.bits(5) + 1) * 8 : reader.u32Size();
  const ratio = reader.bits(3);
  let width: number;
  if (ratio === 0) {
    width = small ? (reader.bits(5) + 1) * 8 : reader.u32Size();
  } else {
    const pair = JXL_RATIOS[ratio - 1];
    width = Math.floor((height * pair[0]) / pair[1]);
  }
  if (reader.overflow || width < 1 || height < 1) return null;
  return { width, height };
}

function jxlContainerCodestream(bytes: Uint8Array): Uint8Array | null {
  const signature = [0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a];
  let start = 0;
  if (startsWith(bytes, signature)) start = 12;
  else if (!(bytes.length >= 12 && asciiAt(bytes, 4, "ftyp"))) return null;
  let brands: string[] = [];
  let codestream: Uint8Array | null = null;
  const partials: Array<{ index: number; data: Uint8Array }> = [];
  forEachBmffBox(bytes, start, bytes.length, (box) => {
    if (box.type === "ftyp") brands = ftypBrands(bytes, box);
    if (box.type === "jxlc") {
      codestream = bytes.subarray(box.payloadStart, box.end);
    }
    if (box.type === "jxlp" && box.payloadStart + 4 <= box.end) {
      const seq = u32be(bytes, box.payloadStart);
      if (seq === null) return;
      partials.push({
        index: seq & 0x7fffffff,
        data: bytes.subarray(box.payloadStart + 4, box.end),
      });
    }
  });
  if (start === 0 && !isJxlBrandList(brands)) return null;
  if (codestream) return codestream;
  if (partials.length === 0) return null;
  partials.sort((a, b) => a.index - b.index);
  const total = partials.reduce((sum, part) => sum + part.data.length, 0);
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const part of partials) {
    joined.set(part.data, offset);
    offset += part.data.length;
  }
  return joined;
}

/** Naked JPEG XL codestream or ISO BMFF container. */
function jxlSize(bytes: Uint8Array): QrImageSize | null {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0x0a) {
    return jxlCodestreamSize(bytes, 0);
  }
  const stream = jxlContainerCodestream(bytes);
  if (!stream) return null;
  return jxlCodestreamSize(stream, 0);
}

/**
 * Read width and height from PNG, JPEG, GIF, BMP, WebP, HEIC/HEIF, AVIF, or JPEG XL headers.
 * Returns null when the bytes are not a supported raster header.
 */
export function readQrImageDimensions(bytes: Uint8Array): QrImageSize | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return pngSize(bytes);
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return jpegSize(bytes);
  if (asciiAt(bytes, 0, "GIF87a") || asciiAt(bytes, 0, "GIF89a")) return gifSize(bytes);
  if (asciiAt(bytes, 0, "BM")) return bmpSize(bytes);
  if (asciiAt(bytes, 0, "RIFF") && asciiAt(bytes, 8, "WEBP")) return webpSize(bytes);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0x0a) return jxlSize(bytes);
  if (startsWith(bytes, [0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a])) {
    return jxlSize(bytes);
  }
  if (bytes.length >= 12 && asciiAt(bytes, 4, "ftyp")) {
    return heifSize(bytes) ?? jxlSize(bytes);
  }
  return null;
}

/**
 * Reject an oversized or unreadable QR image from file length and header bytes,
 * before any decode or canvas draw. Returns null when the image may be decoded.
 */
export function rejectQrImageBeforeDecode(
  byteLength: number,
  bytes: Uint8Array,
): QrImageRejectReason | null {
  if (qrImageFileTooLarge(byteLength) || bytes.byteLength > MAX_QR_IMAGE_BYTES) return "too_large";
  if (byteLength <= 0 || bytes.byteLength !== byteLength) return "unreadable";
  const size = readQrImageDimensions(bytes);
  if (!size) return "unreadable";
  if (qrImageDimensionsTooLarge(size.width, size.height)) return "too_many_pixels";
  return null;
}

/** A rectangle of the decoded bitmap, in bitmap pixels. */
export type QrScanTile = { x: number; y: number; width: number; height: number };

/** Largest tile side scanned at full resolution. */
export const QR_SCAN_TILE_DIMENSION = 2048;

/** Overlap between neighbouring full-resolution tiles, so a QR on a tile edge is whole in one tile. */
export const QR_SCAN_TILE_OVERLAP = 1024;

/**
 * Full-resolution tiles covering a decoded bitmap. Each tile is at most
 * `QR_SCAN_TILE_DIMENSION` on a side, and neighbours overlap by
 * `QR_SCAN_TILE_OVERLAP`, so a QR code smaller than the overlap is whole in at
 * least one tile. Used when the downscaled scan finds no code.
 */
export function qrScanTiles(width: number, height: number): QrScanTile[] {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    return [];
  }
  const starts = (length: number): number[] => {
    if (length <= QR_SCAN_TILE_DIMENSION) return [0];
    const step = QR_SCAN_TILE_DIMENSION - QR_SCAN_TILE_OVERLAP;
    const out: number[] = [];
    for (let at = 0; at + QR_SCAN_TILE_DIMENSION < length; at += step) out.push(at);
    out.push(length - QR_SCAN_TILE_DIMENSION);
    return out;
  };
  const tiles: QrScanTile[] = [];
  for (const y of starts(height)) {
    for (const x of starts(width)) {
      tiles.push({
        x,
        y,
        width: Math.min(QR_SCAN_TILE_DIMENSION, width),
        height: Math.min(QR_SCAN_TILE_DIMENSION, height),
      });
    }
  }
  return tiles;
}

import { readFileSync } from "node:fs";
import {
  MAX_QR_IMAGE_BYTES,
  MAX_QR_IMAGE_DIMENSION,
  MAX_QR_IMAGE_PIXELS,
  MAX_QR_SCAN_CANVAS_DIMENSION,
  qrImageDimensionsTooLarge,
  qrImageFileTooLarge,
  qrScanCanvasSize,
  readQrImageDimensions,
  rejectQrImageBeforeDecode,
} from "./qr-image-bounds.ts";

function fail(message: string): never {
  throw new Error(message);
}

function eq(actual: unknown, expected: unknown, label: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    fail(`${label}: got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`);
  }
}

function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
  bytes[16] = (width >>> 24) & 0xff;
  bytes[17] = (width >>> 16) & 0xff;
  bytes[18] = (width >>> 8) & 0xff;
  bytes[19] = width & 0xff;
  bytes[20] = (height >>> 24) & 0xff;
  bytes[21] = (height >>> 16) & 0xff;
  bytes[22] = (height >>> 8) & 0xff;
  bytes[23] = height & 0xff;
  return bytes;
}

function jpegSof(width: number, height: number): Uint8Array {
  // SOI, APP0 (len 4, empty payload+2), SOF0 with the given size.
  return Uint8Array.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >>> 8) & 0xff,
    height & 0xff,
    (width >>> 8) & 0xff,
    width & 0xff,
    0x01, 0x01, 0x11, 0x00,
  ]);
}

eq(qrImageFileTooLarge(MAX_QR_IMAGE_BYTES), false, "10 MiB is allowed");
eq(qrImageFileTooLarge(MAX_QR_IMAGE_BYTES + 1), true, "over 10 MiB is rejected");
eq(qrImageFileTooLarge(Number.NaN), true, "NaN length is rejected");

eq(qrImageDimensionsTooLarge(5712, 4284), false, "24 MP phone photo is allowed");
eq(qrImageDimensionsTooLarge(12000, 1), false, "12000-wide strip is allowed");
eq(qrImageDimensionsTooLarge(12001, 1), true, "wider than 12000 is rejected");
eq(qrImageDimensionsTooLarge(1, 12001), true, "taller than 12000 is rejected");
eq(qrImageDimensionsTooLarge(8000, 8000), false, "64M pixels exactly is allowed");
eq(qrImageDimensionsTooLarge(8000, 8001), true, "over 64M pixels is rejected");
eq(qrImageDimensionsTooLarge(12000, 12000), true, "12000x12000 exceeds 64M pixels");
eq(qrImageDimensionsTooLarge(0, 10), true, "zero width is rejected");
eq(MAX_QR_IMAGE_DIMENSION, 12_000, "dimension cap");
eq(MAX_QR_IMAGE_PIXELS, 64_000_000, "pixel cap");
eq(MAX_QR_SCAN_CANVAS_DIMENSION, 2048, "scan canvas cap");
eq(qrScanCanvasSize(5712, 4284), { width: 2048, height: 1536 }, "24 MP photo downscales to 2048");
eq(qrScanCanvasSize(640, 480), { width: 640, height: 480 }, "small image keeps its size");
eq(qrScanCanvasSize(4096, 1024), { width: 2048, height: 512 }, "wide image downscales to 2048");

eq(readQrImageDimensions(pngHeader(320, 240)), { width: 320, height: 240 }, "png header");
eq(readQrImageDimensions(jpegSof(640, 480)), { width: 640, height: 480 }, "jpeg sof");
eq(readQrImageDimensions(Uint8Array.from([0x00, 0x01, 0x02])), null, "unknown bytes");

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function u16leBytes(value: number): Uint8Array {
  return Uint8Array.from([value & 0xff, (value >>> 8) & 0xff]);
}

function u16beBytes(value: number): Uint8Array {
  return Uint8Array.from([(value >>> 8) & 0xff, value & 0xff]);
}

function u32beBytes(value: number): Uint8Array {
  return Uint8Array.from([
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ]);
}

function asciiBytes(text: string): Uint8Array {
  return Uint8Array.from(text.split("").map((ch) => ch.charCodeAt(0)));
}

/** GIF89a with a logical screen and one image descriptor. */
function gifLogicalAndFrame(
  logicalW: number,
  logicalH: number,
  frameW: number,
  frameH: number,
  withGct = false,
): Uint8Array {
  const packed = withGct ? 0x80 : 0x00;
  const gct = withGct ? Uint8Array.from([0, 0, 0, 255, 255, 255]) : new Uint8Array(0);
  return concatBytes([
    asciiBytes("GIF89a"),
    u16leBytes(logicalW),
    u16leBytes(logicalH),
    Uint8Array.from([packed, 0x00, 0x00]),
    gct,
    Uint8Array.from([0x2c]),
    u16leBytes(0),
    u16leBytes(0),
    u16leBytes(frameW),
    u16leBytes(frameH),
    Uint8Array.from([0x00, 0x02, 0x01, 0x00, 0x3b]),
  ]);
}

function bmffBox(type: string, payload: Uint8Array): Uint8Array {
  return concatBytes([u32beBytes(8 + payload.length), asciiBytes(type), payload]);
}

function bmffFullBox(type: string, payload: Uint8Array, version = 0): Uint8Array {
  return bmffBox(type, concatBytes([Uint8Array.from([version, 0, 0, 0]), payload]));
}

function ftypBox(major: string, compatible: string[]): Uint8Array {
  return bmffBox(major === "jxl " ? "ftyp" : "ftyp", concatBytes([
    asciiBytes(major),
    u32beBytes(0),
    ...compatible.map(asciiBytes),
  ]));
}

function ispeBox(width: number, height: number): Uint8Array {
  return bmffFullBox("ispe", concatBytes([u32beBytes(width), u32beBytes(height)]));
}

/** Minimal HEIF/AVIF with one ispe property. */
function heifWithIspe(brand: string, width: number, height: number): Uint8Array {
  const ipco = bmffBox("ipco", ispeBox(width, height));
  const iprp = bmffBox("iprp", ipco);
  const meta = bmffFullBox("meta", iprp);
  return concatBytes([ftypBox(brand, [brand, "mif1"]), meta]);
}

/**
 * ImageGrid used by ISO/IEC 23008-12 and Apple ImageIO: version, flags,
 * rows_minus_one, columns_minus_one, then output size.
 * flags bit 0 selects 32-bit output_width/output_height.
 */
function imageGridPayload(
  outputW: number,
  outputH: number,
  field32 = false,
  rows = 2,
  columns = 2,
): Uint8Array {
  const rowsMinus = rows - 1;
  const columnsMinus = columns - 1;
  if (field32) {
    return concatBytes([
      Uint8Array.from([0x00, 0x01, rowsMinus, columnsMinus]),
      u32beBytes(outputW),
      u32beBytes(outputH),
    ]);
  }
  return concatBytes([
    Uint8Array.from([0x00, 0x00, rowsMinus, columnsMinus]),
    u16beBytes(outputW),
    u16beBytes(outputH),
  ]);
}

/**
 * Apple ImageIO 16-bit grid bytes: 00 00 rows-1 cols-1 width height.
 * Example: 6×9 tiles of an 8064×6048 photo is 00 00 05 08 1F 80 17 A0.
 */
function appleImageGridPayload(
  outputW: number,
  outputH: number,
  rows: number,
  columns: number,
): Uint8Array {
  return concatBytes([
    Uint8Array.from([0x00, 0x00, rows - 1, columns - 1]),
    u16beBytes(outputW),
    u16beBytes(outputH),
  ]);
}

/**
 * HEIC whose tile ispe is small and whose grid output is the decoded canvas.
 * Grid bytes live in idat (construction method 1).
 */
function heicGrid(
  tile: number,
  outputW: number,
  outputH: number,
  field32 = false,
  gridPayload = imageGridPayload(outputW, outputH, field32),
): Uint8Array {
  const infe = bmffFullBox(
    "infe",
    concatBytes([u16beBytes(1), u16beBytes(0), asciiBytes("grid"), Uint8Array.from([0])]),
    2,
  );
  const iinf = bmffFullBox("iinf", concatBytes([u16beBytes(1), infe]));
  const ilocPayload = concatBytes([
    Uint8Array.from([
      0x44, // offset_size=4, length_size=4
      0x00, // base_offset_size=0, index_size=0
    ]),
    u16beBytes(1), // item_count
    u16beBytes(1), // item_ID
    u16beBytes(1), // construction_method=idat
    u16beBytes(0), // data_reference_index
    u16beBytes(1), // extent_count
    u32beBytes(0), // extent_offset in idat
    u32beBytes(gridPayload.length),
  ]);
  const iloc = bmffFullBox("iloc", ilocPayload, 1);
  const ipco = bmffBox("ipco", ispeBox(tile, tile));
  const iprp = bmffBox("iprp", ipco);
  const idat = bmffBox("idat", gridPayload);
  const meta = bmffFullBox("meta", concatBytes([iinf, iloc, iprp, idat]));
  return concatBytes([ftypBox("heic", ["mif1", "heic"]), meta]);
}

/**
 * ImageIO-style HEIC: tile ispe, full-size ispe, and an Apple grid payload.
 * A wrong grid height combined with the full ispe inflates a landscape photo to a square.
 */
function heicAppleImageIo(
  tileW: number,
  tileH: number,
  outputW: number,
  outputH: number,
  rows: number,
  columns: number,
): Uint8Array {
  const gridPayload = appleImageGridPayload(outputW, outputH, rows, columns);
  const infe = bmffFullBox(
    "infe",
    concatBytes([u16beBytes(1), u16beBytes(0), asciiBytes("grid"), Uint8Array.from([0])]),
    2,
  );
  const iinf = bmffFullBox("iinf", concatBytes([u16beBytes(1), infe]));
  const ilocPayload = concatBytes([
    Uint8Array.from([
      0x44, // offset_size=4, length_size=4
      0x00, // base_offset_size=0, index_size=0
    ]),
    u16beBytes(1),
    u16beBytes(1),
    u16beBytes(1),
    u16beBytes(0),
    u16beBytes(1),
    u32beBytes(0),
    u32beBytes(gridPayload.length),
  ]);
  const iloc = bmffFullBox("iloc", ilocPayload, 1);
  const ipco = bmffBox("ipco", concatBytes([ispeBox(tileW, tileH), ispeBox(outputW, outputH)]));
  const iprp = bmffBox("iprp", ipco);
  const idat = bmffBox("idat", gridPayload);
  const meta = bmffFullBox("meta", concatBytes([iinf, iloc, iprp, idat]));
  return concatBytes([ftypBox("heic", ["mif1", "heic"]), meta]);
}

class JxlBitWriter {
  private bits: number[] = [];

  write(value: number, count: number) {
    for (let i = 0; i < count; i++) this.bits.push((value >>> i) & 1);
  }

  writeSizeU32(value: number) {
    const encoded = value - 1;
    if (encoded < 1 << 9) {
      this.write(0, 2);
      this.write(encoded, 9);
    } else if (encoded < 1 << 13) {
      this.write(1, 2);
      this.write(encoded, 13);
    } else if (encoded < 1 << 18) {
      this.write(2, 2);
      this.write(encoded, 18);
    } else {
      this.write(3, 2);
      this.write(encoded, 30);
    }
  }

  toBytes(): Uint8Array {
    const out = new Uint8Array(Math.ceil(this.bits.length / 8));
    for (let i = 0; i < this.bits.length; i++) {
      if (this.bits[i]) out[i >> 3] |= 1 << (i & 7);
    }
    return out;
  }
}

/** Naked JPEG XL codestream with an explicit SizeHeader. */
function jxlCodestream(width: number, height: number): Uint8Array {
  const writer = new JxlBitWriter();
  const small = width <= 256 && height <= 256 && width % 8 === 0 && height % 8 === 0 && width === height;
  writer.write(small ? 1 : 0, 1);
  if (small) {
    writer.write(height / 8 - 1, 5);
    writer.write(1, 3); // 1:1 ratio
  } else {
    writer.writeSizeU32(height);
    writer.write(0, 3);
    writer.writeSizeU32(width);
  }
  return concatBytes([Uint8Array.from([0xff, 0x0a]), writer.toBytes()]);
}

function jxlContainer(width: number, height: number): Uint8Array {
  const signature = Uint8Array.from([0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a]);
  return concatBytes([signature, ftypBox("jxl ", ["jxl "]), bmffBox("jxlc", jxlCodestream(width, height))]);
}

const tinyLogicalHugeFrame = gifLogicalAndFrame(1, 1, 8001, 8001);
eq(
  readQrImageDimensions(tinyLogicalHugeFrame),
  { width: 8001, height: 8001 },
  "gif first frame expands a 1x1 logical screen",
);
eq(
  rejectQrImageBeforeDecode(tinyLogicalHugeFrame.byteLength, tinyLogicalHugeFrame),
  "too_many_pixels",
  "gif 1x1 logical screen with 8001x8001 first frame is rejected before decode",
);

const gifWithGct = gifLogicalAndFrame(2, 2, 2, 2, true);
eq(readQrImageDimensions(gifWithGct), { width: 2, height: 2 }, "gif with global color table");
eq(rejectQrImageBeforeDecode(gifWithGct.byteLength, gifWithGct), null, "small gif may decode");

const heicPhoto = heifWithIspe("heic", 4032, 3024);
eq(readQrImageDimensions(heicPhoto), { width: 4032, height: 3024 }, "heic ispe");
eq(rejectQrImageBeforeDecode(heicPhoto.byteLength, heicPhoto), null, "heic photo may decode");

const hugeHeic = heifWithIspe("heic", 8001, 8001);
eq(
  rejectQrImageBeforeDecode(hugeHeic.byteLength, hugeHeic),
  "too_many_pixels",
  "oversized heic rejected from ispe",
);

const gridBomb = heicGrid(512, 8001, 8001);
eq(
  readQrImageDimensions(gridBomb),
  { width: 8001, height: 8001 },
  "heic grid output size beats small tile ispe",
);
eq(
  rejectQrImageBeforeDecode(gridBomb.byteLength, gridBomb),
  "too_many_pixels",
  "heic grid bomb rejected before decode",
);

// ImageGrid 00 00 01 01 1F 40 00 64 is 8000×100 over 2×2 tiles.
const wideGrid = heicGrid(512, 8000, 100);
eq(
  readQrImageDimensions(wideGrid),
  { width: 8000, height: 512 },
  "heic grid reports 8000-wide output over a 512 tile",
);
eq(
  rejectQrImageBeforeDecode(wideGrid.byteLength, wideGrid),
  null,
  "heic 8000x100 grid is within the phone-photo cap",
);

const wideGridBomb = heicGrid(512, 12001, 100);
eq(
  readQrImageDimensions(wideGridBomb),
  { width: 12001, height: 512 },
  "heic grid reports 12001-wide output over a 512 tile",
);
eq(
  rejectQrImageBeforeDecode(wideGridBomb.byteLength, wideGridBomb),
  "too_many_pixels",
  "heic 12001x100 grid is rejected before decode",
);

const iphoneGrid = heicGrid(512, 4032, 3024);
eq(rejectQrImageBeforeDecode(iphoneGrid.byteLength, iphoneGrid), null, "iphone heic grid may decode");

// Apple ImageIO stores 8064×6048 as 00 00 05 08 1F 80 17 A0 (6×9 tiles).
// Reading width at byte 2 inflates the canvas to 8064×8064 and rejects a legal photo.
const appleLandscapePayload = appleImageGridPayload(8064, 6048, 6, 9);
eq(
  Array.from(appleLandscapePayload),
  [0x00, 0x00, 0x05, 0x08, 0x1f, 0x80, 0x17, 0xa0],
  "apple imageio 8064x6048 grid bytes",
);
const appleLandscape = heicAppleImageIo(896, 1024, 8064, 6048, 6, 9);
eq(
  readQrImageDimensions(appleLandscape),
  { width: 8064, height: 6048 },
  "apple imageio heic grid reports 8064x6048",
);
eq(
  rejectQrImageBeforeDecode(appleLandscape.byteLength, appleLandscape),
  null,
  "apple imageio 8064x6048 heic may decode",
);

const appleGridBombPayload = appleImageGridPayload(8001, 8001, 16, 16);
const appleGridBomb = heicGrid(512, 8001, 8001, false, appleGridBombPayload);
eq(
  readQrImageDimensions(appleGridBomb),
  { width: 8001, height: 8001 },
  "apple imageio heic grid bomb keeps 8001x8001 output",
);
eq(
  rejectQrImageBeforeDecode(appleGridBomb.byteLength, appleGridBomb),
  "too_many_pixels",
  "apple imageio heic grid bomb rejected before decode",
);

// 32-bit ImageGrid: old offsets read width=1 height=257 and allowed a 512 tile.
const grid32Bomb = heicGrid(512, 65536, 65536, true);
eq(
  readQrImageDimensions(grid32Bomb),
  { width: 65536, height: 65536 },
  "32-bit heic grid output size beats small tile ispe",
);
eq(
  rejectQrImageBeforeDecode(grid32Bomb.byteLength, grid32Bomb),
  "too_many_pixels",
  "32-bit heic grid bomb rejected before decode",
);

const grid32Ok = heicGrid(512, 4032, 3024, true);
eq(
  readQrImageDimensions(grid32Ok),
  { width: 4032, height: 3024 },
  "32-bit heic grid keeps output size",
);
eq(rejectQrImageBeforeDecode(grid32Ok.byteLength, grid32Ok), null, "32-bit iphone heic grid may decode");

const avifPhoto = heifWithIspe("avif", 640, 480);
eq(readQrImageDimensions(avifPhoto), { width: 640, height: 480 }, "avif ispe");
eq(rejectQrImageBeforeDecode(avifPhoto.byteLength, avifPhoto), null, "avif photo may decode");

const jxlSquare = jxlCodestream(256, 256);
eq(readQrImageDimensions(jxlSquare), { width: 256, height: 256 }, "jpeg xl small square");
eq(rejectQrImageBeforeDecode(jxlSquare.byteLength, jxlSquare), null, "small jpeg xl may decode");

const jxlHuge = jxlCodestream(8001, 8001);
eq(readQrImageDimensions(jxlHuge), { width: 8001, height: 8001 }, "jpeg xl explicit size");
eq(
  rejectQrImageBeforeDecode(jxlHuge.byteLength, jxlHuge),
  "too_many_pixels",
  "oversized jpeg xl rejected from size header",
);

const jxlBoxed = jxlContainer(320, 240);
eq(readQrImageDimensions(jxlBoxed), { width: 320, height: 240 }, "jpeg xl container");
eq(rejectQrImageBeforeDecode(jxlBoxed.byteLength, jxlBoxed), null, "jpeg xl container may decode");

const okPng = pngHeader(128, 128);
eq(rejectQrImageBeforeDecode(okPng.byteLength, okPng), null, "small png may decode");

const phoneJpeg = jpegSof(5712, 4284);
eq(readQrImageDimensions(phoneJpeg), { width: 5712, height: 4284 }, "24 MP jpeg sof");
eq(
  rejectQrImageBeforeDecode(phoneJpeg.byteLength, phoneJpeg),
  null,
  "5712x4284 phone photo may decode",
);

const hugePng = pngHeader(8001, 8001);
eq(
  rejectQrImageBeforeDecode(hugePng.byteLength, hugePng),
  "too_many_pixels",
  "png bomb rejected from header",
);

const decompressionBomb = pngHeader(100_000, 100_000);
eq(
  rejectQrImageBeforeDecode(decompressionBomb.byteLength, decompressionBomb),
  "too_many_pixels",
  "100000x100000 decompression bomb rejected from header",
);

eq(
  rejectQrImageBeforeDecode(MAX_QR_IMAGE_BYTES + 1, okPng),
  "too_large",
  "oversize file rejected before header trust",
);

eq(rejectQrImageBeforeDecode(3, Uint8Array.from([1, 2, 3])), "unreadable", "non-image rejected");

const sendFlow = readFileSync(new URL("../components/send-flow.ts", import.meta.url), "utf8");
const qrStart = sendFlow.indexOf("private async onQrFile");
const qrEnd = sendFlow.indexOf("private applyQrPayload");
if (qrStart < 0 || qrEnd < 0 || qrEnd <= qrStart) fail("onQrFile is missing from send-flow.ts");
const onQrFile = sendFlow.slice(qrStart, qrEnd);
const sizeCheck = onQrFile.indexOf("qrImageFileTooLarge");
const headerCheck = onQrFile.indexOf("rejectQrImageBeforeDecode");
const decode = onQrFile.indexOf("createImageBitmap");
const canvas = onQrFile.indexOf("canvas.width");
if (sizeCheck < 0) fail("onQrFile must reject oversized files");
if (headerCheck < 0) fail("onQrFile must reject oversized pixel dimensions from the header");
if (decode < 0) fail("onQrFile still decodes a QR image");
if (sizeCheck > decode) fail("file size must be checked before createImageBitmap");
if (headerCheck > decode) fail("header dimensions must be checked before createImageBitmap");
if (canvas < 0 || decode > canvas) fail("decode must happen before canvas allocation");
if (!onQrFile.includes("qrImageDimensionsTooLarge")) {
  fail("decoded bitmap dimensions must be checked before drawing to canvas");
}
if (onQrFile.indexOf("qrImageDimensionsTooLarge") > canvas) {
  fail("bitmap dimensions must be checked before canvas.width is set");
}
if (!onQrFile.includes("qrScanCanvasSize")) {
  fail("decoded bitmaps must be downscaled onto a bounded canvas");
}
if (onQrFile.includes("canvas.width = bitmap.width") || onQrFile.includes("canvas.height = bitmap.height")) {
  fail("canvas must not allocate the full decoded bitmap size");
}
const scanSize = onQrFile.indexOf("qrScanCanvasSize");
const getImageData = onQrFile.indexOf("getImageData");
if (scanSize < 0 || getImageData < 0 || scanSize > getImageData) {
  fail("bitmap must be downscaled before getImageData");
}
if (onQrFile.indexOf("jsQR") < getImageData) {
  fail("jsQR must run on the bounded canvas pixels");
}

console.log("qr-image-bounds tests passed");

// Full-resolution tiles: bounded size, overlapping, and covering the whole bitmap,
// so a small QR that the downscaled scan misses is still read at full resolution.
{
  const { qrScanTiles, QR_SCAN_TILE_DIMENSION, QR_SCAN_TILE_OVERLAP } = await import("./qr-image-bounds.ts");
  for (const [w, h] of [[4032, 3024], [5712, 4284], [8640, 6480], [12000, 5000], [3000, 1000]]) {
    const tiles = qrScanTiles(w, h);
    if (tiles.length === 0) fail(`no tiles for ${w}x${h}`);
    for (const t of tiles) {
      if (t.width > QR_SCAN_TILE_DIMENSION || t.height > QR_SCAN_TILE_DIMENSION) fail(`tile too large for ${w}x${h}`);
      if (t.x < 0 || t.y < 0 || t.x + t.width > w || t.y + t.height > h) fail(`tile outside ${w}x${h}`);
    }
    // Every square region smaller than the overlap is wholly inside some tile.
    const side = QR_SCAN_TILE_OVERLAP - 1;
    for (let y = 0; y + side <= h; y += 97) {
      for (let x = 0; x + side <= w; x += 89) {
        const covered = tiles.some((t) => x >= t.x && y >= t.y && x + side <= t.x + t.width && y + side <= t.y + t.height);
        if (!covered) fail(`region at ${x},${y} in ${w}x${h} is not whole in any tile`);
      }
    }
    const rightEdge = tiles.some((t) => t.x + t.width === w);
    const bottomEdge = tiles.some((t) => t.y + t.height === h);
    if (!rightEdge || !bottomEdge) fail(`tiles do not reach the edges of ${w}x${h}`);
  }
  const small = qrScanTiles(640, 480);
  if (small.length !== 1 || small[0].width !== 640 || small[0].height !== 480) fail("small image is one tile");
  const sendFlow = readFileSync(new URL("../components/send-flow.ts", import.meta.url), "utf8");
  if (!sendFlow.includes("qrScanTiles(bitmap.width, bitmap.height)")) {
    fail("send-flow must scan full-resolution tiles when the downscaled scan finds no QR");
  }
}
console.log("qr tile tests passed");

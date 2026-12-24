import * as NodeZlib from "node:zlib";

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return out;
}

/** Downscales a top-down 32-bit BGRA buffer to 24-bit RGB using bilinear interpolation. */
export function downscaleBgraToRgb(
  bgra: Uint8Array,
  srcWidth: number,
  srcHeight: number,
  dstWidth: number,
  dstHeight: number,
): Uint8Array {
  const rgb = new Uint8Array(dstWidth * dstHeight * 3);
  if (srcWidth === dstWidth && srcHeight === dstHeight) {
    for (let i = 0, j = 0; i < bgra.length; i += 4, j += 3) {
      rgb[j] = bgra[i + 2]!;
      rgb[j + 1] = bgra[i + 1]!;
      rgb[j + 2] = bgra[i]!;
    }
    return rgb;
  }

  const xScale = srcWidth / dstWidth;
  const yScale = srcHeight / dstHeight;
  const maxSrcX = srcWidth - 1;
  const maxSrcY = srcHeight - 1;

  for (let dy = 0; dy < dstHeight; dy++) {
    const sy = (dy + 0.5) * yScale - 0.5;
    const y0 = Math.max(0, Math.min(maxSrcY, Math.floor(sy)));
    const y1 = Math.min(maxSrcY, y0 + 1);
    const fy = Math.max(0, Math.min(1, sy - y0));
    const fy0 = 1 - fy;
    const row0 = y0 * srcWidth * 4;
    const row1 = y1 * srcWidth * 4;

    for (let dx = 0; dx < dstWidth; dx++) {
      const sx = (dx + 0.5) * xScale - 0.5;
      const x0 = Math.max(0, Math.min(maxSrcX, Math.floor(sx)));
      const x1 = Math.min(maxSrcX, x0 + 1);
      const fx = Math.max(0, Math.min(1, sx - x0));
      const fx0 = 1 - fx;

      const i00 = row0 + x0 * 4;
      const i10 = row0 + x1 * 4;
      const i01 = row1 + x0 * 4;
      const i11 = row1 + x1 * 4;

      const w00 = fx0 * fy0;
      const w10 = fx * fy0;
      const w01 = fx0 * fy;
      const w11 = fx * fy;

      const outIdx = (dy * dstWidth + dx) * 3;
      rgb[outIdx] = Math.round(
        bgra[i00 + 2]! * w00 + bgra[i10 + 2]! * w10 + bgra[i01 + 2]! * w01 + bgra[i11 + 2]! * w11,
      );
      rgb[outIdx + 1] = Math.round(
        bgra[i00 + 1]! * w00 + bgra[i10 + 1]! * w10 + bgra[i01 + 1]! * w01 + bgra[i11 + 1]! * w11,
      );
      rgb[outIdx + 2] = Math.round(
        bgra[i00]! * w00 + bgra[i10]! * w10 + bgra[i01]! * w01 + bgra[i11]! * w11,
      );
    }
  }
  return rgb;
}

/** Encodes a packed 24-bit RGB buffer into a valid PNG image. */
export function encodeRgbToPng(rgb: Uint8Array, width: number, height: number): Uint8Array {
  const rowBytes = width * 3;
  const raw = new Uint8Array((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    const rawOffset = y * (rowBytes + 1);
    const rgbOffset = y * rowBytes;
    // PNG Sub filter (type 1) significantly improves screenshot compression ratio.
    raw[rawOffset] = 1;
    for (let x = 0; x < rowBytes; x++) {
      const left = x >= 3 ? rgb[rgbOffset + x - 3]! : 0;
      raw[rawOffset + 1 + x] = (rgb[rgbOffset + x]! - left) & 0xff;
    }
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0; // deflate compression
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace

  const compressed = NodeZlib.deflateSync(raw, { level: 6 });
  const ihdrChunk = pngChunk("IHDR", ihdr);
  const idatChunk = pngChunk(
    "IDAT",
    new Uint8Array(compressed.buffer, compressed.byteOffset, compressed.byteLength),
  );
  const iendChunk = pngChunk("IEND", new Uint8Array(0));

  const out = new Uint8Array(
    PNG_SIGNATURE.length + ihdrChunk.length + idatChunk.length + iendChunk.length,
  );
  let offset = 0;
  out.set(PNG_SIGNATURE, offset);
  offset += PNG_SIGNATURE.length;
  out.set(ihdrChunk, offset);
  offset += ihdrChunk.length;
  out.set(idatChunk, offset);
  offset += idatChunk.length;
  out.set(iendChunk, offset);
  return out;
}

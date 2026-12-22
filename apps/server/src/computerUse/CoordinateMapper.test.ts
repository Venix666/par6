import * as NodeZlib from "node:zlib";
import { describe, expect, it } from "@effect/vitest";
import type { ComputerUseDisplay } from "@t3tools/contracts";

import {
  computeCaptureTransform,
  computeVirtualScreenBounds,
  mapPhysicalToVirtualDesktopNormalized,
  mapScreenshotToPhysical,
  resolveCaptureBounds,
  resolveInputPoint,
} from "./CoordinateMapper.ts";
import { downscaleBgraToRgb, encodeRgbToPng } from "./PngCodec.ts";

const SINGLE_1080P_100: ReadonlyArray<ComputerUseDisplay> = [
  {
    id: "display:1",
    deviceName: "\\\\.\\DISPLAY1",
    primary: true,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    scaleFactor: 1,
  },
];

const SINGLE_1440P_125: ReadonlyArray<ComputerUseDisplay> = [
  {
    id: "display:1",
    deviceName: "\\\\.\\DISPLAY1",
    primary: true,
    bounds: { x: 0, y: 0, width: 2560, height: 1440 },
    workArea: { x: 0, y: 0, width: 2560, height: 1392 },
    scaleFactor: 1.25,
  },
];

const SINGLE_4K_150: ReadonlyArray<ComputerUseDisplay> = [
  {
    id: "display:1",
    deviceName: "\\\\.\\DISPLAY1",
    primary: true,
    bounds: { x: 0, y: 0, width: 3840, height: 2160 },
    workArea: { x: 0, y: 0, width: 3840, height: 2088 },
    scaleFactor: 1.5,
  },
];

const MULTI_MONITOR_MIXED_DPI: ReadonlyArray<ComputerUseDisplay> = [
  {
    id: "display:left",
    deviceName: "\\\\.\\DISPLAY2",
    primary: false,
    bounds: { x: -1920, y: 0, width: 1920, height: 1080 },
    workArea: { x: -1920, y: 0, width: 1920, height: 1032 },
    scaleFactor: 1.5,
  },
  {
    id: "display:top",
    deviceName: "\\\\.\\DISPLAY3",
    primary: false,
    bounds: { x: 0, y: -1080, width: 1920, height: 1080 },
    workArea: { x: 0, y: -1080, width: 1920, height: 1040 },
    scaleFactor: 1.25,
  },
  {
    id: "display:primary",
    deviceName: "\\\\.\\DISPLAY1",
    primary: true,
    bounds: { x: 0, y: 0, width: 2560, height: 1440 },
    workArea: { x: 0, y: 0, width: 2560, height: 1392 },
    scaleFactor: 1.25,
  },
];

const DUAL_HORIZONTAL_4480X1440: ReadonlyArray<ComputerUseDisplay> = [
  MULTI_MONITOR_MIXED_DPI[0]!,
  MULTI_MONITOR_MIXED_DPI[2]!,
];

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function decodePngChunks(png: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const chunks = new Map<string, Uint8Array>();
  let offset = PNG_SIGNATURE.length;
  while (offset + 12 <= png.length) {
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(
      png[offset + 4]!,
      png[offset + 5]!,
      png[offset + 6]!,
      png[offset + 7]!,
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    chunks.set(type, png.subarray(dataStart, dataEnd));
    offset = dataEnd + 4;
  }
  return chunks;
}

function unfilterPngSubRows(idat: Uint8Array, width: number, height: number): Uint8Array {
  const raw = NodeZlib.inflateSync(idat);
  const rowBytes = width * 3;
  const rgb = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const rawOffset = y * (rowBytes + 1);
    const filter = raw[rawOffset];
    expect(filter).toBe(1);
    const rgbOffset = y * rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const left = x >= 3 ? rgb[rgbOffset + x - 3]! : 0;
      rgb[rgbOffset + x] = (raw[rawOffset + 1 + x]! + left) & 0xff;
    }
  }
  return rgb;
}

describe("CoordinateMapper", () => {
  it("computes virtual bounds and capture transforms for single monitors at 100%, 125%, and 150% DPI", () => {
    const cases = [
      {
        name: "1920x1080 @ 100%",
        displays: SINGLE_1080P_100,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        dpiScale: 1,
        scale: 1280 / 1920,
        midPoint: { x: 960, y: 540 },
      },
      {
        name: "2560x1440 @ 125%",
        displays: SINGLE_1440P_125,
        bounds: { x: 0, y: 0, width: 2560, height: 1440 },
        dpiScale: 1.25,
        scale: 0.5,
        midPoint: { x: 1280, y: 720 },
      },
      {
        name: "3840x2160 @ 150%",
        displays: SINGLE_4K_150,
        bounds: { x: 0, y: 0, width: 3840, height: 2160 },
        dpiScale: 1.5,
        scale: 1 / 3,
        midPoint: { x: 1920, y: 1080 },
      },
    ];

    for (const testCase of cases) {
      expect(computeVirtualScreenBounds(testCase.displays), testCase.name).toEqual(testCase.bounds);
      const transform = computeCaptureTransform({
        captureBounds: testCase.bounds,
        maxDimension: 1280,
        displays: testCase.displays,
        displayId: "display:1",
      });
      expect(transform.imageWidth, testCase.name).toBe(1280);
      expect(transform.imageHeight, testCase.name).toBe(720);
      expect(transform.scaleX, testCase.name).toBeCloseTo(testCase.scale, 10);
      expect(transform.scaleY, testCase.name).toBeCloseTo(testCase.scale, 10);
      expect(transform.scaleFactor, testCase.name).toBeCloseTo(testCase.scale, 10);
      expect(transform.dpiScale, testCase.name).toBe(testCase.dpiScale);
      expect(transform.displayId, testCase.name).toBe("display:1");
      expect(mapScreenshotToPhysical({ x: 640, y: 360 }, transform), testCase.name).toEqual(
        testCase.midPoint,
      );
    }

    expect(computeVirtualScreenBounds([])).toEqual({ x: 0, y: 0, width: 1, height: 1 });
  });

  it("handles multi-monitor mixed-DPI layouts with negative monitor origins", () => {
    const virtualBounds = computeVirtualScreenBounds(MULTI_MONITOR_MIXED_DPI);
    expect(virtualBounds).toEqual({
      x: -1920,
      y: -1080,
      width: 4480,
      height: 2520,
    });

    const fullTransform = computeCaptureTransform({
      captureBounds: virtualBounds,
      maxDimension: 1280,
      displays: MULTI_MONITOR_MIXED_DPI,
    });
    expect(fullTransform.imageWidth).toBe(1280);
    expect(fullTransform.imageHeight).toBe(720);
    expect(fullTransform.scaleX).toBeCloseTo(1280 / 4480, 10);
    expect(fullTransform.scaleY).toBeCloseTo(720 / 2520, 10);
    expect(fullTransform.scaleFactor).toBeCloseTo(2 / 7, 10);
    expect(fullTransform.dpiScale).toBe(1.25);
    expect(mapScreenshotToPhysical({ x: 0, y: 0 }, fullTransform)).toEqual({
      x: -1920,
      y: -1080,
    });

    // Left monitor @ 150% DPI with negative X origin.
    const leftTransform = computeCaptureTransform({
      captureBounds: MULTI_MONITOR_MIXED_DPI[0]!.bounds,
      maxDimension: 960,
      displays: MULTI_MONITOR_MIXED_DPI,
      displayId: "display:left",
    });
    expect(leftTransform).toMatchObject({
      imageWidth: 960,
      imageHeight: 540,
      scaleX: 0.5,
      scaleY: 0.5,
      scaleFactor: 0.5,
      dpiScale: 1.5,
      displayId: "display:left",
    });
    expect(mapScreenshotToPhysical({ x: 480, y: 270 }, leftTransform)).toEqual({
      x: -960,
      y: 540,
    });

    // Top monitor @ 125% DPI with negative Y origin.
    const topTransform = computeCaptureTransform({
      captureBounds: MULTI_MONITOR_MIXED_DPI[1]!.bounds,
      maxDimension: 960,
      displays: MULTI_MONITOR_MIXED_DPI,
      displayId: "display:top",
    });
    expect(topTransform).toMatchObject({
      imageWidth: 960,
      imageHeight: 540,
      scaleX: 0.5,
      scaleY: 0.5,
      scaleFactor: 0.5,
      dpiScale: 1.25,
      displayId: "display:top",
    });
    expect(mapScreenshotToPhysical({ x: 480, y: 270 }, topTransform)).toEqual({
      x: 960,
      y: -540,
    });
  });

  it("downscales a 4480x1440 virtual desktop and maps coordinates inversely with exact scaleX/scaleY", () => {
    const virtualBounds = computeVirtualScreenBounds(DUAL_HORIZONTAL_4480X1440);
    expect(virtualBounds).toEqual({
      x: -1920,
      y: 0,
      width: 4480,
      height: 1440,
    });

    const transform = computeCaptureTransform({
      captureBounds: virtualBounds,
      maxDimension: 1280,
      displays: DUAL_HORIZONTAL_4480X1440,
    });
    const expectedScaleX = 1280 / 4480;
    const expectedScaleY = 411 / 1440;
    expect(transform.imageWidth).toBe(1280);
    expect(transform.imageHeight).toBe(411);
    expect(transform.scaleX).toBeCloseTo(expectedScaleX, 10);
    expect(transform.scaleY).toBeCloseTo(expectedScaleY, 10);
    expect(transform.scaleFactor).toBeCloseTo(Math.min(expectedScaleX, expectedScaleY), 10);

    // Center of left monitor (-960, 540) mapped forward then back.
    expect(
      mapScreenshotToPhysical(
        {
          x: 960 * transform.scaleX,
          y: 540 * transform.scaleY,
        },
        transform,
      ),
    ).toEqual({ x: -960, y: 540 });

    // Primary monitor origin (0, 0) mapped forward then back.
    expect(
      mapScreenshotToPhysical(
        {
          x: 1920 * transform.scaleX,
          y: 0,
        },
        transform,
      ),
    ).toEqual({ x: 0, y: 0 });
  });

  it("clips region captures against virtual bounds and rejects out-of-bounds regions or unknown displays", () => {
    expect(
      resolveCaptureBounds({
        displays: MULTI_MONITOR_MIXED_DPI,
        region: { x: -3000, y: -2000, width: 2000, height: 1500 },
      }),
    ).toEqual({
      captureBounds: { x: -1920, y: -1080, width: 920, height: 580 },
      displayId: null,
    });

    expect(
      resolveCaptureBounds({
        displays: MULTI_MONITOR_MIXED_DPI,
        region: { x: 5000, y: 5000, width: 200, height: 200 },
      }),
    ).toBeNull();

    expect(
      resolveCaptureBounds({
        displays: MULTI_MONITOR_MIXED_DPI,
        displayId: "display:missing",
      }),
    ).toBeNull();

    expect(
      resolveCaptureBounds({
        displays: MULTI_MONITOR_MIXED_DPI,
        displayId: "\\\\.\\DISPLAY2",
      }),
    ).toEqual({
      captureBounds: { x: -1920, y: 0, width: 1920, height: 1080 },
      displayId: "display:left",
    });

    expect(resolveCaptureBounds({ displays: MULTI_MONITOR_MIXED_DPI })).toEqual({
      captureBounds: { x: -1920, y: -1080, width: 4480, height: 2520 },
      displayId: null,
    });
  });

  it("clamps out-of-range coordinates and normalizes negative origins into Windows SendInput [0, 65535] space", () => {
    const virtualBounds = computeVirtualScreenBounds(MULTI_MONITOR_MIXED_DPI);
    const leftTransform = computeCaptureTransform({
      captureBounds: MULTI_MONITOR_MIXED_DPI[0]!.bounds,
      maxDimension: 960,
      displays: MULTI_MONITOR_MIXED_DPI,
      displayId: "display:left",
    });

    expect(
      resolveInputPoint({
        point: { x: -100, y: -50 },
        coordinateSpace: "screenshot",
        lastTransform: leftTransform,
        virtualScreenBounds: virtualBounds,
      }),
    ).toEqual({ x: -1920, y: 0 });

    expect(
      resolveInputPoint({
        point: { x: 5000, y: 5000 },
        coordinateSpace: "screenshot",
        lastTransform: leftTransform,
        virtualScreenBounds: virtualBounds,
      }),
    ).toEqual({ x: -1, y: 1079 });

    expect(
      resolveInputPoint({
        point: { x: -9999, y: 9999 },
        coordinateSpace: "screen",
        lastTransform: leftTransform,
        virtualScreenBounds: virtualBounds,
      }),
    ).toEqual({ x: -1920, y: 1439 });

    expect(
      resolveInputPoint({
        point: { x: 5000, y: -5000 },
        coordinateSpace: "screenshot",
        lastTransform: null,
        virtualScreenBounds: virtualBounds,
      }),
    ).toEqual({ x: 2559, y: -1080 });

    expect(mapPhysicalToVirtualDesktopNormalized({ x: -1920, y: -1080 }, virtualBounds)).toEqual({
      x: 0,
      y: 0,
    });
    expect(mapPhysicalToVirtualDesktopNormalized({ x: 2559, y: 1439 }, virtualBounds)).toEqual({
      x: 65535,
      y: 65535,
    });
    expect(mapPhysicalToVirtualDesktopNormalized({ x: 0, y: 0 }, virtualBounds)).toEqual({
      x: Math.round((1920 * 65535) / 4479),
      y: Math.round((1080 * 65535) / 2519),
    });
    expect(mapPhysicalToVirtualDesktopNormalized({ x: -5000, y: 9999 }, virtualBounds)).toEqual({
      x: 0,
      y: 65535,
    });
  });
});

describe("PngCodec", () => {
  it("converts 1:1 BGRA buffers to RGB channel order", () => {
    // 2x2 BGRA: red, green, blue, custom (B=10, G=20, R=30, A=255)
    const bgra = new Uint8Array([0, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 255, 10, 20, 30, 255]);
    const rgb = downscaleBgraToRgb(bgra, 2, 2, 2, 2);
    expect(Array.from(rgb)).toEqual([255, 0, 0, 0, 255, 0, 0, 0, 255, 30, 20, 10]);
  });

  it("downscales 2:1 BGRA quadrants to RGB with preserved channel order", () => {
    const red = [0, 0, 255, 255];
    const green = [0, 255, 0, 255];
    const blue = [255, 0, 0, 255];
    const yellow = [0, 255, 255, 255];

    const bgra = new Uint8Array([
      ...red,
      ...red,
      ...green,
      ...green,
      ...red,
      ...red,
      ...green,
      ...green,
      ...blue,
      ...blue,
      ...yellow,
      ...yellow,
      ...blue,
      ...blue,
      ...yellow,
      ...yellow,
    ]);

    const rgb = downscaleBgraToRgb(bgra, 4, 4, 2, 2);
    expect(Array.from(rgb)).toEqual([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0]);
  });

  it("encodes RGB buffers into valid PNG bytes with matching signature, IHDR, and lossless pixels", () => {
    const width = 2;
    const height = 2;
    const rgb = new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 30, 20, 10]);

    const png = encodeRgbToPng(rgb, width, height);
    expect(png.subarray(0, 8)).toEqual(PNG_SIGNATURE);

    const chunks = decodePngChunks(png);
    const ihdr = chunks.get("IHDR");
    expect(ihdr).toBeDefined();
    const ihdrView = new DataView(ihdr!.buffer, ihdr!.byteOffset, ihdr!.byteLength);
    expect(ihdrView.getUint32(0, false)).toBe(width);
    expect(ihdrView.getUint32(4, false)).toBe(height);
    expect(ihdr![8]).toBe(8);
    expect(ihdr![9]).toBe(2);

    const idat = chunks.get("IDAT");
    expect(idat).toBeDefined();
    expect(Array.from(unfilterPngSubRows(idat!, width, height))).toEqual(Array.from(rgb));

    expect(chunks.get("IEND")).toEqual(new Uint8Array(0));
  });
});

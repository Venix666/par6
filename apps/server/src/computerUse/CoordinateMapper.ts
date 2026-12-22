import type {
  ComputerUseBounds,
  ComputerUseCoordinateSpace,
  ComputerUseDisplay,
} from "@t3tools/contracts";

export const DEFAULT_MAX_SCREENSHOT_DIMENSION = 1280;

export interface ScreenshotTransform {
  readonly captureBounds: ComputerUseBounds;
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly scaleFactor: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly dpiScale: number;
  readonly displayId: string | null;
}

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export function clampInt(value: number, min: number, max: number): number {
  const rounded = Math.round(value);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

export function computeVirtualScreenBounds(
  displays: ReadonlyArray<ComputerUseDisplay>,
): ComputerUseBounds {
  if (displays.length === 0) {
    return { x: 0, y: 0, width: 1, height: 1 };
  }
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const display of displays) {
    minX = Math.min(minX, display.bounds.x);
    minY = Math.min(minY, display.bounds.y);
    maxX = Math.max(maxX, display.bounds.x + display.bounds.width);
    maxY = Math.max(maxY, display.bounds.y + display.bounds.height);
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

export function findDisplayAtPoint(
  point: Point2D,
  displays: ReadonlyArray<ComputerUseDisplay>,
): ComputerUseDisplay | null {
  for (const display of displays) {
    const { x, y, width, height } = display.bounds;
    if (point.x >= x && point.x < x + width && point.y >= y && point.y < y + height) {
      return display;
    }
  }
  return displays.find((display) => display.primary) ?? displays[0] ?? null;
}

export function computeDownscaledSize(
  width: number,
  height: number,
  maxDimension: number,
): { readonly width: number; readonly height: number } {
  const safeWidth = Math.max(1, Math.round(width));
  const safeHeight = Math.max(1, Math.round(height));
  const safeMax = Math.max(1, Math.round(maxDimension));
  const longest = Math.max(safeWidth, safeHeight);
  if (longest <= safeMax) {
    return { width: safeWidth, height: safeHeight };
  }
  const ratio = safeMax / longest;
  return {
    width: Math.max(1, Math.round(safeWidth * ratio)),
    height: Math.max(1, Math.round(safeHeight * ratio)),
  };
}

export function computeCaptureTransform(input: {
  readonly captureBounds: ComputerUseBounds;
  readonly maxDimension?: number | undefined;
  readonly displays: ReadonlyArray<ComputerUseDisplay>;
  readonly displayId?: string | null | undefined;
}): ScreenshotTransform {
  const { captureBounds, displays } = input;
  const maxDimension = input.maxDimension ?? DEFAULT_MAX_SCREENSHOT_DIMENSION;
  const { width: imageWidth, height: imageHeight } = computeDownscaledSize(
    captureBounds.width,
    captureBounds.height,
    maxDimension,
  );
  const scaleX = imageWidth / captureBounds.width;
  const scaleY = imageHeight / captureBounds.height;
  const scaleFactor = Math.min(scaleX, scaleY);
  const centerPoint = {
    x: captureBounds.x + Math.floor(captureBounds.width / 2),
    y: captureBounds.y + Math.floor(captureBounds.height / 2),
  };
  const matchedDisplay =
    (input.displayId ? displays.find((display) => display.id === input.displayId) : undefined) ??
    findDisplayAtPoint(centerPoint, displays);
  return {
    captureBounds,
    imageWidth,
    imageHeight,
    scaleFactor,
    scaleX,
    scaleY,
    dpiScale: matchedDisplay?.scaleFactor ?? 1,
    displayId: input.displayId ?? null,
  };
}

/**
 * Maps coordinates in a returned (possibly downscaled) screenshot back to physical virtual-screen
 * pixels, preserving negative monitor origins and per-monitor DPI scaling.
 */
export function mapScreenshotToPhysical(point: Point2D, transform: ScreenshotTransform): Point2D {
  const { captureBounds, scaleX, scaleY } = transform;
  const rawX = captureBounds.x + point.x / scaleX;
  const rawY = captureBounds.y + point.y / scaleY;
  return {
    x: clampInt(rawX, captureBounds.x, captureBounds.x + captureBounds.width - 1),
    y: clampInt(rawY, captureBounds.y, captureBounds.y + captureBounds.height - 1),
  };
}

/**
 * Maps physical virtual-screen pixels to Windows SendInput absolute virtual-desktop coordinates
 * in [0, 65535], accounting for negative virtual-desktop origins.
 */
export function mapPhysicalToVirtualDesktopNormalized(
  point: Point2D,
  virtualScreenBounds: ComputerUseBounds,
): Point2D {
  const denomX = Math.max(1, virtualScreenBounds.width - 1);
  const denomY = Math.max(1, virtualScreenBounds.height - 1);
  return {
    x: clampInt(((point.x - virtualScreenBounds.x) * 65535) / denomX, 0, 65535),
    y: clampInt(((point.y - virtualScreenBounds.y) * 65535) / denomY, 0, 65535),
  };
}

export function resolveInputPoint(input: {
  readonly point: Point2D;
  readonly coordinateSpace: ComputerUseCoordinateSpace;
  readonly lastTransform: ScreenshotTransform | null;
  readonly virtualScreenBounds: ComputerUseBounds;
}): Point2D {
  if (input.coordinateSpace === "screen" || input.lastTransform === null) {
    return {
      x: clampInt(
        input.point.x,
        input.virtualScreenBounds.x,
        input.virtualScreenBounds.x + input.virtualScreenBounds.width - 1,
      ),
      y: clampInt(
        input.point.y,
        input.virtualScreenBounds.y,
        input.virtualScreenBounds.y + input.virtualScreenBounds.height - 1,
      ),
    };
  }
  return mapScreenshotToPhysical(input.point, input.lastTransform);
}

/**
 * Resolves a requested region (clipped to virtual screen bounds) or display capture bounds.
 */
export function resolveCaptureBounds(input: {
  readonly displays: ReadonlyArray<ComputerUseDisplay>;
  readonly displayId?: string | undefined;
  readonly region?: ComputerUseBounds | undefined;
}): {
  readonly captureBounds: ComputerUseBounds;
  readonly displayId: string | null;
} | null {
  const virtualBounds = computeVirtualScreenBounds(input.displays);
  if (input.region !== undefined) {
    const left = Math.max(virtualBounds.x, input.region.x);
    const top = Math.max(virtualBounds.y, input.region.y);
    const right = Math.min(
      virtualBounds.x + virtualBounds.width,
      input.region.x + input.region.width,
    );
    const bottom = Math.min(
      virtualBounds.y + virtualBounds.height,
      input.region.y + input.region.height,
    );
    if (right <= left || bottom <= top) return null;
    return {
      captureBounds: {
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
      },
      displayId: null,
    };
  }
  if (input.displayId !== undefined) {
    const display = input.displays.find(
      (candidate) => candidate.id === input.displayId || candidate.deviceName === input.displayId,
    );
    if (!display) return null;
    return { captureBounds: display.bounds, displayId: display.id };
  }
  return { captureBounds: virtualBounds, displayId: null };
}

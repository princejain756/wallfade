import type { Point2D, WallMaterial } from './types';

export interface TracedSegment {
  start: Point2D;
  end: Point2D;
  material: WallMaterial;
}

export interface TraceOptions {
  material?: WallMaterial;
  maxWalls?: number;
  minLengthM?: number;
}

interface AxisSeg {
  axis: 'h' | 'v';
  coord: number; // y for horizontal, x for vertical (in metres)
  start: number; // min x for horizontal, min y for vertical
  end: number; // max x for horizontal, max y for vertical
  weight: number;
}

interface RawRun {
  line: number;
  start: number;
  end: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function snapCoord(value: number, maxM: number): number {
  const inset = 0.05;
  const clamped = clamp(value, inset, Math.max(inset, maxM - inset));
  return Math.round(clamped / 0.02) * 0.02;
}

function computeOtsuThreshold(hist: Uint32Array, total: number): number {
  let sumAll = 0;
  for (let i = 0; i < 256; i += 1) sumAll += i * hist[i];
  let sumBg = 0;
  let wBg = 0;
  let maxVar = -1;
  let best = 128;
  for (let t = 0; t < 256; t += 1) {
    wBg += hist[t];
    if (wBg === 0) continue;
    const wFg = total - wBg;
    if (wFg === 0) break;
    sumBg += t * hist[t];
    const mBg = sumBg / wBg;
    const mFg = (sumAll - sumBg) / wFg;
    const between = wBg * wFg * (mBg - mFg) * (mBg - mFg);
    if (between > maxVar) {
      maxVar = between;
      best = t;
    }
  }
  return best;
}

function groupParallelRuns(
  runs: RawRun[],
  gridAlong: number,
  gridAcross: number,
  planAlong: number,
  planAcross: number,
  axis: 'h' | 'v',
): AxisSeg[] {
  if (runs.length === 0) return [];
  const sorted = [...runs].sort((a, b) => (a.line - b.line) || (a.start - b.start));
  const groups: Array<{ lineSum: number; count: number; lastLine: number; start: number; end: number }> = [];

  for (const run of sorted) {
    let matched: (typeof groups)[number] | undefined;
    for (let i = groups.length - 1; i >= 0; i -= 1) {
      const group = groups[i];
      if (run.line - group.lastLine > 3) break;
      const overlap = Math.min(group.end, run.end) - Math.max(group.start, run.start);
      const minLen = Math.min(group.end - group.start, run.end - run.start);
      if (overlap >= 0.5 * minLen) {
        matched = group;
        break;
      }
    }
    if (matched) {
      matched.lineSum += run.line;
      matched.count += 1;
      matched.lastLine = run.line;
      matched.start = Math.min(matched.start, run.start);
      matched.end = Math.max(matched.end, run.end);
    } else {
      groups.push({ lineSum: run.line, count: 1, lastLine: run.line, start: run.start, end: run.end });
    }
  }

  return groups.map((g) => ({
    axis,
    coord: ((g.lineSum / g.count + 0.5) / gridAcross) * planAcross,
    start: (g.start / gridAlong) * planAlong,
    end: ((g.end + 1) / gridAlong) * planAlong,
    weight: g.count,
  }));
}

function mergeCollinear(segments: AxisSeg[], perpTolM = 0.22, gapTolM = 0.35): AxisSeg[] {
  if (segments.length <= 1) return segments;
  const sorted = [...segments].sort((a, b) => (a.coord - b.coord) || (a.start - b.start));
  const merged: AxisSeg[] = [];
  for (const seg of sorted) {
    const match = merged.find((cand) => {
      if (Math.abs(cand.coord - seg.coord) > perpTolM) return false;
      const gap = Math.max(seg.start - cand.end, cand.start - seg.end);
      return gap <= gapTolM;
    });
    if (match) {
      const totalWeight = match.weight + seg.weight;
      match.coord = (match.coord * match.weight + seg.coord * seg.weight) / totalWeight;
      match.start = Math.min(match.start, seg.start);
      match.end = Math.max(match.end, seg.end);
      match.weight = totalWeight;
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}

function snapJunctions(horizontals: AxisSeg[], verticals: AxisSeg[], snapTolM = 0.3): void {
  for (const h of horizontals) {
    for (const v of verticals) {
      if (h.coord >= v.start - snapTolM && h.coord <= v.end + snapTolM) {
        if (Math.abs(h.start - v.coord) <= snapTolM) h.start = v.coord;
        if (Math.abs(h.end - v.coord) <= snapTolM) h.end = v.coord;
      }
      if (v.coord >= h.start - snapTolM && v.coord <= h.end + snapTolM) {
        if (Math.abs(v.start - h.coord) <= snapTolM) v.start = h.coord;
        if (Math.abs(v.end - h.coord) <= snapTolM) v.end = h.coord;
      }
    }
  }
}

function extractRuns(
  mask: Uint8Array,
  gridW: number,
  gridH: number,
  axis: 'h' | 'v',
  minRun: number,
): RawRun[] {
  const runs: RawRun[] = [];
  const outer = axis === 'h' ? gridH : gridW;
  const inner = axis === 'h' ? gridW : gridH;
  for (let line = 0; line < outer; line += 1) {
    let inRun = false;
    let start = 0;
    let lastOn = 0;
    for (let pos = 0; pos < inner; pos += 1) {
      const idx = axis === 'h' ? line * gridW + pos : pos * gridW + line;
      if (mask[idx] === 1) {
        if (!inRun) {
          inRun = true;
          start = pos;
        }
        lastOn = pos;
      } else if (inRun && pos - lastOn > 1) {
        if (lastOn - start + 1 >= minRun) {
          runs.push({ line, start, end: lastOn });
        }
        inRun = false;
      }
    }
    if (inRun && lastOn - start + 1 >= minRun) {
      runs.push({ line, start, end: lastOn });
    }
  }
  return runs;
}

/**
 * Pure local floorplan wall extractor. Detects dark architectural lines on light
 * brochure images (or bright lines on dark CAD blueprints), merges parallel thickness
 * bands into single centre-line segments, strips outer border duplicates, and snaps
 * orthogonal T/L junctions. Runs 100% locally with zero network calls.
 */
export function extractWallsFromRgba(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  planWidthM: number,
  planHeightM: number,
  options: TraceOptions = {},
): TracedSegment[] {
  if (!Number.isFinite(imgW) || !Number.isFinite(imgH) || imgW <= 0 || imgH <= 0) return [];
  if (!Number.isFinite(planWidthM) || !Number.isFinite(planHeightM) || planWidthM <= 0 || planHeightM <= 0) return [];
  if (rgba.length < Math.floor(imgW) * Math.floor(imgH) * 4) return [];

  const material: WallMaterial = options.material ?? 'concrete_rcc';
  const maxWalls = Math.min(48, Math.max(1, Math.floor(options.maxWalls ?? 40)));
  const minLengthM = Math.max(0.25, Number.isFinite(options.minLengthM) ? (options.minLengthM as number) : 0.55);

  const srcW = Math.floor(imgW);
  const srcH = Math.floor(imgH);
  const gridW = Math.min(180, Math.max(48, srcW));
  const gridH = Math.max(36, Math.min(180, Math.round(gridW * (srcH / srcW))));
  const totalCells = gridW * gridH;

  // Determine image polarity first so thin bright blueprint strokes use max-pooling
  // and thin dark brochure walls use min-pooling instead of erasing each other.
  let rawSum = 0;
  let rawCount = 0;
  const stepY = Math.max(1, Math.floor(srcH / 64));
  const stepX = Math.max(1, Math.floor(srcW / 64));
  for (let py = 0; py < srcH; py += stepY) {
    const rowOff = py * srcW;
    for (let px = 0; px < srcW; px += stepX) {
      const p = (rowOff + px) * 4;
      const alpha = rgba[p + 3] / 255;
      const r = rgba[p] * alpha + 255 * (1 - alpha);
      const g = rgba[p + 1] * alpha + 255 * (1 - alpha);
      const b = rgba[p + 2] * alpha + 255 * (1 - alpha);
      rawSum += 0.299 * r + 0.587 * g + 0.114 * b;
      rawCount += 1;
    }
  }
  const darkBackground = (rawCount > 0 ? rawSum / rawCount : 255) < 110;

  const cellLuma = new Float32Array(totalCells);
  const hist = new Uint32Array(256);

  for (let gy = 0; gy < gridH; gy += 1) {
    const y0 = Math.floor((gy * srcH) / gridH);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * srcH) / gridH));
    for (let gx = 0; gx < gridW; gx += 1) {
      const x0 = Math.floor((gx * srcW) / gridW);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * srcW) / gridW));
      let minL = 255;
      let maxL = 0;
      let sumL = 0;
      let count = 0;
      for (let py = y0; py < y1 && py < srcH; py += 1) {
        const rowOff = py * srcW;
        for (let px = x0; px < x1 && px < srcW; px += 1) {
          const p = (rowOff + px) * 4;
          const alpha = rgba[p + 3] / 255;
          const r = rgba[p] * alpha + 255 * (1 - alpha);
          const g = rgba[p + 1] * alpha + 255 * (1 - alpha);
          const b = rgba[p + 2] * alpha + 255 * (1 - alpha);
          const luma = 0.299 * r + 0.587 * g + 0.114 * b;
          if (luma < minL) minL = luma;
          if (luma > maxL) maxL = luma;
          sumL += luma;
          count += 1;
        }
      }
      const meanL = count > 0 ? sumL / count : (darkBackground ? 0 : 255);
      const val = darkBackground ? (0.65 * maxL + 0.35 * meanL) : (0.65 * minL + 0.35 * meanL);
      const rounded = Math.min(255, Math.max(0, Math.round(val)));
      cellLuma[gy * gridW + gx] = rounded;
      hist[rounded] += 1;
    }
  }

  const otsu = computeOtsuThreshold(hist, totalCells);
  const threshold = darkBackground
    ? Math.max(95, Math.min(205, otsu))
    : Math.min(165, Math.max(55, otsu));

  const mask = new Uint8Array(totalCells);
  let activeCount = 0;
  for (let i = 0; i < totalCells; i += 1) {
    const isWall = darkBackground ? cellLuma[i] >= threshold : cellLuma[i] <= threshold;
    if (isWall) {
      mask[i] = 1;
      activeCount += 1;
    }
  }
  const activeRatio = activeCount / totalCells;
  if (activeRatio <= 0.005 || activeRatio >= 0.55) return [];

  const minRunX = Math.max(6, Math.round(gridW * (minLengthM / planWidthM)));
  const minRunY = Math.max(6, Math.round(gridH * (minLengthM / planHeightM)));

  const hRuns = extractRuns(mask, gridW, gridH, 'h', minRunX);
  const vRuns = extractRuns(mask, gridW, gridH, 'v', minRunY);

  let horizontals = groupParallelRuns(hRuns, gridW, gridH, planWidthM, planHeightM, 'h')
    .filter((seg) => seg.coord >= 0.32 && seg.coord <= planHeightM - 0.32);
  let verticals = groupParallelRuns(vRuns, gridH, gridW, planHeightM, planWidthM, 'v')
    .filter((seg) => seg.coord >= 0.32 && seg.coord <= planWidthM - 0.32);

  horizontals = mergeCollinear(horizontals);
  verticals = mergeCollinear(verticals);
  snapJunctions(horizontals, verticals);

  const output: Array<{ seg: TracedSegment; len: number }> = [];
  for (const h of horizontals) {
    const x1 = snapCoord(h.start, planWidthM);
    const x2 = snapCoord(h.end, planWidthM);
    const y = snapCoord(h.coord, planHeightM);
    const len = Math.abs(x2 - x1);
    if (len >= minLengthM) {
      output.push({
        seg: { start: { x: Math.min(x1, x2), y }, end: { x: Math.max(x1, x2), y }, material },
        len,
      });
    }
  }
  for (const v of verticals) {
    const y1 = snapCoord(v.start, planHeightM);
    const y2 = snapCoord(v.end, planHeightM);
    const x = snapCoord(v.coord, planWidthM);
    const len = Math.abs(y2 - y1);
    if (len >= minLengthM) {
      output.push({
        seg: { start: { x, y: Math.min(y1, y2) }, end: { x, y: Math.max(y1, y2) }, material },
        len,
      });
    }
  }

  output.sort((a, b) => b.len - a.len);
  return output.slice(0, maxWalls).map((entry) => entry.seg);
}

export function traceImageToWalls(
  image: HTMLImageElement,
  planWidthM: number,
  planHeightM: number,
  options: TraceOptions = {},
): TracedSegment[] {
  const natW = image.naturalWidth || image.width;
  const natH = image.naturalHeight || image.height;
  if (!natW || !natH) return [];
  const maxDim = 720;
  const scale = Math.min(1, maxDim / Math.max(natW, natH));
  const w = Math.max(48, Math.round(natW * scale));
  const h = Math.max(36, Math.round(natH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(image, 0, 0, w, h);
  let data: ImageData;
  try {
    data = ctx.getImageData(0, 0, w, h);
  } catch {
    return [];
  }
  return extractWallsFromRgba(data.data, w, h, planWidthM, planHeightM, options);
}

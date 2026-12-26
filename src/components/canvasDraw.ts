import type { CoverageGrid, WallMaterial, WallSegment } from '../core/types';
import type { DisplayMode } from '../state/studioState';

export const FDTD_WIDTH = 256;
export const FDTD_HEIGHT = 200;

type Rgb = [number, number, number];

// Smooth C1-continuous architectural RF ramp: crimson -> amber -> gold -> sage -> deep teal.
const CRIMSON: Rgb = [214, 44, 52];
const AMBER_ORANGE: Rgb = [242, 118, 34];
const GOLD_SAND: Rgb = [234, 179, 54];
const SAGE_EMERALD: Rgb = [36, 176, 132];
const AQUA_STRONG: Rgb = [14, 186, 168];
const CYAN_CORE: Rgb = [46, 228, 224];
const NEUTRAL: Rgb = [100, 116, 139];

export interface QualityLegendEntry {
  label: string;
  color: string;
  gradient?: string;
}

export const QUALITY_LEGEND: ReadonlyArray<QualityLegendEntry> = [
  { label: 'Strong \u2265 \u221260', color: '#059669' },
  { label: 'Fair \u221261 to \u221270', color: '#CA8A04', gradient: 'linear-gradient(90deg, #10B981, #EAB308)' },
  { label: 'Weak \u221271 to \u221280', color: '#EA580C', gradient: 'linear-gradient(90deg, #F59E0B, #F97316)' },
  { label: 'Dead < \u221280 dBm', color: '#DC2626' },
];

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export function heatColor(rssiDbm: number): Rgb {
  if (!Number.isFinite(rssiDbm)) return NEUTRAL;
  if (rssiDbm <= -83) return CRIMSON;
  if (rssiDbm < -77) return mixRgb(CRIMSON, AMBER_ORANGE, (rssiDbm + 83) / 6);
  if (rssiDbm < -69) return mixRgb(AMBER_ORANGE, GOLD_SAND, (rssiDbm + 77) / 8);
  if (rssiDbm < -60) return mixRgb(GOLD_SAND, SAGE_EMERALD, (rssiDbm + 69) / 9);
  if (rssiDbm < -46) return mixRgb(SAGE_EMERALD, AQUA_STRONG, (rssiDbm + 60) / 14);
  if (rssiDbm < -30) return mixRgb(AQUA_STRONG, CYAN_CORE, (rssiDbm + 46) / 16);
  return CYAN_CORE;
}

export function qualityColor(rssiDbm: number, isDark = false): string {
  if (isDark) {
    if (rssiDbm >= -60) return '#86EFAC';
    if (rssiDbm >= -70) return '#FACC15';
    if (rssiDbm >= -80) return '#FB923C';
    return '#F87171';
  }
  if (rssiDbm >= -60) return '#047857';
  if (rssiDbm >= -70) return '#B45309';
  if (rssiDbm >= -80) return '#C2410C';
  return '#B91C1C';
}

const smoothedGridCache = new WeakMap<CoverageGrid, Float32Array>();

/**
 * Display-only separable 2-pass [1,4,6,4,1]/16 Gaussian smooth over grid.rssiDbm.
 * Cached per CoverageGrid instance so 60 FPS renders pay zero smoothing cost while
 * eliminating diagonal 1-bend doorway banding in 2D Studio and 3D Cutaway.
 */
function getSmoothedRssi(grid: CoverageGrid): Float32Array {
  const cached = smoothedGridCache.get(grid);
  if (cached) return cached;
  const { cols, rows, rssiDbm } = grid;
  const n = cols * rows;
  const cur = new Float32Array(n);
  const tmp = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    cur[i] = Number.isFinite(rssiDbm[i]) ? rssiDbm[i] : -100;
  }
  if (cols >= 8 && rows >= 8) {
    const weights = [1, 4, 6, 4, 1];
    for (let pass = 0; pass < 2; pass += 1) {
      for (let y = 0; y < rows; y += 1) {
        const rowOff = y * cols;
        for (let x = 0; x < cols; x += 1) {
          let sum = 0;
          for (let k = -2; k <= 2; k += 1) {
            const sx = Math.max(0, Math.min(cols - 1, x + k));
            sum += cur[rowOff + sx] * weights[k + 2];
          }
          tmp[rowOff + x] = sum / 16;
        }
      }
      for (let y = 0; y < rows; y += 1) {
        const rowOff = y * cols;
        for (let x = 0; x < cols; x += 1) {
          let sum = 0;
          for (let k = -2; k <= 2; k += 1) {
            const sy = Math.max(0, Math.min(rows - 1, y + k));
            sum += tmp[sy * cols + x] * weights[k + 2];
          }
          cur[rowOff + x] = sum / 16;
        }
      }
    }
  }
  smoothedGridCache.set(grid, cur);
  return cur;
}

/** Smooth bilinear lookup over the cached display-smoothed RSSI grid so diagonal doorway bands never stripe. */
function sampleRssiBilinear(grid: CoverageGrid, px: number, py: number): number {
  const cols = grid.cols;
  const rows = grid.rows;
  const data = getSmoothedRssi(grid);
  const cx = Math.max(0, Math.min(cols - 1, px));
  const cy = Math.max(0, Math.min(rows - 1, py));
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(cols - 1, x0 + 1);
  const y1 = Math.min(rows - 1, y0 + 1);
  const tx = cx - x0;
  const ty = cy - y0;
  const topLeft = data[y0 * cols + x0];
  const topRight = data[y0 * cols + x1];
  const bottomLeft = data[y1 * cols + x0];
  const bottomRight = data[y1 * cols + x1];
  const top = topLeft + (topRight - topLeft) * tx;
  const bottom = bottomLeft + (bottomRight - bottomLeft) * tx;
  return top + (bottom - top) * ty;
}

/**
 * Calls the core composite renderer first, then grades its RGBA output onto the
 * studio's physical RF palette (emerald / yellow / orange / crimson + luminous
 * cyan-white wave crests). dBm sampling is bilinear across grid cells so
 * diagonal heat boundaries stay smooth. The core buffer stays in the mix, so
 * wave and doorway-diffraction motion is still the FDTD field written by
 * renderCompositeToRgba.
 */
export function gradeComposite(
  rgba: Uint8ClampedArray, grid: CoverageGrid, field: Float32Array,
  width: number, height: number, mode: DisplayMode, isDark: boolean,
): void {
  const cols = grid.cols;
  const rows = grid.rows;
  const crest: Rgb = isDark ? [56, 189, 248] : [224, 242, 254];
  const ridge: Rgb = isDark ? [224, 242, 254] : [255, 255, 255];
  const trough: Rgb = isDark ? [8, 13, 22] : [15, 23, 42];
  const waveBase: Rgb = isDark ? [9, 15, 24] : [15, 23, 42];
  const depth = isDark ? 0.88 : 1;
  const coreMix = 0.05;
  for (let y = 0; y < height; y += 1) {
    const py = ((y + 0.5) * rows) / height - 0.5;
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      const p = i * 4;
      const coreR = rgba[p];
      const coreG = rgba[p + 1];
      const coreB = rgba[p + 2];
      let tr: number;
      let tg: number;
      let tb: number;
      if (mode === 'waves') {
        const raw = Number.isFinite(field[i]) ? field[i] : 0;
        const tanhVal = Math.tanh(raw * 3.4);
        const mag = Math.pow(Math.abs(tanhVal), 0.62);
        const ridgeT = mag > 0.78 ? clamp01((mag - 0.78) / 0.22) : 0;
        const cr = crest[0] + (ridge[0] - crest[0]) * ridgeT;
        const cg = crest[1] + (ridge[1] - crest[1]) * ridgeT;
        const cb = crest[2] + (ridge[2] - crest[2]) * ridgeT;
        tr = waveBase[0] + (cr - waveBase[0]) * mag;
        tg = waveBase[1] + (cg - waveBase[1]) * mag;
        tb = waveBase[2] + (cb - waveBase[2]) * mag;
      } else {
        const px = ((x + 0.5) * cols) / width - 0.5;
        const rssi = sampleRssiBilinear(grid, px, py);
        const heat = heatColor(rssi);
        tr = heat[0];
        tg = heat[1];
        tb = heat[2];
        // Subtle topographic iso-dBm contour hairlines at -50, -60, -70, -80 dBm on real apartment grids.
        if (cols >= 8 && rows >= 8) {
          const rx = sampleRssiBilinear(grid, px + cols / width, py);
          const ry = sampleRssiBilinear(grid, px, py + rows / height);
          const grad = Math.hypot(rx - rssi, ry - rssi);
          const bandW = Math.max(0.32, grad * 0.65);
          if (
            Math.abs(rssi + 50) < bandW ||
            Math.abs(rssi + 60) < bandW ||
            Math.abs(rssi + 70) < bandW ||
            Math.abs(rssi + 80) < bandW
          ) {
            const cInk = isDark ? 245 : 15;
            const cMix = isDark ? 0.28 : 0.2;
            tr += (cInk - tr) * cMix;
            tg += (cInk - tg) * cMix;
            tb += (cInk - tb) * cMix;
          }
        }
        if (mode === 'hybrid') {
          const raw = Number.isFinite(field[i]) ? field[i] : 0;
          const tanhVal = Math.tanh(raw * 3.4);
          const mag = Math.pow(Math.abs(tanhVal), 0.62);
          if (tanhVal >= 0) {
            const ridgeT = mag > 0.78 ? clamp01((mag - 0.78) / 0.22) : 0;
            const crestMix = Math.min(0.76, mag * 0.72 + ridgeT * 0.14);
            const cr = crest[0] + (ridge[0] - crest[0]) * ridgeT;
            const cg = crest[1] + (ridge[1] - crest[1]) * ridgeT;
            const cb = crest[2] + (ridge[2] - crest[2]) * ridgeT;
            tr += (cr - tr) * crestMix;
            tg += (cg - tg) * crestMix;
            tb += (cb - tb) * crestMix;
          } else {
            const troughMix = Math.min(0.36, mag * 0.34);
            tr += (trough[0] - tr) * troughMix;
            tg += (trough[1] - tg) * troughMix;
            tb += (trough[2] - tb) * troughMix;
          }
        }
        tr *= depth;
        tg *= depth;
        tb *= depth;
      }
      rgba[p] = coreR * coreMix + tr * (1 - coreMix);
      rgba[p + 1] = coreG * coreMix + tg * (1 - coreMix);
      rgba[p + 2] = coreB * coreMix + tb * (1 - coreMix);
      rgba[p + 3] = 255;
    }
  }
}

export interface WallStyle {
  color: string;
  glow: string;
  width: number;
}

export function wallStyle(material: WallMaterial, isDark: boolean): WallStyle {
  switch (material) {
    case 'concrete_rcc':
      return { color: isDark ? '#64748B' : '#1F2937', glow: isDark ? 'rgba(100,116,139,0.28)' : 'rgba(31,41,55,0.25)', width: 5.5 };
    case 'brick':
      return { color: isDark ? '#C2703A' : '#B45309', glow: 'rgba(180,83,9,0.22)', width: 4.6 };
    case 'plasterboard':
      return { color: isDark ? '#8A98AB' : '#64748B', glow: 'rgba(100,116,139,0.2)', width: 3.2 };
    case 'glass':
      return {
        color: isDark ? '#22D3EE' : '#0891B2',
        glow: isDark ? 'rgba(34,211,238,0.22)' : 'rgba(8,145,178,0.18)',
        width: 3,
      };
    case 'wood_door':
      return { color: '#D97706', glow: 'rgba(217,119,6,0.22)', width: 4.2 };
    case 'metal':
      return { color: isDark ? '#7C8BA1' : '#334155', glow: 'rgba(51,65,85,0.22)', width: 5.2 };
    default:
      return { color: isDark ? '#64748B' : '#94A3B8', glow: 'transparent', width: 1.5 };
  }
}

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let trimmed = text;
  while (trimmed.length > 1 && ctx.measureText(`${trimmed}\u2026`).width > maxWidth) trimmed = trimmed.slice(0, -1);
  return `${trimmed}\u2026`;
}

export function wallDisplayWidth(material: WallMaterial, isDark: boolean): number {
  return wallStyle(material, isDark).width;
}

export function drawWall(
  ctx: CanvasRenderingContext2D, wall: WallSegment, scale: number, isDark: boolean,
): void {
  const ax = wall.start.x * scale;
  const ay = wall.start.y * scale;
  const bx = wall.end.x * scale;
  const by = wall.end.y * scale;
  const style = wallStyle(wall.material, isDark);
  const dx = bx - ax;
  const dy = by - ay;
  const length = Math.hypot(dx, dy) || 1;
  const nx = -dy / length;
  const ny = dx / length;
  ctx.save();
  ctx.lineCap = wall.material === 'open_doorway' ? 'butt' : 'round';
  ctx.lineJoin = 'round';
  if (wall.material === 'open_doorway') {
    // Crisp architectural threshold hairline + neutral end-jamb ticks (no dashed green lines).
    ctx.strokeStyle = isDark ? 'rgba(226,232,240,0.22)' : 'rgba(15,23,42,0.18)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
    ctx.strokeStyle = isDark ? '#94A3B8' : '#334155';
    ctx.lineWidth = 1.8;
    const tick = 4.6;
    for (const [px, py] of [[ax, ay], [bx, by]]) {
      ctx.beginPath();
      ctx.moveTo(px - nx * tick, py - ny * tick);
      ctx.lineTo(px + nx * tick, py + ny * tick);
      ctx.stroke();
    }
  } else if (wall.material === 'glass') {
    ctx.strokeStyle = style.glow;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
    ctx.strokeStyle = style.color;
    ctx.lineWidth = 1.5;
    for (const offset of [-1.7, 1.7]) {
      ctx.beginPath();
      ctx.moveTo(ax + nx * offset, ay + ny * offset);
      ctx.lineTo(bx + nx * offset, by + ny * offset);
      ctx.stroke();
    }
  } else {
    // Light casing keeps dark masonry crisp over bright heatmap fills.
    ctx.strokeStyle = isDark ? 'rgba(6,10,16,0.42)' : 'rgba(255,255,255,0.66)';
    ctx.lineWidth = style.width + 2.2;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
    ctx.strokeStyle = style.color;
    ctx.lineWidth = style.width;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
    if (wall.material === 'concrete_rcc') {
      ctx.strokeStyle = isDark ? 'rgba(148,163,184,0.32)' : 'rgba(255,255,255,0.14)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
    }
    if (wall.material === 'metal') {
      ctx.strokeStyle = isDark ? 'rgba(8,12,18,0.55)' : 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 1.1;
      const count = Math.max(2, Math.floor(length / 12));
      for (let i = 1; i < count; i += 1) {
        const t = i / count;
        const cx = ax + dx * t;
        const cy = ay + dy * t;
        ctx.beginPath();
        ctx.moveTo(cx - nx * 2.6 - dx / length * 1.6, cy - ny * 2.6 - dy / length * 1.6);
        ctx.lineTo(cx + nx * 2.6 + dx / length * 1.6, cy + ny * 2.6 + dy / length * 1.6);
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}

export interface PuckOptions {
  x: number; y: number; radius: number; kind: 'primary' | 'satellite'; label: string;
  isDark: boolean; active: boolean; canvasWidth: number; canvasHeight: number;
}

export function drawPuck(ctx: CanvasRenderingContext2D, options: PuckOptions): void {
  const { x, y, radius: r, kind, label, isDark, active, canvasWidth, canvasHeight } = options;
  const ring = kind === 'primary' ? (isDark ? '#38BDF8' : '#0284C7') : (isDark ? '#F3F4F6' : '#111827');
  const surface = isDark ? '#151C26' : '#FFFFFF';
  const ink = isDark ? '#F3F4F6' : '#111827';
  const scale = active ? 1.1 : 1;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.beginPath();
  ctx.arc(0, 2.5, r + 1.5, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(8,12,18,0.22)';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = surface;
  ctx.fill();
  ctx.lineWidth = 2.6;
  ctx.strokeStyle = ring;
  ctx.stroke();
  if (active) {
    ctx.beginPath();
    ctx.arc(0, 0, r + 5, 0, Math.PI * 2);
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1.3;
    ctx.strokeStyle = isDark ? '#38BDF8' : '#0284C7';
    ctx.stroke();
    ctx.setLineDash([]);
  }
  // Wi-Fi arc glyph
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineWidth = 1.7;
  ctx.lineCap = 'round';
  const baseY = r * 0.26;
  for (let i = 1; i <= 3; i += 1) {
    const arcR = i * r * 0.23;
    ctx.beginPath();
    ctx.arc(0, baseY, arcR, -Math.PI * 0.76, -Math.PI * 0.24);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(0, baseY, 1.55, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Label pill under the puck
  ctx.save();
  ctx.font = '600 10px Inter, ui-sans-serif, sans-serif';
  const textWidth = ctx.measureText(label).width;
  const pillW = textWidth + 12;
  const pillH = 17;
  let pillX = x - pillW / 2;
  pillX = Math.max(3, Math.min(canvasWidth - pillW - 3, pillX));
  let pillY = y + r * scale + 6;
  if (pillY + pillH > canvasHeight - 3) pillY = y - r * scale - pillH - 6;
  roundRect(ctx, pillX, pillY, pillW, pillH, 4);
  ctx.fillStyle = active ? ink : (isDark ? 'rgba(21,28,38,0.95)' : 'rgba(255,255,255,0.95)');
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = active ? ink : (isDark ? '#263242' : '#D0D7E2');
  ctx.stroke();
  ctx.fillStyle = active ? (isDark ? '#0E131A' : '#FFFFFF') : ink;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, pillX + pillW / 2, pillY + pillH / 2 + 0.5);
  ctx.restore();
}

export function drawLabelPill(
  ctx: CanvasRenderingContext2D, text: string, x: number, y: number, isDark: boolean,
  canvasWidth: number, canvasHeight: number, fontSize = 10.5,
): void {
  ctx.save();
  ctx.font = `600 ${fontSize}px Inter, ui-sans-serif, sans-serif`;
  const pillW = Math.min(canvasWidth - 6, ctx.measureText(text).width + 14);
  const pillH = 20;
  let px = x - pillW / 2;
  px = Math.max(3, Math.min(canvasWidth - pillW - 3, px));
  let py = y - pillH / 2;
  py = Math.max(3, Math.min(canvasHeight - pillH - 3, py));
  roundRect(ctx, px, py, pillW, pillH, 5);
  ctx.fillStyle = isDark ? 'rgba(21,28,38,0.96)' : 'rgba(255,255,255,0.97)';
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = isDark ? '#263242' : '#D0D7E2';
  ctx.stroke();
  ctx.fillStyle = isDark ? '#F3F4F6' : '#111827';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(fitText(ctx, text, pillW - 10), px + pillW / 2, py + pillH / 2 + 0.5);
  ctx.restore();
}

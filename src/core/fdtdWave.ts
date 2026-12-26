import { getFdtdCellParams, getMaterialMeta } from './materials';
import type { CoverageGrid, Floorplan, FreqBandGhz, RouterNode, WallSegment } from './types';

export interface CompositeRenderOptions {
  mode: 'waves' | 'heatmap' | 'hybrid';
  width?: number;
  height?: number;
  field?: Float32Array;
  waveGain?: number;
}

const SPONGE_CELLS = 14;

function positiveDimension(value: number, name: string, minimum = 1): number {
  if (!Number.isInteger(value) || value < minimum) throw new RangeError(`${name} must be an integer >= ${minimum}`);
  return value;
}

function boundedField(value: number): number {
  return Number.isFinite(value) ? Math.max(-8, Math.min(8, value)) : 0;
}

/**
 * Illustrative scalar waves, not a GHz-resolved electromagnetic simulation.
 * GHz selects material properties only. Reported dBm comes from the RF engine.
 * The fixed display wavelength is chosen to remain resolved on this grid.
 */
export class FdtdWaveEngine {
  public readonly width: number;
  public readonly height: number;
  public readonly courant: number;
  public readonly slowness: Float32Array;
  /** Retained amplitude: 1 in air, lower in walls and the 14-cell sponge (not a full PML). */
  public readonly damping: Float32Array;
  private current: Float32Array;
  private previous: Float32Array;
  private next: Float32Array;
  private readonly sources: number[];
  private readonly xCoefficient: number;
  private readonly yCoefficient: number;
  private time = 0;

  constructor(
    floorplan: Floorplan,
    nodes: RouterNode[],
    freqGhz: FreqBandGhz,
    options: { width?: number; height?: number; courant?: number } = {},
  ) {
    this.width = positiveDimension(options.width ?? 256, 'width', 2 * SPONGE_CELLS + 3);
    this.height = positiveDimension(options.height ?? 200, 'height', 2 * SPONGE_CELLS + 3);
    this.courant = options.courant ?? 0.65;
    if (!Number.isFinite(this.courant) || this.courant <= 0 || this.courant > 0.65) {
      throw new RangeError('Courant number must be finite and in (0, 0.65]');
    }
    if (!Number.isFinite(floorplan.widthM) || floorplan.widthM <= 0
      || !Number.isFinite(floorplan.heightM) || floorplan.heightM <= 0) {
      throw new RangeError('Floorplan dimensions must be positive finite metres');
    }
    const dx = floorplan.widthM / this.width;
    const dy = floorplan.heightM / this.height;
    const timeStep = this.courant * Math.min(dx, dy);
    this.xCoefficient = (timeStep / dx) ** 2;
    this.yCoefficient = (timeStep / dy) ** 2;
    const size = this.width * this.height;
    this.current = new Float32Array(size);
    this.previous = new Float32Array(size);
    this.next = new Float32Array(size);
    this.slowness = new Float32Array(size).fill(1);
    this.damping = new Float32Array(size).fill(1);

    // Preset openings clear preset host walls regardless of order. User-drawn
    // custom solid walls rasterize last so they are not erased by preset openings.
    const baseSolids = floorplan.walls.filter(wall => !wall.id.startsWith('custom-') && wall.material !== 'open_doorway');
    const baseOpenings = floorplan.walls.filter(wall => !wall.id.startsWith('custom-') && wall.material === 'open_doorway');
    const customSolids = floorplan.walls.filter(wall => wall.id.startsWith('custom-') && wall.material !== 'open_doorway');
    for (const wall of baseSolids) this.rasterize(wall, floorplan, freqGhz, dx, dy);
    for (const opening of baseOpenings) {
      if (opening.thicknessCm !== undefined && (!Number.isFinite(opening.thicknessCm) || opening.thicknessCm < 0)) {
        throw new RangeError('Wall thickness must be non-negative finite centimetres');
      }
      let thicknessM = (opening.thicknessCm ?? 0) / 100;
      for (const wall of baseSolids) {
        if (this.segmentsOverlap(opening, wall)) {
          thicknessM = Math.max(thicknessM, (wall.thicknessCm ?? getMaterialMeta(wall.material).defaultThicknessCm) / 100);
        }
      }
      this.rasterize(opening, floorplan, freqGhz, dx, dy, thicknessM);
    }
    for (const wall of customSolids) this.rasterize(wall, floorplan, freqGhz, dx, dy);
    for (let y = 0; y < this.height; y += 1) {
      for (let x = 0; x < this.width; x += 1) {
        const edgeDistance = Math.min(x, y, this.width - 1 - x, this.height - 1 - y);
        if (edgeDistance < SPONGE_CELLS) {
          this.damping[y * this.width + x] *= 1 - 0.3 * (1 - edgeDistance / SPONGE_CELLS) ** 2;
        }
      }
    }
    this.sources = [];
    for (const node of nodes) {
      const { x, y } = node.position;
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > floorplan.widthM || y > floorplan.heightM) continue;
      const cellX = Math.max(1, Math.min(this.width - 2, Math.floor(x / dx)));
      const cellY = Math.max(1, Math.min(this.height - 2, Math.floor(y / dy)));
      const index = cellY * this.width + cellX;
      if (!this.sources.includes(index)) this.sources.push(index);
    }
  }

  /** Always access the current buffer here; stepping rotates three reusable arrays. */
  get field(): Float32Array {
    return this.current;
  }

  private segmentsOverlap(a: WallSegment, b: WallSegment): boolean {
    const vx = b.end.x - b.start.x;
    const vy = b.end.y - b.start.y;
    const length = Math.hypot(vx, vy);
    if (length === 0) return false;
    const tolerance = Math.max(0.001, (b.thicknessCm ?? getMaterialMeta(b.material).defaultThicknessCm) / 200);
    for (const point of [a.start, a.end]) {
      if (Math.abs((point.x - b.start.x) * vy - (point.y - b.start.y) * vx) / length > tolerance) return false;
    }
    const t0 = ((a.start.x - b.start.x) * vx + (a.start.y - b.start.y) * vy) / length ** 2;
    const t1 = ((a.end.x - b.start.x) * vx + (a.end.y - b.start.y) * vy) / length ** 2;
    return Math.max(t0, t1) >= 0 && Math.min(t0, t1) <= 1;
  }

  private rasterize(wall: WallSegment, plan: Floorplan, freq: FreqBandGhz, dx: number, dy: number, openingThicknessM?: number): void {
    const { start, end } = wall;
    if (![start.x, start.y, end.x, end.y].every(Number.isFinite)) throw new RangeError('Wall coordinates must be finite');
    const thicknessM = openingThicknessM ?? (wall.thicknessCm ?? getMaterialMeta(wall.material).defaultThicknessCm) / 100;
    if (!Number.isFinite(thicknessM) || thicknessM < 0) throw new RangeError('Wall thickness must be non-negative finite centimetres');
    const vx = end.x - start.x;
    const vy = end.y - start.y;
    const lengthSquared = vx * vx + vy * vy;
    const length = Math.sqrt(lengthSquared);
    // Project half a cell onto the wall normal to keep sub-cell walls visible.
    const cellHalfWidth = length > 0 ? (Math.abs(vy) * dx + Math.abs(vx) * dy) / (2 * length) : Math.min(dx, dy) / 2;
    const radius = Math.max(thicknessM / 2, cellHalfWidth);
    const minX = Math.max(0, Math.floor((Math.min(start.x, end.x) - radius) / plan.widthM * this.width));
    const maxX = Math.min(this.width - 1, Math.floor((Math.max(start.x, end.x) + radius) / dx));
    const minY = Math.max(0, Math.floor((Math.min(start.y, end.y) - radius) / dy));
    const maxY = Math.min(this.height - 1, Math.floor((Math.max(start.y, end.y) + radius) / dy));
    const params = getFdtdCellParams(wall.material, freq);
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const px = (x + 0.5) * dx;
        const py = (y + 0.5) * dy;
        const t = lengthSquared > 0 ? Math.max(0, Math.min(1, ((px - start.x) * vx + (py - start.y) * vy) / lengthSquared)) : 0;
        if (Math.hypot(px - start.x - t * vx, py - start.y - t * vy) > radius + 1e-9) continue;
        const index = y * this.width + x;
        if (wall.material === 'open_doorway') {
          this.slowness[index] = 1;
          this.damping[index] = 1;
        } else {
          this.slowness[index] = Math.max(this.slowness[index], params.slowness);
          this.damping[index] = Math.min(this.damping[index], params.damping);
        }
      }
    }
  }

  step(steps: number): void {
    if (!Number.isInteger(steps) || steps < 0) throw new RangeError('steps must be a non-negative integer');
    const width = this.width;
    for (let step = 0; step < steps; step += 1) {
      // Public buffers can be inspected or seeded by callers; contain invalid writes.
      for (let i = 0; i < this.current.length; i += 1) this.current[i] = boundedField(this.current[i]);
      this.next.fill(0);
      for (let y = 1; y < this.height - 1; y += 1) {
        for (let x = 1; x < width - 1; x += 1) {
          const i = y * width + x;
          const center = this.current[i];
          const laplacian = this.xCoefficient * (this.current[i - 1] + this.current[i + 1] - 2 * center)
            + this.yCoefficient * (this.current[i - width] + this.current[i + width] - 2 * center);
          const slowness = Math.max(1, this.slowness[i]);
          const damping = 1 - Math.max(0, Math.min(1, this.damping[i]));
          this.next[i] = boundedField((2 * center - (1 - damping) * this.previous[i] + laplacian / (slowness * slowness)) / (1 + damping));
        }
      }
      this.time += 1;
      const excitation = 0.35 * Math.sin(this.time * 0.22) * Math.min(1, this.time / 20);
      for (const index of this.sources) this.next[index] = excitation;
      const reusable = this.previous;
      this.previous = this.current;
      this.current = this.next;
      this.next = reusable;
    }
  }

  renderCompositeToRgba(target: Uint8ClampedArray, coverageGrid: CoverageGrid, options: CompositeRenderOptions): void {
    renderCompositeToRgba(target, coverageGrid, { ...options, width: this.width, height: this.height, field: this.field });
  }
}

/** Writes RGBA bytes only. The caller owns Canvas/ImageData/Three.js integration. */
export function renderCompositeToRgba(target: Uint8ClampedArray, coverageGrid: CoverageGrid, options: CompositeRenderOptions): void {
  const cols = positiveDimension(coverageGrid.cols, 'coverage cols');
  const rows = positiveDimension(coverageGrid.rows, 'coverage rows');
  const width = positiveDimension(options.width ?? cols, 'render width');
  const height = positiveDimension(options.height ?? rows, 'render height');
  if (target.length !== width * height * 4) throw new RangeError('RGBA target must have width * height * 4 entries');
  if (coverageGrid.rssiDbm.length !== cols * rows || coverageGrid.mbps.length !== cols * rows) {
    throw new RangeError('Coverage arrays must match cols * rows');
  }
  if (!['waves', 'heatmap', 'hybrid'].includes(options.mode)) throw new RangeError('Unknown render mode');
  if (options.mode !== 'heatmap' && options.field?.length !== width * height) {
    throw new RangeError('Wave rendering requires a field matching render dimensions');
  }
  const gain = options.waveGain ?? 2;
  if (!Number.isFinite(gain) || gain < 0) throw new RangeError('waveGain must be finite and non-negative');
  for (let y = 0; y < height; y += 1) {
    const row = Math.min(rows - 1, Math.floor((y + 0.5) * rows / height));
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      const column = Math.min(cols - 1, Math.floor((x + 0.5) * cols / width));
      const rssi = coverageGrid.rssiDbm[row * cols + column];
      const strength = Number.isFinite(rssi) ? Math.max(0, Math.min(1, (rssi + 90) / 45)) : 0;
      const wave = Math.max(-1, Math.min(1, boundedField(options.field?.[i] ?? 0) * gain));
      const red = 230 * (1 - strength) + 35 * strength;
      const green = 45 * (1 - strength) + 200 * strength;
      const blue = 55 + 65 * strength;
      const waveRed = 15 + 220 * Math.max(0, wave);
      const waveGreen = 22 + 170 * Math.abs(wave);
      const waveBlue = 32 + 220 * Math.max(0, -wave);
      const waveMix = options.mode === 'waves' ? 1 : options.mode === 'hybrid' ? 0.45 : 0;
      target[i * 4] = red * (1 - waveMix) + waveRed * waveMix;
      target[i * 4 + 1] = green * (1 - waveMix) + waveGreen * waveMix;
      target[i * 4 + 2] = blue * (1 - waveMix) + waveBlue * waveMix;
      target[i * 4 + 3] = 255;
    }
  }
}

export type WallMaterial = 'concrete_rcc' | 'brick' | 'plasterboard' | 'glass' | 'wood_door' | 'metal' | 'open_doorway';
export type FreqBandGhz = 2.4 | 5 | 6;

export interface MaterialMeta {
  readonly label: string;
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly defaultThicknessCm: number;
  readonly calibratedLossDb: Readonly<Record<FreqBandGhz, number>>;
}

// Dielectric coefficients use the supplied ITU-R P.2040-3 Table 3 values.
// RCC uses concrete coefficients; wood_door uses wood. Neither models rebar.
// calibratedLossDb is a separate illustrative apartment calibration requested
// by the specification, NOT a slab-transmission result derived from ITU values.
// Metal is an idealized 30 dB shield; open_doorway is air, not a Table 3 solid.
const MATERIALS: Readonly<Record<WallMaterial, MaterialMeta>> = Object.freeze({
  concrete_rcc: meta('RCC / Mivan concrete', 5.24, 0, 0.0462, 0.7822, 15, [11.5, 19.5, 22.5]),
  brick: meta('Red brick', 3.91, 0, 0.0238, 0.16, 23, [6.5, 11.5, 13.5]),
  plasterboard: meta('Plasterboard', 2.73, 0, 0.0085, 0.9395, 1.25, [2, 3, 3.6]),
  glass: meta('Plain glass', 6.31, 0, 0.0036, 1.3394, 0.6, [2.5, 3.1, 3.3]),
  wood_door: meta('Wooden door', 1.99, 0, 0.0047, 1.0718, 4, [4.2, 5.2, 5.6]),
  metal: meta('Metal shielding', 1, 0, 1e7, 0, 0.2, [30, 30, 30]),
  open_doorway: meta('Open doorway', 1, 0, 0, 0, 15, [0, 0, 0]),
});

function meta(label: string, a: number, b: number, c: number, d: number, defaultThicknessCm: number, losses: [number, number, number]): MaterialMeta {
  return Object.freeze({ label, a, b, c, d, defaultThicknessCm,
    calibratedLossDb: Object.freeze({ 2.4: losses[0], 5: losses[1], 6: losses[2] }),
  });
}

export function getMaterialMeta(material: WallMaterial): MaterialMeta {
  if (!Object.hasOwn(MATERIALS, material)) throw new RangeError(`Unknown wall material: ${material}`);
  return MATERIALS[material];
}

function validateBand(freqGhz: FreqBandGhz): void {
  if (freqGhz !== 2.4 && freqGhz !== 5 && freqGhz !== 6) throw new RangeError('Frequency must be 2.4, 5 or 6 GHz');
}

export function getWallLossDb(material: WallMaterial, freqGhz: FreqBandGhz, thicknessCm?: number): number {
  validateBand(freqGhz);
  const data = getMaterialMeta(material);
  const thickness = thicknessCm ?? data.defaultThicknessCm;
  if (!Number.isFinite(thickness) || thickness <= 0) throw new RangeError('Wall thickness must be finite and positive');
  // Linear empirical thickness scaling; metal stays a fixed shield, air is clear.
  const loss = data.calibratedLossDb[freqGhz] * (material === 'metal' ? 1 : thickness / data.defaultThicknessCm);
  if (!Number.isFinite(loss)) throw new RangeError('Wall loss exceeds numeric range');
  return loss;
}

export function getFdtdCellParams(material: WallMaterial, freqGhz: FreqBandGhz): { slowness: number; damping: number } {
  validateBand(freqGhz);
  const data = getMaterialMeta(material);
  const epsR = data.a * freqGhz ** data.b;
  const sigma = data.c * freqGhz ** data.d;
  // Relative speed follows dielectric permittivity. Per-step damping compresses
  // conductivity into a visible, stable scalar-wave range, not calibrated dBm.
  return { slowness: Math.sqrt(epsR), damping: Math.exp(-Math.min(2.5, sigma * 0.25)) };
}

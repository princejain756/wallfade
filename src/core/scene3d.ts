import { getMaterialMeta } from './materials';
import type { BackhaulStatus, Point2D, WallMaterial, WallSegment } from './types';

/**
 * Pure-math geometry helpers for the 3D apartment cutaway.
 * Plan coordinates (x, y) map to Three.js world (x, z) with +Y pointing up,
 * so a wall's yawRad is the rotation about +Y that aligns a box whose length
 * runs along local +X with the wall segment.
 */
export const WALL_HEIGHT_CUTAWAY = 1.45;
export const WALL_HEIGHT_FULL = 2.4;
export const DOORWAY_THRESHOLD_HEIGHT = 0.04;

export type WallHeightMode = 'cutaway' | 'full';

export interface WallVisualSpec {
  colorHex: string;
  topCapHex: string;
  opacity: number;
  isMetal: boolean;
}

export interface WallTransform {
  id: string;
  material: WallMaterial;
  lengthM: number;
  centerX: number;
  centerZ: number;
  yawRad: number;
  thicknessM: number;
  heightM: number;
  colorHex: string;
  topCapHex: string;
  opacity: number;
  isMetal: boolean;
  isDoorway: boolean;
}

export interface BackhaulBeam {
  start: Point2D;
  end: Point2D;
  lengthM: number;
  midpoint: Point2D;
  colorHex: string;
}

const WALL_VISUALS: Readonly<Record<WallMaterial, WallVisualSpec>> = {
  concrete_rcc: { colorHex: '#64748B', topCapHex: '#1E293B', opacity: 1, isMetal: false },
  brick: { colorHex: '#B45309', topCapHex: '#7C2D12', opacity: 1, isMetal: false },
  plasterboard: { colorHex: '#E2E8F0', topCapHex: '#CBD5E1', opacity: 1, isMetal: false },
  glass: { colorHex: '#22D3EE', topCapHex: '#67E8F9', opacity: 0.42, isMetal: false },
  wood_door: { colorHex: '#D97706', topCapHex: '#92400E', opacity: 1, isMetal: false },
  metal: { colorHex: '#334155', topCapHex: '#0F172A', opacity: 1, isMetal: true },
  open_doorway: { colorHex: '#94A3B8', topCapHex: '#94A3B8', opacity: 0.65, isMetal: false },
};

const BACKHAUL_COLORS: Readonly<Record<BackhaulStatus, string>> = {
  healthy: '#059669',
  degraded: '#d97706',
  choked: '#dc2626',
};

export function wallVisualSpec(material: WallMaterial): WallVisualSpec {
  return WALL_VISUALS[material];
}

export function computeWallTransforms(walls: WallSegment[], heightMode: WallHeightMode): WallTransform[] {
  if (heightMode !== 'cutaway' && heightMode !== 'full') throw new RangeError(`Unknown wall height mode: ${heightMode}`);
  const wallHeight = heightMode === 'cutaway' ? WALL_HEIGHT_CUTAWAY : WALL_HEIGHT_FULL;
  return walls.map((wall) => {
    const dx = wall.end.x - wall.start.x;
    const dz = wall.end.y - wall.start.y;
    const lengthM = Math.hypot(dx, dz);
    const visual = wallVisualSpec(wall.material);
    const thicknessM = (wall.thicknessCm ?? getMaterialMeta(wall.material).defaultThicknessCm) / 100;
    const yawRad = lengthM > 0 ? Math.atan2(-dz, dx) : 0;
    const isDoorway = wall.material === 'open_doorway';
    return {
      id: wall.id,
      material: wall.material,
      lengthM,
      centerX: (wall.start.x + wall.end.x) / 2,
      centerZ: (wall.start.y + wall.end.y) / 2,
      yawRad,
      thicknessM,
      heightM: isDoorway ? DOORWAY_THRESHOLD_HEIGHT : wallHeight,
      colorHex: visual.colorHex,
      topCapHex: visual.topCapHex,
      opacity: visual.opacity,
      isMetal: visual.isMetal,
      isDoorway,
    };
  });
}

export function computeBackhaulBeam(primary: Point2D, satellite: Point2D, status: BackhaulStatus): BackhaulBeam {
  const dx = satellite.x - primary.x;
  const dy = satellite.y - primary.y;
  return {
    start: { x: primary.x, y: primary.y },
    end: { x: satellite.x, y: satellite.y },
    lengthM: Math.hypot(dx, dy),
    midpoint: { x: (primary.x + satellite.x) / 2, y: (primary.y + satellite.y) / 2 },
    colorHex: BACKHAUL_COLORS[status],
  };
}

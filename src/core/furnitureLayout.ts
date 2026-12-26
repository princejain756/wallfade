export type FurnitureAssetKey =
  | 'router_wifi6e'
  | 'sofa_modern'
  | 'bed_queen'
  | 'wfh_desk'
  | 'kitchen_counter'
  | 'tv_console';

export interface FurniturePlacement {
  id: string;
  asset: FurnitureAssetKey;
  x: number;
  z: number;
  rotY: number;
  scale?: number;
}

const PRESET_FURNITURE: Readonly<Record<string, ReadonlyArray<FurniturePlacement>>> = {
  'mivan-2bhk': [
    { id: 'living-tv', asset: 'tv_console', x: 6.4, z: 0.42, rotY: 0 },
    { id: 'living-sofa', asset: 'sofa_modern', x: 6.4, z: 2.45, rotY: Math.PI },
    { id: 'kitchen-unit', asset: 'kitchen_counter', x: 0.92, z: 6.1, rotY: Math.PI / 2 },
    { id: 'master-bed', asset: 'bed_queen', x: 4.3, z: 7.25, rotY: Math.PI },
    { id: 'study-desk', asset: 'wfh_desk', x: 8.6, z: 7.45, rotY: Math.PI },
  ],
  'concrete-3bhk': [
    { id: 'living-sofa', asset: 'sofa_modern', x: 1.9, z: 2.35, rotY: Math.PI },
    { id: 'living-tv', asset: 'tv_console', x: 1.9, z: 0.42, rotY: 0 },
    { id: 'kitchen-unit', asset: 'kitchen_counter', x: 6.8, z: 0.92, rotY: 0, scale: 0.80 },
    { id: 'bed-1', asset: 'bed_queen', x: 2.25, z: 8.5, rotY: Math.PI },
    { id: 'bed-2', asset: 'bed_queen', x: 6.75, z: 8.5, rotY: Math.PI },
    { id: 'bed-3-desk', asset: 'wfh_desk', x: 11.4, z: 8.6, rotY: Math.PI },
  ],
  'open-loft': [
    { id: 'loft-tv', asset: 'tv_console', x: 3.0, z: 0.42, rotY: 0 },
    { id: 'loft-sofa', asset: 'sofa_modern', x: 3.0, z: 2.4, rotY: Math.PI },
    { id: 'loft-desk', asset: 'wfh_desk', x: 8.1, z: 1.85, rotY: -Math.PI / 2 },
    { id: 'loft-bed', asset: 'bed_queen', x: 2.2, z: 6.2, rotY: Math.PI },
    { id: 'loft-kitchen', asset: 'kitchen_counter', x: 8.55, z: 6.0, rotY: -Math.PI / 2, scale: 0.84 },
  ],
};

export function getFurnitureForPreset(presetId: string): FurniturePlacement[] {
  return Object.hasOwn(PRESET_FURNITURE, presetId) ? [...PRESET_FURNITURE[presetId]] : [];
}

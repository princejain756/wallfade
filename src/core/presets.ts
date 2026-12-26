import type { Floorplan, Point2D, RoomZone, WallMaterial, WallSegment } from './types';

const point = (x: number, y: number): Point2D => ({ x, y });
const wall = (id: string, x1: number, y1: number, x2: number, y2: number,
  material: WallMaterial = 'concrete_rcc'): WallSegment => ({
  id, start: point(x1, y1), end: point(x2, y2), material,
});
const room = (id: string, name: string, x: number, y: number, width: number, height: number): RoomZone => ({
  id, name,
  polygon: [point(x, y), point(x + width, y), point(x + width, y + height), point(x, y + height)],
  // Synthetic seated-use probes at room centres, not measured survey locations.
  samplePoint: point(x + width / 2, y + height / 2),
});
const perimeter = (width: number, height: number): WallSegment[] => [
  wall('outer-north', 0, 0, width, 0), wall('outer-east', width, 0, width, height),
  wall('outer-south', width, height, 0, height), wall('outer-west', 0, height, 0, 0),
];

/** Synthetic metre-based layouts. Door segments replace, rather than overlap, solid walls. */
export const PRESETS: Floorplan[] = [
  {
    id: 'mivan-2bhk', name: 'Indian Mivan 2BHK', widthM: 10.5, heightM: 8.5,
    description: 'Synthetic 10.5 m × 8.5 m apartment with 15 cm monolithic RCC partitions, a foyer fibre ONT and two rear work/sleep rooms.',
    walls: [
      ...perimeter(10.5, 8.5),
      wall('foyer-east-north', 2.4, 0, 2.4, 2.4),
      wall('foyer-door', 2.4, 2.4, 2.4, 3.3, 'open_doorway'),
      wall('kitchen-east-north', 2.4, 3.3, 2.4, 4.2),
      wall('kitchen-door', 2.4, 4.2, 2.4, 5.1, 'open_doorway'),
      wall('kitchen-east-south', 2.4, 5.1, 2.4, 8.5),
      wall('foyer-kitchen', 0, 3.7, 2.4, 3.7),
      wall('living-hall-west', 2.4, 3.7, 8.0, 3.7),
      wall('living-hall-door', 8.0, 3.7, 9.0, 3.7, 'open_doorway'),
      wall('living-hall-east', 9.0, 3.7, 10.5, 3.7),
      wall('master-north-west', 2.4, 5.1, 4.8, 5.1),
      wall('master-door', 4.8, 5.1, 5.7, 5.1, 'wood_door'),
      wall('bedroom-north', 5.7, 5.1, 7.0, 5.1),
      wall('study-door', 7.0, 5.1, 7.9, 5.1, 'wood_door'),
      wall('study-north-east', 7.9, 5.1, 10.5, 5.1),
      wall('bedroom-divider', 6.2, 5.1, 6.2, 8.5),
    ],
    rooms: [
      room('foyer', 'Foyer', 0, 0, 2.4, 3.7),
      room('living', 'Living Room', 2.4, 0, 8.1, 3.7),
      room('kitchen', 'Kitchen', 0, 3.7, 2.4, 4.8),
      room('hallway', 'Hallway', 2.4, 3.7, 8.1, 1.4),
      room('master', 'Master Bedroom', 2.4, 5.1, 3.8, 3.4),
      room('study', 'WFH Study', 6.2, 5.1, 4.3, 3.4),
    ],
    sockets: [
      { id: 'foyer-ont', label: 'Foyer Fiber ONT', position: point(0.18, 0.7) },
      { id: 'living-tv', label: 'Living TV Console', position: point(5.15, 0.18) },
      { id: 'living-sideboard', label: 'Living Sideboard Socket', position: point(4.8, 3.52) },
      { id: 'hallway-arch', label: 'Hallway Arch Socket', position: point(2.58, 4.0) },
      { id: 'master-bedside', label: 'Master Bedside Socket', position: point(6.02, 7.1) },
      { id: 'study-desk', label: 'WFH Desk Socket', position: point(10.32, 7.0) },
    ],
    defaultRouter: { id: 'primary', position: point(0.18, 0.7) },
  },
  {
    id: 'concrete-3bhk', name: '3BHK Concrete Corner-Wall Trap', widthM: 13.5, heightM: 10,
    description: 'Synthetic 13.5 m × 10 m RCC apartment with a 1.7 m corridor, a metal lift shaft and three bedrooms. Bedroom 3 has power but poor foyer wireless backhaul.',
    walls: [
      ...perimeter(13.5, 10),
      wall('living-kitchen', 5, 0, 5, 3.5), wall('kitchen-utility', 8.6, 0, 8.6, 3.5),
      wall('living-south-west', 0, 3.5, 1.4, 3.5),
      wall('living-door', 1.4, 3.5, 2.4, 3.5, 'open_doorway'),
      wall('top-south-middle', 2.4, 3.5, 6.1, 3.5),
      wall('kitchen-door', 6.1, 3.5, 7.0, 3.5, 'open_doorway'),
      wall('top-south-east', 7.0, 3.5, 13.5, 3.5),
      wall('bedroom-north-west', 0, 5.2, 3.0, 5.2),
      wall('bedroom-1-door', 3.0, 5.2, 4.0, 5.2, 'open_doorway'),
      wall('bedroom-north-middle', 4.0, 5.2, 7.1, 5.2),
      wall('bedroom-2-door', 7.1, 5.2, 8.1, 5.2, 'open_doorway'),
      wall('bedroom-north-right', 8.1, 5.2, 9.7, 5.2),
      wall('bedroom-3-door', 9.7, 5.2, 10.7, 5.2, 'open_doorway'),
      wall('bedroom-north-east', 10.7, 5.2, 13.5, 5.2),
      wall('bedroom-1-divider', 4.5, 5.2, 4.5, 10),
      wall('bedroom-2-divider', 9.0, 5.2, 9.0, 10),
      wall('lift-north', 4.0, 0.2, 4.8, 0.2, 'metal'),
      wall('lift-east', 4.8, 0.2, 4.8, 2.0, 'metal'),
      wall('lift-south', 4.8, 2.0, 4.0, 2.0, 'metal'),
      wall('lift-west', 4.0, 2.0, 4.0, 0.2, 'metal'),
    ],
    rooms: [
      room('living', 'Living Room / Foyer', 0, 0, 5, 3.5),
      room('kitchen', 'Kitchen', 5, 0, 3.6, 3.5),
      room('utility', 'Utility', 8.6, 0, 4.9, 3.5),
      room('hallway', 'Long Hallway', 0, 3.5, 13.5, 1.7),
      room('bedroom-1', 'Bedroom 1', 0, 5.2, 4.5, 4.8),
      room('bedroom-2', 'Bedroom 2', 4.5, 5.2, 4.5, 4.8),
      room('bedroom-3', 'Bedroom 3', 9, 5.2, 4.5, 4.8),
    ],
    sockets: [
      { id: 'living-ont', label: 'Foyer Fiber ONT', position: point(0.18, 0.7) },
      { id: 'hallway-west', label: 'Hallway Entry Socket', position: point(2.6, 3.68) },
      { id: 'hallway-east', label: 'Hallway Arch Socket', position: point(8.85, 5.02) },
      { id: 'bedroom-1', label: 'Bedroom 1 Bedside Socket', position: point(0.18, 8.8) },
      { id: 'bedroom-2', label: 'Bedroom 2 Desk Socket', position: point(8.82, 8.8) },
      { id: 'bedroom-3', label: 'Bedroom 3 Rear Desk Socket', position: point(13.32, 9.3) },
    ],
    defaultRouter: { id: 'primary', position: point(0.18, 0.7) },
  },
  {
    id: 'open-loft', name: 'Open Studio / Drywall Baseline', widthM: 9.5, heightM: 7.5,
    description: 'Synthetic 9.5 m × 7.5 m open loft with lightweight plasterboard and glass partitions; a clean negative control.',
    walls: [
      ...perimeter(9.5, 7.5),
      wall('study-screen', 6, 0, 6, 2.8, 'glass'),
      wall('study-opening', 6, 2.8, 6, 3.8, 'open_doorway'),
      wall('sleep-screen', 0, 4.5, 3.5, 4.5, 'plasterboard'),
      wall('sleep-opening', 3.5, 4.5, 4.5, 4.5, 'open_doorway'),
    ],
    rooms: [
      room('living', 'Living / Dining', 0, 0, 6, 4.5),
      room('study', 'Glass Study', 6, 0, 3.5, 3.8),
      room('sleep', 'Sleeping Area', 0, 4.5, 4.5, 3),
      room('kitchen', 'Open Kitchen', 4.5, 4.5, 5, 3),
    ],
    sockets: [
      { id: 'loft-ont', label: 'Entry Fiber ONT', position: point(0.18, 0.8) },
      { id: 'loft-tv', label: 'Living TV Console', position: point(4.8, 0.18) },
      { id: 'loft-desk', label: 'Study Desk Socket', position: point(9.32, 2) },
      { id: 'loft-kitchen', label: 'Kitchen Counter Socket', position: point(6, 7.32) },
    ],
    defaultRouter: { id: 'primary', position: point(0.18, 0.8) },
  },
];

export const CUSTOM_FLAT_ID = 'custom-flat';
export const CUSTOM_WIDTH_MIN = 5;
export const CUSTOM_WIDTH_MAX = 20;
export const CUSTOM_HEIGHT_MIN = 4;
export const CUSTOM_HEIGHT_MAX = 16;

export function buildCustomFlat(widthM = 10, heightM = 8): Floorplan {
  const w = Math.round(Math.min(CUSTOM_WIDTH_MAX, Math.max(CUSTOM_WIDTH_MIN, Number.isFinite(widthM) ? widthM : 10)) * 2) / 2;
  const h = Math.round(Math.min(CUSTOM_HEIGHT_MAX, Math.max(CUSTOM_HEIGHT_MIN, Number.isFinite(heightM) ? heightM : 8)) * 2) / 2;
  const entryY = Math.min(0.7, h * 0.25);
  return {
    id: CUSTOM_FLAT_ID,
    name: 'Custom Blank Flat',
    widthM: w,
    heightM: h,
    description: `Custom ${w} m × ${h} m blank floorplan. Upload a brochure PNG/JPG in 2D Studio to auto-trace walls, or draw partitions and add powered sockets manually.`,
    walls: perimeter(w, h),
    rooms: [
      room('nw', 'Zone NW', 0, 0, w / 2, h / 2),
      room('ne', 'Zone NE', w / 2, 0, w / 2, h / 2),
      room('sw', 'Zone SW', 0, h / 2, w / 2, h / 2),
      room('se', 'Zone SE', w / 2, h / 2, w / 2, h / 2),
    ],
    sockets: [
      { id: 'custom-entry', label: 'Entry Wall Socket', position: point(0.18, entryY) },
      { id: 'custom-north', label: 'North Wall Socket', position: point(w / 2, 0.18) },
      { id: 'custom-east', label: 'East Wall Socket', position: point(w - 0.18, h / 2) },
      { id: 'custom-south', label: 'South Wall Socket', position: point(w / 2, h - 0.18) },
    ],
    defaultRouter: { id: 'primary', position: point(0.18, entryY) },
  };
}

export function getPreset(id: string): Floorplan {
  if (id === CUSTOM_FLAT_ID) return buildCustomFlat();
  const preset = PRESETS.find((candidate) => candidate.id === id);
  if (!preset) throw new Error(`Unknown preset: ${id}`);
  return preset;
}

import { getMaterialMeta } from '../core/materials';
import { optimizeDualMeshPair, optimizeSingleRouter } from '../core/optimizer';
import type { CoverageMetrics, RoomMetric } from '../core/optimizer';
import {
  CUSTOM_FLAT_ID, CUSTOM_HEIGHT_MAX, CUSTOM_HEIGHT_MIN, CUSTOM_WIDTH_MAX, CUSTOM_WIDTH_MIN,
  buildCustomFlat, getPreset,
} from '../core/presets';
import { evaluateCoverageGrid, rssiToMbps, traceRayBudget } from '../core/rfEngine';
import type {
  BackhaulLink, BackhaulStatus, CoverageGrid, Floorplan, FreqBandGhz, Point2D, PowerSocket,
  QualityBand, RayBudget, RouterNode, WallHit, WallMaterial, WallSegment,
} from '../core/types';

export const MAX_CUSTOM_WALLS = 64;
export const MAX_CUSTOM_SOCKETS = 12;
export const MIN_CUSTOM_WALL_LENGTH_M = 0.25;
export const MIN_NODE_SEPARATION_M = 0.15;

export type DisplayMode = 'hybrid' | 'heatmap' | 'waves';
export type ToolMode = 'drag' | 'paint' | 'socket';
export type OptimizerMode = 'single' | 'mesh';
export type BackhaulMode = 'wireless' | 'wired';

export const PRESET_OPTIONS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'mivan-2bhk', label: 'Mivan 2BHK' },
  { id: 'concrete-3bhk', label: '3BHK Trap' },
  { id: 'open-loft', label: 'Open Loft' },
  { id: CUSTOM_FLAT_ID, label: 'Custom Flat' },
];

export const BAND_OPTIONS: ReadonlyArray<{ value: FreqBandGhz; label: string }> = [
  { value: 2.4, label: '2.4 GHz' },
  { value: 5, label: '5 GHz' },
  { value: 6, label: '6 GHz' },
];

export const DISPLAY_OPTIONS: ReadonlyArray<{ value: DisplayMode; label: string }> = [
  { value: 'hybrid', label: 'Hybrid Waves' },
  { value: 'heatmap', label: 'dBm Heatmap' },
  { value: 'waves', label: 'Wavefronts' },
];

export interface WallHistoryEntry {
  wallOverrides: Record<string, WallMaterial>;
  customWalls: WallSegment[];
}

export interface PlacementSnapshot {
  primary: Point2D;
  satellite: Point2D | null;
  meshEnabled: boolean;
}

export interface OptimizerSnapshot {
  mode: OptimizerMode;
  band: FreqBandGhz;
  beforePlacement: PlacementSnapshot;
  afterPlacement: PlacementSnapshot;
  before: CoverageMetrics;
  after: CoverageMetrics;
  beforeWorstRoomId: string;
  afterWorstRoomId: string;
  bestSocketId: string;
  satelliteSocketId?: string;
  bestSocketLabel: string;
  satelliteSocketLabel?: string;
  recommendation: string;
  backhaulMode?: BackhaulMode;
}

export interface StudioState {
  presetId: string;
  band: FreqBandGhz;
  displayMode: DisplayMode;
  playing: boolean;
  meshEnabled: boolean;
  backhaulMode: BackhaulMode;
  primary: Point2D;
  satellite: Point2D | null;
  wallOverrides: Record<string, WallMaterial>;
  customWalls: WallSegment[];
  wallHistory: WallHistoryEntry[];
  customWallSeq: number;
  customWidthM: number;
  customHeightM: number;
  customSockets: PowerSocket[];
  customSocketSeq: number;
  toolMode: ToolMode;
  paintMaterial: WallMaterial;
  selectedRoomId: string | null;
  calibrationByRoom: Record<string, string>;
  calibrationByBand: Partial<Record<FreqBandGhz, Record<string, string>>>;
  optimizer: OptimizerSnapshot | null;
  comparingBefore: boolean;
}

export interface StudioMeasurement {
  metrics: CoverageMetrics;
  coverage: CoverageGrid;
}

export interface ServingRay {
  point: Point2D;
  nodeId: string;
  nodePosition: Point2D;
  budget: RayBudget;
  deliveredMbps: number;
}

export interface MeshBackhaulInfo {
  rssiDbm: number;
  linkMbps: number;
  capacityMbps: number;
  status: BackhaulStatus;
  mode: BackhaulMode;
  distanceM: number;
  hitsRcc: boolean;
  hitWalls: WallHit[];
}

export interface CalibrationResidual {
  measuredDbm: number;
  predictedDbm: number;
  deltaDb: number;
}

export const WALL_MATERIALS: ReadonlyArray<{ value: WallMaterial; label: string; short: string }> = [
  { value: 'concrete_rcc', label: 'RCC Concrete', short: 'RCC' },
  { value: 'brick', label: 'Brick', short: 'Brick' },
  { value: 'plasterboard', label: 'Drywall', short: 'Drywall' },
  { value: 'glass', label: 'Glass', short: 'Glass' },
  { value: 'wood_door', label: 'Wood Door', short: 'Wood' },
  { value: 'metal', label: 'Metal', short: 'Metal' },
  { value: 'open_doorway', label: 'Open Doorway', short: 'Open' },
];

export function materialShortName(material: WallMaterial): string {
  return WALL_MATERIALS.find((entry) => entry.value === material)?.label ?? material;
}

export function wallThicknessCm(wall: WallSegment): number {
  return wall.thicknessCm ?? getMaterialMeta(wall.material).defaultThicknessCm;
}

export function qualityLabel(band: QualityBand): string {
  return band === 'strong' ? 'Strong' : band === 'fair' ? 'Fair' : band === 'weak' ? 'Weak' : 'Dead';
}

export function createStudioState(presetId = 'mivan-2bhk'): StudioState {
  const preset = getPreset(presetId);
  return {
    presetId,
    band: 5,
    displayMode: 'hybrid',
    playing: true,
    meshEnabled: false,
    backhaulMode: 'wireless',
    primary: { ...preset.defaultRouter.position },
    satellite: null,
    wallOverrides: {},
    customWalls: [],
    wallHistory: [],
    customWallSeq: 1,
    customWidthM: presetId === CUSTOM_FLAT_ID ? preset.widthM : 10,
    customHeightM: presetId === CUSTOM_FLAT_ID ? preset.heightM : 8,
    customSockets: [],
    customSocketSeq: 1,
    toolMode: 'drag',
    paintMaterial: 'concrete_rcc',
    selectedRoomId: null,
    calibrationByRoom: {},
    calibrationByBand: {},
    optimizer: null,
    comparingBefore: false,
  };
}

export function buildFloorplan(state: StudioState): Floorplan {
  const preset = state.presetId === CUSTOM_FLAT_ID
    ? buildCustomFlat(state.customWidthM, state.customHeightM)
    : getPreset(state.presetId);
  const walls: WallSegment[] = preset.walls.map((wall) => {
    const override = state.wallOverrides[wall.id];
    return override && override !== wall.material ? { ...wall, material: override } : wall;
  });
  if (state.customWalls.length > 0) walls.push(...state.customWalls.map((wall) => ({ ...wall })));
  const sockets: PowerSocket[] = [
    ...preset.sockets,
    ...state.customSockets.map((socket) => ({ ...socket, position: { ...socket.position } })),
  ];
  return { ...preset, walls, sockets };
}

export function buildNodes(state: StudioState): RouterNode[] {
  const nodes: RouterNode[] = [{ id: 'primary', position: { ...state.primary } }];
  if (state.meshEnabled && state.satellite) {
    nodes.push({ id: 'satellite', position: { ...state.satellite }, parentId: 'primary', backhaulMode: state.backhaulMode });
  }
  return nodes;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clampToPlan(point: Point2D, floorplan: Floorplan): Point2D {
  const inset = 0.05;
  return {
    x: clamp(point.x, inset, floorplan.widthM - inset),
    y: clamp(point.y, inset, floorplan.heightM - inset),
  };
}

export function snapToPlan(point: Point2D, floorplan: Floorplan): Point2D {
  const step = 0.02;
  return clampToPlan({ x: Math.round(point.x / step) * step, y: Math.round(point.y / step) * step }, floorplan);
}

export function measureStudio(floorplan: Floorplan, nodes: RouterNode[], freqGhz: FreqBandGhz): StudioMeasurement {
  const coverage = evaluateCoverageGrid(floorplan, nodes, freqGhz, 12, 10);
  const capacities = new Map(coverage.backhaulLinks.map((link) => [link.nodeId, link.capacityMbps]));
  const rooms: RoomMetric[] = floorplan.rooms.map((room) => {
    let best: RoomMetric | undefined;
    for (const node of nodes) {
      const ray = traceRayBudget(node, room.samplePoint, floorplan.walls, freqGhz);
      const mbps = Math.min(ray.estimatedMbps, capacities.get(node.id) ?? Infinity);
      if (!best || mbps > best.mbps || (mbps === best.mbps && ray.finalRssiDbm > best.rssiDbm)) {
        best = { roomId: room.id, name: room.name, rssiDbm: ray.finalRssiDbm, mbps, nodeId: node.id };
      }
    }
    return best!;
  });
  let deadCells = 0;
  for (const rssi of coverage.rssiDbm) if (rssi < -80) deadCells += 1;
  const metrics: CoverageMetrics = {
    minRoomRssiDbm: Math.min(...rooms.map((room) => room.rssiDbm)),
    meanRoomMbps: rooms.reduce((sum, room) => sum + room.mbps, 0) / rooms.length,
    deadZoneRatio: deadCells / coverage.rssiDbm.length,
    rooms,
  };
  return { metrics, coverage };
}

export function getWorstRoom(metrics: CoverageMetrics): RoomMetric {
  return metrics.rooms.reduce((worst, room) => (room.rssiDbm < worst.rssiDbm ? room : worst), metrics.rooms[0]);
}

export function visualGridRows(floorplan: Floorplan, cols = 64): number {
  return Math.max(16, Math.round(cols * floorplan.heightM / floorplan.widthM));
}

export function servingRay(floorplan: Floorplan, nodes: RouterNode[], point: Point2D, freqGhz: FreqBandGhz): ServingRay {
  const links = evaluateCoverageGrid(floorplan, nodes, freqGhz, 1, 1).backhaulLinks;
  const capacities = new Map(links.map((link) => [link.nodeId, link.capacityMbps]));
  let best: ServingRay | undefined;
  for (const node of nodes) {
    const budget = traceRayBudget(node, point, floorplan.walls, freqGhz);
    const deliveredMbps = Math.min(budget.estimatedMbps, capacities.get(node.id) ?? Infinity);
    if (!best || deliveredMbps > best.deliveredMbps
      || (deliveredMbps === best.deliveredMbps && budget.finalRssiDbm > best.budget.finalRssiDbm)) {
      best = { point, nodeId: node.id, nodePosition: node.position, budget, deliveredMbps };
    }
  }
  return best!;
}

export function getMeshBackhaul(
  floorplan: Floorplan, primary: Point2D, satellite: Point2D, freqGhz: FreqBandGhz, mode: BackhaulMode,
): MeshBackhaulInfo {
  const forward = traceRayBudget({ id: 'primary', position: primary }, satellite, floorplan.walls, freqGhz);
  const reverse = traceRayBudget(
    { id: 'satellite', position: satellite, parentId: 'primary', backhaulMode: mode }, primary, floorplan.walls, freqGhz,
  );
  const rssiDbm = Math.min(forward.finalRssiDbm, reverse.finalRssiDbm);
  const linkMbps = rssiToMbps(rssiDbm, freqGhz);
  const status: BackhaulStatus = mode === 'wired' ? 'healthy' : rssiDbm < -68 ? 'choked' : rssiDbm < -60 ? 'degraded' : 'healthy';
  return {
    rssiDbm, linkMbps, capacityMbps: mode === 'wired' ? 1000 : linkMbps, status, mode,
    distanceM: forward.distanceM,
    hitsRcc: forward.hitWalls.some((hit) => hit.material === 'concrete_rcc'),
    hitWalls: forward.hitWalls,
  };
}

export function getLiveBackhaul(state: StudioState): MeshBackhaulInfo | null {
  if (!state.meshEnabled || !state.satellite) return null;
  return getMeshBackhaul(buildFloorplan(state), state.primary, state.satellite, state.band, state.backhaulMode);
}

export function getBackhaulLinks(state: StudioState): { link: BackhaulLink | null; capacityByNode: Map<string, number> } {
  const floorplan = buildFloorplan(state);
  const nodes = buildNodes(state);
  const coverage = evaluateCoverageGrid(floorplan, nodes, state.band, 2, 2);
  const link = coverage.backhaulLinks.find((entry) => entry.nodeId === 'satellite') ?? null;
  return { link, capacityByNode: new Map(coverage.backhaulLinks.map((entry) => [entry.nodeId, entry.capacityMbps])) };
}

export function switchPreset(state: StudioState, presetId: string): StudioState {
  if (presetId === state.presetId) return state;
  const fresh = createStudioState(presetId);
  return {
    ...fresh,
    band: state.band,
    displayMode: state.displayMode,
    playing: state.playing,
    toolMode: state.toolMode,
    paintMaterial: state.paintMaterial,
  };
}

export function setBand(state: StudioState, band: FreqBandGhz): StudioState {
  if (band === state.band) return state;
  const calibrationByBand = { ...state.calibrationByBand, [state.band]: { ...state.calibrationByRoom } };
  const calibrationByRoom = { ...(calibrationByBand[band] ?? {}) };
  return { ...state, band, calibrationByBand, calibrationByRoom, optimizer: null, comparingBefore: false };
}

export function setDisplayMode(state: StudioState, displayMode: DisplayMode): StudioState {
  return displayMode === state.displayMode ? state : { ...state, displayMode };
}

export function togglePlaying(state: StudioState): StudioState {
  return { ...state, playing: !state.playing };
}

export function setToolMode(state: StudioState, toolMode: ToolMode): StudioState {
  return toolMode === state.toolMode ? state : { ...state, toolMode };
}

export function setPaintMaterial(state: StudioState, paintMaterial: WallMaterial): StudioState {
  return paintMaterial === state.paintMaterial ? state : { ...state, paintMaterial };
}

export function setSelectedRoom(state: StudioState, selectedRoomId: string | null): StudioState {
  return selectedRoomId === state.selectedRoomId ? state : { ...state, selectedRoomId };
}

export function moveNode(state: StudioState, nodeId: 'primary' | 'satellite', position: Point2D): StudioState {
  if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) return state;
  if (nodeId === 'satellite' && (!state.meshEnabled || !state.satellite)) return state;
  const floorplan = buildFloorplan(state);
  const next = clampToPlan(position, floorplan);
  const current = nodeId === 'primary' ? state.primary : state.satellite!;
  if (Math.abs(next.x - current.x) < 1e-6 && Math.abs(next.y - current.y) < 1e-6) return state;
  if (state.meshEnabled && state.satellite) {
    const other = nodeId === 'primary' ? state.satellite : state.primary;
    if (Math.hypot(next.x - other.x, next.y - other.y) < MIN_NODE_SEPARATION_M) return state;
  }
  return {
    ...state,
    primary: nodeId === 'primary' ? next : state.primary,
    satellite: nodeId === 'satellite' ? next : state.satellite,
    optimizer: null,
    comparingBefore: false,
  };
}

export function setMeshEnabled(state: StudioState, enabled: boolean): StudioState {
  if (!enabled) {
    if (!state.meshEnabled) return state;
    return { ...state, meshEnabled: false, satellite: null, optimizer: null, comparingBefore: false };
  }
  if (state.meshEnabled) return state;
  const floorplan = buildFloorplan(state);
  const candidates = floorplan.sockets.filter((socket) =>
    Math.hypot(socket.position.x - state.primary.x, socket.position.y - state.primary.y) >= MIN_NODE_SEPARATION_M);
  // Default to the last powered socket so the far-corner backhaul trap is visible before optimizing.
  const chosen = candidates.length > 0 ? candidates[candidates.length - 1] : null;
  return {
    ...state, meshEnabled: true, satellite: chosen ? { ...chosen.position } : null,
    optimizer: null, comparingBefore: false,
  };
}

export function setOptimizerMode(state: StudioState, mode: OptimizerMode): StudioState {
  return setMeshEnabled(state, mode === 'mesh');
}

export function setBackhaulMode(state: StudioState, backhaulMode: BackhaulMode): StudioState {
  if (backhaulMode === state.backhaulMode) return state;
  return { ...state, backhaulMode, optimizer: null, comparingBefore: false };
}

export function applyOptimizer(state: StudioState): StudioState {
  const floorplan = buildFloorplan(state);
  const nodes = buildNodes(state);
  if (state.meshEnabled && floorplan.sockets.length < 2) return state;
  const currentBefore = measureStudio(floorplan, nodes, state.band).metrics;
  const currentPlacement: PlacementSnapshot = {
    primary: { ...state.primary },
    satellite: state.satellite ? { ...state.satellite } : null,
    meshEnabled: state.meshEnabled,
  };
  const samePos = (a: Point2D | null, b: Point2D | null) => {
    if (!a || !b) return a === b;
    return Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;
  };
  try {
    if (state.meshEnabled) {
      const dual = optimizeDualMeshPair(floorplan, state.band, state.backhaulMode);
      const afterPlacement: PlacementSnapshot = {
        primary: { ...dual.primarySocket.position },
        satellite: { ...dual.satelliteNode.position },
        meshEnabled: true,
      };
      const alreadyAtOpt = state.optimizer !== null
        && state.optimizer.mode === 'mesh'
        && state.optimizer.band === state.band
        && state.optimizer.backhaulMode === state.backhaulMode
        && samePos(currentPlacement.primary, afterPlacement.primary)
        && samePos(currentPlacement.satellite, afterPlacement.satellite);
      const beforePlacement = alreadyAtOpt ? state.optimizer!.beforePlacement : currentPlacement;
      const before = alreadyAtOpt ? state.optimizer!.before : currentBefore;
      const beforeWorst = getWorstRoom(before);
      const after = measureStudio(floorplan, buildNodes({ ...state, ...afterPlacement }), state.band).metrics;
      const afterWorst = getWorstRoom(after);
      return {
        ...state, ...afterPlacement, comparingBefore: false,
        optimizer: {
          mode: 'mesh', band: state.band, beforePlacement, afterPlacement, before, after,
          beforeWorstRoomId: beforeWorst.roomId, afterWorstRoomId: afterWorst.roomId,
          bestSocketId: dual.primarySocket.id, satelliteSocketId: dual.satelliteSocket.id,
          bestSocketLabel: dual.primarySocket.label, satelliteSocketLabel: dual.satelliteSocket.label,
          recommendation: dual.recommendation, backhaulMode: state.backhaulMode,
        },
      };
    }
    const single = optimizeSingleRouter(floorplan, state.band);
    const afterPlacement: PlacementSnapshot = {
      primary: { ...single.bestSocket.position },
      satellite: null,
      meshEnabled: false,
    };
    const alreadyAtOpt = state.optimizer !== null
      && state.optimizer.mode === 'single'
      && state.optimizer.band === state.band
      && samePos(currentPlacement.primary, afterPlacement.primary);
    const beforePlacement = alreadyAtOpt ? state.optimizer!.beforePlacement : currentPlacement;
    const before = alreadyAtOpt ? state.optimizer!.before : currentBefore;
    const beforeWorst = getWorstRoom(before);
    const after = single.after;
    const afterWorst = getWorstRoom(after);
    const gainDb = after.minRoomRssiDbm - before.minRoomRssiDbm;
    const primaryMoved = !samePos(beforePlacement.primary, afterPlacement.primary);
    const recommendation = primaryMoved && gainDb < -0.05
      ? `Snap the router from its unpowered spot to ${single.bestSocket.label}. Worst-room signal changes from ${formatDbm(before.minRoomRssiDbm)} to ${formatDbm(after.minRoomRssiDbm)} dBm (${formatSigned(gainDb)} dB) to use a real powered wall socket; confirm with an on-site survey.`
      : `Place the router at ${single.bestSocket.label}. Worst-room signal changes from ${formatDbm(before.minRoomRssiDbm)} to ${formatDbm(after.minRoomRssiDbm)} dBm (${formatSigned(gainDb)} dB). Route the ONT Ethernet cable to this powered socket; confirm with an on-site survey.`;
    return {
      ...state, ...afterPlacement, comparingBefore: false,
      optimizer: {
        mode: 'single', band: state.band, beforePlacement, afterPlacement, before, after,
        beforeWorstRoomId: beforeWorst.roomId, afterWorstRoomId: afterWorst.roomId,
        bestSocketId: single.bestSocket.id, bestSocketLabel: single.bestSocket.label,
        recommendation,
      },
    };
  } catch {
    return state;
  }
}

export function toggleCompareBefore(state: StudioState): StudioState {
  const optimizer = state.optimizer;
  if (!optimizer) return state;
  const target = state.comparingBefore ? optimizer.afterPlacement : optimizer.beforePlacement;
  return {
    ...state,
    primary: { ...target.primary },
    satellite: target.satellite ? { ...target.satellite } : null,
    meshEnabled: target.meshEnabled,
    comparingBefore: !state.comparingBefore,
  };
}

function pushHistory(state: StudioState): WallHistoryEntry[] {
  return [
    ...state.wallHistory.slice(-19),
    { wallOverrides: { ...state.wallOverrides }, customWalls: state.customWalls.map((wall) => ({ ...wall })) },
  ];
}

function withWallEdit(state: StudioState, overrides: Record<string, WallMaterial>, customWalls: WallSegment[]): StudioState {
  return {
    ...state,
    wallOverrides: overrides,
    customWalls,
    wallHistory: pushHistory(state),
    optimizer: null,
    comparingBefore: false,
  };
}

export function setWallMaterial(state: StudioState, wallId: string, material: WallMaterial): StudioState {
  const preset = getPreset(state.presetId);
  const presetWall = preset.walls.find((wall) => wall.id === wallId);
  if (presetWall) {
    const current = state.wallOverrides[wallId] ?? presetWall.material;
    if (current === material) return state;
    const overrides = { ...state.wallOverrides };
    if (presetWall.material === material) delete overrides[wallId];
    else overrides[wallId] = material;
    return withWallEdit(state, overrides, state.customWalls);
  }
  const customIndex = state.customWalls.findIndex((wall) => wall.id === wallId);
  if (customIndex === -1 || state.customWalls[customIndex].material === material) return state;
  const customWalls = state.customWalls.map((wall, index) => (index === customIndex ? { ...wall, material } : wall));
  return withWallEdit(state, state.wallOverrides, customWalls);
}

export function addCustomWall(state: StudioState, start: Point2D, end: Point2D, material: WallMaterial): StudioState {
  if (state.customWalls.length >= MAX_CUSTOM_WALLS) return state;
  if (![start.x, start.y, end.x, end.y].every(Number.isFinite)) return state;
  const floorplan = buildFloorplan(state);
  const a = snapToPlan(start, floorplan);
  const b = snapToPlan(end, floorplan);
  if (!(Math.hypot(b.x - a.x, b.y - a.y) >= MIN_CUSTOM_WALL_LENGTH_M)) return state;
  const wall: WallSegment = {
    id: `custom-${state.customWallSeq}`,
    start: { x: a.x, y: a.y },
    end: { x: b.x, y: b.y },
    material,
  };
  const next = withWallEdit(state, state.wallOverrides, [...state.customWalls, wall]);
  return { ...next, customWallSeq: state.customWallSeq + 1 };
}

export function replaceCustomWalls(
  state: StudioState,
  segments: ReadonlyArray<{ start: Point2D; end: Point2D; material: WallMaterial }>,
): StudioState {
  const floorplan = buildFloorplan(state);
  let seq = state.customWallSeq;
  const customWalls: WallSegment[] = [];
  for (const seg of segments) {
    if (customWalls.length >= MAX_CUSTOM_WALLS) break;
    if (![seg.start.x, seg.start.y, seg.end.x, seg.end.y].every(Number.isFinite)) continue;
    const a = snapToPlan(seg.start, floorplan);
    const b = snapToPlan(seg.end, floorplan);
    if (!(Math.hypot(b.x - a.x, b.y - a.y) >= MIN_CUSTOM_WALL_LENGTH_M)) continue;
    customWalls.push({
      id: `custom-${seq}`,
      start: { x: a.x, y: a.y },
      end: { x: b.x, y: b.y },
      material: seg.material,
    });
    seq += 1;
  }
  const next = withWallEdit(state, state.wallOverrides, customWalls);
  return { ...next, customWallSeq: seq };
}

function clipSegmentToRect(
  start: Point2D,
  end: Point2D,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): [Point2D, Point2D] | null {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  let t0 = 0;
  let t1 = 1;
  const checks: ReadonlyArray<[number, number]> = [
    [-dx, start.x - minX],
    [dx, maxX - start.x],
    [-dy, start.y - minY],
    [dy, maxY - start.y],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-12) {
      if (q < 0) return null;
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return null;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return null;
      if (r < t1) t1 = r;
    }
  }
  return [
    { x: start.x + t0 * dx, y: start.y + t0 * dy },
    { x: start.x + t1 * dx, y: start.y + t1 * dy },
  ];
}

export function setCustomDimensions(state: StudioState, widthM: number, heightM: number): StudioState {
  if (state.presetId !== CUSTOM_FLAT_ID) return state;
  if (!Number.isFinite(widthM) || !Number.isFinite(heightM)) return state;
  const w = Math.round(clamp(widthM, CUSTOM_WIDTH_MIN, CUSTOM_WIDTH_MAX) * 2) / 2;
  const h = Math.round(clamp(heightM, CUSTOM_HEIGHT_MIN, CUSTOM_HEIGHT_MAX) * 2) / 2;
  if (Math.abs(w - state.customWidthM) < 1e-6 && Math.abs(h - state.customHeightM) < 1e-6) return state;
  const nextBase = buildCustomFlat(w, h);
  const primary = clampToPlan(state.primary, nextBase);
  let satellite = state.satellite ? clampToPlan(state.satellite, nextBase) : null;
  if (satellite && Math.hypot(satellite.x - primary.x, satellite.y - primary.y) < MIN_NODE_SEPARATION_M) {
    const alt = nextBase.sockets.find((s) => Math.hypot(s.position.x - primary.x, s.position.y - primary.y) >= MIN_NODE_SEPARATION_M);
    satellite = alt ? { ...alt.position } : null;
  }
  const inset = 0.05;
  const customWalls: WallSegment[] = [];
  for (const wall of state.customWalls) {
    const clipped = clipSegmentToRect(wall.start, wall.end, inset, inset, w - inset, h - inset);
    if (!clipped) continue;
    const a = snapToPlan(clipped[0], nextBase);
    const b = snapToPlan(clipped[1], nextBase);
    if (Math.hypot(b.x - a.x, b.y - a.y) < MIN_CUSTOM_WALL_LENGTH_M) continue;
    customWalls.push({ ...wall, start: a, end: b });
  }
  const acceptedPositions: Point2D[] = nextBase.sockets.map((socket) => socket.position);
  const customSockets: PowerSocket[] = [];
  for (const socket of state.customSockets) {
    if (socket.position.x < inset || socket.position.x > w - inset || socket.position.y < inset || socket.position.y > h - inset) {
      continue;
    }
    const pos = snapToPlan(socket.position, nextBase);
    if (acceptedPositions.some((existing) => Math.hypot(existing.x - pos.x, existing.y - pos.y) < 0.25)) {
      continue;
    }
    acceptedPositions.push(pos);
    customSockets.push({ ...socket, position: pos });
  }
  return {
    ...state,
    customWidthM: w,
    customHeightM: h,
    primary,
    satellite,
    meshEnabled: state.meshEnabled && satellite !== null,
    customWalls,
    customSockets,
    wallHistory: [],
    calibrationByRoom: {},
    calibrationByBand: {},
    optimizer: null,
    comparingBefore: false,
  };
}

export function addCustomSocket(state: StudioState, position: Point2D): StudioState {
  if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) return state;
  if (state.customSockets.length >= MAX_CUSTOM_SOCKETS) return state;
  const floorplan = buildFloorplan(state);
  const snapped = snapToPlan(position, floorplan);
  if (floorplan.sockets.some((socket) => Math.hypot(socket.position.x - snapped.x, socket.position.y - snapped.y) < 0.25)) {
    return state;
  }
  const socket: PowerSocket = {
    id: `socket-${state.customSocketSeq}`,
    label: `Custom Socket ${state.customSocketSeq}`,
    position: snapped,
  };
  return {
    ...state,
    customSockets: [...state.customSockets, socket],
    customSocketSeq: state.customSocketSeq + 1,
    optimizer: null,
    comparingBefore: false,
  };
}

export function removeCustomSocket(state: StudioState, socketId: string): StudioState {
  if (!socketId.startsWith('socket-')) return state;
  const next = state.customSockets.filter((socket) => socket.id !== socketId);
  if (next.length === state.customSockets.length) return state;
  return {
    ...state,
    customSockets: next,
    optimizer: null,
    comparingBefore: false,
  };
}

export function undoWall(state: StudioState): StudioState {
  if (state.wallHistory.length === 0) return state;
  const previous = state.wallHistory[state.wallHistory.length - 1];
  return {
    ...state,
    wallOverrides: previous.wallOverrides,
    customWalls: previous.customWalls,
    wallHistory: state.wallHistory.slice(0, -1),
    optimizer: null,
    comparingBefore: false,
  };
}

export function resetWalls(state: StudioState): StudioState {
  if (Object.keys(state.wallOverrides).length === 0 && state.customWalls.length === 0) return state;
  return {
    ...state, wallOverrides: {}, customWalls: [], wallHistory: [], optimizer: null, comparingBefore: false,
  };
}

export function setCalibration(state: StudioState, roomId: string, raw: string): StudioState {
  const calibrationByRoom = { ...state.calibrationByRoom };
  if (raw.trim() === '') delete calibrationByRoom[roomId];
  else calibrationByRoom[roomId] = raw;
  const calibrationByBand = { ...state.calibrationByBand, [state.band]: calibrationByRoom };
  return { ...state, calibrationByRoom, calibrationByBand };
}

export function parseCalibration(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const cleaned = raw.trim().replace(/\u2212/g, '-').replace(/\s*dbm$/i, '');
  if (!/^[+-]?\d+(\.\d+)?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  if (!Number.isFinite(value) || value < -120 || value > 0) return null;
  return value;
}

export function calibrationResidual(predictedDbm: number, measuredDbm: number): CalibrationResidual {
  return { measuredDbm, predictedDbm, deltaDb: measuredDbm - predictedDbm };
}

export function calibrationResidualForRoom(state: StudioState, roomId: string, predictedDbm: number): CalibrationResidual | null {
  const measured = parseCalibration(state.calibrationByRoom[roomId]);
  return measured === null ? null : calibrationResidual(predictedDbm, measured);
}

export function pointInPolygon(point: Point2D, polygon: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i];
    const b = polygon[j];
    const crosses = (a.y > point.y) !== (b.y > point.y)
      && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x;
    if (crosses) inside = !inside;
  }
  return inside;
}

export function findRoomAt(floorplan: Floorplan, point: Point2D): string | null {
  const room = floorplan.rooms.find((entry) => pointInPolygon(point, entry.polygon));
  return room ? room.id : null;
}

export function findSocketAt(floorplan: Floorplan, point: Point2D, maxDistanceM: number): PowerSocket | null {
  let best: PowerSocket | null = null;
  let bestDistance = maxDistanceM;
  for (const socket of floorplan.sockets) {
    const distance = Math.hypot(socket.position.x - point.x, socket.position.y - point.y);
    if (distance <= bestDistance) { best = socket; bestDistance = distance; }
  }
  return best;
}

export function formatDbm(value: number, digits = 1): string {
  const eps = 0.5 * 10 ** -digits;
  if (Math.abs(value) < eps) return (0).toFixed(digits);
  return `${value < 0 ? '\u2212' : '+'}${Math.abs(value).toFixed(digits)}`;
}

export function formatSigned(value: number, digits = 1): string {
  const eps = 0.5 * 10 ** -digits;
  if (Math.abs(value) < eps) return (0).toFixed(digits);
  return `${value > 0 ? '+' : '\u2212'}${Math.abs(value).toFixed(digits)}`;
}

import { FdtdWaveEngine } from './fdtdWave';
import { getWallLossDb } from './materials';
import { getPreset } from './presets';
import { evaluateCoverageGrid, fsplDb, traceRayBudget } from './rfEngine';
import type { BackhaulStatus, CoverageGrid, Floorplan, FreqBandGhz, PowerSocket, RouterNode, WallSegment } from './types';

export interface RoomMetric {
  roomId: string;
  name: string;
  rssiDbm: number;
  mbps: number;
  nodeId: string;
}

export interface CoverageMetrics {
  minRoomRssiDbm: number;
  meanRoomMbps: number;
  /** Fraction of a 12 × 10 cell-centre RF grid below -80 dBm. */
  deadZoneRatio: number;
  rooms: RoomMetric[];
}

export interface RoomDelta {
  roomId: string;
  name: string;
  beforeRssiDbm: number;
  afterRssiDbm: number;
  deltaDb: number;
  beforeMbps: number;
  afterMbps: number;
}

export interface SingleRouterResult {
  before: CoverageMetrics;
  after: CoverageMetrics;
  bestSocket: PowerSocket;
  roomDeltas: RoomDelta[];
  recommendation: string;
}

export interface DualMeshResult {
  before: CoverageMetrics;
  after: CoverageMetrics;
  satelliteSocket: PowerSocket;
  satelliteNode: RouterNode;
  backhaulRssiDbm: number;
  backhaulStatus: BackhaulStatus;
  coverage: CoverageGrid;
  roomDeltas: RoomDelta[];
  recommendation: string;
}

export interface DualMeshPairResult extends DualMeshResult {
  primarySocket: PowerSocket;
}

function measure(floorplan: Floorplan, nodes: RouterNode[], freqGhz: FreqBandGhz): {
  metrics: CoverageMetrics; coverage: CoverageGrid;
} {
  if (floorplan.rooms.length === 0) throw new Error('At least one room probe is required');
  const coverage = evaluateCoverageGrid(floorplan, nodes, freqGhz, 12, 10);
  const capacities = new Map(coverage.backhaulLinks.map((link) => [link.nodeId, link.capacityMbps]));
  // Use the exact documented room probe, not its nearest coarse grid cell.
  // As in RF coverage, choose the node offering the highest delivered goodput.
  const rooms = floorplan.rooms.map((room): RoomMetric => {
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
  return {
    metrics: {
      minRoomRssiDbm: Math.min(...rooms.map((room) => room.rssiDbm)),
      meanRoomMbps: rooms.reduce((sum, room) => sum + room.mbps, 0) / rooms.length,
      deadZoneRatio: deadCells / coverage.rssiDbm.length,
      rooms,
    },
    coverage,
  };
}

function better(candidate: CoverageMetrics, incumbent: CoverageMetrics): boolean {
  if (candidate.minRoomRssiDbm !== incumbent.minRoomRssiDbm) return candidate.minRoomRssiDbm > incumbent.minRoomRssiDbm;
  if (candidate.meanRoomMbps !== incumbent.meanRoomMbps) return candidate.meanRoomMbps > incumbent.meanRoomMbps;
  return candidate.deadZoneRatio < incumbent.deadZoneRatio;
}

function deltas(before: CoverageMetrics, after: CoverageMetrics): RoomDelta[] {
  return before.rooms.map((room, index) => ({
    roomId: room.roomId, name: room.name,
    beforeRssiDbm: room.rssiDbm, afterRssiDbm: after.rooms[index].rssiDbm,
    deltaDb: after.rooms[index].rssiDbm - room.rssiDbm,
    beforeMbps: room.mbps, afterMbps: after.rooms[index].mbps,
  }));
}

export function optimizeSingleRouter(floorplan: Floorplan, freqGhz: FreqBandGhz): SingleRouterResult {
  if (floorplan.sockets.length === 0) throw new Error('No powered sockets available');
  const before = measure(floorplan, [floorplan.defaultRouter], freqGhz).metrics;
  let bestSocket = floorplan.sockets[0];
  let after = measure(floorplan, [{ ...floorplan.defaultRouter, position: bestSocket.position }], freqGhz).metrics;
  for (const socket of floorplan.sockets.slice(1)) {
    const candidate = measure(floorplan, [{ ...floorplan.defaultRouter, position: socket.position }], freqGhz).metrics;
    if (better(candidate, after)) { bestSocket = socket; after = candidate; }
  }
  const gain = after.minRoomRssiDbm - before.minRoomRssiDbm;
  return {
    before, after, bestSocket, roomDeltas: deltas(before, after),
    recommendation: `Place the router at ${bestSocket.label}. Worst-room signal changes from ${before.minRoomRssiDbm.toFixed(1)} to ${after.minRoomRssiDbm.toFixed(1)} dBm (${gain >= 0 ? '+' : ''}${gain.toFixed(1)} dB). Route the ONT Ethernet cable to this powered socket; confirm with an on-site survey.`,
  };
}

export function optimizeDualMesh(floorplan: Floorplan, primarySocket: PowerSocket, freqGhz: FreqBandGhz,
  backhaulMode: 'wireless' | 'wired'): DualMeshResult {
  const primaryPower = floorplan.sockets.find((socket) => socket.id === primarySocket.id
    && socket.position.x === primarySocket.position.x && socket.position.y === primarySocket.position.y);
  if (!primaryPower) throw new Error('Primary must use a floorplan powered socket');
  const sockets = floorplan.sockets.filter((socket) => socket.id !== primaryPower.id
    && (socket.position.x !== primaryPower.position.x || socket.position.y !== primaryPower.position.y));
  if (sockets.length === 0) throw new Error('A second powered socket is required');
  const primary: RouterNode = {
    id: 'primary', position: primaryPower.position, txPowerDbm: floorplan.defaultRouter.txPowerDbm,
  };
  const before = measure(floorplan, [primary], freqGhz).metrics;
  const candidates = sockets.map((socket) => {
    const node: RouterNode = { id: 'satellite', position: socket.position, parentId: primary.id, backhaulMode };
    const result = measure(floorplan, [primary, node], freqGhz);
    const backhaul = result.coverage.backhaulLinks.find((link) => link.nodeId === node.id)!;
    return { socket, node, ...result, backhaul };
  });
  // Avoid a weak relay if a healthier powered placement exists. Within that
  // feasible link class use the same room minimax and goodput tie-breaks.
  const rank: Record<BackhaulStatus, number> = { healthy: 2, degraded: 1, choked: 0 };
  let best = candidates[0];
  for (const candidate of candidates.slice(1)) {
    if (rank[candidate.backhaul.status] > rank[best.backhaul.status]
      || (candidate.backhaul.status === best.backhaul.status && better(candidate.metrics, best.metrics))) best = candidate;
  }
  const explanation = backhaulMode === 'wired'
    ? 'Run Cat6 Ethernet to this socket for wired backhaul. The RF reading is diagnostic only; the model assumes a 1 Gbps cable link.'
    : best.backhaul.status === 'choked'
      ? (traceRayBudget(primary, best.socket.position, floorplan.walls, freqGhz).hitWalls.some((h) => h.material === 'concrete_rcc')
        ? 'Wireless backhaul is choked by the concrete path. Access signal alone cannot fix it; run Cat6 or choose a clearer hallway socket.'
        : 'Wireless backhaul is choked along this path. Access signal alone cannot fix it; run Cat6 or choose a clearer hallway socket.')
      : `Wireless backhaul is ${best.backhaul.status}; satellite goodput is capped by the measured link capacity. Keep the corridor path clear.`;
  return {
    before, after: best.metrics, satelliteSocket: best.socket, satelliteNode: best.node,
    backhaulRssiDbm: best.backhaul.rssiDbm, backhaulStatus: best.backhaul.status,
    coverage: best.coverage, roomDeltas: deltas(before, best.metrics),
    recommendation: `Keep the primary at ${primaryPower.label} and add Node 2 at ${best.socket.label}. ${explanation}`,
  };
}

export function optimizeDualMeshPair(floorplan: Floorplan, freqGhz: FreqBandGhz,
  backhaulMode: 'wireless' | 'wired'): DualMeshPairResult {
  if (floorplan.sockets.length < 2) throw new Error('At least two powered sockets are required');
  const before = measure(floorplan, [floorplan.defaultRouter], freqGhz).metrics;
  const rank: Record<BackhaulStatus, number> = { healthy: 2, degraded: 1, choked: 0 };
  let best: {
    primarySocket: PowerSocket;
    socket: PowerSocket;
    node: RouterNode;
    metrics: CoverageMetrics;
    coverage: CoverageGrid;
    backhaul: CoverageGrid['backhaulLinks'][number];
    primary: RouterNode;
  } | undefined;
  for (const primarySocket of floorplan.sockets) {
    const primary: RouterNode = {
      id: 'primary', position: primarySocket.position, txPowerDbm: floorplan.defaultRouter.txPowerDbm,
    };
    for (const socket of floorplan.sockets) {
      if (socket.id === primarySocket.id) continue;
      if (Math.hypot(socket.position.x - primarySocket.position.x, socket.position.y - primarySocket.position.y) < 0.15) continue;
      const node: RouterNode = { id: 'satellite', position: socket.position, parentId: primary.id, backhaulMode };
      const result = measure(floorplan, [primary, node], freqGhz);
      const backhaul = result.coverage.backhaulLinks.find((link) => link.nodeId === node.id)!;
      if (!best
        || rank[backhaul.status] > rank[best.backhaul.status]
        || (backhaul.status === best.backhaul.status && better(result.metrics, best.metrics))) {
        best = { primarySocket, socket, node, ...result, backhaul, primary };
      }
    }
  }
  if (!best) throw new Error('At least two powered sockets are required');
  const explanation = backhaulMode === 'wired'
    ? 'Run Cat6 Ethernet to this socket for wired backhaul. The RF reading is diagnostic only; the model assumes a 1 Gbps cable link.'
    : best.backhaul.status === 'choked'
      ? (traceRayBudget(best.primary, best.socket.position, floorplan.walls, freqGhz).hitWalls.some((h) => h.material === 'concrete_rcc')
        ? 'Wireless backhaul is choked by the concrete path. Access signal alone cannot fix it; run Cat6 or choose a clearer hallway socket.'
        : 'Wireless backhaul is choked along this path. Access signal alone cannot fix it; run Cat6 or choose a clearer hallway socket.')
      : `Wireless backhaul is ${best.backhaul.status}; satellite goodput is capped by the measured link capacity. Keep the corridor path clear.`;
  return {
    before, after: best.metrics, primarySocket: best.primarySocket, satelliteSocket: best.socket, satelliteNode: best.node,
    backhaulRssiDbm: best.backhaul.rssiDbm, backhaulStatus: best.backhaul.status,
    coverage: best.coverage, roomDeltas: deltas(before, best.metrics),
    recommendation: `Place Node 1 at ${best.primarySocket.label} and Node 2 at ${best.socket.label}. ${explanation}`,
  };
}

export interface PhysicsSelfTestCheck {
  id: string;
  name: string;
  passed: boolean;
  durationMs: number;
  detail: string;
}

export interface PhysicsSelfTestResult {
  passed: boolean;
  passedCount: number;
  totalCount: number;
  durationMs: number;
  checks: PhysicsSelfTestCheck[];
}

export function runPhysicsSelfTest(): PhysicsSelfTestResult {
  const started = performance.now();
  const checks: PhysicsSelfTestCheck[] = [];
  const check = (id: string, name: string, run: () => { passed: boolean; detail: string }): void => {
    const start = performance.now();
    try { checks.push({ id, name, ...run(), durationMs: performance.now() - start }); }
    catch (error) {
      checks.push({ id, name, passed: false, durationMs: performance.now() - start,
        detail: error instanceof Error ? error.message : String(error) });
    }
  };
  check('friis', 'Friis FSPL accuracy', () => {
    const actual = fsplDb(10, 5);
    const expected = 20 * Math.log10(10) + 20 * Math.log10(5000) - 27.55;
    return { passed: Math.abs(actual - expected) < 1e-10 && fsplDb(0, 5) === fsplDb(0.5, 5),
      detail: `10 m at 5 GHz: ${actual.toFixed(5)} dB; 0.5 m near-field clamp checked.` };
  });
  check('materials', 'Material loss ordering', () => {
    const concrete = getWallLossDb('concrete_rcc', 5), brick = getWallLossDb('brick', 5), glass = getWallLossDb('glass', 5);
    return { passed: concrete > brick && brick > glass
      && ['concrete_rcc', 'brick', 'glass'].every((material) =>
        getWallLossDb(material as 'concrete_rcc' | 'brick' | 'glass', 5) > getWallLossDb(material as 'concrete_rcc' | 'brick' | 'glass', 2.4)),
    detail: `5 GHz RCC ${concrete.toFixed(1)}, brick ${brick.toFixed(1)}, glass ${glass.toFixed(1)} dB; frequency ordering checked.` };
  });
  check('doorway', 'Doorway diffraction gain', () => {
    const tx: RouterNode = { id: 'probe', position: { x: 2, y: 2 } };
    const rx = { x: 8, y: 2 };
    const walls: WallSegment[] = [
      { id: 'lower', start: { x: 5, y: 0 }, end: { x: 5, y: 3 }, material: 'concrete_rcc' },
      { id: 'door', start: { x: 5, y: 3 }, end: { x: 5, y: 4 }, material: 'open_doorway' },
      { id: 'upper', start: { x: 5, y: 4 }, end: { x: 5, y: 8 }, material: 'concrete_rcc' },
    ];
    const open = traceRayBudget(tx, rx, walls, 5);
    const sealed = traceRayBudget(tx, rx, [{ id: 'sealed', start: { x: 5, y: 0 }, end: { x: 5, y: 8 }, material: 'concrete_rcc' }], 5);
    const gain = open.finalRssiDbm - sealed.finalRssiDbm;
    return { passed: open.diffractionUsed && gain > 1, detail: `Open doorway gain ${gain.toFixed(2)} dB over sealed RCC.` };
  });
  check('fdtd', 'FDTD 250-step finite / CFL stability', () => {
    const preset = getPreset('mivan-2bhk');
    const engine = new FdtdWaveEngine(preset, [{ id: 'wave', position: { x: 5.25, y: 4.25 } }], 5,
      { width: 48, height: 40, courant: 0.65 });
    engine.step(250);
    let invalid = 0, peak = 0;
    for (const value of engine.field) {
      if (!Number.isFinite(value)) invalid += 1;
      peak = Math.max(peak, Math.abs(value));
    }
    return { passed: invalid === 0 && peak > 0 && engine.courant <= 0.65,
      detail: `250 steps on 48 × 40 cells: ${invalid} nonfinite values; S=${engine.courant}; peak=${peak.toFixed(3)}.` };
  });
  check('mivan', 'Mivan socket worst-room improvement', () => {
    const result = optimizeSingleRouter(getPreset('mivan-2bhk'), 5);
    const gain = result.after.minRoomRssiDbm - result.before.minRoomRssiDbm;
    return { passed: gain >= 12, detail: `Worst-room lift ${gain.toFixed(2)} dB at ${result.bestSocket.label}.` };
  });
  check('backhaul', 'Concrete choked wireless backhaul', () => {
    const preset = getPreset('concrete-3bhk');
    const primary = preset.sockets.find((socket) => socket.id === 'living-ont')!;
    const trapped = preset.sockets.find((socket) => socket.id === 'bedroom-3')!;
    const constrained = { ...preset, sockets: [primary, trapped] };
    const result = optimizeDualMesh(constrained, primary, 5, 'wireless');
    return { passed: result.backhaulRssiDbm < -68 && result.backhaulStatus === 'choked',
      detail: `Bedroom 3 rear socket backhaul ${result.backhaulRssiDbm.toFixed(2)} dBm: ${result.backhaulStatus}.` };
  });
  check('loft', 'Open-loft negative control', () => {
    const preset = getPreset('open-loft');
    const metrics = measure(preset, [preset.defaultRouter], 5).metrics;
    const deadRooms = metrics.rooms.filter((room) => room.rssiDbm < -80).length;
    return { passed: deadRooms === 0 && metrics.deadZoneRatio === 0,
      detail: `${deadRooms} dead room probes; ${(100 * metrics.deadZoneRatio).toFixed(1)}% dead grid cells at 5 GHz.` };
  });
  const passedCount = checks.filter((entry) => entry.passed).length;
  return { passed: passedCount === checks.length, passedCount, totalCount: checks.length,
    durationMs: performance.now() - started, checks };
}

import { getWallLossDb } from './materials';
import type { FreqBandGhz } from './materials';
import type { BackhaulLink, CoverageGrid, Floorplan, Point2D, QualityBand, RayBudget, RouterNode, WallHit, WallSegment } from './types';

export type { Point2D, WallSegment, RoomZone, PowerSocket, RouterNode, Floorplan, CoverageGrid, RayBudget } from './types';

const EIRP: Record<FreqBandGhz, number> = { 2.4: 20, 5: 23, 6: 20 };
const EPS = 1e-9;
const distance = (a: Point2D, b: Point2D): number => Math.hypot(b.x - a.x, b.y - a.y);
const cross = (ax: number, ay: number, bx: number, by: number): number => ax * by - ay * bx;

function validateBand(freqGhz: FreqBandGhz): void {
  if (freqGhz !== 2.4 && freqGhz !== 5 && freqGhz !== 6) throw new RangeError('Frequency must be 2.4, 5 or 6 GHz');
}

function validatePoint(point: Point2D): void {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new RangeError('Coordinates must be finite');
}

function validateNode(node: RouterNode): void {
  validatePoint(node.position);
  if (node.txPowerDbm !== undefined && !Number.isFinite(node.txPowerDbm)) throw new RangeError('EIRP must be finite');
}

function validateWalls(walls: WallSegment[], band: FreqBandGhz): void {
  for (const wall of walls) {
    validatePoint(wall.start);
    validatePoint(wall.end);
    if (distance(wall.start, wall.end) <= EPS) throw new RangeError('Wall segments must have positive length');
    getWallLossDb(wall.material, band, wall.thicknessCm);
  }
}

export function fsplDb(distanceM: number, freqGhz: FreqBandGhz): number {
  validateBand(freqGhz);
  if (!Number.isFinite(distanceM) || distanceM < 0) throw new RangeError('Distance must be finite and nonnegative');
  return 20 * Math.log10(Math.max(distanceM, 0.5)) + 20 * Math.log10(freqGhz * 1000) - 27.55;
}

// Illustrative 2-stream Wi-Fi 6 application goodput, without interference or
// airtime sharing. 2.4 GHz assumes 20 MHz; 5/6 GHz assume 80 MHz. Interpolated
// knots avoid hard MCS steps. This is an estimate, not a device speed promise.
const SPEED_KNOTS: readonly [number, number][] = [
  [-95, 0], [-90, 1], [-85, 8], [-80, 30], [-75, 80], [-70, 180],
  [-65, 320], [-60, 480], [-55, 650], [-50, 800], [-40, 900],
];

export function rssiToMbps(rssiDbm: number, freqGhz: FreqBandGhz): number {
  validateBand(freqGhz);
  if (!Number.isFinite(rssiDbm)) throw new RangeError('RSSI must be finite');
  const scale = freqGhz === 2.4 ? 0.22 : 1;
  if (rssiDbm <= SPEED_KNOTS[0][0]) return 0;
  for (let i = 1; i < SPEED_KNOTS.length; i++) {
    const [highRssi, highMbps] = SPEED_KNOTS[i];
    if (rssiDbm <= highRssi) {
      const [lowRssi, lowMbps] = SPEED_KNOTS[i - 1];
      return scale * (lowMbps + (highMbps - lowMbps) * (rssiDbm - lowRssi) / (highRssi - lowRssi));
    }
  }
  return 900 * scale;
}

export function rssiToQuality(rssiDbm: number): QualityBand {
  if (!Number.isFinite(rssiDbm)) throw new RangeError('RSSI must be finite');
  return rssiDbm >= -60 ? 'strong' : rssiDbm >= -70 ? 'fair' : rssiDbm >= -80 ? 'weak' : 'dead';
}

// Geometry convention: ray endpoints on a surface are contacts, not crossings.
// Wall endpoints ARE included. A positive-length collinear overlap counts as
// one penetration (zero-width walls cannot express grazing path thickness).
// Contiguous collinear pieces meeting at one crossing count once, using the
// stronger loss; distinct non-collinear/layered crossings remain additive.
function intersection(a: Point2D, b: Point2D, wall: WallSegment): { t: number; point: Point2D } | undefined {
  const dx = b.x - a.x, dy = b.y - a.y;
  const wx = wall.end.x - wall.start.x, wy = wall.end.y - wall.start.y;
  const qx = wall.start.x - a.x, qy = wall.start.y - a.y;
  const length = Math.hypot(dx, dy);
  if (length <= EPS) return undefined;
  const det = cross(dx, dy, wx, wy);
  let t: number;
  if (Math.abs(det) <= EPS * length * Math.hypot(wx, wy)) {
    if (Math.abs(cross(qx, qy, dx, dy)) > EPS * length) return undefined;
    const length2 = dx * dx + dy * dy;
    const u = (qx * dx + qy * dy) / length2;
    const v = u + (wx * dx + wy * dy) / length2;
    const lo = Math.max(0, Math.min(u, v)), hi = Math.min(1, Math.max(u, v));
    if ((hi - lo) * length <= EPS) return undefined;
    t = (lo + hi) / 2;
  } else {
    t = cross(qx, qy, wx, wy) / det;
    const u = cross(qx, qy, dx, dy) / det;
    if (t * length <= EPS || (1 - t) * length <= EPS || u < -EPS || u > 1 + EPS) return undefined;
  }
  return { t, point: { x: a.x + t * dx, y: a.y + t * dy } };
}

function isEndpoint(point: Point2D, wall: WallSegment): boolean {
  return distance(point, wall.start) <= EPS || distance(point, wall.end) <= EPS;
}

function wallHits(a: Point2D, b: Point2D, walls: WallSegment[], band: FreqBandGhz): WallHit[] {
  const hits: { t: number; wall: WallSegment; hit: WallHit }[] = [];
  for (const wall of walls) {
    if (wall.material === 'open_doorway') continue;
    const crossing = intersection(a, b, wall);
    if (!crossing) continue;
    const hit: WallHit = { wallId: wall.id, material: wall.material, point: crossing.point,
      lossDb: getWallLossDb(wall.material, band, wall.thicknessCm) };
    const shared = hits.find(previous => distance(previous.hit.point, hit.point) <= EPS
      && isEndpoint(hit.point, wall) && isEndpoint(hit.point, previous.wall)
      && Math.abs(cross(wall.end.x - wall.start.x, wall.end.y - wall.start.y,
        previous.wall.end.x - previous.wall.start.x, previous.wall.end.y - previous.wall.start.y))
          <= EPS * distance(wall.start, wall.end) * distance(previous.wall.start, previous.wall.end));
    if (!shared) hits.push({ t: crossing.t, wall, hit });
    else if (hit.lossDb > shared.hit.lossDb) { shared.hit = hit; shared.wall = wall; }
  }
  return hits.sort((aHit, bHit) => aHit.t - bHit.t).map(entry => entry.hit);
}

function pointInsideWall(point: Point2D, wall: WallSegment): boolean {
  if (isEndpoint(point, wall)) return false;
  const dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y;
  const px = point.x - wall.start.x, py = point.y - wall.start.y;
  const projection = px * dx + py * dy;
  return Math.abs(cross(dx, dy, px, py)) <= EPS * Math.hypot(dx, dy)
    && projection > 0 && projection < dx * dx + dy * dy;
}

function traceValidated(tx: RouterNode, rx: Point2D, walls: WallSegment[], freqGhz: FreqBandGhz): RayBudget {
  const txPowerDbm = tx.txPowerDbm ?? EIRP[freqGhz];
  const makeBudget = (distanceM: number, hitWalls: WallHit[], diffractionLossDb: number, diffractionPoint?: Point2D): RayBudget => {
    const spreading = fsplDb(distanceM, freqGhz);
    const finalRssiDbm = txPowerDbm - spreading - hitWalls.reduce((sum, hit) => sum + hit.lossDb, 0) - diffractionLossDb;
    return { txPowerDbm, distanceM, fsplDb: spreading, hitWalls, diffractionUsed: diffractionPoint !== undefined,
      ...(diffractionPoint ? { diffractionPoint } : {}), diffractionLossDb,
      finalRssiDbm, estimatedMbps: rssiToMbps(finalRssiDbm, freqGhz), qualityBand: rssiToQuality(finalRssiDbm) };
  };
  let best = makeBudget(distance(tx.position, rx), wallHits(tx.position, rx, walls, freqGhz), 0);
  for (const door of walls) {
    if (door.material !== 'open_doorway') continue;
    const dx = door.end.x - door.start.x, dy = door.end.y - door.start.y;
    const sideTx = cross(dx, dy, tx.position.x - door.start.x, tx.position.y - door.start.y);
    const sideRx = cross(dx, dy, rx.x - door.start.x, rx.y - door.start.y);
    // A one-bend aperture route must pass between opposite sides of the opening.
    if (sideTx * sideRx >= 0) continue;
    for (const point of [door.start, { x: (door.start.x + door.end.x) / 2, y: (door.start.y + door.end.y) / 2 }, door.end]) {
      // Excluding ray endpoints from penetration must not create a hole at the
      // bend in a different solid wall. Openings must be explicit split walls.
      if (walls.some(wall => wall.material !== 'open_doorway' && (
        pointInsideWall(point, wall)
        || (isEndpoint(point, wall)
          && Math.abs(cross(dx, dy, wall.end.x - wall.start.x, wall.end.y - wall.start.y))
            > EPS * Math.hypot(dx, dy) * distance(wall.start, wall.end))
      ))) continue;
      const firstLength = distance(tx.position, point), lastLength = distance(point, rx);
      if (firstLength <= EPS || lastLength <= EPS) continue;
      const cosine = ((point.x - tx.position.x) * (rx.x - point.x) + (point.y - tx.position.y) * (rx.y - point.y)) / (firstLength * lastLength);
      const bendAngle = Math.acos(Math.max(-1, Math.min(1, cosine)));
      // Knife-edge-inspired bend penalty, deliberately approximate: 6 dB at
      // a grazing straight path up to 11 dB at a reversal. No phase interference.
      const bendLoss = 6 + 5 * bendAngle / Math.PI;
      const hits = [...wallHits(tx.position, point, walls, freqGhz), ...wallHits(point, rx, walls, freqGhz)];
      const candidate = makeBudget(firstLength + lastLength, hits, bendLoss, { ...point });
      if (candidate.finalRssiDbm > best.finalRssiDbm) best = candidate;
    }
  }
  return best;
}

export function traceRayBudget(tx: RouterNode, rx: Point2D, walls: WallSegment[], freqGhz: FreqBandGhz): RayBudget {
  validateBand(freqGhz);
  validateNode(tx);
  validatePoint(rx);
  validateWalls(walls, freqGhz);
  return traceValidated(tx, rx, walls, freqGhz);
}

export function evaluateCoverageGrid(floorplan: Floorplan, nodes: RouterNode[], freqGhz: FreqBandGhz, cols: number, rows: number): CoverageGrid {
  validateBand(freqGhz);
  if (!Number.isSafeInteger(cols) || !Number.isSafeInteger(rows) || cols <= 0 || rows <= 0
    || !Number.isSafeInteger(cols * rows)) throw new RangeError('Grid dimensions must be positive safe integers');
  if (!Number.isFinite(floorplan.widthM) || !Number.isFinite(floorplan.heightM) || floorplan.widthM <= 0 || floorplan.heightM <= 0) {
    throw new RangeError('Floorplan dimensions must be finite and positive');
  }
  validateWalls(floorplan.walls, freqGhz);
  const byId = new Map<string, RouterNode>();
  for (const node of nodes) {
    validateNode(node);
    if (!node.id || byId.has(node.id)) throw new RangeError('Router IDs must be unique and nonempty');
    if (node.backhaulMode === 'wireless' && !node.parentId) throw new RangeError('Wireless satellites require a parent');
    byId.set(node.id, node);
  }
  const capacities = new Map<string, number>();
  const links = new Map<string, BackhaulLink>();
  const visiting = new Set<string>();
  const capacity = (node: RouterNode): number => {
    const cached = capacities.get(node.id);
    if (cached !== undefined) return cached;
    if (visiting.has(node.id)) throw new RangeError('Mesh parent cycle detected');
    visiting.add(node.id);
    let delivered = Infinity;
    if (node.parentId !== undefined) {
      const parent = byId.get(node.parentId);
      if (!parent) throw new RangeError(`Missing mesh parent: ${node.parentId}`);
      const parentCapacity = capacity(parent);
      const mode = node.backhaulMode ?? 'wireless';
      // Bidirectional link capacity is bounded by the weaker direction when
      // parent and child EIRP differ. A wired hop assumes a 1 Gbps Cat6 link.
      const forward = traceValidated(parent, node.position, floorplan.walls, freqGhz);
      const reverse = traceValidated(node, parent.position, floorplan.walls, freqGhz);
      const rssiDbm = Math.min(forward.finalRssiDbm, reverse.finalRssiDbm);
      const local = mode === 'wireless' ? rssiToMbps(rssiDbm, freqGhz) : 1000;
      delivered = Math.min(parentCapacity, local);
      links.set(node.id, { nodeId: node.id, parentId: parent.id, mode, rssiDbm, capacityMbps: delivered,
        status: mode === 'wired' ? 'healthy' : rssiDbm < -68 ? 'choked' : rssiDbm < -60 ? 'degraded' : 'healthy' });
    }
    visiting.delete(node.id);
    capacities.set(node.id, delivered);
    return delivered;
  };
  nodes.forEach(capacity);
  const count = cols * rows;
  const rssiDbm = new Float32Array(count).fill(-120);
  const mbps = new Float32Array(count);
  const bestNodeIds = new Array<string>(count).fill('');
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const point = { x: (col + 0.5) * floorplan.widthM / cols, y: (row + 0.5) * floorplan.heightM / rows };
      const index = row * cols + col;
      let bestMbps = -1, bestRssi = -Infinity;
      for (const node of nodes) {
        const budget = traceValidated(node, point, floorplan.walls, freqGhz);
        const delivered = Math.min(budget.estimatedMbps, capacities.get(node.id)!);
        // Deterministic tie: stronger access signal, then input node order.
        if (delivered > bestMbps || (delivered === bestMbps && budget.finalRssiDbm > bestRssi)) {
          bestMbps = delivered;
          bestRssi = budget.finalRssiDbm;
          rssiDbm[index] = bestRssi;
          mbps[index] = delivered;
          bestNodeIds[index] = node.id;
        }
      }
    }
  }
  return { cols, rows, widthM: floorplan.widthM, heightM: floorplan.heightM, freqGhz, rssiDbm, mbps, bestNodeIds,
    backhaulLinks: nodes.flatMap(node => links.has(node.id) ? [links.get(node.id)!] : []) };
}

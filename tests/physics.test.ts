import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import App from '../src/App';
import { getWallLossDb } from '../src/core/materials';
import { fsplDb, traceRayBudget, evaluateCoverageGrid, rssiToQuality, rssiToMbps } from '../src/core/rfEngine';
import { FdtdWaveEngine } from '../src/core/fdtdWave';
import { getPreset } from '../src/core/presets';
import { optimizeSingleRouter, runPhysicsSelfTest } from '../src/core/optimizer';
import type { Floorplan, RouterNode, WallSegment } from '../src/core/types';

const tx: RouterNode = { id: 'primary', position: { x: 1, y: 2 } };
const wall: WallSegment = {
  id: 'partition', start: { x: 4, y: 0 }, end: { x: 4, y: 6 }, material: 'concrete_rcc',
};
const plain: Floorplan = {
  id: 'fixture', name: 'Independent geometry fixture', description: 'Test geometry in metres.',
  widthM: 8, heightM: 6, walls: [], rooms: [], sockets: [], defaultRouter: tx,
};

describe('Run 1 acceptance invariants', () => {
  it.each([
    ['mivan-2bhk', 10.5, 8.5], ['concrete-3bhk', 13.5, 10], ['open-loft', 9.5, 7.5],
  ] as const)('keeps %s geometry and powered sockets inside the declared metre bounds', (id, width, height) => {
    const plan = getPreset(id);
    expect([plan.widthM, plan.heightM]).toEqual([width, height]);
    expect(plan.sockets.length).toBeGreaterThanOrEqual(2);
    expect(new Set(plan.sockets.map(socket => socket.id)).size).toBe(plan.sockets.length);
    const points = [plan.defaultRouter.position, ...plan.sockets.map(socket => socket.position), ...plan.rooms.flatMap(room => [room.samplePoint, ...room.polygon]), ...plan.walls.flatMap(wall => [wall.start, wall.end])];
    for (const point of points) {
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.y).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(width);
      expect(point.y).toBeLessThanOrEqual(height);
    }
    for (const socket of plan.sockets) {
      const distances = plan.walls.filter(wall => wall.material !== 'open_doorway').map(wall => {
        const dx = wall.end.x - wall.start.x;
        const dy = wall.end.y - wall.start.y;
        const t = Math.max(0, Math.min(1, ((socket.position.x - wall.start.x) * dx + (socket.position.y - wall.start.y) * dy) / (dx * dx + dy * dy)));
        return Math.hypot(socket.position.x - wall.start.x - t * dx, socket.position.y - wall.start.y - t * dy);
      });
      expect(Math.min(...distances)).toBeLessThanOrEqual(.5);
    }
  });

  it('uses the specified Friis reference and half-metre near-field clamp', () => {
    expect(fsplDb(1, 2.4)).toBeCloseTo(40.0542248342, 8);
    expect(fsplDb(10, 5)).toBeCloseTo(66.4294000867, 8);
    expect(fsplDb(0, 5)).toBeCloseTo(40.4088001734, 8);
  });

  it('preserves concrete, brick, glass ordering and thickness-dependent shielding', () => {
    for (const band of [2.4, 5, 6] as const) {
      expect(getWallLossDb('concrete_rcc', band)).toBeGreaterThan(getWallLossDb('brick', band));
      expect(getWallLossDb('brick', band)).toBeGreaterThan(getWallLossDb('glass', band));
    }
    expect(getWallLossDb('concrete_rcc', 5)).toBeGreaterThan(getWallLossDb('concrete_rcc', 2.4));
    expect(getWallLossDb('concrete_rcc', 5, 30)).toBeGreaterThan(getWallLossDb('concrete_rcc', 5, 15));
    expect(getWallLossDb('open_doorway', 5, 30)).toBe(0);
    expect(getWallLossDb('metal', 5)).toBe(30);
  });

  it.each([
    ['concrete_rcc', 11.5, 19.5, 22.5],
    ['brick', 6.5, 11.5, 13.5],
    ['plasterboard', 2, 3, 3.6],
    ['glass', 2.5, 3.1, 3.3],
    ['wood_door', 4.2, 5.2, 5.6],
  ] as const)('matches the supplied single-wall calibration for %s', (material, low, mid, high) => {
    expect(getWallLossDb(material, 2.4)).toBeCloseTo(low, 1);
    expect(getWallLossDb(material, 5)).toBeCloseTo(mid, 1);
    expect(getWallLossDb(material, 6)).toBeCloseTo(high, 1);
  });

  it('accounts for a crossed wall in an independently computed ray budget', () => {
    const ray = traceRayBudget(tx, { x: 7, y: 2 }, [wall], 5);
    expect(ray.txPowerDbm).toBe(23);
    expect(ray.distanceM).toBe(6);
    expect(ray.fsplDb).toBeCloseTo(61.9924250944, 8);
    expect(ray.hitWalls).toHaveLength(1);
    expect(ray.hitWalls[0]).toMatchObject({ wallId: 'partition', material: 'concrete_rcc', point: { x: 4, y: 2 } });
    expect(ray.hitWalls[0].lossDb).toBeCloseTo(19.5, 5);
    expect(ray.finalRssiDbm).toBeCloseTo(-58.4924250944, 5);
    expect(ray.diffractionUsed).toBe(false);
    expect(ray.diffractionPoint).toBeUndefined();
    expect(ray.estimatedMbps).toBeGreaterThan(0);
    expect(ray.qualityBand).toBe('strong');
  });

  it('classifies exact quality boundaries and drops throughput with received power', () => {
    for (const [rssi, quality] of [[-60, 'strong'], [-60.01, 'fair'], [-70, 'fair'], [-70.01, 'weak'], [-80, 'weak'], [-80.01, 'dead']] as const) {
      expect(rssiToQuality(rssi)).toBe(quality);
    }
    for (const band of [2.4, 5, 6] as const) {
      expect(rssiToMbps(-50, band)).toBeGreaterThan(rssiToMbps(-70, band));
      expect(rssiToMbps(-70, band)).toBeGreaterThan(rssiToMbps(-85, band));
      expect(rssiToMbps(-110, band)).toBe(0);
    }
  });

  it('sums every crossed non-open wall and keeps a reciprocal direct path', () => {
    const walls: WallSegment[] = [
      { ...wall, id: 'first', start: { x: 3, y: 0 }, end: { x: 3, y: 6 } },
      { ...wall, id: 'second', start: { x: 5, y: 0 }, end: { x: 5, y: 6 }, material: 'brick' },
      { ...wall, id: 'clear', start: { x: 6, y: 0 }, end: { x: 6, y: 6 }, material: 'open_doorway' },
    ];
    const forward = traceRayBudget(tx, { x: 7, y: 2 }, walls, 5);
    const backward = traceRayBudget({ ...tx, position: { x: 7, y: 2 } }, tx.position, walls, 5);
    expect(forward.hitWalls.map(hit => hit.wallId)).toEqual(['first', 'second']);
    expect(forward.finalRssiDbm).toBeCloseTo(-69.9924250944, 5);
    expect(backward.finalRssiDbm).toBeCloseTo(forward.finalRssiDbm, 8);
  });

  it('allows a one-bend aperture route to beat a sealed RCC partition', () => {
    const receiver = { x: 7, y: 5 };
    const sealed = traceRayBudget(tx, receiver, [wall], 5);
    const aperture: WallSegment = { id: 'door', start: { x: 4, y: 1.5 }, end: { x: 4, y: 2.5 }, material: 'open_doorway' };
    const walls = [
      { ...wall, id: 'lower', end: aperture.start },
      { ...wall, id: 'upper', start: aperture.end }, aperture,
    ];
    const open = traceRayBudget(tx, receiver, walls, 5);
    expect(open.finalRssiDbm - sealed.finalRssiDbm).toBeGreaterThan(6);
    expect(open.diffractionUsed).toBe(true);
    expect(open.diffractionPoint).toBeDefined();
    expect(open.diffractionLossDb).toBeGreaterThanOrEqual(6);
    expect(open.diffractionLossDb).toBeLessThanOrEqual(11);
  });

  it('remains finite through 250 default-resolution FDTD steps with strict CFL', () => {
    const plan = getPreset('mivan-2bhk');
    const wave = new FdtdWaveEngine(plan, [plan.defaultRouter], 5);
    expect(wave.width).toBe(256);
    expect(wave.height).toBe(200);
    expect(wave.courant).toBeLessThanOrEqual(.65);
    expect(wave.courant ** 2).toBeLessThan(.5);
    wave.step(250);
    expect(wave.field.every(Number.isFinite)).toBe(true);
    expect(wave.field.some(value => Math.abs(value) > .001)).toBe(true);
  });

  it('raises the Mivan worst-room signal by at least 12 dB using a real socket', () => {
    const plan = getPreset('mivan-2bhk');
    const result = optimizeSingleRouter(plan, 5);
    expect(plan.sockets.some(socket => socket.id === result.bestSocket.id)).toBe(true);
    expect(result.before.minRoomRssiDbm).toBeLessThanOrEqual(-80);
    expect(result.after.minRoomRssiDbm - result.before.minRoomRssiDbm).toBeGreaterThanOrEqual(12);
    for (const room of plan.rooms.filter(room => ['Master Bedroom', 'WFH Study'].includes(room.name))) {
      expect(traceRayBudget(plan.defaultRouter, room.samplePoint, plan.walls, 5).finalRssiDbm).toBeLessThanOrEqual(-80);
    }
  });

  it('caps a concrete-shielded satellite while a wired satellite escapes that cap', () => {
    const plan = getPreset('concrete-3bhk');
    const bedroom = plan.rooms.find(room => room.name === 'Bedroom 3');
    expect(bedroom).toBeDefined();
    const satellite: RouterNode = { id: 'bedroom-mesh', position: bedroom!.samplePoint, parentId: plan.defaultRouter.id, backhaulMode: 'wireless' };
    const grid = evaluateCoverageGrid(plan, [plan.defaultRouter, satellite], 5, 12, 10);
    const link = grid.backhaulLinks.find(link => link.nodeId === satellite.id)!;
    expect(link.rssiDbm).toBeLessThan(-68);
    expect(link.status).toBe('choked');
    expect(grid.bestNodeIds.filter(id => id === satellite.id).length).toBeGreaterThan(0);
    grid.bestNodeIds.forEach((id, index) => {
      if (id === satellite.id) expect(grid.mbps[index]).toBeLessThanOrEqual(link.capacityMbps + .001);
    });
    const wired = evaluateCoverageGrid(plan, [plan.defaultRouter, { ...satellite, backhaulMode: 'wired' }], 5, 12, 10);
    const satIndices = grid.bestNodeIds.map((id, index) => (id === satellite.id ? index : -1)).filter((index) => index >= 0);
    expect(satIndices.length).toBeGreaterThan(0);
    const maxWirelessSat = Math.max(...satIndices.map((index) => grid.mbps[index]));
    const maxWiredSat = Math.max(...satIndices.map((index) => wired.mbps[index]));
    expect(maxWiredSat).toBeGreaterThan(link.capacityMbps + 50);
    expect(maxWiredSat).toBeGreaterThan(maxWirelessSat);
    expect(wired.backhaulLinks.every(link => link.status === 'healthy')).toBe(true);
  });

  it('has no dead rooms or backhaul warnings in the open-loft negative control', () => {
    const plan = getPreset('open-loft');
    expect(plan.rooms.length).toBeGreaterThan(0);
    for (const room of plan.rooms) expect(traceRayBudget(plan.defaultRouter, room.samplePoint, plan.walls, 5).finalRssiDbm).toBeGreaterThanOrEqual(-80);
    const grid = evaluateCoverageGrid(plan, [plan.defaultRouter], 5, 12, 10);
    expect(grid.rssiDbm.every(value => value >= -80)).toBe(true);
    expect(grid.backhaulLinks.filter(link => link.status !== 'healthy')).toHaveLength(0);
  });

  it.each(['waves', 'heatmap', 'hybrid'] as const)('renders bounded opaque RGBA in %s mode', mode => {
    const wave = new FdtdWaveEngine(plain, [tx], 5, { width: 48, height: 40 });
    wave.step(25);
    const coverage = evaluateCoverageGrid(plain, [tx], 5, 8, 6);
    const target = new Uint8ClampedArray(48 * 40 * 4);
    wave.renderCompositeToRgba(target, coverage, { mode });
    expect(target.length).toBe(7680);
    expect(target.every(value => value >= 0 && value <= 255)).toBe(true);
    expect(target.filter((_, index) => index % 4 === 3).every(value => value === 255)).toBe(true);
    expect(new Set(target).size).toBeGreaterThan(3);
  });

  it('runs seven genuine checks under 500 ms and renders their live results', () => {
    const result = runPhysicsSelfTest();
    expect(result.checks).toHaveLength(7);
    expect(new Set(result.checks.map(check => check.id)).size).toBe(7);
    expect(result.checks.filter(check => !check.passed)).toEqual([]);
    expect(result.passed).toBe(true);
    expect(result.passedCount).toBe(7);
    expect(result.totalCount).toBe(7);
    expect(result.durationMs).toBeLessThan(500);
    const html = renderToStaticMarkup(createElement(App));
    expect(html).toContain('Wallfade');
    expect(html).toContain('7 of 7 passed');
    expect(html.match(/is-pass/g)).toHaveLength(7);
    expect(html).toContain('Illustrative 2D FDTD wave propagation paired with deterministic ITU-R P.2040-3 ray-cast dBm math');
  });
});

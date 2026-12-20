import { describe, expect, it } from 'vitest';
import { getFdtdCellParams, getMaterialMeta, getWallLossDb } from '../src/core/materials';
import { evaluateCoverageGrid, fsplDb, rssiToMbps, rssiToQuality, traceRayBudget } from '../src/core/rfEngine';
import type { Floorplan, RouterNode, WallSegment } from '../src/core/types';

const tx: RouterNode = { id: 'root', position: { x: 0, y: 0 } };
const wall = (id: string, x: number, material: WallSegment['material'] = 'concrete_rcc'): WallSegment => ({
  id, start: { x, y: -10 }, end: { x, y: 10 }, material,
});
const floorplan = (walls: WallSegment[] = []): Floorplan => ({
  id: 'test', name: 'Test', description: 'Synthetic RF fixture', widthM: 10, heightM: 10,
  walls, rooms: [], sockets: [], defaultRouter: tx,
});

describe('calibrated materials', () => {
  it('keeps calibrated losses distinct from dielectric coefficients and scales thickness', () => {
    const materials = ['concrete_rcc', 'brick', 'plasterboard', 'glass', 'wood_door', 'metal', 'open_doorway'] as const;
    const expected = [[11.5, 19.5, 22.5], [6.5, 11.5, 13.5], [2, 3, 3.6], [2.5, 3.1, 3.3], [4.2, 5.2, 5.6], [30, 30, 30], [0, 0, 0]];
    materials.forEach((material, i) => {
      ([2.4, 5, 6] as const).forEach((band, j) => expect(getWallLossDb(material, band)).toBe(expected[i][j]));
      const params = getFdtdCellParams(material, 5);
      expect(params.slowness).toBeGreaterThanOrEqual(1);
      expect(params.damping).toBeGreaterThan(0);
      expect(params.damping).toBeLessThanOrEqual(1);
    });
    expect(getMaterialMeta('concrete_rcc')).toMatchObject({ a: 5.24, b: 0, c: 0.0462, d: 0.7822, defaultThicknessCm: 15 });
    expect(getWallLossDb('concrete_rcc', 5, 30)).toBe(39);
    expect(getFdtdCellParams('open_doorway', 5)).toEqual({ slowness: 1, damping: 1 });
    expect(getFdtdCellParams('concrete_rcc', 5).damping).toBeLessThan(getFdtdCellParams('glass', 5).damping);
  });

  it('rejects invalid material thickness and frequency', () => {
    for (const value of [0, -1, NaN, Infinity]) expect(() => getWallLossDb('brick', 5, value)).toThrow();
    expect(() => getWallLossDb('brick', 3 as 5)).toThrow();
  });
});

describe('ray budgets', () => {
  it('uses exact Friis, band EIRP defaults and additive wall penetration', () => {
    expect(fsplDb(1, 2.4)).toBeCloseTo(40.054224834, 8);
    expect(fsplDb(0, 5)).toBeCloseTo(40.408800173, 8);
    const budget = traceRayBudget(tx, { x: 4, y: 0 }, [wall('a', 1), wall('b', 2, 'brick')], 5);
    expect(budget.txPowerDbm).toBe(23);
    expect(budget.distanceM).toBe(4);
    expect(budget.hitWalls.map(hit => hit.wallId)).toEqual(['a', 'b']);
    expect(budget.finalRssiDbm).toBeCloseTo(-66.470599913, 7);
    expect(budget.diffractionUsed).toBe(false);
    expect(budget.diffractionLossDb).toBe(0);
    expect(budget.qualityBand).toBe('fair');
    expect(budget.estimatedMbps).toBeGreaterThan(0);
    expect(traceRayBudget(tx, { x: 4, y: 0 }, [], 2.4).txPowerDbm).toBe(20);
    expect(traceRayBudget(tx, { x: 4, y: 0 }, [], 6).txPowerDbm).toBe(20);
  });

  it('handles shared wall endpoints once and includes collinear overlap', () => {
    const split: WallSegment[] = [
      { id: 'lower', start: { x: 2, y: -2 }, end: { x: 2, y: 0 }, material: 'brick' },
      { id: 'upper', start: { x: 2, y: 0 }, end: { x: 2, y: 2 }, material: 'brick' },
    ];
    expect(traceRayBudget(tx, { x: 4, y: 0 }, split, 5).hitWalls).toHaveLength(1);
    const along: WallSegment = { id: 'along', start: { x: 1, y: 0 }, end: { x: 3, y: 0 }, material: 'brick' };
    expect(traceRayBudget(tx, { x: 4, y: 0 }, [along], 5).hitWalls[0].lossDb).toBe(11.5);
    expect(traceRayBudget(tx, { x: 2, y: 0 }, [wall('receiver-surface', 2)], 5).hitWalls).toEqual([]);
    expect(traceRayBudget(tx, tx.position, split, 5).distanceM).toBe(0);
  });

  it('preserves crossings under reversed rays and does not hit parallel segments', () => {
    const forward = traceRayBudget(tx, { x: 4, y: 0 }, [wall('rcc', 2)], 5);
    const reverse = traceRayBudget({ ...tx, position: { x: 4, y: 0 } }, tx.position, [wall('rcc', 2)], 5);
    expect(reverse.finalRssiDbm).toBe(forward.finalRssiDbm);
    const parallel: WallSegment = { id: 'parallel', start: { x: 1, y: 1 }, end: { x: 3, y: 1 }, material: 'metal' };
    expect(traceRayBudget(tx, { x: 4, y: 0 }, [parallel], 5).hitWalls).toEqual([]);
    const layers = [wall('first', 2), wall('second', 2.1)];
    expect(traceRayBudget(tx, { x: 4, y: 0 }, layers, 5).hitWalls).toHaveLength(2);
  });

  it('finds a one-bend doorway route through a real gap', () => {
    const walls: WallSegment[] = [
      { id: 'partition', start: { x: 2, y: -5 }, end: { x: 2, y: 1 }, material: 'concrete_rcc' },
      { id: 'opening', start: { x: 2, y: 1 }, end: { x: 2, y: 2 }, material: 'open_doorway' },
      { id: 'upper', start: { x: 2, y: 2 }, end: { x: 2, y: 5 }, material: 'concrete_rcc' },
    ];
    const sealed = traceRayBudget(tx, { x: 4, y: 0 }, [wall('sealed', 2)], 5);
    const opened = traceRayBudget(tx, { x: 4, y: 0 }, walls, 5);
    expect(opened.diffractionUsed).toBe(true);
    expect(opened.diffractionPoint?.x).toBe(2);
    expect(opened.diffractionLossDb).toBeGreaterThanOrEqual(6);
    expect(opened.diffractionLossDb).toBeLessThanOrEqual(11);
    expect(opened.finalRssiDbm - sealed.finalRssiDbm).toBeGreaterThan(10);
    expect(opened.hitWalls).toEqual([]);
  });

  it('does not let an unrelated doorway erase shielding at its bend or on a leg', () => {
    const doorway: WallSegment = { id: 'door', start: { x: 2, y: 1 }, end: { x: 2, y: 2 }, material: 'open_doorway' };
    const solid = wall('solid', 2);
    const sealed = traceRayBudget(tx, { x: 4, y: 0 }, [solid], 5);
    // A crossing doorway is not a cutout in the solid wall.
    const unrelated = { ...doorway, start: { x: 1, y: 0 }, end: { x: 3, y: 0 } };
    expect(traceRayBudget(tx, { x: 4, y: 0 }, [solid, unrelated], 5).finalRssiDbm).toBe(sealed.finalRssiDbm);
    const remote = { ...doorway, start: { x: 3, y: 2 }, end: { x: 3, y: 3 } };
    expect(traceRayBudget(tx, { x: 4, y: 0 }, [solid, remote], 5).diffractionUsed).toBe(false);
  });

  it('does not skip a perpendicular solid wall by bending on its endpoint', () => {
    const walls: WallSegment[] = [
      { id: 'door', start: { x: 2, y: -1 }, end: { x: 2, y: 0 }, material: 'open_doorway' },
      { id: 'solid', start: { x: 1, y: 0 }, end: { x: 2, y: 0 }, material: 'concrete_rcc' },
    ];
    const source = { ...tx, position: { x: 0, y: 2 } };
    const rx = { x: 4, y: -2 };
    // Lower door probes still cross the solid. The upper probe cannot claim
    // an aperture edge through a non-collinear solid's shared endpoint.
    expect(traceRayBudget(source, rx, walls, 5).diffractionUsed).toBe(false);
  });

  it('maps Wi-Fi signal to monotonic throughput and quality boundaries', () => {
    expect([-60, -70, -80, -80.01].map(rssiToQuality)).toEqual(['strong', 'fair', 'weak', 'dead']);
    for (const band of [2.4, 5, 6] as const) {
      const speeds = [-95, -90, -80, -70, -60, -50, -30].map(rssi => rssiToMbps(rssi, band));
      expect(speeds[0]).toBe(0);
      expect(speeds).toEqual([...speeds].sort((a, b) => a - b));
      expect(speeds.at(-1)).toBeLessThanOrEqual(1200);
    }
    expect(rssiToMbps(-50, 5)).toBeGreaterThan(rssiToMbps(-50, 2.4));
  });

  it('rejects nonfinite geometry and negative distances', () => {
    expect(() => fsplDb(-1, 5)).toThrow();
    expect(() => traceRayBudget(tx, { x: NaN, y: 0 }, [], 5)).toThrow();
    expect(() => traceRayBudget({ ...tx, txPowerDbm: Infinity }, { x: 2, y: 0 }, [], 5)).toThrow();
  });
});

describe('delivered coverage and mesh ancestry', () => {
  const nodes: RouterNode[] = [
    tx,
    { id: 'relay', position: { x: 4, y: 5 }, parentId: 'root', backhaulMode: 'wireless' },
    { id: 'leaf', position: { x: 5, y: 5 }, parentId: 'relay', backhaulMode: 'wireless' },
  ];

  it('caps every wireless descendant by its weakest upstream link', () => {
    const grid = evaluateCoverageGrid(floorplan([wall('rcc-a', 1), wall('rcc-b', 2)]), nodes, 5, 1, 1);
    const upstream = grid.backhaulLinks.find(link => link.nodeId === 'relay')!;
    const downstream = grid.backhaulLinks.find(link => link.nodeId === 'leaf')!;
    expect(upstream.status).toBe('choked');
    expect(upstream.rssiDbm).toBeLessThan(-68);
    expect(downstream.capacityMbps).toBeLessThanOrEqual(upstream.capacityMbps);
    expect(grid.mbps[0]).toBeLessThanOrEqual(upstream.capacityMbps + 0.001);
    expect(grid.bestNodeIds[0]).toBe('leaf');
  });

  it('selects delivered Mbps over a stronger but choked satellite RSSI', () => {
    const fixture: RouterNode[] = [
      { id: 'wired-root', position: { x: 5, y: 0 }, txPowerDbm: 0 },
      { id: 'weak-parent', position: { x: 0, y: 0 }, txPowerDbm: -50 },
      { id: 'sat', position: { x: 5, y: 5 }, parentId: 'weak-parent', backhaulMode: 'wireless' },
    ];
    const grid = evaluateCoverageGrid(floorplan(), fixture, 5, 1, 1);
    expect(grid.bestNodeIds[0]).toBe('wired-root');
    expect(grid.mbps[0]).toBeGreaterThan(0);
    expect(grid.rssiDbm[0]).toBeCloseTo(-60.40880017, 4);
  });

  it('preserves an upstream wireless cap through a wired child, but not for wired roots', () => {
    const walls = [wall('a', 1), wall('b', 2)];
    const mixed = evaluateCoverageGrid(floorplan(walls), [nodes[0], nodes[1], { ...nodes[2], backhaulMode: 'wired' }], 5, 1, 1);
    expect(mixed.backhaulLinks[1].capacityMbps).toBe(mixed.backhaulLinks[0].capacityMbps);
    const wired = evaluateCoverageGrid(floorplan(walls), [nodes[0], { ...nodes[1], backhaulMode: 'wired' }], 5, 1, 1);
    expect(wired.backhaulLinks[0].status).toBe('healthy');
    expect(wired.mbps[0]).toBeGreaterThan(mixed.mbps[0]);
  });

  it('resolves parent chains independent of input order and uses the weaker link direction', () => {
    const fixture: RouterNode[] = [
      { id: 'child', position: { x: 5, y: 5 }, parentId: 'parent', backhaulMode: 'wireless', txPowerDbm: -30 },
      { id: 'parent', position: { x: 0, y: 0 } },
    ];
    const grid = evaluateCoverageGrid(floorplan(), fixture, 5, 1, 1);
    const link = grid.backhaulLinks[0];
    expect(link.rssiDbm).toBeCloseTo(-93.41910013, 6);
    expect(link.status).toBe('choked');
    expect(link.capacityMbps).toBeLessThan(1);
    const ordered = evaluateCoverageGrid(floorplan(), [...fixture].reverse(), 5, 1, 1);
    expect(ordered.mbps).toEqual(grid.mbps);
    expect(ordered.bestNodeIds).toEqual(grid.bestNodeIds);
  });

  it('rejects missing parents, cycles, duplicate IDs and malformed grid dimensions', () => {
    expect(() => evaluateCoverageGrid(floorplan(), [{ ...nodes[1], parentId: 'missing' }], 5, 2, 2)).toThrow();
    expect(() => evaluateCoverageGrid(floorplan(), [{ ...nodes[0], parentId: 'relay' }, nodes[1]], 5, 2, 2)).toThrow();
    expect(() => evaluateCoverageGrid(floorplan(), [tx, tx], 5, 2, 2)).toThrow();
    expect(() => evaluateCoverageGrid(floorplan(), [{ ...tx, backhaulMode: 'wireless' }], 5, 2, 2)).toThrow();
    for (const cols of [0, 1.5, Infinity]) expect(() => evaluateCoverageGrid(floorplan(), [tx], 5, cols, 1)).toThrow();
    expect(() => evaluateCoverageGrid({ ...floorplan(), widthM: 0 }, [tx], 5, 1, 1)).toThrow();
  });

  it('uses cell centers and returns empty coverage without access points', () => {
    const grid = evaluateCoverageGrid(floorplan(), [], 5, 2, 2);
    expect(Array.from(grid.rssiDbm)).toEqual([-120, -120, -120, -120]);
    expect(Array.from(grid.mbps)).toEqual([0, 0, 0, 0]);
    expect(grid.bestNodeIds).toEqual(['', '', '', '']);
    expect(grid.backhaulLinks).toEqual([]);
  });
});

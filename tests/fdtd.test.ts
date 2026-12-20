import { describe, expect, it } from 'vitest';
import { FdtdWaveEngine, renderCompositeToRgba } from '../src/core/fdtdWave';
import type { CoverageGrid, Floorplan, WallSegment } from '../src/core/types';

function floorplan(walls: WallSegment[] = []): Floorplan {
  return {
    id: 'test', name: 'Test room', description: 'Synthetic wave test',
    widthM: 10, heightM: 10, walls, rooms: [], sockets: [],
    defaultRouter: { id: 'router', position: { x: 5, y: 5 } },
  };
}

function coverage(): CoverageGrid {
  return {
    cols: 2, rows: 2, widthM: 10, heightM: 10, freqGhz: 5,
    rssiDbm: new Float32Array([-90, -60, -45, -75]),
    mbps: new Float32Array([0, 100, 300, 20]),
    bestNodeIds: ['router', 'router', 'router', 'router'], backhaulLinks: [],
  };
}

function energy(field: Float32Array): number {
  return field.reduce((sum, value) => sum + value * value, 0);
}

describe('illustrative scalar FDTD waves', () => {
  it('propagates a router source beyond its source cell', () => {
    const plan = floorplan();
    const engine = new FdtdWaveEngine(plan, [plan.defaultRouter], 5, { width: 80, height: 80 });
    engine.step(50);
    expect(Math.abs(engine.field[40 * 80 + 50])).toBeGreaterThan(0.00001);
    expect(energy(engine.field)).toBeGreaterThan(0);
  });

  it('keeps the default 256 by 200 solver finite and bounded over 250 steps', () => {
    const plan = floorplan();
    const engine = new FdtdWaveEngine(plan, [plan.defaultRouter], 6);
    engine.step(250);
    expect(engine.field.length).toBe(256 * 200);
    expect(engine.field.every(Number.isFinite)).toBe(true);
    expect(engine.field.some(value => Math.abs(value) > 0.001)).toBe(true);
    expect(engine.field.every(value => Math.abs(value) < 2)).toBe(true);
  });

  it.each([0, -0.1, 0.650001, 0.71, NaN, Infinity])('rejects unstable Courant value %s', courant => {
    expect(() => new FdtdWaveEngine(floorplan(), [], 5, { courant })).toThrow();
  });

  it('accepts the maximum safe Courant number on an anisotropic physical grid', () => {
    const plan = { ...floorplan(), heightM: 2 };
    const engine = new FdtdWaveEngine(plan, [plan.defaultRouter], 2.4, { width: 80, height: 64, courant: 0.65 });
    engine.field[32 * 80 + 40] = 1;
    engine.step(250);
    expect(engine.courant).toBe(0.65);
    expect(engine.field.every(value => Number.isFinite(value) && Math.abs(value) < 2)).toBe(true);
  });

  it('rasterizes centimetre thickness in metres instead of treating walls as zero-width lines', () => {
    const wall: WallSegment = {
      id: 'wall', start: { x: 5, y: 2 }, end: { x: 5, y: 8 }, material: 'concrete_rcc', thicknessCm: 40,
    };
    const engine = new FdtdWaveEngine(floorplan([wall]), [], 5, { width: 100, height: 100 });
    const thickCells = Array.from(engine.slowness.slice(50 * 100, 51 * 100)).filter(value => value > 1);
    expect(thickCells.length).toBe(4);
    expect(engine.slowness[50 * 100 + 45]).toBe(1);
  });

  it.each([2.4, 5, 6] as const)('keeps waves finite with concrete and metal at %s GHz', freqGhz => {
    const plan = floorplan([
      { id: 'concrete', start: { x: 4, y: 0 }, end: { x: 4, y: 10 }, material: 'concrete_rcc' },
      { id: 'metal', start: { x: 0, y: 7 }, end: { x: 10, y: 7 }, material: 'metal' },
      { id: 'door', start: { x: 4, y: 4 }, end: { x: 4, y: 6 }, material: 'open_doorway' },
    ]);
    const engine = new FdtdWaveEngine(plan, [plan.defaultRouter], freqGhz, { width: 80, height: 80 });
    expect(engine.damping[30 * 80 + 31]).toBeLessThan(1);
    expect(engine.damping[30 * 80 + 31]).toBeGreaterThan(0);
    engine.step(250);
    expect(engine.field.every(value => Number.isFinite(value) && Math.abs(value) < 2)).toBe(true);
    expect(energy(engine.field)).toBeGreaterThan(0);
  });

  it.each([true, false])('clears overlapping doorway cells regardless of segment order (%s)', doorFirst => {
    const wall: WallSegment = {
      id: 'wall', start: { x: 5, y: 0 }, end: { x: 5, y: 10 }, material: 'concrete_rcc', thicknessCm: 40,
    };
    const door: WallSegment = {
      id: 'opening', start: { x: 5, y: 4 }, end: { x: 5, y: 6 }, material: 'open_doorway',
    };
    const engine = new FdtdWaveEngine(floorplan(doorFirst ? [door, wall] : [wall, door]), [], 5, { width: 100, height: 100 });
    for (let x = 48; x <= 51; x += 1) {
      expect(engine.slowness[50 * 100 + x]).toBe(1);
      expect(engine.damping[50 * 100 + x]).toBe(engine.damping[50 * 100 + 40]);
    }
    expect(engine.slowness[30 * 100 + 50]).toBeGreaterThan(1);
  });

  it('transmits more wave energy through an aperture than through a sealed metal screen', () => {
    const screen: WallSegment = {
      id: 'screen', start: { x: 5, y: 0 }, end: { x: 5, y: 10 }, material: 'metal', thicknessCm: 40,
    };
    const opening: WallSegment = {
      id: 'opening', start: { x: 5, y: 4 }, end: { x: 5, y: 6 }, material: 'open_doorway',
    };
    const source = { id: 'router', position: { x: 3, y: 5 } };
    const sealed = new FdtdWaveEngine(floorplan([screen]), [source], 5, { width: 100, height: 100 });
    const open = new FdtdWaveEngine(floorplan([opening, screen]), [source], 5, { width: 100, height: 100 });
    sealed.step(150);
    open.step(150);
    let sealedEnergy = 0;
    let openEnergy = 0;
    for (let y = 35; y <= 65; y += 1) {
      for (let x = 60; x <= 75; x += 1) {
        sealedEnergy += sealed.field[y * 100 + x] ** 2;
        openEnergy += open.field[y * 100 + x] ** 2;
      }
    }
    expect(openEnergy).toBeGreaterThan(0.0001);
    expect(openEnergy).toBeGreaterThan(sealedEnergy * 2);
    expect(open.field.every(value => Number.isFinite(value) && Math.abs(value) < 2)).toBe(true);
  });

  it('absorbs an unforced pulse after it reaches the 14-cell border', () => {
    const engine = new FdtdWaveEngine(floorplan(), [], 5, { width: 80, height: 80 });
    engine.field[40 * 80 + 40] = 1;
    engine.step(30);
    const travellingEnergy = energy(engine.field);
    engine.step(470);
    expect(energy(engine.field)).toBeLessThan(travellingEnergy * 0.1);
    expect(engine.damping[40 * 80 + 1]).toBeLessThan(engine.damping[40 * 80 + 13]);
    expect(engine.damping[40 * 80 + 14]).toBe(engine.damping[40 * 80 + 40]);
    expect(engine.damping[40 * 80 + 40]).toBe(1);
    expect(engine.field[0]).toBe(0);
  });

  it('makes batching equivalent to consecutive calls and repairs non-finite input', () => {
    const plan = floorplan();
    const a = new FdtdWaveEngine(plan, [plan.defaultRouter], 5, { width: 48, height: 48 });
    const b = new FdtdWaveEngine(plan, [plan.defaultRouter], 5, { width: 48, height: 48 });
    a.step(20);
    b.step(10);
    b.step(10);
    expect(a.field).toEqual(b.field);
    a.field[24 * 48 + 24] = Infinity;
    a.field[24 * 48 + 25] = NaN;
    a.step(1);
    expect(a.field.every(Number.isFinite)).toBe(true);
    expect(() => a.step(-1)).toThrow();
    expect(() => a.step(0.5)).toThrow();
  });

  it('rejects invalid physical and grid dimensions before allocating buffers', () => {
    expect(() => new FdtdWaveEngine({ ...floorplan(), widthM: 0 }, [], 5)).toThrow();
    expect(() => new FdtdWaveEngine({ ...floorplan(), heightM: Infinity }, [], 5)).toThrow();
    expect(() => new FdtdWaveEngine(floorplan(), [], 5, { width: 30 })).toThrow();
    expect(() => new FdtdWaveEngine(floorplan(), [], 5, { height: 40.5 })).toThrow();
  });
});

describe('numerical RGBA composition without Canvas', () => {
  it('uses the RF grid alone in heatmap mode and the solver alone in waves mode', () => {
    const engine = new FdtdWaveEngine(floorplan(), [], 5, { width: 40, height: 32 });
    const grid = coverage();
    const before = new Uint8ClampedArray(40 * 32 * 4);
    const after = new Uint8ClampedArray(before.length);
    engine.renderCompositeToRgba(before, grid, { mode: 'heatmap' });
    engine.field.fill(0.5);
    engine.renderCompositeToRgba(after, grid, { mode: 'heatmap' });
    expect(after).toEqual(before);
    expect(Array.from(before.slice(0, 3))).not.toEqual(Array.from(before.slice(39 * 4, 39 * 4 + 3)));
    engine.renderCompositeToRgba(before, grid, { mode: 'waves' });
    grid.rssiDbm.fill(-20);
    engine.renderCompositeToRgba(after, grid, { mode: 'waves' });
    expect(after).toEqual(before);
    engine.field.fill(-0.5);
    engine.renderCompositeToRgba(after, grid, { mode: 'waves' });
    expect(after).not.toEqual(before);
  });

  it.each(['waves', 'heatmap', 'hybrid'] as const)('writes bounded opaque pixels in %s mode', mode => {
    const plan = floorplan();
    const engine = new FdtdWaveEngine(plan, [plan.defaultRouter], 5, { width: 40, height: 32 });
    engine.step(20);
    const output = new Uint8ClampedArray(40 * 32 * 4);
    engine.renderCompositeToRgba(output, coverage(), { mode });
    expect(output.some(value => value > 0 && value < 255)).toBe(true);
    for (let i = 3; i < output.length; i += 4) expect(output[i]).toBe(255);
    expect(output.every(value => value >= 0 && value <= 255)).toBe(true);
  });

  it('supports standalone RF composition and rejects inconsistent buffer sizes', () => {
    const grid = coverage();
    const output = new Uint8ClampedArray(16);
    renderCompositeToRgba(output, grid, { mode: 'heatmap' });
    expect(output[3]).toBe(255);
    expect(() => renderCompositeToRgba(new Uint8ClampedArray(12), grid, { mode: 'heatmap' })).toThrow();
    expect(() => renderCompositeToRgba(output, { ...grid, rssiDbm: new Float32Array(3) }, { mode: 'heatmap' })).toThrow();
    expect(() => renderCompositeToRgba(output, grid, { mode: 'waves' })).toThrow();
    expect(() => renderCompositeToRgba(output, grid, { mode: 'hybrid', field: new Float32Array(3) })).toThrow();
  });

  it('composes hybrid pixels from both wave and RF inputs', () => {
    const engine = new FdtdWaveEngine(floorplan(), [], 5, { width: 40, height: 32 });
    const grid = coverage();
    const baseline = new Uint8ClampedArray(40 * 32 * 4);
    const changed = new Uint8ClampedArray(baseline.length);
    engine.renderCompositeToRgba(baseline, grid, { mode: 'hybrid' });
    engine.field.fill(0.25);
    engine.renderCompositeToRgba(changed, grid, { mode: 'hybrid' });
    expect(changed).not.toEqual(baseline);
    baseline.set(changed);
    grid.rssiDbm.fill(-40);
    engine.renderCompositeToRgba(changed, grid, { mode: 'hybrid' });
    expect(changed).not.toEqual(baseline);
  });
});

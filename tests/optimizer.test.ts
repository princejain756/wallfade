import { describe, expect, it } from 'vitest';
import { PRESETS, getPreset } from '../src/core/presets';
import { optimizeDualMesh, optimizeSingleRouter, runPhysicsSelfTest } from '../src/core/optimizer';
import { traceRayBudget } from '../src/core/rfEngine';

describe('synthetic floorplans', () => {
  it('includes the requested measurements, rooms and powered positions', () => {
    expect(PRESETS.map((preset) => preset.id)).toEqual(['mivan-2bhk', 'concrete-3bhk', 'open-loft']);
    const mivan = getPreset('mivan-2bhk');
    expect([mivan.widthM, mivan.heightM]).toEqual([10.5, 8.5]);
    expect(mivan.rooms.map((room) => room.name)).toEqual([
      'Foyer', 'Living Room', 'Kitchen', 'Hallway', 'Master Bedroom', 'WFH Study',
    ]);
    expect(getPreset('concrete-3bhk').widthM).toBe(13.5);
    expect(getPreset('open-loft').heightM).toBe(7.5);
    for (const preset of PRESETS) {
      expect(preset.sockets.some((socket) =>
        socket.position.x === preset.defaultRouter.position.x &&
        socket.position.y === preset.defaultRouter.position.y)).toBe(true);
      for (const socket of preset.sockets) {
        expect(socket.position.x).toBeGreaterThan(0);
        expect(socket.position.x).toBeLessThan(preset.widthM);
        expect(socket.position.y).toBeGreaterThan(0);
        expect(socket.position.y).toBeLessThan(preset.heightM);
      }
    }
    expect(() => getPreset('not-a-preset')).toThrow(/unknown preset/i);
  });

  it('has genuine rear-room dead zones at the foyer ONT', () => {
    const preset = getPreset('mivan-2bhk');
    for (const room of preset.rooms.filter((room) => ['master', 'study'].includes(room.id))) {
      expect(traceRayBudget(preset.defaultRouter, room.samplePoint, preset.walls, 5).finalRssiDbm)
        .toBeLessThanOrEqual(-80);
    }
  });
});

describe('socket-constrained optimization', () => {
  it('raises the Mivan worst-room RSSI by at least 12 dB without moving off a socket', () => {
    const preset = getPreset('mivan-2bhk');
    const result = optimizeSingleRouter(preset, 5);
    expect(preset.sockets).toContain(result.bestSocket);
    expect(result.after.minRoomRssiDbm - result.before.minRoomRssiDbm).toBeGreaterThanOrEqual(12);
    expect(result.after.meanRoomMbps).toBeGreaterThan(result.before.meanRoomMbps);
    expect(result.roomDeltas).toHaveLength(preset.rooms.length);
    expect(result.after.deadZoneRatio).toBeLessThanOrEqual(result.before.deadZoneRatio);
    expect(result.recommendation).toContain(result.bestSocket.label);
  });

  it('rejects an empty powered-socket search space', () => {
    const preset = { ...getPreset('open-loft'), sockets: [] };
    expect(() => optimizeSingleRouter(preset, 5)).toThrow(/socket/i);
  });

  it('detects the real backhaul trap and prefers a healthy wireless corridor socket', () => {
    const preset = getPreset('concrete-3bhk');
    const primary = preset.sockets.find((socket) => socket.id === 'living-ont')!;
    const trapped = preset.sockets.find((socket) => socket.id === 'bedroom-3')!;
    expect(traceRayBudget({ id: 'primary', position: primary.position }, trapped.position, preset.walls, 5)
      .finalRssiDbm).toBeLessThan(-68);
    const result = optimizeDualMesh(preset, primary, 5, 'wireless');
    expect(result.satelliteSocket.id).not.toBe(trapped.id);
    expect(result.backhaulStatus).toBe('healthy');
    expect(result.backhaulRssiDbm).toBeGreaterThanOrEqual(-60);
    expect(result.satelliteNode.parentId).toBe('primary');
    expect(result.after.meanRoomMbps).toBeGreaterThan(result.before.meanRoomMbps);
  });

  it('reports a choked forced satellite and a meaningful wired alternative', () => {
    const preset = getPreset('concrete-3bhk');
    const primary = preset.sockets.find((socket) => socket.id === 'living-ont')!;
    const trapped = preset.sockets.find((socket) => socket.id === 'bedroom-3')!;
    const constrained = { ...preset, sockets: [primary, trapped] };
    const wireless = optimizeDualMesh(constrained, primary, 5, 'wireless');
    const wired = optimizeDualMesh(constrained, primary, 5, 'wired');
    expect(wireless.backhaulStatus).toBe('choked');
    expect(wired.backhaulStatus).toBe('healthy');
    expect(wired.backhaulRssiDbm).toBe(wireless.backhaulRssiDbm);
    expect(wired.after.meanRoomMbps).toBeGreaterThan(wireless.after.meanRoomMbps);
    expect(wired.recommendation).toMatch(/Cat6/);
    expect(wireless.recommendation).toMatch(/choked/);
  });

  it('keeps the open loft a negative control for dead rooms and backhaul warnings', () => {
    const preset = getPreset('open-loft');
    const single = optimizeSingleRouter(preset, 5);
    expect(single.before.rooms.filter((room) => room.rssiDbm < -80)).toHaveLength(0);
    expect(single.before.deadZoneRatio).toBe(0);
    const dual = optimizeDualMesh(preset, preset.sockets[0], 5, 'wireless');
    expect(dual.backhaulStatus).toBe('healthy');
  });

  it('rejects a primary without power and a mesh with no second socket', () => {
    const preset = getPreset('open-loft');
    expect(() => optimizeDualMesh(preset, { id: 'fake', label: 'Fake', position: { x: 4, y: 4 } }, 5, 'wired'))
      .toThrow(/socket/i);
    expect(() => optimizeDualMesh({ ...preset, sockets: [preset.sockets[0]] }, preset.sockets[0], 5, 'wired'))
      .toThrow(/socket/i);
  });
});

describe('physics self-test', () => {
  it('runs seven real checks with per-check timing below the 500 ms budget', () => {
    const result = runPhysicsSelfTest();
    expect(result.checks).toHaveLength(7);
    expect(new Set(result.checks.map((check) => check.id)).size).toBe(7);
    expect(result.checks.filter((check) => !check.passed)).toEqual([]);
    expect(result.passedCount).toBe(7);
    expect(result.totalCount).toBe(7);
    expect(result.passed).toBe(true);
    expect(result.durationMs).toBeLessThan(500);
    for (const check of result.checks) {
      expect(check.durationMs).toBeGreaterThanOrEqual(0);
      expect(check.detail.length).toBeGreaterThan(0);
    }
  });
});

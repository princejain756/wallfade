import { describe, expect, it } from 'vitest';
import { getPreset } from '../src/core/presets';
import { evaluateCoverageGrid } from '../src/core/rfEngine';
import {
  addCustomWall, applyOptimizer, buildFloorplan, buildNodes, calibrationResidual, calibrationResidualForRoom,
  createStudioState, getLiveBackhaul, getMeshBackhaul, getWorstRoom, measureStudio, moveNode, parseCalibration,
  resetWalls, servingRay, setBackhaulMode, setBand, setCalibration, setDisplayMode, setMeshEnabled, setOptimizerMode,
  setSelectedRoom, setWallMaterial, switchPreset, toggleCompareBefore, undoWall, visualGridRows,
} from '../src/state/studioState';

function metricsFor(state: ReturnType<typeof createStudioState>) {
  return measureStudio(buildFloorplan(state), buildNodes(state), state.band);
}

describe('studio preset and band state', () => {
  it('starts on the Mivan 2BHK at 5 GHz on the foyer ONT with no optimizer snapshot', () => {
    const state = createStudioState('mivan-2bhk');
    const preset = getPreset('mivan-2bhk');
    expect(state.presetId).toBe('mivan-2bhk');
    expect(state.band).toBe(5);
    expect(state.primary).toEqual(preset.defaultRouter.position);
    expect(state.meshEnabled).toBe(false);
    expect(state.optimizer).toBeNull();
    expect(state.comparingBefore).toBe(false);
  });

  it('switching preset resets custom walls, overrides, calibration and optimizer state', () => {
    let state = createStudioState('mivan-2bhk');
    state = setWallMaterial(state, 'master-north-west', 'open_doorway');
    state = addCustomWall(state, { x: 0.2, y: 2 }, { x: 1.8, y: 2 }, 'metal');
    state = setCalibration(state, 'study', '-78');
    state = setSelectedRoom(state, 'study');
    state = setDisplayMode(state, 'heatmap');
    state = setOptimizerMode(state, 'mesh');
    state = applyOptimizer(state);
    expect(state.optimizer).not.toBeNull();
    expect(state.calibrationByRoom.study).toBe('-78');

    const next = switchPreset(state, 'concrete-3bhk');
    const preset = getPreset('concrete-3bhk');
    expect(next.presetId).toBe('concrete-3bhk');
    expect(next.primary).toEqual(preset.defaultRouter.position);
    expect(next.satellite).toBeNull();
    expect(next.meshEnabled).toBe(false);
    expect(next.wallOverrides).toEqual({});
    expect(next.customWalls).toEqual([]);
    expect(next.wallHistory).toEqual([]);
    expect(next.calibrationByRoom).toEqual({});
    expect(next.selectedRoomId).toBeNull();
    expect(next.optimizer).toBeNull();
    expect(next.comparingBefore).toBe(false);
    expect(next.band).toBe(5);
    expect(next.displayMode).toBe('heatmap');
    expect(switchPreset(next, 'concrete-3bhk')).toBe(next);
  });

  it('band switch changes dBm and Mbps and clears a stale optimizer snapshot', () => {
    const base = createStudioState('mivan-2bhk');
    const at24 = setBand(base, 2.4);
    const at5 = setBand(base, 5);
    const at6 = setBand(base, 6);
    expect(at24.band).toBe(2.4);
    expect(at6.band).toBe(6);
    expect(setBand(base, 5)).toBe(base);
    const m24 = metricsFor(at24).metrics;
    const m5 = metricsFor(at5).metrics;
    const m6 = metricsFor(at6).metrics;
    expect(m5.minRoomRssiDbm).toBeLessThan(m24.minRoomRssiDbm);
    expect(m6.minRoomRssiDbm).toBeLessThan(m5.minRoomRssiDbm);
    expect(m24.meanRoomMbps).not.toBeCloseTo(m5.meanRoomMbps, 1);
    expect(m5.rooms[0].rssiDbm).not.toBeCloseTo(m24.rooms[0].rssiDbm, 1);

    const optimized = applyOptimizer(base);
    expect(optimized.optimizer).not.toBeNull();
    const switched = setBand(optimized, 2.4);
    expect(switched.optimizer).toBeNull();
    expect(switched.comparingBefore).toBe(false);
    expect(switched.primary).toEqual(optimized.primary);
  });
});

describe('socket-constrained optimizer actions', () => {
  it('snaps the single router to a valid powered socket and lifts the worst room', () => {
    const state = createStudioState('mivan-2bhk');
    const before = metricsFor(state).metrics;
    const optimized = applyOptimizer(state);
    const preset = getPreset('mivan-2bhk');
    expect(optimized.optimizer).not.toBeNull();
    expect(optimized.optimizer!.mode).toBe('single');
    const socket = preset.sockets.find((entry) => entry.position.x === optimized.primary.x && entry.position.y === optimized.primary.y);
    expect(socket).toBeDefined();
    expect(optimized.optimizer!.bestSocketId).toBe(socket!.id);
    expect(optimized.primary).not.toEqual(state.primary);
    const after = metricsFor(optimized).metrics;
    expect(after.minRoomRssiDbm).toBeCloseTo(optimized.optimizer!.after.minRoomRssiDbm, 6);
    expect(after.minRoomRssiDbm - before.minRoomRssiDbm).toBeGreaterThanOrEqual(12);
    expect(optimized.optimizer!.band).toBe(5);
  });

  it('Compare Before flips back to the prior foyer placement and forward again', () => {
    const state = createStudioState('mivan-2bhk');
    const optimized = applyOptimizer(state);
    const beforeWorst = metricsFor(state).metrics;
    const flipped = toggleCompareBefore(optimized);
    expect(flipped.comparingBefore).toBe(true);
    expect(flipped.primary).toEqual(state.primary);
    expect(metricsFor(flipped).metrics.minRoomRssiDbm).toBeCloseTo(beforeWorst.minRoomRssiDbm, 6);
    const forward = toggleCompareBefore(flipped);
    expect(forward.comparingBefore).toBe(false);
    expect(forward.primary).toEqual(optimized.primary);
    expect(toggleCompareBefore(state)).toBe(state);
  });

  it('re-optimizes after a manual drag and clears the snapshot when the user drags again', () => {
    let state = moveNode(createStudioState('mivan-2bhk'), 'primary', { x: 5, y: 4 });
    expect(state.optimizer).toBeNull();
    const optimized = applyOptimizer(state);
    expect(optimized.optimizer).not.toBeNull();
    expect(optimized.primary).not.toEqual(state.primary);
    const preset = getPreset('mivan-2bhk');
    expect(preset.sockets.some((socket) => socket.position.x === optimized.primary.x && socket.position.y === optimized.primary.y)).toBe(true);
    const dragged = moveNode(optimized, 'primary', { x: 3, y: 3 });
    expect(dragged.optimizer).toBeNull();
    expect(dragged.comparingBefore).toBe(false);
    expect(dragged.primary).toEqual({ x: 3, y: 3 });
  });

  it('clamps dragged coordinates inside the floorplan bounds', () => {
    const state = createStudioState('open-loft');
    const dragged = moveNode(state, 'primary', { x: -4, y: 99 });
    expect(dragged.primary.x).toBeCloseTo(0.05, 9);
    expect(dragged.primary.y).toBeCloseTo(getPreset('open-loft').heightM - 0.05, 9);
  });

  it('optimizes 2-node mesh onto two distinct powered sockets and handles the 3BHK backhaul trap', () => {
    const trapped = setOptimizerMode(createStudioState('concrete-3bhk'), 'mesh');
    expect(trapped.meshEnabled).toBe(true);
    expect(trapped.satellite).not.toBeNull();
    const live = getLiveBackhaul(trapped);
    expect(live).not.toBeNull();
    expect(live!.status).toBe('choked');
    expect(live!.hitsRcc).toBe(true);

    const before = metricsFor(trapped).metrics;
    const optimized = applyOptimizer(trapped);
    const preset = getPreset('concrete-3bhk');
    expect(optimized.optimizer).not.toBeNull();
    expect(optimized.optimizer!.mode).toBe('mesh');
    expect(optimized.meshEnabled).toBe(true);
    expect(optimized.satellite).not.toBeNull();
    expect(optimized.primary).not.toEqual(optimized.satellite);
    const primarySocket = preset.sockets.find((socket) => socket.position.x === optimized.primary.x && socket.position.y === optimized.primary.y);
    const satelliteSocket = preset.sockets.find((socket) => socket.position.x === optimized.satellite!.x && socket.position.y === optimized.satellite!.y);
    expect(primarySocket).toBeDefined();
    expect(satelliteSocket).toBeDefined();
    expect(primarySocket!.id).not.toBe(satelliteSocket!.id);
    expect(optimized.optimizer!.satelliteSocketId).toBe(satelliteSocket!.id);
    const after = metricsFor(optimized).metrics;
    expect(after.minRoomRssiDbm).toBeGreaterThanOrEqual(before.minRoomRssiDbm);
    expect(after.meanRoomMbps).toBeGreaterThan(before.meanRoomMbps);
    const healthy = getLiveBackhaul(optimized);
    expect(healthy!.status).not.toBe('choked');

    const flipped = toggleCompareBefore(optimized);
    expect(flipped.comparingBefore).toBe(true);
    expect(flipped.satellite).toEqual(trapped.satellite);
    expect(flipped.primary).toEqual(trapped.primary);
    const nodes = buildNodes(optimized);
    expect(nodes).toHaveLength(2);
    expect(nodes[1].parentId).toBe('primary');
    expect(nodes[1].backhaulMode).toBe('wireless');
  });

  it('wired Cat6 backhaul marks the trap link healthy at 1 Gbps without hiding the RF reading', () => {
    let state = setMeshEnabled(createStudioState('concrete-3bhk'), true);
    const wireless = getLiveBackhaul(state)!;
    state = setBackhaulMode(state, 'wired');
    const wired = getLiveBackhaul(state)!;
    expect(wired.mode).toBe('wired');
    expect(wired.status).toBe('healthy');
    expect(wired.capacityMbps).toBe(1000);
    expect(wired.rssiDbm).toBeCloseTo(wireless.rssiDbm, 9);
    expect(wired.hitWalls.length).toBe(wireless.hitWalls.length);
    const optimized = applyOptimizer(state);
    expect(optimized.optimizer!.backhaulMode).toBe('wired');
    expect(buildNodes(optimized)[1].backhaulMode).toBe('wired');
    expect(getLiveBackhaul(optimized)!.capacityMbps).toBe(1000);
    expect(setMeshEnabled(setMeshEnabled(optimized, false), false).meshEnabled).toBe(false);
  });

  it('reports choked RCC backhaul directly from the geometry helper', () => {
    const preset = getPreset('concrete-3bhk');
    const primary = preset.sockets.find((socket) => socket.id === 'living-ont')!;
    const rear = preset.sockets.find((socket) => socket.id === 'bedroom-3')!;
    const info = getMeshBackhaul(preset, primary.position, rear.position, 5, 'wireless');
    expect(info.status).toBe('choked');
    expect(info.hitsRcc).toBe(true);
    expect(info.capacityMbps).toBe(info.linkMbps);
    expect(info.rssiDbm).toBeLessThan(-68);
  });
});

describe('wall editing and coverage response', () => {
  it('repainting a wall updates the affected room RSSI and records undo history', () => {
    const base = createStudioState('mivan-2bhk');
    const baseMaster = metricsFor(base).metrics.rooms.find((room) => room.roomId === 'master')!;

    const opened = setWallMaterial(base, 'master-north-west', 'open_doorway');
    expect(opened.wallOverrides['master-north-west']).toBe('open_doorway');
    expect(buildFloorplan(opened).walls.find((wall) => wall.id === 'master-north-west')!.material).toBe('open_doorway');
    const openedMaster = metricsFor(opened).metrics.rooms.find((room) => room.roomId === 'master')!;
    expect(openedMaster.rssiDbm).toBeGreaterThan(baseMaster.rssiDbm);

    const shielded = setWallMaterial(base, 'master-north-west', 'metal');
    const shieldedMaster = metricsFor(shielded).metrics.rooms.find((room) => room.roomId === 'master')!;
    expect(shieldedMaster.rssiDbm).toBeLessThan(baseMaster.rssiDbm);

    expect(setWallMaterial(base, 'master-north-west', 'concrete_rcc')).toBe(base);
    const undone = undoWall(opened);
    expect(undone.wallOverrides).toEqual({});
    expect(undone.wallHistory).toHaveLength(0);
    expect(undoWall(base)).toBe(base);
  });

  it('adds custom walls that block signal, then undoes and resets them', () => {
    const base = createStudioState('open-loft');
    const baseSleep = metricsFor(base).metrics.rooms.find((room) => room.roomId === 'sleep')!;
    const walled = addCustomWall(base, { x: 0.1, y: 2.0 }, { x: 9.4, y: 2.0 }, 'metal');
    expect(walled.customWalls).toHaveLength(1);
    expect(walled.customWalls[0].material).toBe('metal');
    expect(walled.customWalls[0].id).toBe('custom-1');
    const sleepAfter = metricsFor(walled).metrics.rooms.find((room) => room.roomId === 'sleep')!;
    expect(sleepAfter.rssiDbm).toBeLessThan(baseSleep.rssiDbm - 20);

    const tooShort = addCustomWall(base, { x: 1, y: 1 }, { x: 1.05, y: 1 }, 'brick');
    expect(tooShort).toBe(base);

    const undone = undoWall(walled);
    expect(undone.customWalls).toEqual([]);
    expect(metricsFor(undone).metrics.rooms.find((room) => room.roomId === 'sleep')!.rssiDbm).toBeCloseTo(baseSleep.rssiDbm, 9);

    const walledAgain = addCustomWall(walled, { x: 3, y: 6 }, { x: 5, y: 6 }, 'brick');
    expect(walledAgain.customWalls[1].id).toBe('custom-2');
    const storedOptimizer = applyOptimizer(walledAgain);
    expect(storedOptimizer.optimizer).not.toBeNull();
    const reset = resetWalls(storedOptimizer);
    expect(reset.customWalls).toEqual([]);
    expect(reset.wallOverrides).toEqual({});
    expect(reset.wallHistory).toEqual([]);
    expect(reset.optimizer).toBeNull();
    expect(resetWalls(base)).toBe(base);
  });
});

describe('phone RSSI calibration', () => {
  it('parses tolerant dBm inputs and rejects junk', () => {
    expect(parseCalibration('-67')).toBe(-67);
    expect(parseCalibration(' \u221267 dBm ')).toBe(-67);
    expect(parseCalibration('-61.5')).toBe(-61.5);
    expect(parseCalibration('0')).toBe(0);
    expect(parseCalibration('')).toBeNull();
    expect(parseCalibration(undefined)).toBeNull();
    expect(parseCalibration('abc')).toBeNull();
    expect(parseCalibration('12')).toBeNull();
    expect(parseCalibration('-140')).toBeNull();
  });

  it('computes the measured minus predicted residual per room', () => {
    const residual = calibrationResidual(-56.2, -61.2);
    expect(residual.deltaDb).toBeCloseTo(-5, 9);
    expect(residual.predictedDbm).toBe(-56.2);
    expect(residual.measuredDbm).toBe(-61.2);
    expect(calibrationResidual(-56.2, -52.2).deltaDb).toBeCloseTo(4, 9);

    let state = createStudioState('mivan-2bhk');
    const predicted = metricsFor(state).metrics.rooms.find((room) => room.roomId === 'study')!.rssiDbm;
    expect(calibrationResidualForRoom(state, 'study', predicted)).toBeNull();
    state = setCalibration(state, 'study', '-78');
    const roomResidual = calibrationResidualForRoom(state, 'study', predicted)!;
    expect(roomResidual.deltaDb).toBeCloseTo(-78 - predicted, 9);
    expect(calibrationResidualForRoom(state, 'master', predicted)).toBeNull();
    state = setCalibration(state, 'study', '');
    expect(state.calibrationByRoom).toEqual({});
  });
});

describe('serving ray and visual coverage helpers', () => {
  it('picks the serving node, crosses real walls and matches room probes', () => {
    const state = createStudioState('mivan-2bhk');
    const floorplan = buildFloorplan(state);
    const nodes = buildNodes(state);
    const studyRoom = floorplan.rooms.find((room) => room.name === 'WFH Study')!;
    const ray = servingRay(floorplan, nodes, studyRoom.samplePoint, state.band);
    expect(ray.nodeId).toBe('primary');
    expect(ray.budget.hitWalls.length).toBeGreaterThan(0);
    expect(ray.deliveredMbps).toBeCloseTo(ray.budget.estimatedMbps, 9);
    const probe = metricsFor(state).metrics.rooms.find((room) => room.roomId === 'study')!;
    expect(ray.budget.finalRssiDbm).toBeCloseTo(probe.rssiDbm, 9);
    expect(getWorstRoom(metricsFor(state).metrics).roomId).toBe('study');
  });

  it('handles diffraction rays and scan grids without throwing', () => {
    const state = createStudioState('mivan-2bhk');
    const floorplan = buildFloorplan(state);
    const nodes = buildNodes(state);
    const living = floorplan.rooms.find((room) => room.name === 'Living Room')!;
    const ray = servingRay(floorplan, nodes, living.samplePoint, state.band);
    expect(Number.isFinite(ray.budget.finalRssiDbm)).toBe(true);
    expect(ray.budget.diffractionUsed).toBe(true);
    expect(ray.budget.diffractionPoint).toBeDefined();

    const rows = visualGridRows(floorplan, 64);
    const grid = evaluateCoverageGrid(floorplan, nodes, state.band, 64, rows);
    expect(grid.cols).toBe(64);
    expect(grid.rows).toBe(rows);
    expect(grid.rssiDbm).toHaveLength(64 * rows);
  });
});

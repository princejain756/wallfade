import { describe, expect, it } from 'vitest';
import { QUALITY_LEGEND, gradeComposite, heatColor, qualityColor } from '../src/components/canvasDraw';
import { buildRfReportMarkdown, reportFileName } from '../src/core/reportExport';
import { FdtdWaveEngine } from '../src/core/fdtdWave';
import { extractWallsFromRgba } from '../src/core/floorplanTrace';
import { getFurnitureForPreset } from '../src/core/furnitureLayout';
import { CUSTOM_FLAT_ID, buildCustomFlat, getPreset } from '../src/core/presets';
import { evaluateCoverageGrid, traceRayBudget } from '../src/core/rfEngine';
import {
  WALL_HEIGHT_CUTAWAY, WALL_HEIGHT_FULL, computeBackhaulBeam, computeWallTransforms,
} from '../src/core/scene3d';
import type { CoverageGrid, WallSegment } from '../src/core/types';
import {
  MAX_CUSTOM_SOCKETS, MAX_CUSTOM_WALLS, addCustomSocket, addCustomWall, applyOptimizer, buildFloorplan, buildNodes,
  createStudioState, formatDbm, formatSigned, getLiveBackhaul, measureStudio, moveNode, parseCalibration,
  removeCustomSocket, replaceCustomWalls, setBackhaulMode, setBand, setCalibration, setCustomDimensions,
  setDisplayMode, setMeshEnabled, setOptimizerMode, setWallMaterial, toggleCompareBefore, undoWall,
} from '../src/state/studioState';
import {
  decodeShareHash, encodeShareHash, sharePayloadFromState, studioStateFromShare,
} from '../src/state/urlState';

describe('3D scene pure geometry', () => {
  const walls: WallSegment[] = [
    { id: 'horizontal', start: { x: 1, y: 2 }, end: { x: 5, y: 2 }, material: 'concrete_rcc' },
    { id: 'vertical', start: { x: 2, y: 1 }, end: { x: 2, y: 4 }, material: 'glass' },
    { id: 'diagonal', start: { x: 0, y: 0 }, end: { x: 3, y: 4 }, material: 'metal' },
    { id: 'door', start: { x: 4, y: 4 }, end: { x: 5, y: 4 }, material: 'open_doorway' },
  ];

  it('exposes the architectural wall heights', () => {
    expect(WALL_HEIGHT_CUTAWAY).toBe(1.45);
    expect(WALL_HEIGHT_FULL).toBe(2.4);
  });

  it('computes lengths, midpoints, yaw angles and thickness for every wall material', () => {
    const [horizontal, vertical, diagonal, door] = computeWallTransforms(walls, 'cutaway');
    expect(horizontal.id).toBe('horizontal');
    expect(horizontal.lengthM).toBeCloseTo(4, 9);
    expect(horizontal.centerX).toBeCloseTo(3, 9);
    expect(horizontal.centerZ).toBeCloseTo(2, 9);
    expect(horizontal.yawRad).toBeCloseTo(0, 9);
    expect(horizontal.thicknessM).toBeCloseTo(0.15, 9);
    expect(horizontal.heightM).toBe(WALL_HEIGHT_CUTAWAY);
    expect(horizontal.isDoorway).toBe(false);

    expect(vertical.lengthM).toBeCloseTo(3, 9);
    expect(vertical.centerX).toBeCloseTo(2, 9);
    expect(vertical.centerZ).toBeCloseTo(2.5, 9);
    // Three.js rotation about +Y: (cos yaw, -sin yaw) aligns local +X with plan (dx, dy) -> world (dx, dz).
    expect(Math.cos(vertical.yawRad)).toBeCloseTo(0, 9);
    expect(-Math.sin(vertical.yawRad)).toBeCloseTo(1, 9);
    expect(vertical.opacity).toBe(0.42);
    expect(vertical.colorHex).toBe('#22D3EE');

    expect(diagonal.lengthM).toBeCloseTo(5, 9);
    expect(diagonal.centerX).toBeCloseTo(1.5, 9);
    expect(diagonal.centerZ).toBeCloseTo(2, 9);
    expect(Math.cos(diagonal.yawRad)).toBeCloseTo(3 / 5, 9);
    expect(-Math.sin(diagonal.yawRad)).toBeCloseTo(4 / 5, 9);
    expect(diagonal.isMetal).toBe(true);

    expect(door.isDoorway).toBe(true);
    expect(door.heightM).toBeCloseTo(0.04, 9);
    expect(door.lengthM).toBeCloseTo(1, 9);
    expect(door.material).toBe('open_doorway');
  });

  it('switches between cutaway and full wall heights while keeping doorway thresholds low', () => {
    const cutaway = computeWallTransforms(walls, 'cutaway');
    const full = computeWallTransforms(walls, 'full');
    expect(cutaway.slice(0, 3).every((wall) => wall.heightM === WALL_HEIGHT_CUTAWAY)).toBe(true);
    expect(full.slice(0, 3).every((wall) => wall.heightM === WALL_HEIGHT_FULL)).toBe(true);
    expect(full[3].heightM).toBeCloseTo(0.04, 9);
    expect(full[3].isDoorway).toBe(true);
  });

  it('assigns distinct material palettes across the preset walls', () => {
    const transforms = computeWallTransforms(getPreset('concrete-3bhk').walls, 'cutaway');
    const rcc = transforms.find((wall) => wall.material === 'concrete_rcc')!;
    const metal = transforms.find((wall) => wall.material === 'metal')!;
    const doorway = transforms.find((wall) => wall.isDoorway)!;
    expect(rcc.colorHex).not.toBe(rcc.topCapHex);
    expect(metal.isMetal).toBe(true);
    expect(doorway.heightM).toBeLessThan(0.1);
    expect(new Set([rcc.colorHex, metal.colorHex, doorway.colorHex]).size).toBe(3);
  });

  it('computes the backhaul beam geometry and status color', () => {
    const primary = { x: 0.18, y: 0.7 };
    const satellite = { x: 8.85, y: 5.02 };
    const healthy = computeBackhaulBeam(primary, satellite, 'healthy');
    expect(healthy.start).toEqual(primary);
    expect(healthy.end).toEqual(satellite);
    expect(healthy.lengthM).toBeCloseTo(Math.hypot(8.67, 4.32), 9);
    expect(healthy.midpoint.x).toBeCloseTo((0.18 + 8.85) / 2, 9);
    expect(healthy.midpoint.y).toBeCloseTo((0.7 + 5.02) / 2, 9);
    expect(healthy.colorHex).toBe('#059669');
    expect(computeBackhaulBeam(primary, satellite, 'degraded').colorHex).toBe('#d97706');
    expect(computeBackhaulBeam(primary, satellite, 'choked').colorHex).toBe('#dc2626');
  });
});

describe('shareable URL hash state', () => {
  it('round-trips a full 2-node mesh payload with wall overrides and 3D view', () => {
    let state = createStudioState('mivan-2bhk');
    state = setBand(state, 6);
    state = setDisplayMode(state, 'heatmap');
    state = setWallMaterial(state, 'living-hall-west', 'glass');
    state = moveNode(state, 'primary', { x: 4.8, y: 3.52 });
    state = setOptimizerMode(state, 'mesh');
    const payload = sharePayloadFromState(state, '3d');
    const hash = encodeShareHash(payload);
    expect(hash.startsWith('#s=')).toBe(true);
    expect(hash).toMatch(/^#s=[A-Za-z0-9_-]+$/);
    const decoded = decodeShareHash(hash);
    expect(decoded).toEqual(payload);
    if (!decoded) throw new Error('expected decoded share payload');
    const hydrated = studioStateFromShare(decoded);
    expect(hydrated.presetId).toBe('mivan-2bhk');
    expect(hydrated.band).toBe(6);
    expect(hydrated.displayMode).toBe('heatmap');
    expect(hydrated.primary).toEqual({ x: 4.8, y: 3.52 });
    expect(hydrated.meshEnabled).toBe(true);
    expect(hydrated.satellite).toEqual(state.satellite);
    expect(hydrated.wallOverrides).toEqual({ 'living-hall-west': 'glass' });
    // The # prefix is optional when decoding.
    expect(decodeShareHash(hash.slice(1))).toEqual(payload);
  });

  it('round-trips a single-router 2D payload', () => {
    const state = createStudioState('open-loft');
    const payload = sharePayloadFromState(state, '2d');
    const decoded = decodeShareHash(encodeShareHash(payload));
    expect(decoded).toEqual(payload);
    expect(decoded?.satellite).toBeNull();
    expect(decoded?.meshEnabled).toBe(false);
  });

  it('returns null on malformed or inconsistent hashes', () => {
    const encodeJson = (value: unknown) => `#s=${Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')}`;
    const base = {
      p: 'mivan-2bhk', b: 5, v: '2d', d: 'hybrid', x: 1, y: 1, s: null, m: false, h: 'wireless', w: {},
    };
    expect(decodeShareHash('')).toBeNull();
    expect(decodeShareHash('#s=')).toBeNull();
    expect(decodeShareHash('#s=not%20base64!')).toBeNull();
    expect(decodeShareHash('#x=abc')).toBeNull();
    expect(decodeShareHash(`#s=${Buffer.from('{not json', 'utf8').toString('base64url')}`)).toBeNull();
    expect(decodeShareHash(encodeJson([]))).toBeNull();
    expect(decodeShareHash(encodeJson({ ...base, p: 'unknown-preset' }))).toBeNull();
    expect(decodeShareHash(encodeJson({ ...base, b: 7 }))).toBeNull();
    expect(decodeShareHash(encodeJson({ ...base, v: '4d' }))).toBeNull();
    expect(decodeShareHash(encodeJson({ ...base, d: 'neon' }))).toBeNull();
    expect(decodeShareHash(encodeJson({ ...base, h: 'fiber' }))).toBeNull();
    expect(decodeShareHash(encodeJson({ ...base, x: 99 }))).toBeNull();
    expect(decodeShareHash(encodeJson({ ...base, y: -1 }))).toBeNull();
    expect(decodeShareHash(encodeJson({ ...base, m: true, s: null }))).toBeNull();
    expect(decodeShareHash(encodeJson({ ...base, m: false, s: [2, 2] }))).toBeNull();
    expect(decodeShareHash(encodeJson({ ...base, m: true, s: [2] }))).toBeNull();
    expect(decodeShareHash(encodeJson({ ...base, s: [999, 2], m: true }))).toBeNull();
    expect(decodeShareHash(encodeJson({ ...base, w: { 'living-hall-west': 'lava' } }))).toBeNull();
    expect(decodeShareHash(encodeJson({ ...base, w: { 'not-a-wall': 'glass' } }))).toBeNull();
    expect(decodeShareHash(encodeJson({ ...base, w: [] }))).toBeNull();
  });
});

describe('RF placement dossier export', () => {
  it('names files as wallfade-<preset>-<band>GHz-report.md', () => {
    expect(reportFileName('mivan-2bhk', 5)).toBe('wallfade-mivan-2bhk-5GHz-report.md');
    expect(reportFileName('concrete-3bhk', 2.4)).toBe('wallfade-concrete-3bhk-2.4GHz-report.md');
  });

  it('renders apartment, before/after room metrics, ITU-R constants, backhaul and calibration residuals', () => {
    const meshInitial = setOptimizerMode(createStudioState('mivan-2bhk'), 'mesh');
    const optimized = setCalibration(applyOptimizer(meshInitial), 'study', '-67');
    const floorplan = buildFloorplan(optimized);
    const metrics = measureStudio(floorplan, buildNodes(optimized), optimized.band).metrics;
    const backhaul = getLiveBackhaul(optimized);
    expect(backhaul).not.toBeNull();
    expect(optimized.meshEnabled).toBe(true);
    const study = metrics.rooms.find((room) => room.roomId === 'study')!;
    const residuals = optimized.calibrationByRoom;
    const markdown = buildRfReportMarkdown({
      floorplan,
      band: optimized.band,
      primary: optimized.primary,
      satellite: optimized.satellite,
      meshEnabled: optimized.meshEnabled,
      backhaulMode: optimized.backhaulMode,
      metrics,
      backhaul,
      calibrationByRoom: residuals,
      optimizer: optimized.optimizer,
      generatedAt: new Date('2026-12-21T00:00:00Z'),
    });

    expect(markdown).toContain('# Wallfade RF Placement Dossier');
    expect(markdown).toContain('Indian Mivan 2BHK');
    expect(markdown).toContain('10.5 m \u00d7 8.5 m');
    expect(markdown).toContain('5 GHz');
    expect(markdown).toContain('## Room Coverage');
    expect(markdown).toContain('### Before vs After');
    for (const room of floorplan.rooms) expect(markdown).toContain(`| ${room.name} |`);
    expect(markdown).toContain('WFH Study');
    expect(markdown).toContain(formatDbm(study.rssiDbm));
    expect(markdown).toContain(`${Math.round(study.mbps)} |`);
    expect(markdown).toContain('Mbps');
    expect(markdown).toContain('Strong');
    expect(markdown).toContain('## Mesh Backhaul');
    expect(markdown).toContain(backhaul!.status);
    expect(markdown).toContain(`${formatDbm(backhaul!.rssiDbm)} dBm`);
    expect(markdown).toContain('## ITU-R P.2040-3 Material Constants');
    expect(markdown).toContain('5.24');
    expect(markdown).toContain('19.5');
    expect(markdown).toContain('## Phone Calibration Residuals');
    expect(markdown).toContain('| WFH Study |');
    expect(markdown).toContain('\u221267.0');
    expect(markdown).toContain(formatSigned(-67 - study.rssiDbm));
    expect(markdown).toContain('FDTD');
    expect(markdown).toContain('ray-casting');
    expect(markdown).toContain('not a site survey');
  });

  it('handles a single-router report with no optimizer or calibration readings', () => {
    const state = createStudioState('open-loft');
    const floorplan = buildFloorplan(state);
    const metrics = measureStudio(floorplan, buildNodes(state), state.band).metrics;
    const markdown = buildRfReportMarkdown({
      floorplan, band: state.band, primary: state.primary, satellite: null, meshEnabled: false,
      backhaulMode: 'wireless', metrics, backhaul: null, calibrationByRoom: {}, optimizer: null,
      generatedAt: new Date('2026-12-21T00:00:00Z'),
    });
    expect(markdown).toContain('Open Studio / Drywall Baseline');
    expect(markdown).toContain('| Room | RSSI (dBm) | Est. Mbps | Band |');
    expect(markdown).toContain('Node 2 (mesh): not enabled');
    expect(markdown).toContain('Single-router configuration; no mesh backhaul link active.');
    expect(markdown).toContain('No phone RSSI readings were entered for this session.');
    for (const room of floorplan.rooms) expect(markdown).toContain(`| ${room.name} | ${formatDbm(metrics.rooms.find((entry) => entry.roomId === room.id)!.rssiDbm)} |`);
  });
});

function makeGrid(cols: number, rows: number, rssi: number[]): CoverageGrid {
  return {
    cols, rows, widthM: 2, heightM: 2, freqGhz: 5,
    rssiDbm: Float32Array.from(rssi),
    mbps: new Float32Array(cols * rows),
    bestNodeIds: Array.from({ length: cols * rows }, () => 'primary'),
    backhaulLinks: [],
  };
}

function pixel(rgba: Uint8ClampedArray, width: number, x: number, y: number): [number, number, number, number] {
  const p = (y * width + x) * 4;
  return [rgba[p], rgba[p + 1], rgba[p + 2], rgba[p + 3]];
}

describe('RF color bands and bilinear gradeComposite', () => {
  it('maps the four bands to distinct colors and keeps a rescued -64.3 dBm room green-gold', () => {
    const strong = heatColor(-55);
    const rescued = heatColor(-64.3);
    const weak = heatColor(-75);
    const dead = heatColor(-85);
    expect(strong[1]).toBeGreaterThan(strong[0]);
    expect(strong[1]).toBeGreaterThan(strong[2]);
    // Green-gold rescued room: green channel clearly dominates and it is not red.
    expect(rescued[1]).toBeGreaterThan(rescued[0] + 40);
    expect(rescued[1]).toBeGreaterThan(rescued[2] + 40);
    expect(weak[0]).toBeGreaterThan(230);
    expect(weak[1]).toBeGreaterThan(90);
    expect(weak[1]).toBeLessThan(140);
    expect(weak[2]).toBeLessThan(50);
    expect(dead[0]).toBeGreaterThan(200);
    expect(dead[1]).toBeLessThan(60);
    expect(dead[2]).toBeLessThan(60);
    expect(weak[0]).not.toBe(dead[0]);
    expect(QUALITY_LEGEND).toHaveLength(4);
    expect(QUALITY_LEGEND[1].gradient).toContain('#10B981');
    expect(QUALITY_LEGEND[1].gradient).toContain('#EAB308');
  });

  it('interpolates smoothly between adjacent RSSI cells instead of nearest-neighbour steps', () => {
    const width = 8;
    const height = 8;
    const field = new Float32Array(width * height);
    // Both cells sit inside the Fair band (-62 emerald side, -68 yellow side).
    const grid = makeGrid(2, 2, [-62, -68, -62, -68]);
    const rgba = new Uint8ClampedArray(width * height * 4);
    gradeComposite(rgba, grid, field, width, height, 'heatmap', false);

    const left = pixel(rgba, width, 0, 3);
    const middleA = pixel(rgba, width, 3, 3);
    const middleB = pixel(rgba, width, 4, 3);
    const right = pixel(rgba, width, 7, 3);
    expect(left[0]).toBeLessThan(middleA[0]);
    expect(middleA[0]).toBeLessThan(middleB[0]);
    expect(middleB[0]).toBeLessThan(right[0]);
    expect(middleA[0] - left[0]).toBeGreaterThan(20);
    expect(right[0] - middleB[0]).toBeGreaterThan(20);

    // Vertical bilinear smoothing across rows as well.
    const vertical = new Uint8ClampedArray(width * height * 4);
    const rowGrid = makeGrid(2, 2, [-62, -62, -68, -68]);
    gradeComposite(vertical, rowGrid, field, width, height, 'heatmap', false);
    const top = pixel(vertical, width, 3, 0);
    const mid = pixel(vertical, width, 3, 3);
    const mid2 = pixel(vertical, width, 3, 4);
    const bottom = pixel(vertical, width, 3, 7);
    expect(top[0]).toBeLessThan(mid[0]);
    expect(mid[0]).toBeLessThan(mid2[0]);
    expect(mid2[0]).toBeLessThan(bottom[0]);
  });

  it('keeps every graded pixel opaque and bounded, and lifts hybrid crests toward bright cyan-white', () => {
    const width = 8;
    const height = 8;
    const grid = makeGrid(2, 2, [-55, -55, -55, -55]);
    const flatField = new Float32Array(width * height);
    const waveField = new Float32Array(width * height);
    waveField.fill(0.2);
    waveField[0] = 0.45;
    waveField[1] = -0.45;
    waveField[2] = 5;
    waveField[3] = Number.NaN;
    const flat = new Uint8ClampedArray(width * height * 4);
    const hybrid = new Uint8ClampedArray(width * height * 4);
    gradeComposite(flat, grid, flatField, width, height, 'hybrid', true);
    gradeComposite(hybrid, grid, waveField, width, height, 'hybrid', true);

    for (let i = 0; i < hybrid.length; i += 4) {
      expect(hybrid[i + 3]).toBe(255);
      for (let channel = 0; channel < 3; channel += 1) {
        const value = hybrid[i + channel];
        expect(Number.isInteger(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(255);
      }
    }
    const calm = pixel(flat, width, 0, 0);
    const crest = pixel(hybrid, width, 0, 0);
    const trough = pixel(hybrid, width, 1, 0);
    expect(crest[2]).toBeGreaterThan(calm[2] + 30);
    expect(crest[1]).toBeGreaterThan(calm[1] + 20);
    expect(trough[1]).toBeLessThan(calm[1] - 15);
    const ridge = pixel(hybrid, width, 2, 0);
    expect(ridge[2]).toBeGreaterThanOrEqual(crest[2]);
  });

  it('uses high-contrast dark-mode quality colors and separates amber-to-orange weak signals', () => {
    expect(qualityColor(-55, true)).toBe('#86EFAC');
    expect(qualityColor(-85, true)).toBe('#F87171');
    const nearFair = heatColor(-71);
    const nearDead = heatColor(-79);
    expect(nearFair[1]).toBeGreaterThan(145);
    expect(nearDead[1]).toBeLessThan(120);
  });
});

describe('regression guards (perf, optimizer, share custom walls, calibration)', () => {
  it('fast evaluateCoverageGrid matches traceRayBudget exactly across Mivan 2BHK and 3BHK Trap', () => {
    for (const presetId of ['mivan-2bhk', 'concrete-3bhk']) {
      const plan = getPreset(presetId);
      const node = { id: 'primary', position: { ...plan.defaultRouter.position } };
      const t0 = performance.now();
      const grid = evaluateCoverageGrid(plan, [node], 5, 112, 83);
      const elapsed = performance.now() - t0;
      expect(elapsed).toBeLessThan(120);
      // Spot-check a dense stride against exact traceRayBudget.
      for (let row = 0; row < grid.rows; row += 7) {
        for (let col = 0; col < grid.cols; col += 9) {
          const pt = { x: (col + 0.5) * plan.widthM / grid.cols, y: (row + 0.5) * plan.heightM / grid.rows };
          const exact = traceRayBudget(node, pt, plan.walls, 5).finalRssiDbm;
          expect(Math.abs(grid.rssiDbm[row * grid.cols + col] - exact)).toBeLessThan(1e-5);
        }
      }
    }
  });

  it('preserves original before snapshot when Optimize Placement is clicked twice', () => {
    const start = createStudioState('mivan-2bhk');
    const once = applyOptimizer(start);
    const twice = applyOptimizer(once);
    expect(once.optimizer).not.toBeNull();
    expect(twice.optimizer).not.toBeNull();
    expect(twice.optimizer!.beforePlacement.primary).toEqual(start.primary);
    expect(twice.optimizer!.before.minRoomRssiDbm).toBeCloseTo(once.optimizer!.before.minRoomRssiDbm, 4);
    expect(twice.optimizer!.recommendation).not.toContain('0.0 dB');
  });

  it('round-trips customWalls inside #s= share URLs', () => {
    const withWall = addCustomWall(createStudioState('mivan-2bhk'), { x: 3.1, y: 1.2 }, { x: 3.1, y: 3.0 }, 'brick');
    const hash = encodeShareHash(sharePayloadFromState(withWall, '2d'));
    const decoded = decodeShareHash(hash);
    expect(decoded).not.toBeNull();
    expect(decoded!.customWalls).toHaveLength(1);
    const restored = studioStateFromShare(decoded!);
    expect(restored.customWalls).toHaveLength(1);
    expect(restored.customWalls[0].material).toBe('brick');
  });

  it('parses pasted dBm strings without truncating units', () => {
    expect(parseCalibration('-67.5 dBm')).toBe(-67.5);
    expect(parseCalibration('−67 dBm')).toBe(-67);
  });
});

describe('Codex gpt-6.3-astra & dual audit regression suite', () => {
  it('global 2-Node Mesh pair search beats greedy on Mivan 2BHK 5 GHz Cat6', () => {
    let state = setOptimizerMode(createStudioState('mivan-2bhk'), 'mesh');
    state = setBackhaulMode(state, 'wired');
    const opt = applyOptimizer(state);
    expect(opt.optimizer).not.toBeNull();
    expect(opt.optimizer!.after.minRoomRssiDbm).toBeGreaterThan(-57.0);
    expect(opt.optimizer!.after.meanRoomMbps).toBeGreaterThan(805);
    expect(opt.optimizer!.bestSocketId).toBe('living-sideboard');
  });

  it('rejects malformed, degenerate, duplicate, preset-colliding, overlapping, and oversized #s= share URLs', () => {
    const encodeJson = (value: unknown) => `#s=${Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')}`;
    const base = {
      p: 'mivan-2bhk', b: 5, v: '2d', d: 'hybrid', x: 1, y: 1, s: null, m: false, h: 'wireless', w: {},
    };
    // Zero-length custom wall used to crash rfEngine with RangeError.
    expect(decodeShareHash(encodeJson({ ...base, c: [['custom-1', 1, 1, 1, 1, 'brick']] }))).toBeNull();
    // Sub-0.25 m custom wall.
    expect(decodeShareHash(encodeJson({ ...base, c: [['custom-1', 1, 1, 1.1, 1, 'brick']] }))).toBeNull();
    // Duplicate custom wall ID.
    expect(decodeShareHash(encodeJson({
      ...base,
      c: [['custom-1', 1, 1, 2, 1, 'brick'], ['custom-1', 1, 2, 2, 2, 'glass']],
    }))).toBeNull();
    // Collides with preset wall ID.
    expect(decodeShareHash(encodeJson({ ...base, c: [['living-hall-west', 1, 1, 2, 1, 'brick']] }))).toBeNull();
    // Overlapping mesh nodes (< 0.15 m separation).
    expect(decodeShareHash(encodeJson({ ...base, m: true, s: [1, 1] }))).toBeNull();
    expect(decodeShareHash(encodeJson({ ...base, m: true, s: [1.05, 1] }))).toBeNull();
    // Exceeds MAX_CUSTOM_WALLS.
    const tooMany = Array.from({ length: MAX_CUSTOM_WALLS + 1 }, (_, i) => [
      `custom-${i + 1}`, 1, 1 + (i % 5) * 0.5, 2, 1 + (i % 5) * 0.5, 'glass',
    ]);
    expect(decodeShareHash(encodeJson({ ...base, c: tooMany }))).toBeNull();
    // Oversized raw hash.
    expect(decodeShareHash(`#s=${'A'.repeat(16385)}`)).toBeNull();
  });

  it('advances customWallSeq past restored IDs so subsequent custom walls never collide', () => {
    const withWall = addCustomWall(createStudioState('mivan-2bhk'), { x: 2, y: 1 }, { x: 3, y: 1 }, 'brick');
    const decoded = decodeShareHash(encodeShareHash(sharePayloadFromState(withWall, '2d')))!;
    const restored = studioStateFromShare(decoded);
    const second = addCustomWall(restored, { x: 2, y: 2 }, { x: 3, y: 2 }, 'glass');
    expect(second.customWalls.map((w) => w.id)).toEqual(['custom-1', 'custom-2']);
  });

  it('rejects NaN coordinates, enforces MAX_CUSTOM_WALLS, and keeps mesh separation >= 0.15 m', () => {
    const start = createStudioState('mivan-2bhk');
    expect(moveNode(start, 'primary', { x: Number.NaN, y: 1 })).toBe(start);
    expect(addCustomWall(start, { x: Number.NaN, y: 1 }, { x: 2, y: 2 }, 'brick')).toBe(start);

    // Near the last socket (10.32, 7.0); setMeshEnabled must pick a different socket >= 0.15 m away.
    const nearLast = moveNode(start, 'primary', { x: 10.3, y: 7.0 });
    const meshed = setMeshEnabled(nearLast, true);
    expect(meshed.satellite).not.toBeNull();
    expect(Math.hypot(meshed.satellite!.x - meshed.primary.x, meshed.satellite!.y - meshed.primary.y)).toBeGreaterThanOrEqual(0.15);

    let capped = createStudioState('open-loft');
    for (let i = 0; i < MAX_CUSTOM_WALLS + 5; i += 1) {
      capped = addCustomWall(capped, { x: 1, y: 1 + (i % 10) * 0.5 }, { x: 2, y: 1 + (i % 10) * 0.5 }, 'glass');
    }
    expect(capped.customWalls).toHaveLength(MAX_CUSTOM_WALLS);
    expect(decodeShareHash(encodeShareHash(sharePayloadFromState(capped, '2d')))).not.toBeNull();
  });

  it('merges split collinear walls so attenuation is not doubled in either RF path', () => {
    const single: WallSegment[] = [{ id: 'whole', start: { x: 2, y: 2 }, end: { x: 6, y: 2 }, material: 'brick' }];
    const split: WallSegment[] = [
      { id: 'left', start: { x: 2, y: 2 }, end: { x: 4, y: 2 }, material: 'brick' },
      { id: 'right', start: { x: 4, y: 2 }, end: { x: 6, y: 2 }, material: 'brick' },
    ];
    const tx = { id: 'primary', position: { x: 1, y: 2 } };
    const rx = { x: 7, y: 2 };
    const exactWhole = traceRayBudget(tx, rx, single, 5).finalRssiDbm;
    const exactSplit = traceRayBudget(tx, rx, split, 5).finalRssiDbm;
    expect(exactSplit).toBeCloseTo(exactWhole, 9);

    const planBase = {
      id: 'collinear', name: 'Collinear', description: 'test', widthM: 8, heightM: 4,
      rooms: [], sockets: [], defaultRouter: tx,
    };
    const gridWhole = evaluateCoverageGrid({ ...planBase, walls: single }, [tx], 5, 8, 1);
    const gridSplit = evaluateCoverageGrid({ ...planBase, walls: split }, [tx], 5, 8, 1);
    expect(gridSplit.rssiDbm[6]).toBeCloseTo(gridWhole.rssiDbm[6], 6);
  });

  it('preserves user-drawn custom solid walls across preset open_doorway segments in FDTD', () => {
    const base = getPreset('open-loft');
    const custom = { id: 'custom-1', start: { x: 6, y: 2.4 }, end: { x: 6, y: 4.3 }, material: 'concrete_rcc' as const };
    const engine = new FdtdWaveEngine({ ...base, walls: [...base.walls, custom] }, [base.defaultRouter], 5);
    const cx = Math.floor((6 / base.widthM) * engine.width);
    const cy = Math.floor((3.3 / base.heightM) * engine.height);
    expect(engine.slowness[cy * engine.width + cx]).toBeGreaterThan(1.5);
  });

  it('isolates phone calibration readings by frequency band and formats zero cleanly', () => {
    let state = setCalibration(createStudioState('mivan-2bhk'), 'study', '-91.4');
    state = setBand(state, 2.4);
    expect(state.calibrationByRoom).toEqual({});
    state = setBand(state, 5);
    expect(state.calibrationByRoom.study).toBe('-91.4');
    expect(formatDbm(0)).toBe('0.0');
    expect(formatSigned(0.02, 0)).toBe('0');
  });

  it('clarifies Compare Before scope, Before Mbps, 20 MHz / +20 dBm radio model, and 0.0 dBm in report export', () => {
    let state = setBand(createStudioState('concrete-3bhk'), 2.4);
    state = setOptimizerMode(state, 'mesh');
    state = toggleCompareBefore(applyOptimizer(state));
    state = setCalibration(state, 'living', '0');
    const floorplan = buildFloorplan(state);
    const metrics = measureStudio(floorplan, buildNodes(state), state.band).metrics;
    const backhaul = getLiveBackhaul(state);
    const md = buildRfReportMarkdown({
      floorplan, band: state.band, primary: state.primary, satellite: state.satellite,
      meshEnabled: state.meshEnabled, backhaulMode: state.backhaulMode, metrics, backhaul,
      calibrationByRoom: state.calibrationByRoom, optimizer: state.optimizer, comparingBefore: state.comparingBefore,
      generatedAt: new Date('2026-12-26T00:00:00Z'),
    });
    expect(md).toContain('20 MHz, 2\u00d72, +20 dBm EIRP');
    expect(md).toContain('Before (Mbps)');
    expect(md).toContain('Scope: Active **Before placement**');
    expect(md).toContain('Predictions below reflect the active **Before placement**');
    expect(md).toContain('| 0.0 |');
    expect(md).not.toContain('| +0.0 |');
  });

  it('uses Object.hasOwn in getFurnitureForPreset', () => {
    expect(getFurnitureForPreset('toString')).toEqual([]);
  });
});

describe('Custom Flat, custom sockets, and local brochure wall auto-tracer', () => {
  it('builds Custom Flat with clamped dimensions, resizes safely, and drops degenerate walls', () => {
    const plan = buildCustomFlat(12.2, 9.7);
    expect(plan.id).toBe(CUSTOM_FLAT_ID);
    expect(plan.widthM).toBe(12);
    expect(plan.heightM).toBe(9.5);
    expect(plan.rooms).toHaveLength(4);
    expect(plan.sockets).toHaveLength(4);

    let state = createStudioState(CUSTOM_FLAT_ID);
    state = addCustomWall(state, { x: 8, y: 1 }, { x: 9.5, y: 1 }, 'concrete_rcc');
    state = setCustomDimensions(state, 6, 5);
    expect(state.customWidthM).toBe(6);
    expect(state.customHeightM).toBe(5);
    // Clamped wall at x=8..9.5 shrinks to 0 inside 6 m width and must be dropped.
    expect(state.customWalls).toHaveLength(0);
    // Clamping preserves bounds even for extreme inputs.
    const clamped = setCustomDimensions(state, 99, 1);
    expect(clamped.customWidthM).toBe(20);
    expect(clamped.customHeightM).toBe(4);
  });

  it('adds, caps, removes, and round-trips custom sockets and dimensions in #s= share URLs', () => {
    let state = setCustomDimensions(createStudioState(CUSTOM_FLAT_ID), 12, 9);
    state = addCustomSocket(state, { x: 5.5, y: 4.5 });
    state = addCustomSocket(state, { x: 5.55, y: 4.52 }); // too close (< 0.25 m), ignored
    expect(state.customSockets).toHaveLength(1);
    expect(state.customSockets[0].id).toBe('socket-1');

    // Share URL round-trip preserves dm and k and advances customSocketSeq.
    const payload = sharePayloadFromState(state, '2d');
    const hash = encodeShareHash(payload);
    const decoded = decodeShareHash(hash);
    expect(decoded).toEqual(payload);
    const restored = studioStateFromShare(decoded!);
    expect(restored.customWidthM).toBe(12);
    expect(restored.customHeightM).toBe(9);
    expect(restored.customSockets).toHaveLength(1);
    const added = addCustomSocket(restored, { x: 3, y: 3 });
    expect(added.customSockets[1].id).toBe('socket-2');

    // Removing a custom socket works; preset sockets are protected.
    expect(removeCustomSocket(added, 'custom-entry').customSockets).toHaveLength(2);
    expect(removeCustomSocket(added, 'socket-1').customSockets).toHaveLength(1);

    // Enforces MAX_CUSTOM_SOCKETS cap.
    let capped = createStudioState(CUSTOM_FLAT_ID);
    for (let i = 0; i < MAX_CUSTOM_SOCKETS + 4; i += 1) {
      capped = addCustomSocket(capped, { x: 1.5 + (i % 5) * 1.5, y: 1.5 + Math.floor(i / 5) * 1.5 });
    }
    expect(capped.customSockets).toHaveLength(MAX_CUSTOM_SOCKETS);

    // Rejects invalid dm on non-custom presets and colliding socket IDs.
    const encodeJson = (value: unknown) => `#s=${Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')}`;
    const base = { p: 'mivan-2bhk', b: 5, v: '2d', d: 'hybrid', x: 1, y: 1, s: null, m: false, h: 'wireless', w: {} };
    expect(decodeShareHash(encodeJson({ ...base, dm: [12, 9] }))).toBeNull();
    expect(decodeShareHash(encodeJson({ ...base, p: CUSTOM_FLAT_ID, dm: [30, 9] }))).toBeNull();
    expect(decodeShareHash(encodeJson({ ...base, k: [['foyer-ont', 2, 2, 'Dup']] }))).toBeNull();
  });

  it('replaces custom walls with full undo history', () => {
    let state = addCustomWall(createStudioState(CUSTOM_FLAT_ID), { x: 2, y: 2 }, { x: 4, y: 2 }, 'brick');
    state = replaceCustomWalls(state, [
      { start: { x: 5, y: 1 }, end: { x: 5, y: 6 }, material: 'concrete_rcc' },
      { start: { x: 1, y: 1 }, end: { x: 1.1, y: 1 }, material: 'concrete_rcc' }, // too short, skipped
    ]);
    expect(state.customWalls).toHaveLength(1);
    expect(state.customWalls[0].material).toBe('concrete_rcc');
    const undone = undoWall(state);
    expect(undone.customWalls).toHaveLength(1);
    expect(undone.customWalls[0].material).toBe('brick');
  });

  it('extracts interior horizontal and vertical walls from both light brochures and dark blueprints', () => {
    const W = 120;
    const H = 100;
    const makeImg = (bg: number, fg: number) => {
      const buf = new Uint8ClampedArray(W * H * 4);
      for (let i = 0; i < W * H; i += 1) {
        buf[i * 4] = bg; buf[i * 4 + 1] = bg; buf[i * 4 + 2] = bg; buf[i * 4 + 3] = 255;
      }
      const fillRect = (x0: number, y0: number, x1: number, y1: number) => {
        for (let y = y0; y <= y1; y += 1) {
          for (let x = x0; x <= x1; x += 1) {
            const p = (y * W + x) * 4;
            buf[p] = fg; buf[p + 1] = fg; buf[p + 2] = fg;
          }
        }
      };
      // Outer border (should be stripped as perimeter duplicate).
      fillRect(0, 0, W - 1, 2);
      fillRect(0, H - 3, W - 1, H - 1);
      fillRect(0, 0, 2, H - 1);
      fillRect(W - 3, 0, W - 1, H - 1);
      // Interior vertical & horizontal partitions.
      fillRect(58, 12, 60, 88);
      fillRect(10, 49, 108, 51);
      // Tiny text-like speckle (must be ignored).
      fillRect(20, 20, 22, 22);
      return buf;
    };

    const lightWalls = extractWallsFromRgba(makeImg(250, 20), W, H, 10, 8, { material: 'brick' });
    expect(lightWalls.length).toBeGreaterThanOrEqual(2);
    expect(lightWalls.every((w) => w.material === 'brick')).toBe(true);
    const hasVert = lightWalls.some((w) => Math.abs(w.start.x - w.end.x) < 0.1 && Math.abs(w.start.x - 5) < 0.5);
    const hasHoriz = lightWalls.some((w) => Math.abs(w.start.y - w.end.y) < 0.1 && Math.abs(w.start.y - 4) < 0.5);
    expect(hasVert).toBe(true);
    expect(hasHoriz).toBe(true);

    const darkWalls = extractWallsFromRgba(makeImg(18, 235), W, H, 10, 8);
    expect(darkWalls.length).toBeGreaterThanOrEqual(2);

    // Uniform blank image returns [].
    const blank = new Uint8ClampedArray(W * H * 4).fill(255);
    expect(extractWallsFromRgba(blank, W, H, 10, 8)).toEqual([]);

    // Gray lines (luma === otsu threshold) must still be detected.
    const grayWalls = extractWallsFromRgba(makeImg(250, 100), W, H, 10, 8);
    expect(grayWalls.length).toBeGreaterThanOrEqual(2);

    // Thin 3px bright strokes on a high-res dark blueprint must survive downsampling.
    const bw = 720;
    const bh = 600;
    const bp = new Uint8ClampedArray(bw * bh * 4);
    for (let i = 0; i < bw * bh; i += 1) {
      bp[i * 4] = 18; bp[i * 4 + 1] = 18; bp[i * 4 + 2] = 18; bp[i * 4 + 3] = 255;
    }
    const bpRect = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = y0; y <= y1; y += 1) {
        for (let x = x0; x <= x1; x += 1) {
          const p = (y * bw + x) * 4;
          bp[p] = 235; bp[p + 1] = 235; bp[p + 2] = 235;
        }
      }
    };
    bpRect(360, 60, 362, 540);
    bpRect(60, 300, 660, 302);
    expect(extractWallsFromRgba(bp, bw, bh, 12, 10).length).toBeGreaterThanOrEqual(2);
  });

  it('clips walls and deduplicates sockets/clears calibration on Custom Flat shrink, and rejects non-canonical socket IDs', () => {
    let state = createStudioState(CUSTOM_FLAT_ID);
    state = addCustomWall(state, { x: 8, y: 1 }, { x: 8, y: 6 }, 'brick');
    state = addCustomWall(state, { x: 9, y: 1 }, { x: 9, y: 6 }, 'brick');
    state = addCustomSocket(state, { x: 8, y: 2 });
    state = addCustomSocket(state, { x: 9, y: 2 });
    state = setCalibration(state, 'ne', '-70');
    state = setCustomDimensions(state, 6, 8);
    expect(state.customWalls).toHaveLength(0);
    expect(state.customSockets).toHaveLength(0);
    expect(state.calibrationByRoom).toEqual({});
    expect(state.calibrationByBand).toEqual({});

    // Non-canonical and overflowing socket IDs are rejected by decodeShareHash.
    const encodeJson = (value: unknown) => `#s=${Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')}`;
    const base = { p: CUSTOM_FLAT_ID, b: 5, v: '2d', d: 'hybrid', x: 1, y: 1, s: null, m: false, h: 'wireless', w: {} };
    expect(decodeShareHash(encodeJson({ ...base, k: [['desk', 4, 3, 'Desk']] }))).toBeNull();
    expect(decodeShareHash(encodeJson({ ...base, k: [['socket-9007199254740992', 4, 3, 'Huge']] }))).toBeNull();
  });
});

import {
  CUSTOM_FLAT_ID, CUSTOM_HEIGHT_MAX, CUSTOM_HEIGHT_MIN, CUSTOM_WIDTH_MAX, CUSTOM_WIDTH_MIN,
  buildCustomFlat, getPreset,
} from '../core/presets';
import type { FreqBandGhz, Point2D, PowerSocket, WallMaterial, WallSegment } from '../core/types';
import {
  MAX_CUSTOM_SOCKETS, MAX_CUSTOM_WALLS, MIN_CUSTOM_WALL_LENGTH_M, MIN_NODE_SEPARATION_M, createStudioState,
  type BackhaulMode, type DisplayMode, type StudioState,
} from './studioState';

export type ViewMode = '2d' | '3d';

export interface SharePayload {
  presetId: string;
  band: FreqBandGhz;
  viewMode: ViewMode;
  displayMode: DisplayMode;
  primary: Point2D;
  satellite: Point2D | null;
  meshEnabled: boolean;
  backhaulMode: BackhaulMode;
  wallOverrides: Record<string, WallMaterial>;
  customWalls?: WallSegment[];
  customWidthM?: number;
  customHeightM?: number;
  customSockets?: PowerSocket[];
}

const BANDS: readonly FreqBandGhz[] = [2.4, 5, 6];
const VIEW_MODES: readonly ViewMode[] = ['2d', '3d'];
const DISPLAY_MODES: readonly DisplayMode[] = ['hybrid', 'heatmap', 'waves'];
const BACKHAUL_MODES: readonly BackhaulMode[] = ['wireless', 'wired'];
const WALL_MATERIALS: readonly WallMaterial[] = [
  'concrete_rcc', 'brick', 'plasterboard', 'glass', 'wood_door', 'metal', 'open_doorway',
];
const HASH_PREFIX = '#s=';

function encodeBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64Url(payload: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(payload)) return null;
  try {
    const padded = payload.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (payload.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isWallMaterial(value: unknown): value is WallMaterial {
  return typeof value === 'string' && (WALL_MATERIALS as readonly string[]).includes(value);
}

function readPoint(value: unknown, widthM: number, heightM: number): Point2D | null {
  if (!isRecord(value) || !isFiniteNumber(value.x) || !isFiniteNumber(value.y)) return null;
  if (value.x < 0 || value.x > widthM || value.y < 0 || value.y > heightM) return null;
  return { x: value.x, y: value.y };
}

export function encodeShareHash(payload: SharePayload): string {
  const customWalls = (payload.customWalls ?? []).slice(0, MAX_CUSTOM_WALLS).map((wall) => [
    wall.id,
    Math.round(wall.start.x * 1000) / 1000,
    Math.round(wall.start.y * 1000) / 1000,
    Math.round(wall.end.x * 1000) / 1000,
    Math.round(wall.end.y * 1000) / 1000,
    wall.material,
  ]);
  const compact: Record<string, unknown> = {
    p: payload.presetId,
    b: payload.band,
    v: payload.viewMode,
    d: payload.displayMode,
    x: Math.round(payload.primary.x * 1000) / 1000,
    y: Math.round(payload.primary.y * 1000) / 1000,
    s: payload.satellite ? [Math.round(payload.satellite.x * 1000) / 1000, Math.round(payload.satellite.y * 1000) / 1000] : null,
    m: payload.meshEnabled,
    h: payload.backhaulMode,
    w: payload.wallOverrides,
  };
  if (customWalls.length > 0) compact.c = customWalls;
  if (payload.presetId === CUSTOM_FLAT_ID && payload.customWidthM !== undefined && payload.customHeightM !== undefined) {
    const w = Math.round(payload.customWidthM * 2) / 2;
    const h = Math.round(payload.customHeightM * 2) / 2;
    if (w !== 10 || h !== 8) compact.dm = [w, h];
  }
  const customSockets = (payload.customSockets ?? []).slice(0, MAX_CUSTOM_SOCKETS).map((socket) => [
    socket.id,
    Math.round(socket.position.x * 1000) / 1000,
    Math.round(socket.position.y * 1000) / 1000,
    socket.label.slice(0, 40),
  ]);
  if (customSockets.length > 0) compact.k = customSockets;
  return `${HASH_PREFIX}${encodeBase64Url(JSON.stringify(compact))}`;
}

export function decodeShareHash(hash: string): SharePayload | null {
  if (typeof hash !== 'string') return null;
  const trimmed = hash.startsWith('#') ? hash : `#${hash}`;
  if (!trimmed.startsWith(HASH_PREFIX)) return null;
  const encoded = trimmed.slice(HASH_PREFIX.length);
  if (encoded.length === 0 || encoded.length > 16384) return null;
  const json = decodeBase64Url(encoded);
  if (json === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;

  const presetId = parsed.p;
  if (typeof presetId !== 'string') return null;
  let customWidthM: number | undefined;
  let customHeightM: number | undefined;
  if (parsed.dm !== undefined) {
    if (presetId !== CUSTOM_FLAT_ID || !Array.isArray(parsed.dm) || parsed.dm.length !== 2) return null;
    const [w, h] = parsed.dm;
    if (!isFiniteNumber(w) || !isFiniteNumber(h)) return null;
    if (w < CUSTOM_WIDTH_MIN || w > CUSTOM_WIDTH_MAX || h < CUSTOM_HEIGHT_MIN || h > CUSTOM_HEIGHT_MAX) return null;
    customWidthM = Math.round(w * 2) / 2;
    customHeightM = Math.round(h * 2) / 2;
  } else if (presetId === CUSTOM_FLAT_ID) {
    customWidthM = 10;
    customHeightM = 8;
  }
  let preset;
  try {
    preset = presetId === CUSTOM_FLAT_ID ? buildCustomFlat(customWidthM, customHeightM) : getPreset(presetId);
  } catch {
    return null;
  }
  if (parsed.b !== 2.4 && parsed.b !== 5 && parsed.b !== 6) return null;
  const band = parsed.b as FreqBandGhz;
  if (typeof parsed.v !== 'string' || !(VIEW_MODES as readonly string[]).includes(parsed.v)) return null;
  if (typeof parsed.d !== 'string' || !(DISPLAY_MODES as readonly string[]).includes(parsed.d)) return null;
  if (typeof parsed.h !== 'string' || !(BACKHAUL_MODES as readonly string[]).includes(parsed.h)) return null;
  if (typeof parsed.m !== 'boolean') return null;
  if (!Array.isArray(parsed.s) && parsed.s !== null) return null;

  const primary = readPoint({ x: parsed.x, y: parsed.y }, preset.widthM, preset.heightM);
  if (!primary) return null;

  let satellite: Point2D | null = null;
  if (parsed.s !== null) {
    const tuple = parsed.s as unknown[];
    if (tuple.length !== 2 || !isFiniteNumber(tuple[0]) || !isFiniteNumber(tuple[1])) return null;
    satellite = readPoint({ x: tuple[0], y: tuple[1] }, preset.widthM, preset.heightM);
    if (!satellite) return null;
  }
  // A mesh flag without a satellite (or a stray satellite on a single-router link) is inconsistent.
  if (parsed.m && !satellite) return null;
  if (!parsed.m && satellite) return null;
  if (satellite && Math.hypot(primary.x - satellite.x, primary.y - satellite.y) < MIN_NODE_SEPARATION_M) return null;

  if (!isRecord(parsed.w)) return null;
  const presetWallIds = new Set(preset.walls.map((wall) => wall.id));
  const wallOverrides: Record<string, WallMaterial> = {};
  for (const [wallId, material] of Object.entries(parsed.w)) {
    if (!presetWallIds.has(wallId) || !isWallMaterial(material)) return null;
    wallOverrides[wallId] = material;
  }

  const customWalls: WallSegment[] = [];
  if (parsed.c !== undefined) {
    if (!Array.isArray(parsed.c) || parsed.c.length > MAX_CUSTOM_WALLS) return null;
    const seenWallIds = new Set(presetWallIds);
    for (const entry of parsed.c) {
      if (!Array.isArray(entry) || entry.length !== 6) return null;
      const [id, x1, y1, x2, y2, material] = entry;
      if (typeof id !== 'string' || !id || id.length > 64 || seenWallIds.has(id) || !isWallMaterial(material)) return null;
      const start = readPoint({ x: x1, y: y1 }, preset.widthM, preset.heightM);
      const end = readPoint({ x: x2, y: y2 }, preset.widthM, preset.heightM);
      if (!start || !end) return null;
      if (Math.hypot(end.x - start.x, end.y - start.y) < MIN_CUSTOM_WALL_LENGTH_M) return null;
      seenWallIds.add(id);
      customWalls.push({ id, start, end, material });
    }
  }

  const customSockets: PowerSocket[] = [];
  if (parsed.k !== undefined) {
    if (!Array.isArray(parsed.k) || parsed.k.length > MAX_CUSTOM_SOCKETS) return null;
    const seenSocketIds = new Set(preset.sockets.map((socket) => socket.id));
    const acceptedPositions: Point2D[] = preset.sockets.map((socket) => socket.position);
    for (const entry of parsed.k) {
      if (!Array.isArray(entry) || entry.length !== 4) return null;
      const [id, x, y, label] = entry;
      if (typeof id !== 'string' || !/^socket-[1-9]\d{0,8}$/.test(id) || seenSocketIds.has(id)) return null;
      if (typeof label !== 'string' || !label.trim() || label.length > 40) return null;
      const pos = readPoint({ x, y }, preset.widthM, preset.heightM);
      if (!pos) return null;
      if (acceptedPositions.some((existing) => Math.hypot(existing.x - pos.x, existing.y - pos.y) < 0.25)) return null;
      seenSocketIds.add(id);
      acceptedPositions.push(pos);
      customSockets.push({ id, label: label.trim(), position: pos });
    }
  }

  return {
    presetId,
    band,
    viewMode: parsed.v as ViewMode,
    displayMode: parsed.d as DisplayMode,
    primary,
    satellite,
    meshEnabled: parsed.m,
    backhaulMode: parsed.h as BackhaulMode,
    wallOverrides,
    ...(customWalls.length > 0 ? { customWalls } : {}),
    ...(presetId === CUSTOM_FLAT_ID ? { customWidthM, customHeightM } : {}),
    ...(customSockets.length > 0 ? { customSockets } : {}),
  };
}

export function sharePayloadFromState(state: StudioState, viewMode: ViewMode): SharePayload {
  return {
    presetId: state.presetId,
    band: state.band,
    viewMode,
    displayMode: state.displayMode,
    primary: { ...state.primary },
    satellite: state.satellite ? { ...state.satellite } : null,
    meshEnabled: state.meshEnabled,
    backhaulMode: state.backhaulMode,
    wallOverrides: { ...state.wallOverrides },
    ...(state.customWalls.length > 0
      ? { customWalls: state.customWalls.map((wall) => ({ ...wall, start: { ...wall.start }, end: { ...wall.end } })) }
      : {}),
    ...(state.presetId === CUSTOM_FLAT_ID ? { customWidthM: state.customWidthM, customHeightM: state.customHeightM } : {}),
    ...(state.customSockets.length > 0
      ? { customSockets: state.customSockets.map((socket) => ({ ...socket, position: { ...socket.position } })) }
      : {}),
  };
}

export function studioStateFromShare(payload: SharePayload): StudioState {
  const base = createStudioState(payload.presetId);
  const customWalls = (payload.customWalls ?? []).map((wall) => ({ ...wall, start: { ...wall.start }, end: { ...wall.end } }));
  let maxSeq = 0;
  for (const wall of customWalls) {
    const match = /^custom-(\d+)$/.exec(wall.id);
    if (match) maxSeq = Math.max(maxSeq, Number(match[1]));
  }
  const customSockets = (payload.customSockets ?? []).map((socket) => ({ ...socket, position: { ...socket.position } }));
  let maxSocketSeq = 0;
  for (const socket of customSockets) {
    const match = /^socket-([1-9]\d{0,8})$/.exec(socket.id);
    if (match) maxSocketSeq = Math.max(maxSocketSeq, Number(match[1]));
  }
  return {
    ...base,
    band: payload.band,
    displayMode: payload.displayMode,
    primary: { ...payload.primary },
    satellite: payload.satellite ? { ...payload.satellite } : null,
    meshEnabled: payload.meshEnabled,
    backhaulMode: payload.backhaulMode,
    wallOverrides: { ...payload.wallOverrides },
    customWalls,
    customWallSeq: maxSeq + 1,
    customWidthM: payload.presetId === CUSTOM_FLAT_ID ? (payload.customWidthM ?? 10) : base.customWidthM,
    customHeightM: payload.presetId === CUSTOM_FLAT_ID ? (payload.customHeightM ?? 8) : base.customHeightM,
    customSockets,
    customSocketSeq: maxSocketSeq + 1,
  };
}

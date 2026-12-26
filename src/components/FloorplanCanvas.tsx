import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Image as ImageIcon, Move, Pause, Pencil, Play, Plug, RotateCcw, ScanLine, Trash2, Undo2 } from 'lucide-react';
import { FdtdWaveEngine, renderCompositeToRgba } from '../core/fdtdWave';
import { traceImageToWalls } from '../core/floorplanTrace';
import type { RoomMetric } from '../core/optimizer';
import { CUSTOM_FLAT_ID, CUSTOM_HEIGHT_MAX, CUSTOM_HEIGHT_MIN, CUSTOM_WIDTH_MAX, CUSTOM_WIDTH_MIN } from '../core/presets';
import type { CoverageGrid, Floorplan, FreqBandGhz, Point2D, RouterNode, WallMaterial, WallSegment } from '../core/types';
import {
  DISPLAY_OPTIONS, MAX_CUSTOM_SOCKETS, MAX_CUSTOM_WALLS, WALL_MATERIALS, clampToPlan, findRoomAt, findSocketAt, formatDbm, materialShortName, snapToPlan,
  type DisplayMode, type OptimizerSnapshot, type ServingRay, type ToolMode,
} from '../state/studioState';
import {
  QUALITY_LEGEND, drawLabelPill, drawPuck, drawWall, fitText, gradeComposite, qualityColor, roundRect, wallDisplayWidth, wallStyle,
} from './canvasDraw';

export interface FloorplanCanvasProps {
  floorplan: Floorplan;
  nodes: RouterNode[];
  band: FreqBandGhz;
  displayCoverage: CoverageGrid;
  roomMetrics: RoomMetric[];
  displayMode: DisplayMode;
  playing: boolean;
  isDark: boolean;
  toolMode: ToolMode;
  paintMaterial: WallMaterial;
  selectedRoomId: string | null;
  optimizer: OptimizerSnapshot | null;
  comparingBefore: boolean;
  hoverRay: ServingRay | null;
  canUndo: boolean;
  canResetWalls: boolean;
  customWallCount: number;
  customWidthM: number;
  customHeightM: number;
  customSocketCount: number;
  onDisplay: (mode: DisplayMode) => void;
  onTogglePlaying: () => void;
  onMoveNode: (nodeId: 'primary' | 'satellite', position: Point2D) => void;
  onPaintWall: (wallId: string, material: WallMaterial) => void;
  onAddWall: (start: Point2D, end: Point2D, material: WallMaterial) => void;
  onReplaceCustomWalls: (segments: ReadonlyArray<{ start: Point2D; end: Point2D; material: WallMaterial }>) => void;
  onCustomDimensions: (widthM: number, heightM: number) => void;
  onAddSocket: (position: Point2D) => void;
  onRemoveSocket: (socketId: string) => void;
  onUndoWall: () => void;
  onResetWalls: () => void;
  onSelectRoom: (roomId: string | null) => void;
  onHover: (point: Point2D | null) => void;
  onToolModeChange: (mode: ToolMode) => void;
  onPaintMaterialChange: (material: WallMaterial) => void;
}

interface DraftWall { start: Point2D; current: Point2D; pointerId: number }

const SWATCH: Record<WallMaterial, string> = {
  concrete_rcc: '#1F2937',
  brick: '#B45309',
  plasterboard: '#64748B',
  glass: '#0891B2',
  wood_door: '#D97706',
  metal: '#334155',
  open_doorway: 'transparent',
};

function distanceToSegment(point: Point2D, a: Point2D, b: Point2D): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const len2 = vx * vx + vy * vy;
  if (len2 === 0) return Math.hypot(point.x - a.x, point.y - a.y);
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * vx + (point.y - a.y) * vy) / len2));
  return Math.hypot(point.x - (a.x + t * vx), point.y - (a.y + t * vy));
}

function findWallAt(walls: WallSegment[], point: Point2D, maxDistanceM: number): WallSegment | null {
  let best: WallSegment | null = null;
  let bestDistance = maxDistanceM;
  for (const wall of walls) {
    const distance = distanceToSegment(point, wall.start, wall.end);
    if (distance <= bestDistance) { best = wall; bestDistance = distance; }
  }
  return best;
}

export function FloorplanCanvas(props: FloorplanCanvasProps) {
  const {
    floorplan, nodes, band, displayCoverage, roomMetrics, displayMode, playing, isDark, toolMode,
    paintMaterial, selectedRoomId, hoverRay, canUndo, canResetWalls, customWallCount,
    customWidthM, customHeightM, customSocketCount,
    onMoveNode, onPaintWall, onAddWall, onReplaceCustomWalls, onCustomDimensions, onAddSocket,
    onRemoveSocket, onUndoWall, onResetWalls, onSelectRoom, onHover,
    onToolModeChange, onPaintMaterialChange,
  } = props;

  const areaRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<FdtdWaveEngine | null>(null);
  const offscreenRef = useRef<HTMLCanvasElement | null>(null);
  const imageDataRef = useRef<ImageData | null>(null);
  const dirtyRef = useRef(true);
  const drawRef = useRef<() => void>(() => {});
  const sizeRef = useRef({ w: 0, h: 0 });

  const dragRef = useRef<{ nodeId: 'primary' | 'satellite'; pointerId: number } | null>(null);
  const pendingMoveRef = useRef<{ nodeId: 'primary' | 'satellite'; target: Point2D } | null>(null);
  const moveRafRef = useRef<number | null>(null);
  const draftRef = useRef<DraftWall | null>(null);
  const clickRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const snapSocketRef = useRef<string | null>(null);
  const hoveredNodeRef = useRef<'primary' | 'satellite' | null>(null);
  const lastHoverRef = useRef<Point2D | null>(null);
  const kbNodeRef = useRef<'primary' | 'satellite'>('primary');
  const kbWallIdxRef = useRef(0);
  const kbCursorRef = useRef<Point2D>({ x: floorplan.widthM / 2, y: floorplan.heightM / 2 });
  const uploadSeqRef = useRef(0);
  const [kbStatus, setKbStatus] = useState('');

  const [area, setArea] = useState({ w: 0, h: 0 });
  const [underlayUrl, setUnderlayUrl] = useState<string | null>(null);
  const [underlayName, setUnderlayName] = useState('');
  const [underlayOpacity, setUnderlayOpacity] = useState(0.45);
  const [underlayError, setUnderlayError] = useState<string | null>(null);
  const [underlayReady, setUnderlayReady] = useState(false);
  const [traceStatus, setTraceStatus] = useState<string | null>(null);
  const [widthDraft, setWidthDraft] = useState(String(customWidthM));
  const [depthDraft, setDepthDraft] = useState(String(customHeightM));
  const underlayImgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    setWidthDraft(String(customWidthM));
  }, [customWidthM]);

  useEffect(() => {
    setDepthDraft(String(customHeightM));
  }, [customHeightM]);

  const commitDimensions = (rawW: string, rawD: string) => {
    const parsedW = Number(rawW.trim());
    const parsedD = Number(rawD.trim());
    const nextW = rawW.trim() !== '' && Number.isFinite(parsedW) ? parsedW : customWidthM;
    const nextD = rawD.trim() !== '' && Number.isFinite(parsedD) ? parsedD : customHeightM;
    setTraceStatus(null);
    onCustomDimensions(nextW, nextD);
    setWidthDraft(String(Math.round(Math.min(CUSTOM_WIDTH_MAX, Math.max(CUSTOM_WIDTH_MIN, nextW)) * 2) / 2));
    setDepthDraft(String(Math.round(Math.min(CUSTOM_HEIGHT_MAX, Math.max(CUSTOM_HEIGHT_MIN, nextD)) * 2) / 2));
  };

  const cancelPendingMove = () => {
    if (moveRafRef.current !== null) {
      cancelAnimationFrame(moveRafRef.current);
      moveRafRef.current = null;
    }
    pendingMoveRef.current = null;
  };

  const aspect = floorplan.widthM / floorplan.heightM;
  const fitW = area.w > 40 && area.h > 40 ? Math.max(120, Math.min(area.w, area.h * aspect)) : 0;
  const fitH = fitW > 0 ? fitW / aspect : 0;
  sizeRef.current = { w: fitW, h: fitH };
  const pxPerMeter = fitW > 0 ? fitW / floorplan.widthM : 1;

  // Latest props are read by pointer handlers and the render loop.
  const latestRef = useRef(props);
  latestRef.current = props;

  useEffect(() => {
    const element = areaRef.current;
    if (!element) return;
    const update = () => {
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      const padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
      setArea({ w: Math.max(0, rect.width - padX), h: Math.max(0, rect.height - padY) });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const nextEngine = new FdtdWaveEngine(floorplan, nodes, band);
    if (!latestRef.current.playing) nextEngine.step(45);
    engineRef.current = nextEngine;
    dirtyRef.current = true;
  }, [floorplan, nodes, band]);

  useEffect(() => () => {
    cancelPendingMove();
  }, []);

  useEffect(() => {
    dirtyRef.current = true;
  }, [props, fitW, fitH, underlayOpacity]);

  useEffect(() => {
    cancelPendingMove();
    draftRef.current = null;
    dragRef.current = null;
    clickRef.current = null;
    snapSocketRef.current = null;
    lastHoverRef.current = null;
    kbWallIdxRef.current = 0;
    kbCursorRef.current = { x: floorplan.widthM / 2, y: floorplan.heightM / 2 };
    dirtyRef.current = true;
  }, [toolMode, floorplan.id]);

  useEffect(() => {
    setTraceStatus(null);
  }, [floorplan.id]);

  useEffect(() => {
    if (!underlayUrl) {
      underlayImgRef.current = null;
      setUnderlayReady(false);
      dirtyRef.current = true;
      return;
    }
    setUnderlayReady(false);
    const image = new window.Image();
    image.onload = () => {
      underlayImgRef.current = image;
      setUnderlayReady(true);
      setUnderlayError(null);
      dirtyRef.current = true;
    };
    image.onerror = () => {
      underlayImgRef.current = null;
      setUnderlayReady(false);
      setUnderlayUrl(null);
      setUnderlayName('');
      setUnderlayError('Could not load that image file. Try a valid PNG or JPG.');
      dirtyRef.current = true;
    };
    image.src = underlayUrl;
    return () => { image.onload = null; image.onerror = null; };
  }, [underlayUrl]);

  // Live 60 FPS loop: 3 FDTD substeps per frame, paused while hidden or paused.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      if (document.hidden) return;
      const engine = engineRef.current;
      if (engine && latestRef.current.playing) {
        engine.step(3);
        dirtyRef.current = true;
      }
      if (!dirtyRef.current) return;
      dirtyRef.current = false;
      drawRef.current();
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  drawRef.current = () => {
    const canvas = canvasRef.current;
    const engine = engineRef.current;
    const W = sizeRef.current.w;
    const H = sizeRef.current.h;
    if (!canvas || W < 8 || H < 8) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const bw = Math.round(W * dpr);
    const bh = Math.round(H * dpr);
    if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = isDark ? '#0B1017' : '#F3F6FA';
    ctx.fillRect(0, 0, W, H);

    const scale = W / floorplan.widthM;
    const crest = isDark ? '#38BDF8' : '#0284C7';
    const ink = isDark ? '#F3F4F6' : '#111827';
    const muted = isDark ? '#9AA4B2' : '#4B5563';
    const hairline = isDark ? 'rgba(38,50,66,0.95)' : 'rgba(208,215,226,0.95)';
    const surface = isDark ? 'rgba(21,28,38,0.93)' : 'rgba(255,255,255,0.93)';

    // 1. Architectural floor base with subtle 1m drafting gridlines, then translucent RF composite.
    ctx.fillStyle = isDark ? '#0F1622' : '#F8FAFC';
    ctx.fillRect(0, 0, W, H);
    ctx.save();
    ctx.strokeStyle = isDark ? 'rgba(226,232,240,0.05)' : 'rgba(15,23,42,0.055)';
    ctx.lineWidth = 1;
    for (let gx = 1; gx < floorplan.widthM; gx += 1) {
      const px = gx * scale;
      ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, H); ctx.stroke();
    }
    for (let gy = 1; gy < floorplan.heightM; gy += 1) {
      const py = gy * scale;
      ctx.beginPath(); ctx.moveTo(0, py); ctx.lineTo(W, py); ctx.stroke();
    }
    ctx.restore();

    if (engine) {
      const ew = engine.width;
      const eh = engine.height;
      if (!offscreenRef.current) {
        offscreenRef.current = document.createElement('canvas');
        offscreenRef.current.width = ew;
        offscreenRef.current.height = eh;
      }
      const offscreen = offscreenRef.current;
      if (offscreen.width !== ew || offscreen.height !== eh) { offscreen.width = ew; offscreen.height = eh; }
      const octx = offscreen.getContext('2d');
      if (octx) {
        if (!imageDataRef.current || imageDataRef.current.width !== ew || imageDataRef.current.height !== eh) {
          imageDataRef.current = octx.createImageData(ew, eh);
        }
        const imageData = imageDataRef.current;
        renderCompositeToRgba(imageData.data, displayCoverage, {
          mode: displayMode, width: ew, height: eh, field: engine.field, waveGain: 2.2,
        });
        gradeComposite(imageData.data, displayCoverage, engine.field, ew, eh, displayMode, isDark);
        octx.putImageData(imageData, 0, 0);
        ctx.save();
        ctx.globalAlpha = displayMode === 'waves' ? 0.94 : (isDark ? 0.72 : 0.58);
        ctx.filter = displayMode === 'heatmap' ? 'blur(2px)' : 'none';
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(offscreen, 0, 0, W, H);
        ctx.filter = 'none';
        ctx.restore();
      }
    }

    // 2. Optional local floorplan image underlay.
    const underlay = underlayImgRef.current;
    if (underlay) {
      ctx.save();
      ctx.globalAlpha = underlayOpacity;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(underlay, 0, 0, W, H);
      ctx.restore();
    }

    // 3. Selected room highlight.
    const selectedRoom = floorplan.rooms.find((room) => room.id === selectedRoomId);
    if (selectedRoom) {
      ctx.save();
      ctx.beginPath();
      selectedRoom.polygon.forEach((point, index) => {
        if (index === 0) ctx.moveTo(point.x * scale, point.y * scale);
        else ctx.lineTo(point.x * scale, point.y * scale);
      });
      ctx.closePath();
      ctx.fillStyle = isDark ? 'rgba(56,189,248,0.08)' : 'rgba(2,132,199,0.06)';
      ctx.fill();
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = crest;
      ctx.stroke();
      ctx.restore();
    }

    // 4. Architectural walls, then cyan highlight for ray-intersected walls.
    for (const wall of floorplan.walls) drawWall(ctx, wall, scale, isDark);
    const hitIds = new Set(hoverRay?.budget.hitWalls.map((hit) => hit.wallId) ?? []);
    if (hitIds.size > 0) {
      ctx.save();
      ctx.lineCap = 'round';
      for (const wall of floorplan.walls) {
        if (!hitIds.has(wall.id)) continue;
        const ax = wall.start.x * scale;
        const ay = wall.start.y * scale;
        const bx = wall.end.x * scale;
        const by = wall.end.y * scale;
        ctx.strokeStyle = isDark ? 'rgba(56,189,248,0.34)' : 'rgba(2,132,199,0.28)';
        ctx.lineWidth = wallDisplayWidth(wall.material, isDark) + 7;
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
        ctx.strokeStyle = crest;
        ctx.lineWidth = Math.max(2.2, wallDisplayWidth(wall.material, isDark) * 0.62);
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
      }
      ctx.restore();
    }

    // 5. Powered wall-socket markers with hover label.
    const hoverPoint = hoverRay?.point ?? null;
    const hoveredSocket = hoverPoint ? findSocketAt(floorplan, hoverPoint, 0.38) : null;
    for (const socket of floorplan.sockets) {
      const isCustom = socket.id.startsWith('socket-');
      const x = socket.position.x * scale;
      const y = socket.position.y * scale;
      ctx.save();
      roundRect(ctx, x - 4.2, y - 4.2, 8.4, 8.4, 1.8);
      ctx.fillStyle = isDark ? '#151C26' : '#FFFFFF';
      ctx.fill();
      ctx.lineWidth = isCustom ? 1.8 : 1.3;
      ctx.strokeStyle = isCustom ? (isDark ? '#34D399' : '#047857') : muted;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, 1.5, 0, Math.PI * 2);
      ctx.fillStyle = isCustom ? (isDark ? '#34D399' : '#047857') : ink;
      ctx.fill();
      ctx.restore();
    }
    if (hoveredSocket) {
      drawLabelPill(ctx, hoveredSocket.label, hoveredSocket.position.x * scale, hoveredSocket.position.y * scale - 18, isDark, W, H, 10.5);
    }

    // 6. Room probe crosshairs + name / live dBm / Mbps badges.
    const metricById = new Map(roomMetrics.map((metric) => [metric.roomId, metric]));
    const k = Math.min(1, Math.max(0.62, scale / 86));
    for (const room of floorplan.rooms) {
      const pxProbe = room.samplePoint.x * scale;
      const pyProbe = room.samplePoint.y * scale;
      ctx.save();
      ctx.strokeStyle = isDark ? 'rgba(226,232,240,0.42)' : 'rgba(15,23,42,0.34)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(pxProbe - 6, pyProbe); ctx.lineTo(pxProbe + 6, pyProbe);
      ctx.moveTo(pxProbe, pyProbe - 6); ctx.lineTo(pxProbe, pyProbe + 6);
      ctx.stroke();
      ctx.restore();
    }
    for (const room of floorplan.rooms) {
      const metric = metricById.get(room.id);
      if (!metric) continue;
      const xs = room.polygon.map((point) => point.x * scale);
      const ys = room.polygon.map((point) => point.y * scale);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      const pad = 4 * k;
      const cardW = Math.max(36, Math.min(142 * k, maxX - minX - pad * 2));
      const cardH = 41 * k;
      let cx = room.samplePoint.x * scale;
      let cy = room.samplePoint.y * scale;
      cx = Math.min(maxX - pad - cardW / 2, Math.max(minX + pad + cardW / 2, cx));
      cy = Math.min(maxY - pad - cardH / 2, Math.max(minY + pad + cardH / 2, cy));
      const x0 = cx - cardW / 2;
      const y0 = cy - cardH / 2;
      const accent = qualityColor(metric.rssiDbm, isDark);
      ctx.save();
      roundRect(ctx, x0, y0, cardW, cardH, 5 * k);
      ctx.fillStyle = surface;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = hairline;
      ctx.stroke();
      roundRect(ctx, x0, y0 + 6 * k, 2.6 * k, cardH - 12 * k, 1.3 * k);
      ctx.fillStyle = accent;
      ctx.fill();
      const innerX = x0 + 8.5 * k;
      const innerW = cardW - 13 * k;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = ink;
      ctx.font = `600 ${10.2 * k}px Inter, ui-sans-serif, sans-serif`;
      ctx.fillText(fitText(ctx, room.name, innerW), innerX, y0 + 14.5 * k);
      const dbmText = `${formatDbm(metric.rssiDbm)} dBm`;
      const mbpsText = `${Math.round(metric.mbps)} Mbps`;
      ctx.font = `500 ${10.2 * k}px "JetBrains Mono", ui-monospace, monospace`;
      ctx.fillStyle = accent;
      ctx.fillText(dbmText, innerX, y0 + 30.5 * k);
      const dbmW = ctx.measureText(dbmText).width;
      const sepText = `\u00b7 ${mbpsText}`;
      const sepW = ctx.measureText(sepText).width;
      if (dbmW + sepW + 2 * k <= innerW) {
        ctx.fillStyle = isDark ? '#E2E8F0' : '#1E293B';
        ctx.fillText(sepText, innerX + dbmW + 4 * k, y0 + 30.5 * k);
      }
      ctx.restore();
    }

    // 7. Hover ray + cursor readout.
    if (hoverRay) {
      const hx = hoverRay.point.x * scale;
      const hy = hoverRay.point.y * scale;
      const sx = hoverRay.nodePosition.x * scale;
      const sy = hoverRay.nodePosition.y * scale;
      const bend = hoverRay.budget.diffractionUsed && hoverRay.budget.diffractionPoint
        ? { x: hoverRay.budget.diffractionPoint.x * scale, y: hoverRay.budget.diffractionPoint.y * scale }
        : null;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const strokeRay = (color: string, width: number) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        if (bend) ctx.lineTo(bend.x, bend.y);
        ctx.lineTo(hx, hy);
        ctx.stroke();
      };
      strokeRay(isDark ? 'rgba(6,10,16,0.6)' : 'rgba(255,255,255,0.8)', 4.2);
      strokeRay(crest, 1.7);
      if (bend) {
        ctx.beginPath();
        ctx.arc(bend.x, bend.y, 3.6, 0, Math.PI * 2);
        ctx.fillStyle = isDark ? '#151C26' : '#FFFFFF';
        ctx.fill();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = crest;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(hx, hy, 4.6, 0, Math.PI * 2);
      ctx.fillStyle = isDark ? '#151C26' : '#FFFFFF';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = crest;
      ctx.stroke();
      const tooltip = `${formatDbm(hoverRay.budget.finalRssiDbm)} dBm \u00b7 ${Math.round(hoverRay.deliveredMbps)} Mbps`;
      ctx.font = '600 10.5px "JetBrains Mono", ui-monospace, monospace';
      const tipW = ctx.measureText(tooltip).width + 24;
      const tipH = 22;
      let tipX = hx + 12;
      let tipY = hy - 33;
      if (tipX + tipW > W - 4) tipX = hx - tipW - 12;
      if (tipY < 4) tipY = hy + 14;
      tipX = Math.max(4, Math.min(W - tipW - 4, tipX));
      roundRect(ctx, tipX, tipY, tipW, tipH, 5);
      ctx.fillStyle = isDark ? 'rgba(21,28,38,0.97)' : 'rgba(255,255,255,0.97)';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = hairline;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(tipX + 9, tipY + tipH / 2, 2.6, 0, Math.PI * 2);
      ctx.fillStyle = qualityColor(hoverRay.budget.finalRssiDbm, isDark);
      ctx.fill();
      ctx.fillStyle = ink;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(tooltip, tipX + 15, tipY + tipH / 2 + 0.5);
      ctx.restore();
    }

    // 8. Draft custom wall preview.
    const draft = draftRef.current;
    if (draft) {
      const ax = draft.start.x * scale;
      const ay = draft.start.y * scale;
      const bx = draft.current.x * scale;
      const by = draft.current.y * scale;
      const style = wallStyle(paintMaterial, isDark);
      ctx.save();
      ctx.lineCap = 'round';
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = style.color;
      ctx.lineWidth = Math.max(2.6, style.width);
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
      ctx.setLineDash([]);
      for (const [px, py] of [[ax, ay], [bx, by]]) {
        ctx.beginPath();
        ctx.arc(px, py, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = isDark ? '#151C26' : '#FFFFFF';
        ctx.fill();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = crest;
        ctx.stroke();
      }
      const lengthM = Math.hypot(draft.current.x - draft.start.x, draft.current.y - draft.start.y);
      drawLabelPill(ctx, `${lengthM.toFixed(1)} m`, (ax + bx) / 2, (ay + by) / 2 - 16, isDark, W, H, 10.5);
      ctx.restore();
    }

    // 9. Socket snap ring while dragging.
    const snapId = snapSocketRef.current;
    if (snapId && dragRef.current) {
      const socket = floorplan.sockets.find((entry) => entry.id === snapId);
      if (socket) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(socket.position.x * scale, socket.position.y * scale, 12, 0, Math.PI * 2);
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = crest;
        ctx.setLineDash([3, 3]);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 9.5 Before ghost + dashed move trajectory when optimizer moved Node 1.
    const primaryNode = nodes.find((node) => node.id === 'primary');
    const satelliteNode = nodes.find((node) => node.id === 'satellite');
    if (props.optimizer && !props.comparingBefore && primaryNode) {
      const oldPos = props.optimizer.beforePlacement.primary;
      const moveDist = Math.hypot(primaryNode.position.x - oldPos.x, primaryNode.position.y - oldPos.y);
      if (moveDist > 0.25) {
        ctx.save();
        ctx.strokeStyle = isDark ? 'rgba(251,191,36,0.8)' : 'rgba(217,119,6,0.78)';
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(oldPos.x * scale, oldPos.y * scale);
        ctx.lineTo(primaryNode.position.x * scale, primaryNode.position.y * scale);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(oldPos.x * scale, oldPos.y * scale, 10, 0, Math.PI * 2);
        ctx.strokeStyle = isDark ? '#F87171' : '#DC2626';
        ctx.lineWidth = 1.8;
        ctx.stroke();
        drawLabelPill(ctx, 'Before', oldPos.x * scale, oldPos.y * scale - 18, isDark, W, H, 9.5);
        ctx.restore();
      }
    }

    // 10. Draggable router and mesh satellite pucks.
    const puckRadius = Math.max(11, Math.min(15, scale * 0.165));
    const drag = dragRef.current;
    if (primaryNode) {
      drawPuck(ctx, {
        x: primaryNode.position.x * scale, y: primaryNode.position.y * scale, radius: puckRadius,
        kind: 'primary', label: 'Node 1 \u00b7 Router', isDark,
        active: drag?.nodeId === 'primary' || hoveredNodeRef.current === 'primary',
        canvasWidth: W, canvasHeight: H,
      });
    }
    if (satelliteNode) {
      drawPuck(ctx, {
        x: satelliteNode.position.x * scale, y: satelliteNode.position.y * scale, radius: puckRadius,
        kind: 'satellite', label: 'Node 2 \u00b7 Mesh', isDark,
        active: drag?.nodeId === 'satellite' || hoveredNodeRef.current === 'satellite',
        canvasWidth: W, canvasHeight: H,
      });
    }
  };

  const eventToWorld = (event: ReactPointerEvent<HTMLCanvasElement>): { world: Point2D; px: number; py: number; scale: number } => {
    const rect = event.currentTarget.getBoundingClientRect();
    const px = Math.max(0, Math.min(rect.width, event.clientX - rect.left));
    const py = Math.max(0, Math.min(rect.height, event.clientY - rect.top));
    const scale = rect.width / floorplan.widthM;
    return {
      world: { x: (px / Math.max(1, rect.width)) * floorplan.widthM, y: (py / Math.max(1, rect.height)) * floorplan.heightM },
      px, py, scale,
    };
  };

  const hitTestPuck = (px: number, py: number, scale: number): 'primary' | 'satellite' | null => {
    const radiusPx = Math.max(11, Math.min(15, scale * 0.165)) + 8;
    let best: 'primary' | 'satellite' | null = null;
    let bestDistance = radiusPx;
    for (const node of nodes) {
      const nx = node.position.x * scale;
      const ny = node.position.y * scale;
      const distance = Math.hypot(px - nx, py - ny);
      if (distance <= bestDistance) {
        best = node.id === 'satellite' ? 'satellite' : 'primary';
        bestDistance = distance;
      }
    }
    return best;
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    const { world, px, py, scale } = eventToWorld(event);
    const canvas = event.currentTarget;
    if (toolMode === 'drag') {
      const puck = hitTestPuck(px, py, scale);
      if (puck) {
        canvas.setPointerCapture(event.pointerId);
        dragRef.current = { nodeId: puck, pointerId: event.pointerId };
        clickRef.current = null;
        hoveredNodeRef.current = puck;
        onHover(null);
        canvas.style.cursor = 'grabbing';
        dirtyRef.current = true;
        event.preventDefault();
        return;
      }
      canvas.setPointerCapture(event.pointerId);
      clickRef.current = { x: world.x, y: world.y, pointerId: event.pointerId };
      return;
    }
    if (toolMode === 'socket') {
      const existing = findSocketAt(floorplan, world, 0.35);
      if (existing && existing.id.startsWith('socket-')) {
        onRemoveSocket(existing.id);
      } else {
        onAddSocket(world);
      }
      event.preventDefault();
      return;
    }
    const wall = findWallAt(floorplan.walls, world, 9 / Math.max(1, scale));
    if (wall) {
      onPaintWall(wall.id, paintMaterial);
      return;
    }
    canvas.setPointerCapture(event.pointerId);
    const snapped = snapToPlan(world, floorplan);
    draftRef.current = { start: snapped, current: snapped, pointerId: event.pointerId };
    hoveredNodeRef.current = null;
    lastHoverRef.current = null;
    onHover(null);
    dirtyRef.current = true;
    event.preventDefault();
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const { world, px, py, scale } = eventToWorld(event);
    const canvas = event.currentTarget;
    const drag = dragRef.current;
    if (drag) {
      if (drag.pointerId !== event.pointerId) return;
      const socket = findSocketAt(floorplan, world, 0.35);
      snapSocketRef.current = socket ? socket.id : null;
      const target = socket ? socket.position : snapToPlan(world, floorplan);
      pendingMoveRef.current = { nodeId: drag.nodeId, target };
      if (moveRafRef.current === null) {
        moveRafRef.current = requestAnimationFrame(() => {
          moveRafRef.current = null;
          const pending = pendingMoveRef.current;
          pendingMoveRef.current = null;
          if (pending) latestRef.current.onMoveNode(pending.nodeId, pending.target);
        });
      }
      dirtyRef.current = true;
      return;
    }
    const draft = draftRef.current;
    if (draft) {
      if (draft.pointerId !== event.pointerId) return;
      draft.current = snapToPlan(world, floorplan);
      dirtyRef.current = true;
      return;
    }
    const puck = toolMode === 'drag' ? hitTestPuck(px, py, scale) : null;
    if (hoveredNodeRef.current !== puck) {
      hoveredNodeRef.current = puck;
      dirtyRef.current = true;
    }
    if (toolMode === 'paint') {
      const wall = findWallAt(floorplan.walls, world, 9 / Math.max(1, scale));
      canvas.style.cursor = wall ? 'pointer' : 'crosshair';
    } else if (toolMode === 'socket') {
      const existing = findSocketAt(floorplan, world, 0.35);
      canvas.style.cursor = existing && existing.id.startsWith('socket-') ? 'pointer' : 'copy';
    } else {
      canvas.style.cursor = puck ? 'grab' : 'default';
    }
    const rounded = { x: Math.round(world.x * 50) / 50, y: Math.round(world.y * 50) / 50 };
    const previous = lastHoverRef.current;
    if (!previous || previous.x !== rounded.x || previous.y !== rounded.y) {
      lastHoverRef.current = rounded;
      onHover(rounded);
    }
  };

  const endPointer = (event: ReactPointerEvent<HTMLCanvasElement>, cancelled: boolean) => {
    const canvas = event.currentTarget;
    const { world, scale } = eventToWorld(event);
    if (dragRef.current) {
      const drag = dragRef.current;
      if (drag.pointerId !== event.pointerId) return;
      cancelPendingMove();
      dragRef.current = null;
      snapSocketRef.current = null;
      if (!cancelled) {
        const socket = findSocketAt(floorplan, world, 0.35);
        const target = socket ? socket.position : snapToPlan(world, floorplan);
        latestRef.current.onMoveNode(drag.nodeId, target);
      }
      try { canvas.releasePointerCapture(event.pointerId); } catch { /* pointer capture already released */ }
      canvas.style.cursor = toolMode === 'paint' ? 'crosshair' : 'grab';
      dirtyRef.current = true;
      return;
    }
    if (draftRef.current) {
      const draft = draftRef.current;
      if (draft.pointerId !== event.pointerId) return;
      draftRef.current = null;
      try { canvas.releasePointerCapture(event.pointerId); } catch { /* pointer capture already released */ }
      if (!cancelled) onAddWall(draft.start, snapToPlan(world, floorplan), paintMaterial);
      dirtyRef.current = true;
      return;
    }
    const click = clickRef.current;
    if (click && click.pointerId === event.pointerId) {
      clickRef.current = null;
      try { canvas.releasePointerCapture(event.pointerId); } catch { /* pointer capture already released */ }
      if (!cancelled && Math.hypot(world.x - click.x, world.y - click.y) * scale < 6) {
        onSelectRoom(findRoomAt(floorplan, world));
      }
    }
  };

  const handleCanvasKeyDown = (event: ReactKeyboardEvent<HTMLCanvasElement>) => {
    const hasSatellite = nodes.some((node) => node.id === 'satellite');
    if (event.key === '1') {
      kbNodeRef.current = 'primary';
      setKbStatus('Selected Node 1 (Router). Use arrow keys to nudge or brackets to snap sockets.');
      return;
    }
    if (event.key === '2' && hasSatellite) {
      kbNodeRef.current = 'satellite';
      setKbStatus('Selected Node 2 (Mesh). Use arrow keys to nudge or brackets to snap sockets.');
      return;
    }
    if (toolMode === 'paint') {
      if (floorplan.walls.length === 0) return;
      if (event.key === '[' || event.key === ']') {
        event.preventDefault();
        const delta = event.key === ']' ? 1 : -1;
        kbWallIdxRef.current = (kbWallIdxRef.current + delta + floorplan.walls.length) % floorplan.walls.length;
        const wall = floorplan.walls[kbWallIdxRef.current];
        setKbStatus(`Focused wall ${kbWallIdxRef.current + 1} of ${floorplan.walls.length} (${wall.id}, ${wall.material}). Press Enter to paint as ${paintMaterial}.`);
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        const wall = floorplan.walls[kbWallIdxRef.current % floorplan.walls.length];
        if (wall) {
          onPaintWall(wall.id, paintMaterial);
          setKbStatus(`Painted wall ${wall.id} as ${paintMaterial}.`);
        }
      }
      return;
    }
    if (toolMode === 'socket') {
      const step = event.shiftKey ? 0.5 : 0.2;
      let dx = 0;
      let dy = 0;
      if (event.key === 'ArrowLeft') dx = -step;
      else if (event.key === 'ArrowRight') dx = step;
      else if (event.key === 'ArrowUp') dy = -step;
      else if (event.key === 'ArrowDown') dy = step;
      if (dx !== 0 || dy !== 0) {
        event.preventDefault();
        const next = clampToPlan({ x: kbCursorRef.current.x + dx, y: kbCursorRef.current.y + dy }, floorplan);
        kbCursorRef.current = next;
        setKbStatus(`Socket cursor at ${next.x.toFixed(1)} m, ${next.y.toFixed(1)} m. Press Enter to place or Delete to remove.`);
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        onAddSocket(kbCursorRef.current);
        setKbStatus(`Placed custom socket at ${kbCursorRef.current.x.toFixed(1)} m, ${kbCursorRef.current.y.toFixed(1)} m.`);
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        const target = findSocketAt(floorplan, kbCursorRef.current, 0.5);
        if (target && target.id.startsWith('socket-')) {
          onRemoveSocket(target.id);
          setKbStatus(`Removed ${target.label}.`);
        } else {
          setKbStatus('No custom socket within 0.5 m of cursor.');
        }
      }
      return;
    }
    const targetId: 'primary' | 'satellite' = kbNodeRef.current === 'satellite' && hasSatellite ? 'satellite' : 'primary';
    const node = nodes.find((entry) => entry.id === targetId);
    if (!node) return;
    if (event.key === '[' || event.key === ']') {
      if (floorplan.sockets.length === 0) return;
      event.preventDefault();
      const currentIdx = floorplan.sockets.findIndex((s) => Math.hypot(s.position.x - node.position.x, s.position.y - node.position.y) < 0.1);
      const nextIdx = (currentIdx + (event.key === ']' ? 1 : -1) + floorplan.sockets.length) % floorplan.sockets.length;
      const socket = floorplan.sockets[nextIdx];
      onMoveNode(targetId, socket.position);
      setKbStatus(`Moved ${targetId === 'primary' ? 'Node 1' : 'Node 2'} to ${socket.label}.`);
      return;
    }
    const step = event.shiftKey ? 0.5 : 0.2;
    let dx = 0;
    let dy = 0;
    if (event.key === 'ArrowLeft') dx = -step;
    else if (event.key === 'ArrowRight') dx = step;
    else if (event.key === 'ArrowUp') dy = -step;
    else if (event.key === 'ArrowDown') dy = step;
    else return;
    event.preventDefault();
    const next = clampToPlan({ x: node.position.x + dx, y: node.position.y + dy }, floorplan);
    onMoveNode(targetId, next);
    setKbStatus(`Moved ${targetId === 'primary' ? 'Node 1' : 'Node 2'} to ${next.x.toFixed(1)} m, ${next.y.toFixed(1)} m.`);
  };

  const handlePointerLeave = () => {
    if (dragRef.current || draftRef.current) return;
    hoveredNodeRef.current = null;
    lastHoverRef.current = null;
    onHover(null);
    dirtyRef.current = true;
  };

  const handleFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.type !== 'image/png' && file.type !== 'image/jpeg') {
      setUnderlayError('Only PNG and JPG floorplan images are supported.');
      return;
    }
    const seq = uploadSeqRef.current + 1;
    uploadSeqRef.current = seq;
    underlayImgRef.current = null;
    setUnderlayReady(false);
    setTraceStatus(null);
    setUnderlayError(null);
    dirtyRef.current = true;
    const reader = new FileReader();
    reader.onload = () => {
      if (uploadSeqRef.current !== seq) return;
      if (typeof reader.result === 'string') {
        setUnderlayUrl(reader.result);
        setUnderlayName(file.name);
      }
    };
    reader.onerror = () => {
      if (uploadSeqRef.current !== seq) return;
      underlayImgRef.current = null;
      setUnderlayReady(false);
      setUnderlayUrl(null);
      setUnderlayName('');
      setUnderlayError('Could not read that image file.');
      dirtyRef.current = true;
    };
    reader.readAsDataURL(file);
  };

  const removeUnderlay = () => {
    uploadSeqRef.current += 1;
    setUnderlayUrl(null);
    setUnderlayName('');
    setUnderlayError(null);
    setUnderlayReady(false);
    setTraceStatus(null);
    underlayImgRef.current = null;
    dirtyRef.current = true;
  };

  const handleAutoTrace = () => {
    const img = underlayImgRef.current;
    if (!img || !underlayReady) return;
    const traced = traceImageToWalls(img, floorplan.widthM, floorplan.heightM, { material: paintMaterial });
    if (traced.length > 0) {
      onReplaceCustomWalls(traced);
      setTraceStatus(`Traced ${traced.length} ${materialShortName(paintMaterial)} walls from image. Click Undo to revert.`);
    } else {
      setTraceStatus('No clear dark architectural wall lines detected. Draw walls manually in Paint Wall mode.');
    }
  };

  const dockButton = 'inline-flex h-[28px] shrink-0 items-center gap-1.5 rounded-[6px] px-2 text-[11.5px] font-medium whitespace-nowrap transition-colors';

  return (
    <section className="bench-grid relative flex min-h-0 flex-1 flex-col overflow-hidden max-lg:h-[62vh] max-lg:flex-none max-lg:min-h-[400px]">
      <div className="pointer-events-none absolute inset-x-4 top-3 z-10 flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-[6px] border border-hairline bg-panel/85 px-2.5 py-1.5 text-[10px] font-medium text-muted backdrop-blur-[2px]">
          {QUALITY_LEGEND.map((entry) => (
            <span key={entry.label} className="numeral inline-flex items-center gap-1 whitespace-nowrap">
              {entry.gradient ? (
                <span
                  className="h-[6px] w-[14px] rounded-full"
                  style={{ backgroundImage: entry.gradient }}
                  aria-hidden="true"
                />
              ) : (
                <span className="h-[6px] w-[6px] rounded-full" style={{ backgroundColor: entry.color }} aria-hidden="true" />
              )}
              {entry.label}
            </span>
          ))}
          <span className="hidden h-3 w-px bg-hairline md:inline-block" aria-hidden="true" />
          <span className="hidden items-center gap-1 whitespace-nowrap md:inline-flex">
            <span className="h-[4px] w-[10px] rounded-[1px] bg-[#1F2937] dark:bg-[#64748B]" aria-hidden="true" /> RCC
          </span>
          <span className="hidden items-center gap-1 whitespace-nowrap md:inline-flex">
            <span className="h-[4px] w-[10px] rounded-[1px] bg-[#D97706]" aria-hidden="true" /> Door
          </span>
          <span className="hidden items-center gap-1 whitespace-nowrap md:inline-flex">
            <span className="h-[7px] w-[7px] rounded-full border border-muted bg-panel" aria-hidden="true" /> Socket
          </span>
        </div>
        <div className="pointer-events-auto flex shrink-0 items-center gap-1">
          <div role="group" aria-label="Display mode" className="inline-flex items-center rounded-[6px] border border-hairline bg-panel/90 p-[2px] backdrop-blur-[2px]">
            {DISPLAY_OPTIONS.map((mode) => (
              <button
                key={mode.value}
                type="button"
                aria-pressed={props.displayMode === mode.value}
                onClick={() => props.onDisplay(mode.value)}
                className={`inline-flex h-[22px] items-center rounded-[4px] px-2 text-[10px] font-medium whitespace-nowrap transition-colors ${
                  props.displayMode === mode.value ? 'bg-ink text-bench' : 'text-muted hover:text-ink'
                }`}
              >
                {mode.value === 'hybrid' ? 'Hybrid' : mode.value === 'heatmap' ? 'Heatmap' : 'Waves'}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={props.onTogglePlaying}
            aria-pressed={props.playing}
            aria-label={props.playing ? 'Pause wave animation' : 'Play wave animation'}
            title={props.playing ? 'Pause FDTD wave animation' : 'Play FDTD wave animation'}
            className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-[6px] border border-hairline bg-panel/90 text-ink backdrop-blur-[2px] transition-colors hover:bg-seg"
          >
            {props.playing ? <Pause size={11} strokeWidth={2.2} /> : <Play size={11} strokeWidth={2.2} />}
          </button>
          <div className="numeral hidden shrink-0 rounded-[6px] border border-hairline bg-panel/85 px-2.5 py-1.5 font-mono text-[10px] text-muted backdrop-blur-[2px] xl:block">
            {floorplan.widthM} × {floorplan.heightM} m
          </div>
        </div>
      </div>

      <div
        ref={areaRef}
        className={`relative flex min-h-0 flex-1 items-center justify-center px-3 pt-[96px] sm:px-5 sm:pt-14 max-sm:pb-2 ${toolMode === 'paint' || toolMode === 'socket' ? 'pb-[148px] sm:pb-[112px]' : 'pb-[72px] sm:pb-[68px]'}`}
      >
        <div
          className="panel-shadow box-content relative overflow-hidden rounded-[4px] border border-hairline bg-panel"
          style={{ width: fitW > 0 ? fitW : undefined, height: fitH > 0 ? fitH : undefined }}
        >
          <canvas
            ref={canvasRef}
            tabIndex={0}
            role="application"
            aria-label={`Interactive 2D RF floorplan for ${floorplan.name}. Drag router pucks, use arrow keys or brackets to move nodes, or press Enter in Paint Wall mode to repaint walls.`}
            className={`block h-full w-full touch-none select-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-crest ${toolMode === 'paint' ? 'cursor-crosshair' : 'cursor-default'}`}
            onKeyDown={handleCanvasKeyDown}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={(event) => endPointer(event, false)}
            onPointerCancel={(event) => endPointer(event, true)}
            onPointerLeave={handlePointerLeave}
          />
          <p className="sr-only" aria-live="polite">{kbStatus}</p>
          {underlayUrl && (
            <div className="pointer-events-none absolute right-2 top-2 rounded-[5px] border border-hairline bg-panel/90 px-2 py-1 text-[10px] font-medium text-muted">
              Underlay · {underlayName || 'floorplan image'} · {Math.round(underlayOpacity * 100)}%
            </div>
          )}
        </div>
      </div>

      <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex flex-col items-center gap-1.5 px-3 max-sm:static max-sm:mt-2 max-sm:pb-3">
        {underlayError && (
          <div role="alert" className="panel-shadow pointer-events-auto flex max-w-full items-center gap-2 rounded-[8px] border border-weak/50 bg-panel/95 px-3 py-1 text-[10.5px] font-medium text-weak">
            <span>{underlayError}</span>
            <button type="button" onClick={() => setUnderlayError(null)} className="text-muted hover:text-ink" aria-label="Dismiss image error">×</button>
          </div>
        )}
        {traceStatus && !underlayError && (
          <div role="status" className="panel-shadow pointer-events-auto flex max-w-full items-center gap-2 rounded-[8px] border border-crest/50 bg-panel/95 px-3 py-1 text-[10.5px] font-medium text-ink">
            <span>{traceStatus}</span>
            <button type="button" onClick={() => setTraceStatus(null)} className="text-muted hover:text-ink" aria-label="Dismiss trace status">×</button>
          </div>
        )}
        {toolMode === 'paint' && (
          <div className="panel-shadow pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-[10px] border border-hairline bg-panel/95 px-2 py-1.5">
            <span className="px-1.5 text-[10.5px] font-medium text-muted">Wall material</span>
            {WALL_MATERIALS.map((material) => {
              const active = paintMaterial === material.value;
              return (
                <button
                  key={material.value}
                  type="button"
                  aria-pressed={active}
                  title={`Paint walls as ${material.label}`}
                  onClick={() => onPaintMaterialChange(material.value)}
                  className={`inline-flex h-[26px] items-center gap-1.5 rounded-[5px] border px-2 text-[11px] font-medium whitespace-nowrap transition-colors ${
                    active ? 'border-crest bg-crest-soft text-ink' : 'border-hairline bg-panel text-muted hover:text-ink'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`h-[9px] w-[9px] shrink-0 rounded-[2px] ${material.value === 'open_doorway' ? 'border border-dashed border-muted bg-transparent' : ''}`}
                    style={material.value === 'open_doorway' ? undefined : { backgroundColor: isDark && material.value === 'concrete_rcc' ? '#64748B' : SWATCH[material.value] }}
                  />
                  {material.short}
                </button>
              );
            })}
            {customWallCount >= MAX_CUSTOM_WALLS && (
              <span role="status" className="px-1.5 text-[10px] font-medium text-weak">
                Max {MAX_CUSTOM_WALLS} custom walls reached (Undo or Reset Walls to add more).
              </span>
            )}
          </div>
        )}

        {toolMode === 'socket' && (
          <div className="panel-shadow pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1.5 rounded-[10px] border border-hairline bg-panel/95 px-3 py-1.5 text-[10.5px] text-muted">
            <span className="font-medium text-ink">Custom Sockets ({customSocketCount}/{MAX_CUSTOM_SOCKETS})</span>
            <span>Click floorplan to add a powered wall socket, or click a green custom socket to remove it.</span>
          </div>
        )}

        <div className="panel-shadow pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-[10px] border border-hairline bg-panel/95 px-2 py-1.5">
          <button
            type="button"
            aria-pressed={toolMode === 'drag'}
            onClick={() => onToolModeChange('drag')}
            title="Drag router and mesh pucks"
            className={`${dockButton} ${toolMode === 'drag' ? 'bg-ink text-bench' : 'text-muted hover:bg-seg hover:text-ink'}`}
          >
            <Move size={12} strokeWidth={2.1} aria-hidden="true" />
            Drag Router
          </button>
          <button
            type="button"
            aria-pressed={toolMode === 'paint'}
            onClick={() => onToolModeChange('paint')}
            title="Click a wall to repaint its material, or drag on empty space to draw a wall"
            className={`${dockButton} ${toolMode === 'paint' ? 'bg-ink text-bench' : 'text-muted hover:bg-seg hover:text-ink'}`}
          >
            <Pencil size={12} strokeWidth={2.1} aria-hidden="true" />
            Paint Wall
          </button>
          <button
            type="button"
            aria-pressed={toolMode === 'socket'}
            onClick={() => onToolModeChange('socket')}
            title="Add or remove custom powered wall sockets"
            className={`${dockButton} ${toolMode === 'socket' ? 'bg-ink text-bench' : 'text-muted hover:bg-seg hover:text-ink'}`}
          >
            <Plug size={12} strokeWidth={2.1} aria-hidden="true" />
            Place Socket
          </button>

          {floorplan.id === CUSTOM_FLAT_ID && (
            <>
              <span className="mx-0.5 h-5 w-px shrink-0 bg-hairline" aria-hidden="true" />
              <label className="flex h-[28px] items-center gap-1 px-1 text-[10.5px] font-medium text-muted" title="Custom flat width in metres (press Enter or leave field to apply)">
                <span>W</span>
                <input
                  type="number"
                  min={CUSTOM_WIDTH_MIN}
                  max={CUSTOM_WIDTH_MAX}
                  step={0.5}
                  value={widthDraft}
                  onChange={(event) => setWidthDraft(event.target.value)}
                  onBlur={() => commitDimensions(widthDraft, depthDraft)}
                  onKeyDown={(event) => { if (event.key === 'Enter') commitDimensions(widthDraft, depthDraft); }}
                  aria-label="Custom flat width in metres"
                  className="numeral h-[24px] w-[46px] rounded-[4px] border border-hairline bg-seg px-1 font-mono text-[10.5px] text-ink"
                />
                <span>m</span>
              </label>
              <label className="flex h-[28px] items-center gap-1 px-1 text-[10.5px] font-medium text-muted" title="Custom flat depth in metres (press Enter or leave field to apply)">
                <span>D</span>
                <input
                  type="number"
                  min={CUSTOM_HEIGHT_MIN}
                  max={CUSTOM_HEIGHT_MAX}
                  step={0.5}
                  value={depthDraft}
                  onChange={(event) => setDepthDraft(event.target.value)}
                  onBlur={() => commitDimensions(widthDraft, depthDraft)}
                  onKeyDown={(event) => { if (event.key === 'Enter') commitDimensions(widthDraft, depthDraft); }}
                  aria-label="Custom flat depth in metres"
                  className="numeral h-[24px] w-[46px] rounded-[4px] border border-hairline bg-seg px-1 font-mono text-[10.5px] text-ink"
                />
                <span>m</span>
              </label>
            </>
          )}

          <span className="mx-0.5 h-5 w-px shrink-0 bg-hairline" aria-hidden="true" />

          <button
            type="button"
            onClick={() => { setTraceStatus(null); onUndoWall(); }}
            disabled={!canUndo}
            title="Undo last wall edit"
            className={`${dockButton} text-muted hover:bg-seg hover:text-ink disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent`}
          >
            <Undo2 size={12} strokeWidth={2.1} aria-hidden="true" />
            Undo
          </button>
          <button
            type="button"
            onClick={() => { setTraceStatus(null); onResetWalls(); }}
            disabled={!canResetWalls}
            title="Restore preset walls and remove custom walls"
            className={`${dockButton} text-muted hover:bg-seg hover:text-ink disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent`}
          >
            <RotateCcw size={12} strokeWidth={2.1} aria-hidden="true" />
            Reset Walls
          </button>

          <span className="mx-0.5 h-5 w-px shrink-0 bg-hairline" aria-hidden="true" />

          <label className={`${dockButton} cursor-pointer text-muted hover:bg-seg hover:text-ink focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-crest`} title="Load a local PNG or JPG floorplan underlay. Nothing leaves this browser.">
            <ImageIcon size={12} strokeWidth={2.1} aria-hidden="true" />
            Floorplan Image
            <input type="file" accept="image/png,image/jpeg" className="sr-only" onChange={handleFile} />
          </label>
          {underlayUrl && (
            <>
              <button
                type="button"
                disabled={!underlayReady}
                onClick={handleAutoTrace}
                title="Detect dark architectural wall lines locally from the uploaded floorplan image"
                className={`${dockButton} text-ink hover:bg-seg disabled:cursor-not-allowed disabled:opacity-40`}
              >
                <ScanLine size={12} strokeWidth={2.1} aria-hidden="true" />
                Auto-Trace Walls
              </button>
              <label className="flex h-[28px] items-center gap-1.5 px-1 text-[10.5px] text-muted" title="Floorplan underlay opacity">
                <span className="sr-only">Floorplan underlay opacity</span>
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={underlayOpacity}
                  onChange={(event) => setUnderlayOpacity(Number(event.target.value))}
                  className="h-1 w-16 cursor-pointer"
                />
                <span className="numeral w-[30px] font-mono text-[10px]">{Math.round(underlayOpacity * 100)}%</span>
              </label>
              <button
                type="button"
                onClick={removeUnderlay}
                title="Remove floorplan underlay"
                aria-label="Remove floorplan underlay"
                className={`${dockButton} px-1.5 text-muted hover:bg-seg hover:text-ink`}
              >
                <Trash2 size={12} strokeWidth={2.1} aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

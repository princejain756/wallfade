import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { runPhysicsSelfTest } from './core/optimizer';
import { buildRfReportMarkdown, reportFileName } from './core/reportExport';
import { evaluateCoverageGrid } from './core/rfEngine';
import type { FreqBandGhz, Point2D, WallMaterial } from './core/types';
import { Apartment3DView } from './components/Apartment3DView';
import { FloorplanCanvas } from './components/FloorplanCanvas';
import { InspectorRail } from './components/InspectorRail';
import { SelfTestModal, TopBar } from './components/TopBar';
import {
  addCustomSocket, addCustomWall, applyOptimizer, buildFloorplan, buildNodes, createStudioState, getLiveBackhaul,
  getWorstRoom, measureStudio, moveNode, removeCustomSocket, replaceCustomWalls, resetWalls, servingRay,
  setBackhaulMode, setBand, setCalibration, setCustomDimensions, setDisplayMode, setOptimizerMode,
  setPaintMaterial, setSelectedRoom, setToolMode, setWallMaterial, switchPreset, toggleCompareBefore,
  togglePlaying, undoWall, visualGridRows,
  type BackhaulMode, type DisplayMode, type OptimizerMode, type ServingRay, type StudioState, type ToolMode,
} from './state/studioState';
import {
  decodeShareHash, encodeShareHash, sharePayloadFromState, studioStateFromShare, type ViewMode,
} from './state/urlState';

export default function App() {
  const [initialBoot] = useState(() => {
    const share = typeof window !== 'undefined' ? decodeShareHash(window.location.hash) : null;
    const initialState = share ? studioStateFromShare(share) : createStudioState('mivan-2bhk');
    const initialView: ViewMode = share?.viewMode ?? '3d';
    const canonicalHash = share ? encodeShareHash(sharePayloadFromState(initialState, initialView)) : null;
    return { initialState, initialView, canonicalHash };
  });
  const [state, setState] = useState<StudioState>(initialBoot.initialState);
  const [viewMode, setViewMode] = useState<ViewMode>(initialBoot.initialView);
  const [shareStatus, setShareStatus] = useState<'idle' | 'copied' | 'url-only'>('idle');
  const shareTimerRef = useRef<number | null>(null);
  const lastSharedHashRef = useRef<string | null>(initialBoot.canonicalHash);
  const [isDark, setIsDark] = useState<boolean>(() =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark'));
  const [hoverPoint, setHoverPoint] = useState<Point2D | null>(null);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [selfTestOpen, setSelfTestOpen] = useState(false);
  const [selfTest, setSelfTest] = useState(() => runPhysicsSelfTest());

  const floorplan = useMemo(
    () => buildFloorplan(state),
    [state.presetId, state.wallOverrides, state.customWalls, state.customWidthM, state.customHeightM, state.customSockets],
  );
  const nodes = useMemo(
    () => buildNodes(state),
    [state.primary, state.satellite, state.meshEnabled, state.backhaulMode],
  );
  const band = state.band;
  const measured = useMemo(() => measureStudio(floorplan, nodes, band), [floorplan, nodes, band]);
  const metrics = measured.metrics;
  const worstRoom = useMemo(() => getWorstRoom(metrics), [metrics]);
  const visualRows = visualGridRows(floorplan, 112);
  const displayCoverage = useMemo(
    () => evaluateCoverageGrid(floorplan, nodes, band, 112, visualRows),
    [floorplan, nodes, band, visualRows],
  );
  const backhaul = useMemo(
    () => getLiveBackhaul(state),
    [floorplan, band, state.meshEnabled, state.backhaulMode, state.primary, state.satellite],
  );

  const activeRoomId = state.selectedRoomId && floorplan.rooms.some((room) => room.id === state.selectedRoomId)
    ? state.selectedRoomId
    : worstRoom.roomId;
  const activeRoom = floorplan.rooms.find((room) => room.id === activeRoomId) ?? floorplan.rooms[0];
  const activeMetric = metrics.rooms.find((room) => room.roomId === activeRoomId) ?? metrics.rooms[0];

  const hoverRay = useMemo<ServingRay | null>(
    () => (hoverPoint ? servingRay(floorplan, nodes, hoverPoint, band) : null),
    [hoverPoint, floorplan, nodes, band],
  );
  const roomRay = useMemo<ServingRay>(
    () => servingRay(floorplan, nodes, activeRoom.samplePoint, band),
    [floorplan, nodes, activeRoom, band],
  );
  const consoleRay = hoverRay ?? roomRay;
  const consoleSource: 'hover' | 'room' = hoverRay ? 'hover' : 'room';

  const handlePreset = (presetId: string) => {
    setHoverPoint(null);
    setState((previous) => switchPreset(previous, presetId));
  };
  const handleBand = (next: FreqBandGhz) => setState((previous) => setBand(previous, next));
  const handleDisplay = (mode: DisplayMode) => setState((previous) => setDisplayMode(previous, mode));
  const handleTogglePlaying = () => setState((previous) => togglePlaying(previous));
  const handleOpenSelfTest = () => {
    setSelfTest(runPhysicsSelfTest());
    setSelfTestOpen(true);
  };
  const handleRerunSelfTest = () => setSelfTest(runPhysicsSelfTest());
  const handleToolMode = (mode: ToolMode) => {
    setHoverPoint(null);
    setState((previous) => setToolMode(previous, mode));
  };
  const handlePaintMaterial = (material: WallMaterial) => setState((previous) => setPaintMaterial(previous, material));
  const handleMoveNode = useCallback((nodeId: 'primary' | 'satellite', position: Point2D) => {
    setState((previous) => moveNode(previous, nodeId, position));
  }, []);
  const handlePaintWall = useCallback((wallId: string, material: WallMaterial) => {
    setState((previous) => setWallMaterial(previous, wallId, material));
  }, []);
  const handleAddWall = useCallback((start: Point2D, end: Point2D, material: WallMaterial) => {
    setState((previous) => addCustomWall(previous, start, end, material));
  }, []);
  const handleReplaceCustomWalls = useCallback((segments: ReadonlyArray<{ start: Point2D; end: Point2D; material: WallMaterial }>) => {
    setState((previous) => replaceCustomWalls(previous, segments));
  }, []);
  const handleCustomDimensions = useCallback((widthM: number, heightM: number) => {
    setState((previous) => setCustomDimensions(previous, widthM, heightM));
  }, []);
  const handleAddSocket = useCallback((position: Point2D) => {
    setState((previous) => addCustomSocket(previous, position));
  }, []);
  const handleRemoveSocket = useCallback((socketId: string) => {
    setState((previous) => removeCustomSocket(previous, socketId));
  }, []);
  const handleUndoWall = () => setState((previous) => undoWall(previous));
  const handleResetWalls = () => setState((previous) => resetWalls(previous));
  const handleSelectRoom = useCallback((roomId: string | null) => {
    setState((previous) => setSelectedRoom(previous, roomId));
  }, []);
  const handleHover = useCallback((point: Point2D | null) => setHoverPoint(point), []);
  const handleOptimizerMode = (mode: OptimizerMode) => setState((previous) => setOptimizerMode(previous, mode));
  const handleBackhaulMode = (mode: BackhaulMode) => setState((previous) => setBackhaulMode(previous, mode));
  const handleOptimize = () => setState((previous) => applyOptimizer(previous));
  const handleToggleCompare = () => setState((previous) => toggleCompareBefore(previous));
  const handleCalibrationChange = (roomId: string, raw: string) =>
    setState((previous) => setCalibration(previous, roomId, raw));
  const handleViewMode = useCallback((mode: ViewMode) => setViewMode(mode), []);

  useEffect(() => () => {
    if (shareTimerRef.current !== null) window.clearTimeout(shareTimerRef.current);
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      if (window.location.hash === lastSharedHashRef.current) return;
      const decoded = decodeShareHash(window.location.hash);
      if (!decoded) return;
      const hydrated = studioStateFromShare(decoded);
      lastSharedHashRef.current = encodeShareHash(sharePayloadFromState(hydrated, decoded.viewMode));
      setState(hydrated);
      setViewMode(decoded.viewMode);
      setHoverPoint(null);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    const currentHash = encodeShareHash(sharePayloadFromState(state, viewMode));
    if (lastSharedHashRef.current && currentHash !== lastSharedHashRef.current) {
      lastSharedHashRef.current = null;
      if (window.location.hash.startsWith('#s=')) {
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
      }
    }
  }, [
    state.presetId, state.band, state.displayMode, state.primary, state.satellite, state.meshEnabled,
    state.backhaulMode, state.wallOverrides, state.customWalls, state.customWidthM, state.customHeightM,
    state.customSockets, viewMode,
  ]);

  const handleShare = () => {
    const hash = encodeShareHash(sharePayloadFromState(state, viewMode));
    lastSharedHashRef.current = hash;
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${hash}`);
    const url = `${window.location.origin}${window.location.pathname}${window.location.search}${hash}`;
    const showStatus = (next: 'copied' | 'url-only') => {
      setShareStatus(next);
      if (shareTimerRef.current !== null) window.clearTimeout(shareTimerRef.current);
      shareTimerRef.current = window.setTimeout(() => setShareStatus('idle'), 2000);
    };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      void navigator.clipboard.writeText(url).then(
        () => showStatus('copied'),
        () => showStatus('url-only'),
      );
    } else {
      showStatus('url-only');
    }
  };

  const handleExportReport = () => {
    const markdown = buildRfReportMarkdown({
      floorplan, band, primary: state.primary, satellite: state.satellite, meshEnabled: state.meshEnabled,
      backhaulMode: state.backhaulMode, metrics, backhaul, calibrationByRoom: state.calibrationByRoom,
      optimizer: state.optimizer, comparingBefore: state.comparingBefore,
      wallOverrideCount: Object.keys(state.wallOverrides).length,
      customWallCount: state.customWalls.length,
      customSocketCount: state.customSockets.length,
    });
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = reportFileName(state.presetId, band);
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const handleToggleTheme = () => {
    const next = !isDark;
    const root = document.documentElement;
    // Zero-freeze guard: pause transitions, force one synchronous reflow, flip the tokens.
    root.classList.add('theme-switching');
    void root.offsetHeight;
    root.classList.toggle('dark', next);
    root.style.colorScheme = next ? 'dark' : 'light';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', next ? '#0e131a' : '#eceff4');
    try { localStorage.setItem('wallfade-theme', next ? 'dark' : 'light'); } catch { /* storage unavailable */ }
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => root.classList.remove('theme-switching')));
    setIsDark(next);
  };

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-bench text-ink max-lg:h-auto max-lg:min-h-screen max-lg:overflow-auto">
      <TopBar
        state={state}
        isDark={isDark}
        viewMode={viewMode}
        shareStatus={shareStatus}
        onPreset={handlePreset}
        onBand={handleBand}
        onViewMode={handleViewMode}
        onShare={handleShare}
        onToggleTheme={handleToggleTheme}
      />

      <div className="flex min-h-0 flex-1 max-lg:flex-col">
        {viewMode === '3d' ? (
          <Apartment3DView
            floorplan={floorplan}
            nodes={nodes}
            band={band}
            displayCoverage={displayCoverage}
            roomMetrics={metrics.rooms}
            displayMode={state.displayMode}
            playing={state.playing}
            isDark={isDark}
            backhaul={backhaul}
            optimizer={state.optimizer}
            comparingBefore={state.comparingBefore}
            worstRoomId={worstRoom.roomId}
            activeRoomId={activeRoomId}
            onDisplay={handleDisplay}
            onTogglePlaying={handleTogglePlaying}
            onMoveNode={handleMoveNode}
            onSwitchTo2D={() => setViewMode('2d')}
          />
        ) : (
          <FloorplanCanvas
            floorplan={floorplan}
            nodes={nodes}
            band={band}
            displayCoverage={displayCoverage}
            roomMetrics={metrics.rooms}
            displayMode={state.displayMode}
            playing={state.playing}
            isDark={isDark}
            toolMode={state.toolMode}
            paintMaterial={state.paintMaterial}
            selectedRoomId={activeRoomId}
            optimizer={state.optimizer}
            comparingBefore={state.comparingBefore}
            hoverRay={hoverRay}
            canUndo={state.wallHistory.length > 0}
            canResetWalls={Object.keys(state.wallOverrides).length > 0 || state.customWalls.length > 0}
            customWallCount={state.customWalls.length}
            customWidthM={state.customWidthM}
            customHeightM={state.customHeightM}
            customSocketCount={state.customSockets.length}
            onDisplay={handleDisplay}
            onTogglePlaying={handleTogglePlaying}
            onMoveNode={handleMoveNode}
            onPaintWall={handlePaintWall}
            onAddWall={handleAddWall}
            onReplaceCustomWalls={handleReplaceCustomWalls}
            onCustomDimensions={handleCustomDimensions}
            onAddSocket={handleAddSocket}
            onRemoveSocket={handleRemoveSocket}
            onUndoWall={handleUndoWall}
            onResetWalls={handleResetWalls}
            onSelectRoom={handleSelectRoom}
            onHover={handleHover}
            onToolModeChange={handleToolMode}
            onPaintMaterialChange={handlePaintMaterial}
          />
        )}

        <InspectorRail
          state={state}
          floorplan={floorplan}
          metrics={metrics}
          backhaul={backhaul}
          isDark={isDark}
          consoleRay={consoleRay}
          consoleSource={consoleSource}
          consoleRoomName={activeRoom.name}
          activeRoomId={activeRoomId}
          consoleOpen={consoleOpen}
          onToggleConsole={() => setConsoleOpen((open) => !open)}
          onOptimizerMode={handleOptimizerMode}
          onBackhaulMode={handleBackhaulMode}
          onOptimize={handleOptimize}
          onToggleCompare={handleToggleCompare}
          onSelectRoom={handleSelectRoom}
          onCalibrationChange={handleCalibrationChange}
          onExportReport={handleExportReport}
          selfTestPassed={selfTest.passedCount}
          selfTestTotal={selfTest.totalCount}
          onOpenSelfTest={handleOpenSelfTest}
        />
      </div>

      <SelfTestModal
        open={selfTestOpen}
        result={selfTest}
        onClose={() => setSelfTestOpen(false)}
        onRerun={handleRerunSelfTest}
      />
    </div>
  );
}

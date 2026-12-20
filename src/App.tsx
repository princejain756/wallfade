import { useCallback, useMemo, useState } from 'react';
import { runPhysicsSelfTest } from './core/optimizer';
import { evaluateCoverageGrid } from './core/rfEngine';
import type { FreqBandGhz, Point2D, WallMaterial } from './core/types';
import { FloorplanCanvas } from './components/FloorplanCanvas';
import { InspectorRail } from './components/InspectorRail';
import { SelfTestModal, TopBar } from './components/TopBar';
import {
  addCustomWall, applyOptimizer, buildFloorplan, buildNodes, createStudioState, getLiveBackhaul, getWorstRoom,
  measureStudio, moveNode, resetWalls, servingRay, setBackhaulMode, setBand, setCalibration, setDisplayMode,
  setOptimizerMode, setPaintMaterial, setSelectedRoom, setToolMode, setWallMaterial, switchPreset,
  toggleCompareBefore, togglePlaying, undoWall, visualGridRows,
  type BackhaulMode, type DisplayMode, type OptimizerMode, type ServingRay, type StudioState, type ToolMode,
} from './state/studioState';

export default function App() {
  const [state, setState] = useState<StudioState>(() => createStudioState('mivan-2bhk'));
  const [isDark, setIsDark] = useState<boolean>(() =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark'));
  const [hoverPoint, setHoverPoint] = useState<Point2D | null>(null);
  const [consoleOpen, setConsoleOpen] = useState(true);
  const [selfTestOpen, setSelfTestOpen] = useState(false);
  const [selfTest, setSelfTest] = useState(() => runPhysicsSelfTest());

  const floorplan = useMemo(
    () => buildFloorplan(state),
    [state.presetId, state.wallOverrides, state.customWalls],
  );
  const nodes = useMemo(
    () => buildNodes(state),
    [state.primary, state.satellite, state.meshEnabled, state.backhaulMode],
  );
  const band = state.band;
  const measured = useMemo(() => measureStudio(floorplan, nodes, band), [floorplan, nodes, band]);
  const metrics = measured.metrics;
  const worstRoom = useMemo(() => getWorstRoom(metrics), [metrics]);
  const visualRows = visualGridRows(floorplan, 64);
  const displayCoverage = useMemo(
    () => evaluateCoverageGrid(floorplan, nodes, band, 64, visualRows),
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
        selfTestPassed={selfTest.passedCount}
        selfTestTotal={selfTest.totalCount}
        onPreset={handlePreset}
        onBand={handleBand}
        onDisplay={handleDisplay}
        onTogglePlaying={handleTogglePlaying}
        onOpenSelfTest={handleOpenSelfTest}
        onToggleTheme={handleToggleTheme}
      />

      <div className="flex min-h-0 flex-1 max-lg:flex-col">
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
          hoverRay={hoverRay}
          canUndo={state.wallHistory.length > 0}
          canResetWalls={Object.keys(state.wallOverrides).length > 0 || state.customWalls.length > 0}
          onMoveNode={handleMoveNode}
          onPaintWall={handlePaintWall}
          onAddWall={handleAddWall}
          onUndoWall={handleUndoWall}
          onResetWalls={handleResetWalls}
          onSelectRoom={handleSelectRoom}
          onHover={handleHover}
          onToolModeChange={handleToolMode}
          onPaintMaterialChange={handlePaintMaterial}
        />

        <InspectorRail
          state={state}
          floorplan={floorplan}
          metrics={metrics}
          backhaul={backhaul}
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

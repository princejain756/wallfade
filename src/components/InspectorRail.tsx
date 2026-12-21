import { Activity, Cable, Crosshair, Download, RotateCcw, Wifi } from 'lucide-react';
import type { CoverageMetrics } from '../core/optimizer';
import { rssiToQuality } from '../core/rfEngine';
import type { Floorplan } from '../core/types';
import {
  formatDbm, formatSigned, qualityLabel,
  type BackhaulMode, type MeshBackhaulInfo, type OptimizerMode, type ServingRay, type StudioState,
} from '../state/studioState';
import { qualityColor } from './canvasDraw';
import { PhysicsConsole } from './PhysicsConsole';

export interface InspectorRailProps {
  state: StudioState;
  floorplan: Floorplan;
  metrics: CoverageMetrics;
  backhaul: MeshBackhaulInfo | null;
  isDark: boolean;
  consoleRay: ServingRay;
  consoleSource: 'hover' | 'room';
  consoleRoomName: string;
  activeRoomId: string;
  consoleOpen: boolean;
  onToggleConsole: () => void;
  onOptimizerMode: (mode: OptimizerMode) => void;
  onBackhaulMode: (mode: BackhaulMode) => void;
  onOptimize: () => void;
  onToggleCompare: () => void;
  onSelectRoom: (roomId: string) => void;
  onCalibrationChange: (roomId: string, raw: string) => void;
  onExportReport: () => void;
  selfTestPassed: number;
  selfTestTotal: number;
  onOpenSelfTest: () => void;
}

function backhaulStatusMeta(status: 'healthy' | 'degraded' | 'choked', isDark: boolean): { label: string; color: string } {
  if (status === 'healthy') return { label: 'Healthy', color: isDark ? '#34D399' : '#059669' };
  if (status === 'degraded') return { label: 'Degraded', color: isDark ? '#FBBF24' : '#D97706' };
  return { label: 'Choked', color: isDark ? '#F87171' : '#DC2626' };
}

export function InspectorRail({
  state, floorplan, metrics, backhaul, isDark, consoleRay, consoleSource, consoleRoomName, activeRoomId,
  consoleOpen, onToggleConsole, onOptimizerMode, onBackhaulMode, onOptimize, onToggleCompare,
  onSelectRoom, onCalibrationChange, onExportReport, selfTestPassed, selfTestTotal, onOpenSelfTest,
}: InspectorRailProps) {
  const optimizer = state.optimizer;
  const beforeWorst = optimizer?.before.rooms.find((room) => room.roomId === optimizer.beforeWorstRoomId) ?? null;
  const afterWorst = optimizer?.after.rooms.find((room) => room.roomId === optimizer.afterWorstRoomId) ?? null;
  const gain = optimizer ? optimizer.after.minRoomRssiDbm - optimizer.before.minRoomRssiDbm : 0;
  const meshReady = floorplan.sockets.length >= 2;
  const activeMetric = metrics.rooms.find((room) => room.roomId === activeRoomId) ?? metrics.rooms[0];
  const sameWorstRoom = optimizer !== null && optimizer.beforeWorstRoomId === optimizer.afterWorstRoomId && beforeWorst !== null && afterWorst !== null;

  const segButton = (active: boolean) => `inline-flex h-[27px] flex-1 items-center justify-center gap-1.5 rounded-[5px] px-2 text-[11px] font-medium whitespace-nowrap transition-colors ${
    active ? 'bg-panel text-ink shadow-[0_1px_2px_rgba(17,24,39,0.10)]' : 'text-muted hover:text-ink'
  }`;

  return (
    <aside className="flex w-[360px] min-h-0 shrink-0 flex-col border-l border-hairline bg-panel max-lg:w-full max-lg:border-l-0 max-lg:border-t">
      <div className="relative min-h-0 flex-1">
        <div className="rail-scroll h-full overflow-y-auto pb-10 max-lg:overflow-visible">
        {/* Placement optimizer */}
        <section aria-labelledby="optimizer-title" className="px-4 pt-3.5 pb-4">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <h2 id="optimizer-title" className="text-[12.5px] font-semibold tracking-[-0.01em] text-ink">Placement Optimizer</h2>
            <button
              type="button"
              onClick={onExportReport}
              title="Download a Markdown RF placement dossier"
              className="inline-flex h-[24px] shrink-0 items-center gap-1 rounded-[5px] border border-hairline bg-panel px-2 text-[10.5px] font-medium text-ink transition-colors hover:bg-seg"
            >
              <Download size={11} strokeWidth={2.1} aria-hidden="true" />
              Export Report
            </button>
          </div>

          <div role="group" aria-label="Optimizer mode" className="flex items-center gap-1 rounded-[7px] border border-hairline bg-seg p-[2px]">
            <button type="button" aria-pressed={!state.meshEnabled} onClick={() => onOptimizerMode('single')} className={segButton(!state.meshEnabled)}>
              <Wifi size={12} strokeWidth={2.1} aria-hidden="true" />
              Single Router
            </button>
            <button type="button" aria-pressed={state.meshEnabled} onClick={() => onOptimizerMode('mesh')} className={segButton(state.meshEnabled)}>
              <Cable size={12} strokeWidth={2.1} aria-hidden="true" />
              2-Node Mesh
            </button>
          </div>

          {state.meshEnabled && (
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="text-[10.5px] font-medium text-muted">Backhaul</span>
              <div role="group" aria-label="Mesh backhaul" className="inline-flex items-center rounded-[6px] border border-hairline bg-seg p-[2px]">
                <button
                  type="button"
                  aria-pressed={state.backhaulMode === 'wireless'}
                  onClick={() => onBackhaulMode('wireless')}
                  className={`inline-flex h-[24px] items-center rounded-[4px] px-2.5 text-[11px] font-medium transition-colors ${state.backhaulMode === 'wireless' ? 'bg-panel text-ink shadow-[0_1px_2px_rgba(17,24,39,0.10)]' : 'text-muted hover:text-ink'}`}
                >
                  Wireless
                </button>
                <button
                  type="button"
                  aria-pressed={state.backhaulMode === 'wired'}
                  onClick={() => onBackhaulMode('wired')}
                  className={`inline-flex h-[24px] items-center rounded-[4px] px-2.5 text-[11px] font-medium transition-colors ${state.backhaulMode === 'wired' ? 'bg-panel text-ink shadow-[0_1px_2px_rgba(17,24,39,0.10)]' : 'text-muted hover:text-ink'}`}
                >
                  Cat6 Wired
                </button>
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={onOptimize}
            disabled={state.meshEnabled && !meshReady}
            title={state.meshEnabled && !meshReady ? '2-Node Mesh needs a second powered socket on this plan' : 'Snap router and mesh node to the optimal powered wall sockets'}
            className="mt-2.5 inline-flex h-[38px] w-full items-center justify-center gap-2 rounded-[7px] bg-ink px-3 text-[12.5px] font-semibold text-bench transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Crosshair size={14} strokeWidth={2.2} aria-hidden="true" />
            Optimize Placement
          </button>

          {state.meshEnabled && !meshReady && (
            <p className="mt-2 text-[10.5px] leading-relaxed text-muted">A second powered socket is required for 2-Node Mesh on this plan.</p>
          )}

          {optimizer && beforeWorst && afterWorst && (
            <div className="mt-2.5 rounded-[7px] border border-hairline bg-seg p-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[10.5px] font-medium text-muted">Worst Room</span>
                <span className="numeral font-mono text-[11.5px] font-semibold" style={{ color: gain >= 0 ? (isDark ? '#34D399' : '#059669') : (isDark ? '#F87171' : '#DC2626') }}>
                  {formatSigned(gain)} dB
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-baseline gap-x-1.5 font-mono text-[14px] font-semibold leading-none">
                <span className="numeral" style={{ color: qualityColor(beforeWorst.rssiDbm, isDark) }}>{formatDbm(beforeWorst.rssiDbm)} dBm</span>
                <span className="text-[12px] font-normal text-muted" aria-hidden="true">{'\u2192'}</span>
                <span className="numeral" style={{ color: qualityColor(afterWorst.rssiDbm, isDark) }}>{formatDbm(afterWorst.rssiDbm)} dBm</span>
              </div>
              <p className="numeral mt-1.5 font-mono text-[10px] leading-relaxed text-muted">
                {sameWorstRoom
                  ? <>Worst room ({afterWorst.name}): {formatDbm(beforeWorst.rssiDbm)} {'\u2192'} {formatDbm(afterWorst.rssiDbm)} dBm <span className="whitespace-nowrap">({formatSigned(gain)} dB)</span></>
                  : <>{beforeWorst.name} ({formatDbm(beforeWorst.rssiDbm)} dBm) {'\u2192'} {afterWorst.name} ({formatDbm(afterWorst.rssiDbm)} dBm) <span className="whitespace-nowrap">({formatSigned(gain)} dB)</span></>}
              </p>
              <p className="numeral mt-0.5 font-mono text-[10px] text-muted">
                Mean throughput {Math.round(optimizer.before.meanRoomMbps)} {'\u2192'} {Math.round(optimizer.after.meanRoomMbps)} Mbps
              </p>
              <p className="mt-1.5 text-[10.5px] leading-snug text-muted">
                {optimizer.mode === 'mesh'
                  ? `Node 1 at ${optimizer.bestSocketLabel}; Node 2 at ${optimizer.satelliteSocketLabel ?? 'satellite socket'}.`
                  : `Router at ${optimizer.bestSocketLabel}.`}
                {state.comparingBefore ? ' Showing the before placement.' : ''}
              </p>
              <button
                type="button"
                onClick={onToggleCompare}
                aria-pressed={state.comparingBefore}
                className={`mt-2 inline-flex h-[28px] w-full items-center justify-center gap-1.5 rounded-[6px] border px-2 text-[11px] font-medium transition-colors ${
                  state.comparingBefore
                    ? 'border-crest bg-crest-soft text-ink'
                    : 'border-hairline bg-panel text-ink hover:bg-seg'
                }`}
              >
                <RotateCcw size={12} strokeWidth={2.1} aria-hidden="true" />
                {state.comparingBefore ? 'Back to Optimized' : 'Compare Before'}
              </button>
              <p className="mt-2 text-[10.5px] leading-relaxed text-muted">{optimizer.recommendation}</p>
            </div>
          )}

          {!optimizer && (
            <p className="mt-2 text-[10.5px] leading-relaxed text-muted">
              {state.meshEnabled
                ? 'Powered sockets only. Finds the minimax primary socket, then places Node 2 where the backhaul and worst room hold up. Then use Compare Before to flip back.'
                : 'Powered sockets only. Snaps the router to the socket that lifts the worst room the most. Then use Compare Before to flip back.'}
            </p>
          )}

          {state.meshEnabled && (
            <div className="mt-2.5 rounded-[7px] border border-hairline p-2.5" aria-label="Mesh backhaul health">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10.5px] font-medium text-muted">Mesh Backhaul · Node 1 {'\u2194'} Node 2</span>
                {backhaul && (() => {
                  const status = backhaulStatusMeta(backhaul.status, isDark);
                  return (
                    <span
                      className="inline-flex items-center gap-1 rounded-[4px] px-1.5 py-0.5 text-[10px] font-semibold"
                      style={{ color: status.color, background: 'color-mix(in srgb, currentColor 12%, transparent)' }}
                    >
                      <span className="h-[5px] w-[5px] rounded-full" style={{ backgroundColor: status.color }} aria-hidden="true" />
                      {status.label}
                    </span>
                  );
                })()}
              </div>
              {backhaul ? (
                <>
                  <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                    <span className="numeral font-mono text-[14px] font-semibold" style={{ color: state.backhaulMode === 'wired' ? 'var(--ink)' : backhaulStatusMeta(backhaul.status, isDark).color }}>
                      {formatDbm(backhaul.rssiDbm)} dBm
                    </span>
                    <span className="numeral font-mono text-[10.5px] text-muted">
                      {state.backhaulMode === 'wired' ? 'Cat6 · 1 Gbps' : `${Math.round(backhaul.linkMbps)} Mbps link`} · {backhaul.distanceM.toFixed(1)} m
                    </span>
                  </div>
                  {state.backhaulMode === 'wireless' && backhaul.status === 'choked' && (
                    <p role="alert" className="mt-2 rounded-[6px] border border-weak/40 bg-weak/10 px-2 py-1.5 text-[10.5px] leading-relaxed text-ink">
                      <strong className="font-semibold text-weak">Wireless backhaul choked{backhaul.hitsRcc ? ' through RCC concrete' : backhaul.hitWalls.length > 0 ? ' through solid walls' : ' over long distance'}.</strong>{' '}
                      Node 2 goodput is capped at {Math.round(backhaul.linkMbps)} Mbps. Run Cat6 to Node 2 or move it to a hallway socket.
                    </p>
                  )}
                  {state.backhaulMode === 'wireless' && backhaul.status === 'degraded' && (
                    <p className="mt-2 text-[10.5px] leading-relaxed text-muted">
                      Wireless backhaul is degraded. Node 2 clients are capped by the {Math.round(backhaul.linkMbps)} Mbps link; Cat6 removes that cap.
                    </p>
                  )}
                  {state.backhaulMode === 'wired' && (
                    <p className="mt-2 text-[10.5px] leading-relaxed text-muted">
                      Cat6 backhaul assumes 1 Gbps and stays healthy; the RF reading above is diagnostic only.
                    </p>
                  )}
                </>
              ) : (
                <p className="mt-1.5 text-[10.5px] leading-relaxed text-muted">Place Node 2 on a second powered socket to compute backhaul health.</p>
              )}
            </div>
          )}
        </section>

        {/* Room coverage table */}
        <section aria-labelledby="coverage-title" className="border-t border-hairline px-4 py-3.5">
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <h2 id="coverage-title" className="text-[12.5px] font-semibold tracking-[-0.01em] text-ink">Room Coverage</h2>
            <span className="numeral font-mono text-[10px] text-muted">{state.band} GHz · probes</span>
          </div>
          <table className="w-full border-collapse text-[11px]">
            <thead>
              <tr className="border-b border-hairline text-left text-[10px] text-muted">
                <th scope="col" className="py-1.5 pr-1 font-medium">Room</th>
                <th scope="col" className="py-1.5 px-1 text-right font-medium whitespace-nowrap">RSSI (dBm)</th>
                <th scope="col" className="py-1.5 px-1 text-right font-medium whitespace-nowrap">Est. Mbps</th>
                <th scope="col" className="py-1.5 pl-1 text-right font-medium">Band</th>
              </tr>
            </thead>
            <tbody>
              {metrics.rooms.map((room) => {
                const quality = rssiToQuality(room.rssiDbm);
                const color = qualityColor(room.rssiDbm, isDark);
                const selected = room.roomId === activeRoomId;
                return (
                  <tr
                    key={room.roomId}
                    onClick={() => onSelectRoom(room.roomId)}
                    className={`cursor-pointer border-b border-hairline/60 transition-colors last:border-b-0 ${selected ? 'bg-crest-soft' : 'hover:bg-seg'}`}
                  >
                    <td className="py-[7px] pr-2">
                      <button
                        type="button"
                        onClick={() => onSelectRoom(room.roomId)}
                        aria-pressed={selected}
                        title={`Select ${room.name} for the physics console`}
                        className="block w-full whitespace-nowrap text-left text-[11px] font-medium text-ink"
                      >
                        {room.name}
                      </button>
                    </td>
                    <td className="numeral py-[7px] px-1 text-right font-mono text-[11px] font-semibold whitespace-nowrap" style={{ color }}>
                      {formatDbm(room.rssiDbm)}
                    </td>
                    <td className="numeral py-[7px] px-1 text-right font-mono text-[11px] text-ink whitespace-nowrap">
                      {Math.round(room.mbps)}
                    </td>
                    <td className="py-[7px] pl-1 text-right whitespace-nowrap">
                      <span className="inline-flex items-center gap-1 text-[10.5px] font-medium" style={{ color }}>
                        <span className="h-[5px] w-[5px] rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />
                        {qualityLabel(quality)}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>

        <PhysicsConsole
          floorplan={floorplan}
          isDark={isDark}
          open={consoleOpen}
          onToggle={onToggleConsole}
          consoleRay={consoleRay}
          raySource={consoleSource}
          targetRoomName={consoleRoomName}
          selectedRoomId={activeRoomId}
          predictedDbm={activeMetric.rssiDbm}
          calibrationByRoom={state.calibrationByRoom}
          onSelectRoom={onSelectRoom}
          onCalibrationChange={onCalibrationChange}
        />
        </div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-gradient-to-t from-panel to-transparent max-lg:hidden"
        />
      </div>
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-hairline bg-panel px-4 py-2 text-[10.5px] text-muted">
        <span className="truncate">Local ITU-R P.2040-3 · 0 external calls</span>
        <button
          type="button"
          onClick={onOpenSelfTest}
          title="Open local engine self-test"
          className="inline-flex shrink-0 items-center gap-1 rounded-[5px] border border-hairline bg-seg px-2 py-0.5 font-mono text-[10px] font-medium text-ink transition-colors hover:bg-panel"
        >
          <Activity size={11} strokeWidth={2} aria-hidden="true" />
          <span className={`h-[5px] w-[5px] rounded-full ${selfTestPassed === selfTestTotal ? 'bg-strong' : 'bg-weak'}`} aria-hidden="true" />
          {selfTestPassed}/{selfTestTotal} checks
        </button>
      </div>
    </aside>
  );
}

import { ChevronDown, ChevronRight } from 'lucide-react';
import { rssiToQuality } from '../core/rfEngine';
import type { Floorplan, WallSegment } from '../core/types';
import {
  calibrationResidual, formatDbm, formatSigned, materialShortName, parseCalibration, qualityLabel, wallThicknessCm,
  type ServingRay,
} from '../state/studioState';
import { qualityColor } from './canvasDraw';

export interface PhysicsConsoleProps {
  floorplan: Floorplan;
  isDark: boolean;
  open: boolean;
  onToggle: () => void;
  consoleRay: ServingRay;
  raySource: 'hover' | 'room';
  targetRoomName: string;
  selectedRoomId: string;
  predictedDbm: number;
  calibrationByRoom: Record<string, string>;
  onSelectRoom: (roomId: string) => void;
  onCalibrationChange: (roomId: string, raw: string) => void;
}

function deltaTone(absDelta: number, isDark: boolean): { color: string; label: string } {
  if (absDelta <= 3) return { color: isDark ? '#34D399' : '#047857', label: 'Within ±3 dB' };
  if (absDelta <= 6) return { color: isDark ? '#FBBF24' : '#B45309', label: 'Drifting 3 to 6 dB' };
  return { color: isDark ? '#F87171' : '#B91C1C', label: 'Off by more than 6 dB' };
}

export function PhysicsConsole({
  floorplan, isDark, open, onToggle, consoleRay, raySource, targetRoomName, selectedRoomId, predictedDbm,
  calibrationByRoom, onSelectRoom, onCalibrationChange,
}: PhysicsConsoleProps) {
  const budget = consoleRay.budget;
  const wallById = new Map<string, WallSegment>(floorplan.walls.map((wall) => [wall.id, wall]));
  const quality = rssiToQuality(budget.finalRssiDbm);
  const accent = qualityColor(budget.finalRssiDbm, isDark);
  const nodeLabel = consoleRay.nodeId === 'satellite' ? 'Node 2 · Mesh' : 'Node 1 · Router';
  const rawCalibration = calibrationByRoom[selectedRoomId] ?? '';
  const measured = parseCalibration(rawCalibration);
  const residual = measured === null ? null : calibrationResidual(predictedDbm, measured);
  const invalidCalibration = rawCalibration.trim() !== '' && measured === null;
  const tone = residual ? deltaTone(Math.abs(residual.deltaDb), isDark) : null;
  const backhaulCapped = consoleRay.deliveredMbps < budget.estimatedMbps - 0.5;

  return (
    <section aria-labelledby="physics-console-title" className="border-t border-hairline px-4 py-3.5">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls="physics-console-body"
        className="flex w-full items-center justify-between gap-2 text-left"
      >
        <span className="flex items-center gap-1.5">
          {open ? <ChevronDown size={14} strokeWidth={2} className="text-muted" aria-hidden="true" /> : <ChevronRight size={14} strokeWidth={2} className="text-muted" aria-hidden="true" />}
          <span id="physics-console-title" className="text-[12.5px] font-semibold tracking-[-0.01em] text-ink">Physics Console &amp; Phone Calibration</span>
        </span>
        <span className="text-[10.5px] font-medium text-muted">{open ? 'Hide' : 'Show'}</span>
      </button>

      {!open && (
        <p className="numeral mt-1 pl-5 font-mono text-[10px] text-muted">
          {raySource === 'hover' ? `Hover (${consoleRay.point.x.toFixed(1)} m, ${consoleRay.point.y.toFixed(1)} m)` : targetRoomName}: {formatDbm(budget.finalRssiDbm)} dBm · {budget.hitWalls.length} {budget.hitWalls.length === 1 ? 'wall' : 'walls'} · Phone calibration
        </p>
      )}

      {open && (
        <div id="physics-console-body" className="mt-3 space-y-3.5">
          <div>
            <div className="mb-1.5 flex items-baseline justify-between gap-2">
              <p className="text-[11px] font-medium text-ink">
                {raySource === 'hover' ? 'Hover ray-trace' : `Room probe · ${targetRoomName}`}
              </p>
              <span className="truncate text-[10.5px] text-muted">
                {nodeLabel}{raySource === 'hover' ? ` · ${consoleRay.point.x.toFixed(1)} m, ${consoleRay.point.y.toFixed(1)} m` : ''}
              </span>
            </div>

            <dl className="overflow-hidden rounded-[7px] border border-hairline bg-seg font-mono text-[10.5px] leading-none">
              <div className="flex items-baseline justify-between gap-2 px-2.5 py-[7px]">
                <dt className="text-muted">TX EIRP</dt>
                <dd className="numeral font-medium text-ink">{formatSigned(budget.txPowerDbm)} dBm</dd>
              </div>
              <div className="flex items-baseline justify-between gap-2 border-t border-hairline px-2.5 py-[7px]">
                <dt className="text-muted">Distance + FSPL</dt>
                <dd className="numeral font-medium text-ink">
                  {budget.distanceM.toFixed(2)} m · {'\u2212'}{budget.fsplDb.toFixed(1)} dB
                </dd>
              </div>
              {budget.hitWalls.map((hit, index) => {
                const wall = wallById.get(hit.wallId);
                const thickness = wall ? wallThicknessCm(wall) : 0;
                return (
                  <div key={`${hit.wallId}-${index}`} className="flex items-baseline justify-between gap-2 border-t border-hairline px-2.5 py-[7px]">
                    <dt className="min-w-0 truncate text-muted">{materialShortName(hit.material)} · {thickness} cm</dt>
                    <dd className="numeral shrink-0 font-medium text-weak">{'\u2212'}{hit.lossDb.toFixed(1)} dB</dd>
                  </div>
                );
              })}
              {budget.hitWalls.length === 0 && !budget.diffractionUsed && (
                <div className="border-t border-hairline px-2.5 py-[7px]">
                  <dt className="sr-only">Path</dt>
                  <dd className="text-muted">No wall crossed · clear line of sight</dd>
                </div>
              )}
              {budget.diffractionUsed && (
                <>
                  <div className="flex items-baseline justify-between gap-2 border-t border-hairline px-2.5 py-[7px]">
                    <dt className="min-w-0 truncate text-muted">Open-doorway bend</dt>
                    <dd className="numeral shrink-0 font-medium text-fair">{'\u2212'}{budget.diffractionLossDb.toFixed(1)} dB</dd>
                  </div>
                  <div className="border-t border-hairline px-2.5 py-[6px]">
                    <dt className="sr-only">Diffraction note</dt>
                    <dd className="font-sans text-[10px] leading-snug text-muted">
                      One-bend knife-edge route threads an open doorway: 6 dB grazing rising to 11 dB at a full reversal.
                    </dd>
                  </div>
                </>
              )}
              <div className="flex items-baseline justify-between gap-2 border-t border-hairline bg-panel px-2.5 py-[8px]">
                <dt className="font-sans font-semibold text-ink">Received signal</dt>
                <dd className="numeral flex items-baseline gap-2">
                  <span className="text-[12px] font-semibold" style={{ color: accent }}>{formatDbm(budget.finalRssiDbm)} dBm</span>
                  <span className="rounded-[3px] px-1 py-0.5 font-sans text-[9.5px] font-semibold" style={{ color: accent, background: 'color-mix(in srgb, currentColor 12%, transparent)' }}>
                    {qualityLabel(quality)}
                  </span>
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-2 border-t border-hairline bg-panel px-2.5 py-[8px]">
                <dt className="font-sans font-semibold text-ink">Est. throughput</dt>
                <dd className="numeral font-semibold text-ink">
                  {Math.round(consoleRay.deliveredMbps)} Mbps
                  {backhaulCapped && <span className="ml-1.5 font-sans text-[9.5px] font-normal text-muted">backhaul-capped from {Math.round(budget.estimatedMbps)}</span>}
                </dd>
              </div>
            </dl>
          </div>

          <div className="rounded-[7px] border border-hairline p-2.5">
            <p className="text-[11px] font-semibold text-ink">Phone RSSI Calibration</p>
            <p className="mt-0.5 text-[10.5px] leading-relaxed text-muted">
              Stand in a room with your phone, note the Wi-Fi dBm reading, and compare it with the model probe.
            </p>
            <div className="mt-2.5 grid grid-cols-[minmax(0,1fr)_104px] gap-2">
              <label className="block min-w-0">
                <span className="mb-1 block text-[10px] font-medium text-muted">Room probe</span>
                <select
                  value={selectedRoomId}
                  onChange={(event) => onSelectRoom(event.target.value)}
                  className="h-[30px] w-full min-w-0 truncate rounded-[5px] border border-hairline bg-panel px-2 text-[11.5px] text-ink"
                >
                  {floorplan.rooms.map((room) => (
                    <option key={room.id} value={room.id}>{room.name}</option>
                  ))}
                </select>
              </label>
              <label className="block min-w-0">
                <span className="mb-1 block text-[10px] font-medium text-muted">Measured dBm</span>
                <input
                  type="text"
                  maxLength={16}
                  placeholder="e.g. -67"
                  value={rawCalibration}
                  onChange={(event) => onCalibrationChange(selectedRoomId, event.target.value)}
                  aria-invalid={invalidCalibration}
                  className={`numeral h-[30px] w-full min-w-0 rounded-[5px] border bg-panel px-2 font-mono text-[11.5px] text-ink placeholder:text-muted/70 ${
                    invalidCalibration ? 'border-weak' : 'border-hairline'
                  }`}
                />
              </label>
            </div>
            {invalidCalibration && (
              <p className="mt-1.5 text-[10.5px] leading-snug text-weak" role="alert">
                Enter a phone reading between {'\u2212'}120 and 0 dBm, for example -67.
              </p>
            )}
            {residual && tone && (
              <div className="mt-2.5 rounded-[6px] bg-seg px-2.5 py-2">
                <div className="flex items-baseline justify-between gap-2 font-mono text-[10.5px]">
                  <span className="text-muted">Predicted vs Measured (Δ dB)</span>
                  <span className="numeral font-semibold" style={{ color: tone.color }}>
                    {formatSigned(residual.deltaDb)} dB
                  </span>
                </div>
                <div className="numeral mt-1.5 flex items-baseline justify-between gap-2 font-mono text-[10.5px] text-ink">
                  <span>Pred {formatDbm(residual.predictedDbm)} dBm</span>
                  <span>Measured {formatDbm(residual.measuredDbm)} dBm</span>
                </div>
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[10.5px] font-medium" style={{ color: tone.color }}>
                    <span className="h-[6px] w-[6px] rounded-full" style={{ backgroundColor: tone.color }} aria-hidden="true" />
                    {tone.label}
                  </span>
                  <span className="text-[9.5px] text-muted">Δ = measured {'\u2212'} predicted</span>
                </div>
              </div>
            )}
            {!residual && !invalidCalibration && (
              <p className="numeral mt-2 font-mono text-[10.5px] text-muted">
                Model prediction for {targetRoomName}: <span className="font-semibold text-ink">{formatDbm(predictedDbm)} dBm</span>
              </p>
            )}
          </div>

        </div>
      )}

      <footer className={open ? 'mt-3 border-t border-hairline pt-2.5 text-[10px] leading-relaxed text-muted' : 'hidden'}>
        <p>
          Illustrative 2D FDTD wave propagation paired with deterministic ITU-R P.2040-3 ray-cast dBm math. Animated waves are a scalar visual aid, not a GHz-resolved electromagnetic simulation, in both 2D Studio and 3D Cutaway.
        </p>
        <p className="mt-0.5">
          ±4 dB model uncertainty · {formatSigned(budget.txPowerDbm, 0)} dBm EIRP · Synthetic apartment losses, not a site survey. Runs locally, no uploads.
        </p>
      </footer>
    </section>
  );
}

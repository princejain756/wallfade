import { getMaterialMeta } from './materials';
import type { CoverageMetrics } from './optimizer';
import { getBandChannelWidthMhz, getBandEirpDbm, rssiToQuality } from './rfEngine';
import type { BackhaulStatus, Floorplan, FreqBandGhz, Point2D, WallMaterial } from './types';

export type ReportBackhaulMode = 'wireless' | 'wired';

export interface RfReportBackhaul {
  status: BackhaulStatus;
  rssiDbm: number;
  linkMbps: number;
  capacityMbps: number;
  distanceM: number;
  mode: ReportBackhaulMode;
  hitsRcc: boolean;
}

export interface RfReportOptimizer {
  mode: 'single' | 'mesh';
  before: CoverageMetrics;
  after: CoverageMetrics;
  bestSocketLabel: string;
  satelliteSocketLabel?: string;
  recommendation: string;
}

export interface RfReportInput {
  floorplan: Floorplan;
  band: FreqBandGhz;
  primary: Point2D;
  satellite: Point2D | null;
  meshEnabled: boolean;
  backhaulMode: ReportBackhaulMode;
  metrics: CoverageMetrics;
  backhaul: RfReportBackhaul | null;
  calibrationByRoom: Record<string, string>;
  optimizer: RfReportOptimizer | null;
  comparingBefore?: boolean;
  wallOverrideCount?: number;
  customWallCount?: number;
  customSocketCount?: number;
  generatedAt?: Date;
}

const MATERIAL_ORDER: ReadonlyArray<WallMaterial> = [
  'concrete_rcc', 'brick', 'plasterboard', 'glass', 'wood_door', 'metal',
];

const QUALITY_LABELS: Record<string, string> = {
  strong: 'Strong', fair: 'Fair', weak: 'Weak', dead: 'Dead',
};

function formatDbm(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return 'n/a';
  const eps = 0.5 * 10 ** -digits;
  if (Math.abs(value) < eps) return (0).toFixed(digits);
  return `${value < 0 ? '\u2212' : '+'}${Math.abs(value).toFixed(digits)}`;
}

function formatSigned(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return 'n/a';
  const eps = 0.5 * 10 ** -digits;
  if (Math.abs(value) < eps) return (0).toFixed(digits);
  return `${value > 0 ? '+' : '\u2212'}${Math.abs(value).toFixed(digits)}`;
}

function parseMeasuredDbm(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const cleaned = raw.trim().replace(/\u2212/g, '-').replace(/\s*dbm$/i, '');
  if (!/^[+-]?\d+(\.\d+)?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  if (!Number.isFinite(value) || value < -120 || value > 0) return null;
  return value;
}

export function reportFileName(presetId: string, band: FreqBandGhz): string {
  return `wallfade-${presetId}-${band}GHz-report.md`;
}

export function buildRfReportMarkdown(input: RfReportInput): string {
  const {
    floorplan, band, primary, satellite, meshEnabled, backhaulMode, metrics, backhaul,
    calibrationByRoom, optimizer, comparingBefore = false, wallOverrideCount = 0, customWallCount = 0, customSocketCount = 0,
  } = input;
  const presetId = floorplan.id;
  const generatedAt = input.generatedAt ?? new Date();
  const lines: string[] = [];

  lines.push('# Wallfade RF Placement Dossier');
  lines.push('');
  lines.push(`- Generated: ${generatedAt.toISOString()}`);
  lines.push(`- Apartment preset: **${floorplan.name}** (\`${presetId}\`)`);
  lines.push(`- Dimensions: ${floorplan.widthM} m \u00d7 ${floorplan.heightM} m`);
  lines.push(`- Band: ${band} GHz`);
  lines.push(`- Radio model: Wi-Fi 6, ${band} GHz, ${getBandChannelWidthMhz(band)} MHz, 2\u00d72, +${getBandEirpDbm(band)} dBm EIRP`);
  if (wallOverrideCount > 0 || customWallCount > 0 || customSocketCount > 0) {
    const parts = [];
    if (wallOverrideCount > 0) parts.push(`${wallOverrideCount} overridden`);
    if (customWallCount > 0) parts.push(`${customWallCount} custom walls`);
    if (customSocketCount > 0) parts.push(`${customSocketCount} custom sockets`);
    lines.push(`- Plan edits: ${parts.join(', ')}`);
  }
  lines.push('');

  lines.push('## Apartment');
  lines.push('');
  lines.push(floorplan.description);
  lines.push('');
  lines.push(`- Walls: ${floorplan.walls.length}`);
  lines.push(`- Rooms / probes: ${floorplan.rooms.length}`);
  lines.push(`- Powered sockets: ${floorplan.sockets.length}`);
  lines.push('');

  lines.push('## Placement');
  lines.push('');
  if (comparingBefore && optimizer) {
    lines.push('- Active view: **Before placement** (Compare Before toggle is active; Before vs After table shows both snapshots).');
  }
  lines.push(`- Node 1 (router): x ${primary.x.toFixed(2)} m, y ${primary.y.toFixed(2)} m`);
  if (meshEnabled && satellite) {
    lines.push(`- Node 2 (mesh): x ${satellite.x.toFixed(2)} m, y ${satellite.y.toFixed(2)} m`);
    lines.push(`- Backhaul mode: ${backhaulMode === 'wired' ? 'Cat6 wired' : 'wireless'}`);
  } else if (meshEnabled) {
    lines.push('- Node 2 (mesh): enabled, no second powered socket available');
  } else {
    lines.push('- Node 2 (mesh): not enabled');
  }
  lines.push('');

  lines.push('## Room Coverage');
  lines.push('');
  if (optimizer) {
    lines.push('### Before vs After');
    lines.push('');
    lines.push('| Room | Before (dBm) | Before (Mbps) | After (dBm) | Delta (dB) | After (Mbps) | After Band |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: | --- |');
    for (const after of optimizer.after.rooms) {
      const before = optimizer.before.rooms.find((room) => room.roomId === after.roomId);
      const delta = before ? after.rssiDbm - before.rssiDbm : NaN;
      lines.push(`| ${after.name} | ${before ? formatDbm(before.rssiDbm) : 'n/a'} | ${before ? Math.round(before.mbps) : 'n/a'} | ${formatDbm(after.rssiDbm)} | ${formatSigned(delta)} | ${Math.round(after.mbps)} | ${QUALITY_LABELS[rssiToQuality(after.rssiDbm)]} |`);
    }
    lines.push('');
    lines.push(`- Optimizer mode: ${optimizer.mode === 'mesh' ? '2-Node Mesh' : 'Single Router'}`);
    lines.push(`- Best sockets: ${optimizer.bestSocketLabel}${optimizer.satelliteSocketLabel ? ` + ${optimizer.satelliteSocketLabel}` : ''}`);
    lines.push(`- Recommendation: ${optimizer.recommendation}`);
  } else {
    lines.push('| Room | RSSI (dBm) | Est. Mbps | Band |');
    lines.push('| --- | ---: | ---: | --- |');
    for (const room of metrics.rooms) {
      lines.push(`| ${room.name} | ${formatDbm(room.rssiDbm)} | ${Math.round(room.mbps)} | ${QUALITY_LABELS[rssiToQuality(room.rssiDbm)]} |`);
    }
  }
  lines.push('');
  lines.push(`- Active view worst-room RSSI: ${formatDbm(metrics.minRoomRssiDbm)} dBm`);
  lines.push(`- Active view mean room throughput: ${Math.round(metrics.meanRoomMbps)} Mbps`);
  lines.push(`- Active view dead-zone cell ratio (< \u221280 dBm): ${(metrics.deadZoneRatio * 100).toFixed(1)}%`);
  lines.push('');

  lines.push('## Mesh Backhaul');
  lines.push('');
  if (comparingBefore && optimizer) {
    lines.push('- Scope: Active **Before placement** (Compare Before toggle is active; optimizer recommendation above reflects the optimized placement).');
  }
  if (meshEnabled && backhaul) {
    const effectiveMode = backhaul.mode;
    lines.push(`- Status: **${backhaul.status}**`);
    lines.push(`- Mode: ${effectiveMode === 'wired' ? 'Cat6 wired (1 Gbps assumption)' : 'Wireless'}`);
    lines.push(`- Wireless link reading: ${formatDbm(backhaul.rssiDbm)} dBm over ${backhaul.distanceM.toFixed(1)} m`);
    lines.push(
      effectiveMode === 'wired'
        ? `- Node 2 capacity cap: ${Math.round(backhaul.capacityMbps)} Mbps (diagnostic wireless RF link ${Math.round(backhaul.linkMbps)} Mbps${backhaul.hitsRcc ? ', crosses RCC concrete' : ''})`
        : `- Node 2 capacity cap: ${Math.round(backhaul.capacityMbps)} Mbps (link ${Math.round(backhaul.linkMbps)} Mbps${backhaul.hitsRcc ? ', crosses RCC concrete' : ''})`,
    );
    lines.push(`- Recommendation: ${
      effectiveMode === 'wired'
        ? 'Cat6 wired backhaul keeps Node 2 uncapped at 1 Gbps.'
        : backhaul.status === 'choked'
          ? 'Wireless backhaul is choked. Run Cat6 to Node 2 or move Node 2 to a hallway socket with line of sight to Node 1.'
          : backhaul.status === 'degraded'
            ? 'Wireless backhaul is degraded. Cat6 removes the Node 2 goodput cap.'
            : 'Wireless backhaul is healthy; keep Node 2 where clients can hear it.'
    }`);
  } else if (meshEnabled) {
    lines.push('- 2-Node Mesh enabled; no second powered socket is active on this plan.');
  } else {
    lines.push('- Single-router configuration; no mesh backhaul link active.');
    if (metrics.minRoomRssiDbm < -80) {
      lines.push('- Recommendation: the worst room falls below \u221280 dBm. Enable 2-Node Mesh or run Optimize Placement from a powered socket.');
    }
  }
  lines.push('');

  lines.push('## ITU-R P.2040-3 Material Constants');
  lines.push('');
  lines.push('| Material | a | b | c | d | Default thickness (cm) | Calibrated loss @ ' + band + ' GHz (dB) |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const material of MATERIAL_ORDER) {
    const meta = getMaterialMeta(material);
    lines.push(`| ${meta.label} | ${meta.a} | ${meta.b} | ${meta.c} | ${meta.d} | ${meta.defaultThicknessCm} | ${meta.calibratedLossDb[band]} |`);
  }
  lines.push('');
  lines.push('RCC uses the ITU-R P.2040-3 concrete coefficients; rebar is not modelled. Metal is an idealized 30 dB shield. Calibrated apartment losses are a separate illustrative layer, not a slab-transmission result derived from ITU values.');
  lines.push('');

  lines.push('## Phone Calibration Residuals');
  lines.push('');
  if (comparingBefore && optimizer) {
    lines.push('Predictions below reflect the active **Before placement** (Compare Before toggle is active).');
    lines.push('');
  }
  const residualRows: string[] = [];
  for (const room of metrics.rooms) {
    const measured = parseMeasuredDbm(calibrationByRoom[room.roomId]);
    if (measured === null) continue;
    const delta = measured - room.rssiDbm;
    residualRows.push(`| ${room.name} | ${formatDbm(room.rssiDbm)} | ${formatDbm(measured)} | ${formatSigned(delta)} |`);
  }
  if (residualRows.length > 0) {
    lines.push('| Room | Predicted (dBm) | Measured (dBm) | Delta (dB) |');
    lines.push('| --- | ---: | ---: | ---: |');
    lines.push(...residualRows);
  } else {
    lines.push('No phone RSSI readings were entered for this session.');
  }
  lines.push('');

  lines.push('## Method & Scope');
  lines.push('');
  lines.push('- dBm and Mbps come from deterministic multi-wall ray-casting with Friis FSPL, thickness-scaled calibrated synthetic wall losses, and one-bend open-doorway diffraction. Optimizer recommendations are constrained to powered wall sockets.');
  lines.push('- Animated waves are an illustrative scalar FDTD visual (256\u00d7200, CFL-locked) driven by the ITU-R P.2040-3 dielectric constants above; it is not a GHz-resolved electromagnetic simulation.');
  lines.push('- Calibrated apartment losses are synthetic estimates, not a site survey. Every calculation runs locally in the browser with no uploads.');
  lines.push('');
  return lines.join('\n');
}

import type { FreqBandGhz, WallMaterial } from './materials';

export type { FreqBandGhz, WallMaterial } from './materials';

export interface Point2D { x: number; y: number }

export interface WallSegment {
  id: string;
  start: Point2D;
  end: Point2D;
  material: WallMaterial;
  thicknessCm?: number;
}

export interface RoomZone {
  id: string;
  name: string;
  polygon: Point2D[];
  samplePoint: Point2D;
}

export interface PowerSocket {
  id: string;
  label: string;
  position: Point2D;
}

export interface RouterNode {
  id: string;
  position: Point2D;
  txPowerDbm?: number;
  parentId?: string;
  backhaulMode?: 'wireless' | 'wired';
}

export interface Floorplan {
  id: string;
  name: string;
  description: string;
  widthM: number;
  heightM: number;
  walls: WallSegment[];
  rooms: RoomZone[];
  sockets: PowerSocket[];
  defaultRouter: RouterNode;
}

export type QualityBand = 'strong' | 'fair' | 'weak' | 'dead';
export type BackhaulStatus = 'healthy' | 'degraded' | 'choked';

export interface WallHit {
  wallId: string;
  material: WallMaterial;
  point: Point2D;
  lossDb: number;
}

export interface RayBudget {
  txPowerDbm: number;
  distanceM: number;
  fsplDb: number;
  hitWalls: WallHit[];
  diffractionUsed: boolean;
  diffractionPoint?: Point2D;
  diffractionLossDb: number;
  finalRssiDbm: number;
  estimatedMbps: number;
  qualityBand: QualityBand;
}

export interface BackhaulLink {
  nodeId: string;
  parentId: string;
  mode: 'wireless' | 'wired';
  rssiDbm: number;
  capacityMbps: number;
  status: BackhaulStatus;
}

export interface CoverageGrid {
  cols: number;
  rows: number;
  widthM: number;
  heightM: number;
  freqGhz: FreqBandGhz;
  rssiDbm: Float32Array;
  mbps: Float32Array;
  bestNodeIds: string[];
  backhaulLinks: BackhaulLink[];
}

import { useEffect, useRef, useState } from 'react';
import { Armchair, Box, Compass, Layers, Orbit, Pause, Play, Tag } from 'lucide-react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FdtdWaveEngine, renderCompositeToRgba } from '../core/fdtdWave';
import { getFurnitureForPreset, type FurnitureAssetKey } from '../core/furnitureLayout';
import type { RoomMetric } from '../core/optimizer';
import { CUSTOM_FLAT_ID } from '../core/presets';
import { computeBackhaulBeam, computeWallTransforms, WALL_HEIGHT_CUTAWAY, WALL_HEIGHT_FULL, type WallHeightMode } from '../core/scene3d';
import type { BackhaulStatus, CoverageGrid, Floorplan, FreqBandGhz, Point2D, RouterNode, WallMaterial } from '../core/types';
import { DISPLAY_OPTIONS, formatDbm, type DisplayMode, type MeshBackhaulInfo, type OptimizerSnapshot } from '../state/studioState';
import { FDTD_HEIGHT, FDTD_WIDTH, gradeComposite, QUALITY_LEGEND, qualityColor } from './canvasDraw';

export interface Apartment3DViewProps {
  floorplan: Floorplan;
  nodes: RouterNode[];
  band: FreqBandGhz;
  displayCoverage: CoverageGrid;
  roomMetrics: RoomMetric[];
  displayMode: DisplayMode;
  playing: boolean;
  isDark: boolean;
  backhaul: MeshBackhaulInfo | null;
  optimizer: OptimizerSnapshot | null;
  comparingBefore: boolean;
  worstRoomId: string;
  activeRoomId: string;
  onDisplay: (mode: DisplayMode) => void;
  onTogglePlaying: () => void;
  onMoveNode?: (nodeId: 'primary' | 'satellite', position: Point2D) => void;
  onSwitchTo2D: () => void;
}

interface HaloEntry {
  mesh: THREE.Mesh;
  phase: number;
}

interface PulseBead {
  mesh: THREE.Mesh;
  curve: THREE.QuadraticBezierCurve3;
  offset: number;
  speed: number;
}

interface CameraTween {
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  start: number;
  duration: number;
}

const BACKHAUL_ARC_COLOR: Readonly<Record<BackhaulStatus, string>> = {
  healthy: '#38BDF8',
  degraded: '#F59E0B',
  choked: '#F43F5E',
};

const modelPromiseCache = new Map<FurnitureAssetKey, Promise<THREE.Group | null>>();
const loadedTemplates = new Map<FurnitureAssetKey, THREE.Group>();
let sharedGltfLoader: GLTFLoader | null = null;
let mountedRenderers = 0;
let modelCacheGeneration = 0;

function disposeAllObjectResources(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const texKeys = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'bumpMap', 'alphaMap'] as const;
  root.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.geometry) geometries.add(mesh.geometry);
    const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((m) => materials.add(m));
    else if (mat) materials.add(mat);
  });
  materials.forEach((mat) => {
    const record = mat as unknown as Record<string, unknown>;
    for (const key of texKeys) {
      const value = record[key];
      if (value instanceof THREE.Texture) textures.add(value);
    }
    mat.dispose();
  });
  textures.forEach((tex) => tex.dispose());
  geometries.forEach((geo) => geo.dispose());
}

function getGltfLoader(): GLTFLoader {
  if (!sharedGltfLoader) {
    const draco = new DRACOLoader();
    draco.setDecoderPath(`${import.meta.env.BASE_URL}draco/`);
    const loader = new GLTFLoader();
    loader.setDRACOLoader(draco);
    sharedGltfLoader = loader;
  }
  return sharedGltfLoader;
}

function loadModelTemplate(asset: FurnitureAssetKey): Promise<THREE.Group | null> {
  const existing = modelPromiseCache.get(asset);
  if (existing) return existing;
  const gen = modelCacheGeneration;
  const promise = new Promise<THREE.Group | null>((resolve) => {
    try {
      getGltfLoader().load(
        `${import.meta.env.BASE_URL}models/${asset}.glb`,
        (gltf) => {
          const root = gltf.scene;
          if (gen !== modelCacheGeneration) {
            disposeAllObjectResources(root);
            resolve(null);
            return;
          }
          root.traverse((child) => {
            const mesh = child as THREE.Mesh;
            if (mesh.isMesh) {
              mesh.castShadow = true;
              mesh.receiveShadow = true;
            }
          });
          loadedTemplates.set(asset, root);
          resolve(root);
        },
        undefined,
        () => resolve(null),
      );
    } catch {
      resolve(null);
    }
  });
  modelPromiseCache.set(asset, promise);
  return promise;
}

function createOakFloorTexture(isDark: boolean, widthM: number, heightM: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = isDark ? '#252E3C' : '#C8A984';
    ctx.fillRect(0, 0, 512, 512);
    const planks = 8;
    const plankH = 512 / planks;
    for (let row = 0; row < planks; row += 1) {
      const y = row * plankH;
      const toneShift = ((row * 37) % 13) - 6;
      if (isDark) {
        ctx.fillStyle = `rgb(${37 + toneShift}, ${46 + toneShift}, ${60 + toneShift})`;
      } else {
        ctx.fillStyle = `rgb(${202 + toneShift}, ${172 + toneShift}, ${136 + toneShift})`;
      }
      ctx.fillRect(0, y, 512, plankH - 1.5);
      // Crisp warm wood grain lines
      ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.045)' : 'rgba(92,64,36,0.12)';
      ctx.lineWidth = 1.2;
      for (let g = 1; g < 4; g += 1) {
        const gy = y + (plankH * g) / 4;
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.bezierCurveTo(170, gy + ((row % 2) ? 2.5 : -2.5), 340, gy + ((row % 2) ? -2.5 : 2.5), 512, gy);
        ctx.stroke();
      }
      // Plank seam
      ctx.fillStyle = isDark ? 'rgba(8,12,20,0.6)' : 'rgba(92,64,36,0.28)';
      ctx.fillRect(0, y + plankH - 1.5, 512, 1.5);
      const jointX = ((row * 193) + 84) % 512;
      ctx.fillRect(jointX, y, 2, plankH);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(Math.max(1, widthM / 2.2), Math.max(1, heightM / 2.2));
  tex.anisotropy = 4;
  return tex;
}

function architecturalWallPalette(material: WallMaterial, isDark: boolean): { color: string; cap: string; opacity: number; roughness: number; metalness: number } {
  switch (material) {
    case 'concrete_rcc':
      return {
        color: isDark ? '#2A3444' : '#F1F3F6',
        cap: isDark ? '#64748B' : '#1E293B',
        opacity: 1,
        roughness: 0.88,
        metalness: 0.02,
      };
    case 'brick':
      return {
        color: isDark ? '#9A5434' : '#B86B43',
        cap: isDark ? '#C27E58' : '#7C3E24',
        opacity: 1,
        roughness: 0.9,
        metalness: 0.01,
      };
    case 'plasterboard':
      return {
        color: isDark ? '#334155' : '#F5F6F8',
        cap: isDark ? '#64748B' : '#94A3B8',
        opacity: 1,
        roughness: 0.92,
        metalness: 0.01,
      };
    case 'wood_door':
      return {
        color: isDark ? '#9A6839' : '#B47B46',
        cap: isDark ? '#C69663' : '#7C4F28',
        opacity: 1,
        roughness: 0.62,
        metalness: 0.04,
      };
    case 'glass':
      return {
        color: isDark ? '#38BDF8' : '#7DD3FC',
        cap: isDark ? '#BAE6FD' : '#38BDF8',
        opacity: 0.34,
        roughness: 0.1,
        metalness: 0.08,
      };
    case 'metal':
      return {
        color: isDark ? '#64748B' : '#64748B',
        cap: isDark ? '#CBD5E1' : '#CBD5E1',
        opacity: 1,
        roughness: 0.34,
        metalness: 0.58,
      };
    default:
      return {
        color: isDark ? '#64748B' : '#CBD5E1',
        cap: isDark ? '#64748B' : '#CBD5E1',
        opacity: 0.22,
        roughness: 0.78,
        metalness: 0.05,
      };
  }
}

function aspectDistScale(aspect: number): number {
  return aspect < 1.05 ? Math.min(1.48, 1.08 / Math.max(aspect, 0.65)) : 1;
}

function isoView(plan: Floorplan, aspect = 1.4): { pos: THREE.Vector3; target: THREE.Vector3 } {
  const span = Math.max(plan.widthM, plan.heightM);
  const target = new THREE.Vector3(plan.widthM / 2, 0.22, plan.heightM / 2);
  const desktopScale = aspect >= 1.05 ? 0.86 : aspectDistScale(aspect);
  const baseOffset = new THREE.Vector3(plan.widthM * 0.62, span * 1.24, plan.heightM * 1.82).sub(target);
  return {
    pos: target.clone().add(baseOffset.multiplyScalar(desktopScale)),
    target,
  };
}

function topView(plan: Floorplan, aspect = 1.4): { pos: THREE.Vector3; target: THREE.Vector3 } {
  const span = Math.max(plan.widthM, plan.heightM);
  const target = new THREE.Vector3(plan.widthM / 2, 0, plan.heightM / 2);
  const baseOffset = new THREE.Vector3(plan.widthM / 2, span * 1.72, plan.heightM / 2 + span * 0.42).sub(target);
  return {
    pos: target.clone().add(baseOffset.multiplyScalar(aspectDistScale(aspect))),
    target,
  };
}

function disposeObject(root: THREE.Object3D): void {
  root.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.userData?.sharedAsset) return;
    if (mesh.geometry) mesh.geometry.dispose();
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(material)) {
      material.forEach((entry) => {
        const std = entry as THREE.MeshStandardMaterial;
        if (std.map?.userData?.ownedByScene) std.map.dispose();
        entry.dispose();
      });
    } else if (material) {
      const std = material as THREE.MeshStandardMaterial;
      if (std.map?.userData?.ownedByScene) std.map.dispose();
      material.dispose();
    }
  });
}

function markSharedAsset(obj: THREE.Object3D): void {
  obj.traverse((child) => {
    child.userData.sharedAsset = true;
  });
}

export function Apartment3DView(props: Apartment3DViewProps) {
  const { floorplan, roomMetrics, onSwitchTo2D } = props;
  const mountRef = useRef<HTMLDivElement | null>(null);
  const badgeEls = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const nodeBadgeEls = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const ghostBadgeRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<FdtdWaveEngine | null>(null);
  const rebuildRef = useRef(true);
  const latestRef = useRef(props);
  latestRef.current = props;

  const [wallMode, setWallMode] = useState<WallHeightMode>('cutaway');
  const [autoOrbit, setAutoOrbit] = useState(false);
  const [showFurniture, setShowFurniture] = useState(true);
  const [showAllLabels, setShowAllLabels] = useState(false);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [cameraPreset, setCameraPreset] = useState<'iso' | 'top'>('iso');

  const wallModeRef = useRef<WallHeightMode>('cutaway');
  wallModeRef.current = wallMode;
  const autoOrbitRef = useRef(false);
  autoOrbitRef.current = autoOrbit;
  const showFurnitureRef = useRef(true);
  showFurnitureRef.current = showFurniture;
  const showAllLabelsRef = useRef(false);
  showAllLabelsRef.current = showAllLabels;
  const cameraPresetRef = useRef<'iso' | 'top'>('iso');
  cameraPresetRef.current = cameraPreset;

  const apiRef = useRef<{
    goToPreset: (preset: 'iso' | 'top') => void;
    setAutoOrbit: (enabled: boolean) => void;
  }>({
    goToPreset: () => {},
    setAutoOrbit: () => {},
  });

  useEffect(() => {
    const nextEngine = new FdtdWaveEngine(props.floorplan, props.nodes, props.band);
    if (!latestRef.current.playing) nextEngine.step(45);
    engineRef.current = nextEngine;
    rebuildRef.current = true;
    return () => { engineRef.current = null; };
  }, [props.floorplan, props.nodes, props.band]);

  useEffect(() => {
    rebuildRef.current = true;
  }, [props.floorplan, props.displayCoverage, props.displayMode, props.isDark, props.backhaul, props.optimizer, props.comparingBefore, props.worstRoomId, props.activeRoomId, wallMode, showFurniture]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    } catch {
      setWebglError('WebGL is unavailable in this browser, so the 3D Cutaway cannot start.');
      return;
    }
    if (!renderer.getContext()) {
      renderer.dispose();
      setWebglError('WebGL context could not be created, so the 3D Cutaway cannot start.');
      return;
    }
    setWebglError(null);
    mountedRenderers += 1;
    let contextLost = false;

    const size = { w: Math.max(1, container.clientWidth), h: Math.max(1, container.clientHeight) };
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(size.w, size.h, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = props.isDark ? 1.06 : 1.0;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.setAttribute('aria-hidden', 'true');
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envTarget = pmrem.fromScene(roomEnv, 0.04);
    roomEnv.dispose();
    scene.environment = envTarget.texture;
    const benchColor = props.isDark ? 0x0d121a : 0xe9edf2;
    scene.background = new THREE.Color(benchColor);

    const camera = new THREE.PerspectiveCamera(size.w / size.h < 1 ? 45 : 38, size.w / size.h, 0.1, 240);
    const initialView = cameraPresetRef.current === 'top'
      ? topView(props.floorplan, size.w / size.h)
      : isoView(props.floorplan, size.w / size.h);
    camera.position.copy(initialView.pos);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.085;
    controls.minDistance = 3.5;
    controls.maxDistance = 48;
    controls.maxPolarAngle = Math.PI / 2 - 0.05;
    controls.target.copy(initialView.target);
    controls.update();

    let userMoved = false;
    let camTween: CameraTween | null = null;
    const onControlStart = () => {
      userMoved = true;
      camTween = null;
    };
    controls.addEventListener('start', onControlStart);

    const hemi = new THREE.HemisphereLight(0xffffff, props.isDark ? 0x1e293b : 0xb8b0a4, props.isDark ? 0.95 : 1.15);
    scene.add(hemi);

    const span = Math.max(props.floorplan.widthM, props.floorplan.heightM);
    const sun = new THREE.DirectionalLight(props.isDark ? 0xdbeafe : 0xfff8ee, props.isDark ? 1.65 : 2.15);
    sun.position.set(props.floorplan.widthM * 0.18, 17, props.floorplan.heightM * 1.45);
    sun.target.position.set(props.floorplan.widthM / 2, 0, props.floorplan.heightM / 2);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.near = 2;
    sun.shadow.camera.far = 48;
    sun.shadow.camera.left = -span * 0.95;
    sun.shadow.camera.right = span * 0.95;
    sun.shadow.camera.top = span * 0.95;
    sun.shadow.camera.bottom = -span * 0.95;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.025;
    scene.add(sun);
    scene.add(sun.target);

    const fill = new THREE.DirectionalLight(props.isDark ? 0x7dd3fc : 0xe2e8f0, props.isDark ? 0.55 : 0.45);
    fill.position.set(-props.floorplan.widthM * 0.55, 9, -props.floorplan.heightM * 0.55);
    scene.add(fill);

    const textureCanvas = document.createElement('canvas');
    textureCanvas.width = FDTD_WIDTH;
    textureCanvas.height = FDTD_HEIGHT;
    const textureCtx = textureCanvas.getContext('2d');
    const rawHeatCanvas = document.createElement('canvas');
    rawHeatCanvas.width = FDTD_WIDTH;
    rawHeatCanvas.height = FDTD_HEIGHT;
    const rawHeatCtx = rawHeatCanvas.getContext('2d');
    const heatTexture = new THREE.CanvasTexture(textureCanvas);
    heatTexture.colorSpace = THREE.SRGBColorSpace;
    heatTexture.minFilter = THREE.LinearFilter;
    heatTexture.magFilter = THREE.LinearFilter;
    heatTexture.generateMipmaps = false;
    heatTexture.wrapS = THREE.ClampToEdgeWrapping;
    heatTexture.wrapT = THREE.ClampToEdgeWrapping;

    let textureImage: ImageData | null = rawHeatCtx
      ? rawHeatCtx.createImageData(FDTD_WIDTH, FDTD_HEIGHT)
      : null;

    const paintHeatTexture = () => {
      const engine = engineRef.current;
      const { displayCoverage, displayMode, isDark } = latestRef.current;
      if (!textureCtx || !rawHeatCtx || !textureImage || !engine) return;
      renderCompositeToRgba(textureImage.data, displayCoverage, {
        mode: displayMode, width: FDTD_WIDTH, height: FDTD_HEIGHT, field: engine.field, waveGain: 2.2,
      });
      gradeComposite(textureImage.data, displayCoverage, engine.field, FDTD_WIDTH, FDTD_HEIGHT, displayMode, isDark);
      rawHeatCtx.putImageData(textureImage, 0, 0);
      // Soft anti-aliasing pass kills diagonal RF grid staircase artifacts cleanly.
      textureCtx.clearRect(0, 0, FDTD_WIDTH, FDTD_HEIGHT);
      textureCtx.filter = displayMode === 'heatmap' ? 'blur(2.5px)' : 'none';
      textureCtx.drawImage(rawHeatCanvas, 0, 0, FDTD_WIDTH, FDTD_HEIGHT);
      textureCtx.filter = 'none';
      heatTexture.needsUpdate = true;
    };

    let disposed = false;
    let world = new THREE.Group();
    scene.add(world);
    let halos: HaloEntry[] = [];
    let pulseBeads: PulseBead[] = [];
    let socketMeshes: THREE.Mesh[] = [];
    let buildToken = 0;

    const rebuildWorld = () => {
      buildToken += 1;
      const thisToken = buildToken;
      const current = latestRef.current;
      const plan = current.floorplan;
      const dark = current.isDark;
      if (world.parent) scene.remove(world);
      disposeObject(world);
      world = new THREE.Group();
      scene.add(world);
      halos = [];
      pulseBeads = [];
      socketMeshes = [];

      renderer.toneMappingExposure = dark ? 1.06 : 1.0;
      scene.background = new THREE.Color(dark ? 0x0d121a : 0xe9edf2);
      hemi.groundColor.set(dark ? 0x1e293b : 0xb8b0a4);
      hemi.intensity = dark ? 0.95 : 1.15;
      sun.color.set(dark ? 0xdbeafe : 0xfff8ee);
      sun.intensity = dark ? 1.65 : 2.15;
      fill.color.set(dark ? 0x7dd3fc : 0xe2e8f0);
      scene.fog = new THREE.Fog(dark ? 0x0d121a : 0xe9edf2, Math.max(plan.widthM, plan.heightM) * 3.4, Math.max(plan.widthM, plan.heightM) * 8.0);

      // Architectural studio plinth.
      const plinth = new THREE.Mesh(
        new THREE.BoxGeometry(plan.widthM + 0.85, 0.14, plan.heightM + 0.85),
        new THREE.MeshStandardMaterial({ color: dark ? 0x0b1017 : 0xd5dbe3, roughness: 0.9, metalness: 0.02 }),
      );
      plinth.position.set(plan.widthM / 2, -0.22, plan.heightM / 2);
      plinth.receiveShadow = true;
      world.add(plinth);

      // Procedural oak plank floor slab receiving crisp architectural shadows.
      const oakTex = createOakFloorTexture(dark, plan.widthM, plan.heightM);
      oakTex.userData.ownedByScene = true;
      const slab = new THREE.Mesh(
        new THREE.BoxGeometry(plan.widthM, 0.15, plan.heightM),
        new THREE.MeshStandardMaterial({ map: oakTex, roughness: 0.78, metalness: 0.04 }),
      );
      slab.position.set(plan.widthM / 2, -0.075, plan.heightM / 2);
      slab.receiveShadow = true;
      world.add(slab);

      // Calibrated RF heatmap + FDTD wave plane draped clearly above warm oak planks + soft shadows.
      const heatOpacity = current.displayMode === 'waves' ? 0.88 : (dark ? 0.72 : 0.64);
      const heatPlane = new THREE.Mesh(
        new THREE.PlaneGeometry(plan.widthM, plan.heightM),
        new THREE.MeshBasicMaterial({
          map: heatTexture,
          transparent: true,
          opacity: heatOpacity,
          depthWrite: false,
          toneMapped: false,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        }),
      );
      heatPlane.rotation.x = -Math.PI / 2;
      heatPlane.position.set(plan.widthM / 2, 0.012, plan.heightM / 2);
      world.add(heatPlane);

      // Architectural cutaway walls with crisp dark slate section caps.
      for (const wall of computeWallTransforms(plan.walls, wallModeRef.current)) {
        const pal = architecturalWallPalette(wall.material, dark);
        const height = Math.max(0.02, wall.heightM);
        const material = new THREE.MeshStandardMaterial({
          color: new THREE.Color(pal.color),
          roughness: pal.roughness,
          metalness: pal.metalness,
          transparent: pal.opacity < 1,
          opacity: pal.opacity,
          depthWrite: pal.opacity >= 1,
        });
        if (wall.material === 'glass') {
          material.emissive = new THREE.Color(dark ? '#0ea5e9' : '#38bdf8');
          material.emissiveIntensity = dark ? 0.22 : 0.08;
        }
        const body = new THREE.Mesh(
          new THREE.BoxGeometry(Math.max(0.02, wall.lengthM), height, Math.max(0.02, wall.thicknessM)),
          material,
        );
        body.position.set(wall.centerX, height / 2, wall.centerZ);
        body.rotation.y = wall.yawRad;
        body.castShadow = !wall.isDoorway && pal.opacity >= 1;
        body.receiveShadow = !wall.isDoorway;
        world.add(body);

        if (!wall.isDoorway) {
          const cap = new THREE.Mesh(
            new THREE.BoxGeometry(wall.lengthM + 0.014, 0.04, wall.thicknessM + 0.016),
            new THREE.MeshStandardMaterial({
              color: new THREE.Color(pal.cap),
              roughness: wall.isMetal ? 0.36 : 0.56,
              metalness: wall.isMetal ? 0.55 : 0.08,
              transparent: wall.material === 'glass',
              opacity: wall.material === 'glass' ? 0.72 : 1,
            }),
          );
          cap.position.set(wall.centerX, wall.heightM + 0.02, wall.centerZ);
          cap.rotation.y = wall.yawRad;
          cap.receiveShadow = true;
          world.add(cap);

          if (wall.material === 'wood_door') {
            const handle = new THREE.Mesh(
              new THREE.SphereGeometry(0.028, 10, 8),
              new THREE.MeshStandardMaterial({ color: 0xcab07a, roughness: 0.28, metalness: 0.8 }),
            );
            handle.position.set(wall.lengthM * 0.25, Math.min(0.95, height * 0.65) - height / 2, wall.thicknessM * 0.55);
            body.add(handle);
          }
        }
      }

      // Clickable 3D powered wall socket markers.
      for (const socket of plan.sockets) {
        const disc = new THREE.Mesh(
          new THREE.CylinderGeometry(0.14, 0.14, 0.028, 20),
          new THREE.MeshStandardMaterial({
            color: dark ? 0x1e293b : 0xffffff,
            roughness: 0.45,
            metalness: 0.15,
            emissive: new THREE.Color('#38bdf8'),
            emissiveIntensity: dark ? 0.2 : 0.06,
          }),
        );
        disc.position.set(socket.position.x, 0.026, socket.position.y);
        disc.userData.socketPos = socket.position;
        world.add(disc);
        socketMeshes.push(disc);

        const dot = new THREE.Mesh(
          new THREE.CylinderGeometry(0.045, 0.045, 0.032, 14),
          new THREE.MeshStandardMaterial({ color: dark ? 0x38bdf8 : 0x0284c7, roughness: 0.3, metalness: 0.3 }),
        );
        dot.position.set(socket.position.x, 0.028, socket.position.y);
        world.add(dot);
      }

      // Exact floor probe crosshairs tying every room dBm reading to its physical sample coordinate.
      for (const room of plan.rooms) {
        const isFocus = room.id === current.worstRoomId || room.id === current.activeRoomId;
        const ringColor = room.id === current.worstRoomId ? (dark ? 0xfacc15 : 0xd97706) : (dark ? 0xe2e8f0 : 0x334155);
        const probeRing = new THREE.Mesh(
          new THREE.RingGeometry(0.085, isFocus ? 0.135 : 0.115, 24),
          new THREE.MeshBasicMaterial({
            color: ringColor,
            transparent: true,
            opacity: isFocus ? 0.85 : 0.35,
            side: THREE.DoubleSide,
            depthWrite: false,
            toneMapped: false,
          }),
        );
        probeRing.rotation.x = -Math.PI / 2;
        probeRing.position.set(room.samplePoint.x, 0.021, room.samplePoint.y);
        world.add(probeRing);
        const probeDot = new THREE.Mesh(
          new THREE.CircleGeometry(0.032, 14),
          new THREE.MeshBasicMaterial({
            color: ringColor,
            transparent: true,
            opacity: isFocus ? 0.95 : 0.45,
            side: THREE.DoubleSide,
            depthWrite: false,
            toneMapped: false,
          }),
        );
        probeDot.rotation.x = -Math.PI / 2;
        probeDot.position.set(room.samplePoint.x, 0.022, room.samplePoint.y);
        world.add(probeDot);
      }

      // Spatial Before ghost + elevated trajectory arc when Optimize Placement moved the primary router.
      const primaryNode = current.nodes.find((n) => n.id === 'primary');
      if (current.optimizer && !current.comparingBefore && primaryNode) {
        const oldPos = current.optimizer.beforePlacement.primary;
        const moveDist = Math.hypot(primaryNode.position.x - oldPos.x, primaryNode.position.y - oldPos.y);
        if (moveDist > 0.25) {
          const ghostRing = new THREE.Mesh(
            new THREE.RingGeometry(0.18, 0.24, 32),
            new THREE.MeshBasicMaterial({
              color: 0xf87171,
              transparent: true,
              opacity: 0.72,
              side: THREE.DoubleSide,
              depthWrite: false,
              toneMapped: false,
            }),
          );
          ghostRing.rotation.x = -Math.PI / 2;
          ghostRing.position.set(oldPos.x, 0.025, oldPos.y);
          world.add(ghostRing);

          const ghostPin = new THREE.Mesh(
            new THREE.CylinderGeometry(0.025, 0.025, 0.36, 12),
            new THREE.MeshBasicMaterial({ color: 0xf87171, transparent: true, opacity: 0.65, toneMapped: false }),
          );
          ghostPin.position.set(oldPos.x, 0.19, oldPos.y);
          world.add(ghostPin);

          const startArc = new THREE.Vector3(oldPos.x, 0.34, oldPos.y);
          const endArc = new THREE.Vector3(primaryNode.position.x, 0.34, primaryNode.position.y);
          const midArc = startArc.clone().lerp(endArc, 0.5);
          midArc.y = Math.min(1.65, 0.95 + moveDist * 0.08);
          const moveCurve = new THREE.CatmullRomCurve3([startArc, midArc, endArc]);
          const moveTube = new THREE.Mesh(
            new THREE.TubeGeometry(moveCurve, 36, 0.024, 8, false),
            new THREE.MeshBasicMaterial({
              color: 0xf59e0b,
              transparent: true,
              opacity: 0.78,
              depthWrite: false,
              toneMapped: false,
            }),
          );
          world.add(moveTube);
        }
      }

      // Real Meshy PBR furniture models mounted cleanly inside each room.
      if (showFurnitureRef.current) {
        const furnitureGroup = new THREE.Group();
        world.add(furnitureGroup);
        for (const item of getFurnitureForPreset(plan.id)) {
          void loadModelTemplate(item.asset).then((template) => {
            if (!template || disposed || thisToken !== buildToken) return;
            const clone = template.clone(true);
            markSharedAsset(clone);
            clone.position.set(item.x, 0.006, item.z);
            clone.rotation.y = item.rotY;
            if (item.scale) clone.scale.setScalar(item.scale);
            furnitureGroup.add(clone);
          });
        }
      }

      // Sleek Wi-Fi 6E router tower (Meshy PBR asset with clean monolith fallback) + pulsing ice-cyan rings.
      for (const node of current.nodes) {
        const isPrimary = node.id !== 'satellite';
        const accent = new THREE.Color(isPrimary ? '#38bdf8' : '#2dd4bf');
        const x = node.position.x;
        const z = node.position.y;

        const nodeHolder = new THREE.Group();
        nodeHolder.position.set(x, 0.01, z);
        world.add(nodeHolder);

        const fallback = new THREE.Mesh(
          new THREE.CylinderGeometry(0.11, 0.145, 0.34, 28),
          new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.28, metalness: 0.12 }),
        );
        fallback.position.y = 0.17;
        fallback.castShadow = true;
        nodeHolder.add(fallback);

        void loadModelTemplate('router_wifi6e').then((template) => {
          if (!template || disposed || thisToken !== buildToken) return;
          nodeHolder.remove(fallback);
          fallback.geometry.dispose();
          (fallback.material as THREE.Material).dispose();
          const clone = template.clone(true);
          markSharedAsset(clone);
          nodeHolder.add(clone);
        });

        const halo = new THREE.Mesh(
          new THREE.RingGeometry(0.24, 0.31, 48),
          new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false, toneMapped: false }),
        );
        halo.rotation.x = -Math.PI / 2;
        halo.position.set(x, 0.022, z);
        world.add(halo);
        halos.push({ mesh: halo, phase: isPrimary ? 0 : Math.PI });

        const outerRing = new THREE.Mesh(
          new THREE.RingGeometry(0.46, 0.485, 48),
          new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false, toneMapped: false }),
        );
        outerRing.rotation.x = -Math.PI / 2;
        outerRing.position.set(x, 0.02, z);
        world.add(outerRing);

        const beaconLight = new THREE.PointLight(accent, dark ? 2.1 : 1.0, 3.2, 2);
        beaconLight.position.set(x, 0.48, z);
        world.add(beaconLight);
      }

      // Sleek animated backhaul energy arc (ice-cyan healthy, amber degraded, coral choked) with orbiting pulse beads.
      const primary = current.nodes.find((node) => node.id === 'primary');
      const satellite = current.nodes.find((node) => node.id === 'satellite');
      if (primary && satellite && current.backhaul) {
        const beam = computeBackhaulBeam(primary.position, satellite.position, current.backhaul.status);
        const arcColor = BACKHAUL_ARC_COLOR[current.backhaul.status];
        const start = new THREE.Vector3(beam.start.x, 0.32, beam.start.y);
        const end = new THREE.Vector3(beam.end.x, 0.32, beam.end.y);
        const arch = Math.min(1.85, 0.65 + beam.lengthM * 0.12);
        const mid = new THREE.Vector3(beam.midpoint.x, 0.32 + arch, beam.midpoint.y);
        const curve = new THREE.QuadraticBezierCurve3(start, mid, end);

        const glow = new THREE.Mesh(
          new THREE.TubeGeometry(curve, 48, 0.045, 8, false),
          new THREE.MeshBasicMaterial({ color: arcColor, transparent: true, opacity: 0.16, depthWrite: false, toneMapped: false }),
        );
        world.add(glow);

        const core = new THREE.Mesh(
          new THREE.TubeGeometry(curve, 48, 0.014, 8, false),
          new THREE.MeshBasicMaterial({ color: arcColor, transparent: true, opacity: 0.72, toneMapped: false }),
        );
        world.add(core);

        for (let b = 0; b < 3; b += 1) {
          const bead = new THREE.Mesh(
            new THREE.SphereGeometry(0.052, 14, 12),
            new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
          );
          world.add(bead);
          pulseBeads.push({ mesh: bead, curve, offset: b / 3, speed: 0.38 });
        }
      }

      paintHeatTexture();
    };

    // Clickable 3D socket raycasting (left-click only, ignores drags/orbits > 5px).
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let downX = 0;
    let downY = 0;
    let downPointerId: number | null = null;
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) { downPointerId = null; return; }
      downPointerId = event.pointerId;
      downX = event.clientX;
      downY = event.clientY;
    };
    const onPointerUp = (event: PointerEvent) => {
      if (event.button !== 0 || downPointerId !== event.pointerId) return;
      downPointerId = null;
      const current = latestRef.current;
      if (!current.onMoveNode) return;
      if (Math.hypot(event.clientX - downX, event.clientY - downY) > 5) return;
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObjects(socketMeshes, false);
      if (hits.length > 0) {
        const pos = hits[0].object.userData.socketPos as Point2D | undefined;
        if (!pos) return;
        const sat = current.nodes.find((n) => n.id === 'satellite');
        if (sat && Math.hypot(pos.x - sat.position.x, pos.y - sat.position.y) < 0.15) return;
        current.onMoveNode('primary', pos);
      }
    };
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    apiRef.current = {
      goToPreset: (preset) => {
        const plan = latestRef.current.floorplan;
        const aspect = size.w / size.h;
        const target = preset === 'top' ? topView(plan, aspect) : isoView(plan, aspect);
        camTween = {
          fromPos: camera.position.clone(), toPos: target.pos,
          fromTarget: controls.target.clone(), toTarget: target.target,
          start: performance.now(), duration: 560,
        };
      },
      setAutoOrbit: (enabled) => {
        controls.autoRotate = enabled;
        controls.autoRotateSpeed = 0.85;
      },
    };

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      if (w === size.w && h === size.h) return;
      size.w = w;
      size.h = h;
      const aspect = w / h;
      camera.fov = aspect < 1 ? 45 : 38;
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
      if (!userMoved && !camTween) {
        const plan = latestRef.current.floorplan;
        const nextView = cameraPresetRef.current === 'top' ? topView(plan, aspect) : isoView(plan, aspect);
        camera.position.copy(nextView.pos);
        controls.target.copy(nextView.target);
        controls.update();
      }
    };
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();

    const ROOM_BADGE_ANCHORS: Readonly<Record<string, Readonly<Record<string, [number, number]>>>> = {
      'mivan-2bhk': {
        foyer: [1.25, 2.2],
        living: [8.65, 2.0],
        kitchen: [1.75, 7.5],
        hallway: [3.65, 4.35],
        master: [4.25, 6.2],
        study: [8.3, 6.1],
      },
      'concrete-3bhk': {
        living: [2.5, 1.75],
        kitchen: [6.8, 2.75],
        utility: [11.0, 2.0],
        hallway: [5.8, 4.1],
        'bedroom-1': [2.25, 6.65],
        'bedroom-2': [6.75, 6.65],
        'bedroom-3': [11.25, 6.65],
      },
      'open-loft': {
        living: [3.2, 1.55],
        study: [7.6, 1.15],
        sleep: [2.3, 5.45],
        kitchen: [6.55, 5.6],
      },
    };

    const projected = new THREE.Vector3();
    const updateBadges = () => {
      const plan = latestRef.current.floorplan;
      const rooms = plan.rooms;
      const anchorOverrides = ROOM_BADGE_ANCHORS[plan.id];
      const items: Array<{ el: HTMLDivElement; sx: number; sy: number; hw: number; hh: number }> = [];
      const minX = size.w < 540 ? 64 : 52;
      const maxX = Math.max(minX, size.w - minX);
      const minY = size.w < 640 ? 96 : 58;
      const maxY = Math.max(minY, size.w < 640 ? size.h - 102 : size.h - 76);
      for (const room of rooms) {
        const el = badgeEls.current.get(room.id);
        if (!el) continue;
        const showThis = showAllLabelsRef.current || room.id === latestRef.current.worstRoomId || room.id === latestRef.current.activeRoomId;
        if (!showThis) {
          el.style.opacity = '0';
          continue;
        }
        const anchor = anchorOverrides?.[room.id];
        const ax = anchor ? anchor[0] : room.samplePoint.x;
        const az = anchor ? anchor[1] : room.samplePoint.y;
        projected.set(ax, 0.48, az).project(camera);
        const onScreen = projected.z < 1 && projected.x > -1.2 && projected.x < 1.2 && projected.y > -1.2 && projected.y < 1.2;
        if (!onScreen) {
          el.style.opacity = '0';
          continue;
        }
        const hw = Math.max(36, (el.offsetWidth || 120) / 2);
        const hh = Math.max(10, (el.offsetHeight || 24) / 2);
        const sx = Math.max(Math.min(maxX, Math.max(minX, hw + 4)), Math.min(size.w - hw - 4, (projected.x * 0.5 + 0.5) * size.w));
        const sy = Math.max(minY, Math.min(maxY, (-projected.y * 0.5 + 0.5) * size.h));
        items.push({ el, sx, sy, hw, hh });
      }
      for (const node of latestRef.current.nodes) {
        const nel = nodeBadgeEls.current.get(node.id);
        if (!nel) continue;
        projected.set(node.position.x, 0.72, node.position.y).project(camera);
        const onScreen = projected.z < 1 && projected.x > -1.15 && projected.x < 1.15 && projected.y > -1.15 && projected.y < 1.15;
        if (!onScreen) {
          nel.style.opacity = '0';
          continue;
        }
        const hw = Math.max(32, (nel.offsetWidth || 96) / 2);
        const hh = Math.max(9, (nel.offsetHeight || 20) / 2);
        const nx = Math.max(hw + 4, Math.min(size.w - hw - 4, (projected.x * 0.5 + 0.5) * size.w));
        const ny = Math.max(minY, Math.min(maxY, (-projected.y * 0.5 + 0.5) * size.h));
        items.push({ el: nel, sx: nx, sy: ny, hw, hh });
      }
      const gEl = ghostBadgeRef.current;
      const opt = latestRef.current.optimizer;
      const pri = latestRef.current.nodes.find((n) => n.id === 'primary');
      if (gEl) {
        if (opt && !latestRef.current.comparingBefore && pri && Math.hypot(pri.position.x - opt.beforePlacement.primary.x, pri.position.y - opt.beforePlacement.primary.y) > 0.25) {
          projected.set(opt.beforePlacement.primary.x, 0.62, opt.beforePlacement.primary.y).project(camera);
          const onScreen = projected.z < 1 && projected.x > -1.15 && projected.x < 1.15 && projected.y > -1.15 && projected.y < 1.15;
          if (onScreen) {
            const hw = Math.max(24, (gEl.offsetWidth || 58) / 2);
            const hh = Math.max(9, (gEl.offsetHeight || 20) / 2);
            const gx = Math.max(hw + 4, Math.min(size.w - hw - 4, (projected.x * 0.5 + 0.5) * size.w));
            const gy = Math.max(minY, Math.min(maxY, (-projected.y * 0.5 + 0.5) * size.h));
            items.push({ el: gEl, sx: gx, sy: gy, hw, hh });
          } else {
            gEl.style.opacity = '0';
          }
        } else {
          gEl.style.opacity = '0';
        }
      }
      items.sort((a, b) => a.sy - b.sy);
      // Top-down separation pass using measured badge dimensions.
      for (let i = 0; i < items.length; i += 1) {
        for (let j = i + 1; j < items.length; j += 1) {
          const minGapY = items[i].hh + items[j].hh + 4;
          if (Math.abs(items[i].sx - items[j].sx) < items[i].hw + items[j].hw + 4 && items[j].sy - items[i].sy < minGapY) {
            items[j].sy = items[i].sy + minGapY;
          }
        }
      }
      // Bottom-up clamp pass to keep every separated pill inside [minY, maxY].
      for (let i = items.length - 1; i >= 0; i -= 1) {
        if (items[i].sy > maxY) items[i].sy = maxY;
        for (let j = i - 1; j >= 0; j -= 1) {
          const minGapY = items[i].hh + items[j].hh + 4;
          if (Math.abs(items[i].sx - items[j].sx) < items[i].hw + items[j].hw + 4 && items[i].sy - items[j].sy < minGapY) {
            items[j].sy = Math.max(minY, items[i].sy - minGapY);
          }
        }
      }
      for (const badge of items) {
        badge.el.style.opacity = '1';
        badge.el.style.transform = `translate(${badge.sx.toFixed(1)}px, ${badge.sy.toFixed(1)}px) translate(-50%, -50%)`;
      }
    };

    const onContextLost = (event: Event) => {
      event.preventDefault();
      contextLost = true;
      setWebglError('WebGL context was lost. Switch to 2D Studio or reload to continue.');
    };
    const onContextRestored = () => {
      contextLost = false;
      setWebglError(null);
      rebuildRef.current = true;
      heatTexture.needsUpdate = true;
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    let raf = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (document.hidden || contextLost) return;
      if (rebuildRef.current) {
        rebuildRef.current = false;
        rebuildWorld();
      }
      const current = latestRef.current;
      const engine = engineRef.current;
      if (engine && current.playing) {
        engine.step(3);
        paintHeatTexture();
      }
      halos.forEach((entry) => {
        const pulse = 0.5 + 0.5 * Math.sin(now * 0.0032 + entry.phase);
        const scale = 0.94 + 0.24 * pulse;
        entry.mesh.scale.set(scale, scale, 1);
        (entry.mesh.material as THREE.MeshBasicMaterial).opacity = 0.34 + 0.36 * pulse;
      });
      pulseBeads.forEach((bead) => {
        const t = ((now * 0.001 * bead.speed) + bead.offset) % 1;
        bead.curve.getPoint(t, bead.mesh.position);
      });
      if (camTween) {
        const t = Math.max(0, Math.min(1, (now - camTween.start) / camTween.duration));
        const eased = t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2;
        camera.position.lerpVectors(camTween.fromPos, camTween.toPos, eased);
        controls.target.lerpVectors(camTween.fromTarget, camTween.toTarget, eased);
        if (t >= 1) camTween = null;
      }
      controls.autoRotate = autoOrbitRef.current;
      controls.update();
      renderer.render(scene, camera);
      updateBadges();
    };
    raf = requestAnimationFrame(tick);
    controls.autoRotate = autoOrbitRef.current;

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      observer.disconnect();
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      controls.removeEventListener('start', onControlStart);
      controls.dispose();
      if (world.parent) scene.remove(world);
      disposeObject(world);
      heatTexture.dispose();
      sun.dispose();
      envTarget.dispose();
      pmrem.dispose();
      if (renderer.domElement.parentElement === container) container.removeChild(renderer.domElement);
      renderer.dispose();
      try { renderer.forceContextLoss(); } catch { /* context already released */ }
      mountedRenderers = Math.max(0, mountedRenderers - 1);
      if (mountedRenderers === 0) {
        modelCacheGeneration += 1;
        loadedTemplates.forEach((tpl) => disposeAllObjectResources(tpl));
        loadedTemplates.clear();
        modelPromiseCache.clear();
      }
      apiRef.current = { goToPreset: () => {}, setAutoOrbit: () => {} };
    };
  }, [props.floorplan.id, props.floorplan.widthM, props.floorplan.heightM]);

  useEffect(() => {
    setCameraPreset('iso');
  }, [props.floorplan.id]);

  useEffect(() => {
    apiRef.current.setAutoOrbit(autoOrbit);
  }, [autoOrbit]);

  const metricById = new Map(roomMetrics.map((metric) => [metric.roomId, metric]));
  const activeDock = props.isDark
    ? 'bg-sky-500/20 text-sky-200 ring-1 ring-inset ring-sky-400/45'
    : 'bg-slate-900/90 text-slate-50';
  const idleDock = 'text-muted hover:bg-seg hover:text-ink';
  const dockButton = 'inline-flex h-[27px] shrink-0 items-center gap-1.5 rounded-[5px] px-2 text-[11px] font-medium whitespace-nowrap transition-colors';
  const cutawayLabel = `Cutaway (${WALL_HEIGHT_CUTAWAY.toFixed(2)}m)`;
  const fullLabel = `Full Walls (${WALL_HEIGHT_FULL.toFixed(1)}m)`;

  return (
    <section
      aria-label={`Interactive 3D cutaway for ${floorplan.name}`}
      className="bench-grid relative flex min-h-0 flex-1 flex-col overflow-hidden max-lg:h-[62vh] max-lg:flex-none max-lg:min-h-[400px]"
    >
      <div ref={mountRef} className="absolute inset-0 z-0" />

      {webglError ? (
        <div className="relative z-10 flex min-h-0 flex-1 items-center justify-center p-6">
          <div className="panel-shadow max-w-[420px] rounded-[10px] border border-hairline bg-panel px-5 py-4 text-center">
            <Box size={22} strokeWidth={1.8} className="mx-auto text-muted" aria-hidden="true" />
            <h2 className="mt-2 text-[13.5px] font-semibold text-ink">3D Cutaway needs WebGL</h2>
            <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted">
              {webglError} The 2D RF Studio uses the same FDTD and ITU-R P.2040-3 engine and works without WebGL.
            </p>
            <button
              type="button"
              onClick={onSwitchTo2D}
              className="mt-3 inline-flex h-[30px] items-center gap-1.5 rounded-[6px] border border-hairline bg-panel px-3 text-[11.5px] font-medium text-ink transition-colors hover:bg-seg"
            >
              2D Studio
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="pointer-events-none absolute inset-x-4 top-3 z-10 flex flex-wrap items-start justify-between gap-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[6px] border border-hairline bg-panel/85 px-2.5 py-1.5 text-[10.5px] font-medium text-muted backdrop-blur-[2px]">
              {QUALITY_LEGEND.map((entry) => (
                <span key={entry.label} className="numeral inline-flex items-center gap-1.5 whitespace-nowrap">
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

          {/* Projected room badges: HTML overlay, zero z-fighting. */}
          <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
            {floorplan.rooms.map((room) => {
              const metric = metricById.get(room.id);
              if (!metric) return null;
              const accent = qualityColor(metric.rssiDbm, props.isDark);
              return (
                <div
                  key={room.id}
                  ref={(el) => {
                    if (el) badgeEls.current.set(room.id, el);
                    else badgeEls.current.delete(room.id);
                  }}
                  className="absolute left-0 top-0 select-none whitespace-nowrap opacity-0"
                  style={{ willChange: 'transform' }}
                >
                  <div className="flex items-center gap-1 rounded-[5px] border border-hairline bg-panel/95 px-1.5 py-1 shadow-[0_2px_10px_rgba(8,12,18,0.16)] backdrop-blur-[2px] max-sm:px-1 max-sm:py-0.5">
                    <span className="h-[6px] w-[6px] shrink-0 rounded-full" style={{ backgroundColor: accent }} aria-hidden="true" />
                    <span className="text-[10px] font-semibold text-ink max-sm:text-[8.5px]">{room.name}</span>
                    <span className="numeral font-mono text-[10px] font-bold max-sm:text-[8.5px]" style={{ color: accent }}>
                      {formatDbm(metric.rssiDbm)}
                      <span className="max-sm:hidden"> dBm</span>
                    </span>
                    <span className={`numeral max-sm:hidden font-mono text-[9.5px] ${props.isDark ? 'font-medium text-slate-100' : 'font-semibold text-slate-900'}`}>{Math.round(metric.mbps)} Mbps</span>
                  </div>
                </div>
              );
            })}
            {props.nodes.map((node) => {
              const isPrimary = node.id !== 'satellite';
              return (
                <div
                  key={`node-${node.id}`}
                  ref={(el) => {
                    if (el) nodeBadgeEls.current.set(node.id, el);
                    else nodeBadgeEls.current.delete(node.id);
                  }}
                  className="absolute left-0 top-0 select-none whitespace-nowrap opacity-0"
                  style={{ willChange: 'transform' }}
                >
                  <div
                    className={`flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[9.5px] font-semibold shadow-[0_2px_8px_rgba(8,12,18,0.28)] ${
                      isPrimary
                        ? 'border-crest bg-panel/95 text-crest'
                        : 'border-emerald-700/60 bg-panel/95 text-emerald-700 dark:border-emerald-400/70 dark:text-emerald-400'
                    }`}
                  >
                    <span className={`h-[5px] w-[5px] rounded-full ${isPrimary ? 'bg-crest' : 'bg-emerald-700 dark:bg-emerald-400'}`} aria-hidden="true" />
                    {isPrimary ? 'Node 1 · Router' : 'Node 2 · Mesh'}
                  </div>
                </div>
              );
            })}
            <div
              ref={ghostBadgeRef}
              className="absolute left-0 top-0 select-none whitespace-nowrap opacity-0"
              style={{ willChange: 'transform' }}
            >
              <div className="flex items-center gap-1 rounded-full border border-weak/70 bg-panel/95 px-2 py-0.5 font-mono text-[9.5px] font-semibold text-weak shadow-[0_2px_8px_rgba(8,12,18,0.28)]">
                <span className="h-[5px] w-[5px] rounded-full bg-weak" aria-hidden="true" />
                Before
              </div>
            </div>
          </div>

          <div
            role="group"
            aria-label="Move router to powered socket (keyboard)"
            className="sr-only focus-within:not-sr-only focus-within:absolute focus-within:left-4 focus-within:top-16 focus-within:z-30 focus-within:flex focus-within:flex-wrap focus-within:gap-1 focus-within:rounded-[8px] focus-within:border focus-within:border-hairline focus-within:bg-panel/95 focus-within:p-2"
          >
            <span className="w-full text-[10px] font-medium text-muted">Snap Node 1 to socket</span>
            {floorplan.sockets.map((socket) => (
              <button
                key={socket.id}
                type="button"
                onClick={() => props.onMoveNode?.('primary', socket.position)}
                className="rounded-[4px] border border-hairline bg-seg px-2 py-0.5 text-[10px] font-medium text-ink hover:bg-panel"
              >
                {socket.label}
              </button>
            ))}
          </div>

          <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex flex-col items-center gap-2 px-3">
            {floorplan.id === CUSTOM_FLAT_ID && floorplan.walls.length <= 4 && (
              <div className="panel-shadow pointer-events-auto flex flex-wrap items-center justify-center gap-2 rounded-[8px] border border-crest/40 bg-panel/95 px-3 py-1.5 text-[11px] text-ink">
                <span>Custom blank flat ({floorplan.widthM} × {floorplan.heightM} m)</span>
                <button
                  type="button"
                  onClick={onSwitchTo2D}
                  className="rounded-[5px] bg-ink px-2 py-0.5 text-[10.5px] font-semibold text-bench hover:opacity-90"
                >
                  Open 2D Studio to size &amp; auto-trace
                </button>
              </div>
            )}
            <div className="panel-shadow pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-[10px] border border-hairline bg-panel/95 px-2 py-1.5">
              <button
                type="button"
                aria-pressed={cameraPreset === 'iso'}
                onClick={() => { setAutoOrbit(false); setCameraPreset('iso'); apiRef.current.goToPreset('iso'); }}
                title="Snap to isometric cutaway camera"
                className={`${dockButton} ${cameraPreset === 'iso' ? activeDock : idleDock}`}
              >
                <Compass size={12} strokeWidth={2.1} aria-hidden="true" />
                Isometric
              </button>
              <button
                type="button"
                aria-pressed={cameraPreset === 'top'}
                onClick={() => { setAutoOrbit(false); setCameraPreset('top'); apiRef.current.goToPreset('top'); }}
                title="Snap to top-down plan camera"
                className={`${dockButton} ${cameraPreset === 'top' ? activeDock : idleDock}`}
              >
                <Layers size={12} strokeWidth={2.1} aria-hidden="true" />
                Top
              </button>
              <button
                type="button"
                aria-pressed={autoOrbit}
                onClick={() => setAutoOrbit((enabled) => !enabled)}
                title="Slowly orbit the camera around the apartment"
                className={`${dockButton} ${autoOrbit ? activeDock : idleDock}`}
              >
                <Orbit size={12} strokeWidth={2.1} aria-hidden="true" />
                Auto-Orbit
              </button>
              <button
                type="button"
                aria-pressed={showFurniture}
                onClick={() => setShowFurniture((enabled) => !enabled)}
                title="Toggle 3D interior furniture"
                className={`${dockButton} ${showFurniture ? activeDock : idleDock}`}
              >
                <Armchair size={12} strokeWidth={2.1} aria-hidden="true" />
                Furniture
              </button>
              <button
                type="button"
                aria-pressed={showAllLabels}
                onClick={() => setShowAllLabels((enabled) => !enabled)}
                title="Show all room labels or only focused rooms"
                className={`${dockButton} ${showAllLabels ? activeDock : idleDock}`}
              >
                <Tag size={12} strokeWidth={2.1} aria-hidden="true" />
                All Labels
              </button>

              <span className="mx-0.5 hidden h-5 w-px shrink-0 bg-hairline sm:block" aria-hidden="true" />

              <button
                type="button"
                aria-pressed={wallMode === 'cutaway'}
                onClick={() => setWallMode('cutaway')}
                title="Extrude walls to architectural cutaway height"
                className={`${dockButton} ${wallMode === 'cutaway' ? activeDock : idleDock}`}
              >
                {cutawayLabel}
              </button>
              <button
                type="button"
                aria-pressed={wallMode === 'full'}
                onClick={() => setWallMode('full')}
                title="Extrude walls to full ceiling height"
                className={`${dockButton} ${wallMode === 'full' ? activeDock : idleDock}`}
              >
                {fullLabel}
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

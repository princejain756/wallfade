import { useEffect, useRef, useState } from 'react';
import { Box, Compass, Layers, Orbit } from 'lucide-react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { FdtdWaveEngine, renderCompositeToRgba } from '../core/fdtdWave';
import type { RoomMetric } from '../core/optimizer';
import { computeBackhaulBeam, computeWallTransforms, WALL_HEIGHT_CUTAWAY, WALL_HEIGHT_FULL, type WallHeightMode } from '../core/scene3d';
import type { CoverageGrid, Floorplan, FreqBandGhz, Point2D, RouterNode } from '../core/types';
import { formatDbm, type DisplayMode, type MeshBackhaulInfo } from '../state/studioState';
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
  onSwitchTo2D: () => void;
}

interface HaloEntry {
  mesh: THREE.Mesh;
  phase: number;
}

interface CameraTween {
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  start: number;
  duration: number;
}

function isoView(plan: Floorplan): { pos: THREE.Vector3; target: THREE.Vector3 } {
  const span = Math.max(plan.widthM, plan.heightM);
  return {
    pos: new THREE.Vector3(plan.widthM * 0.62, span * 1.28, plan.heightM * 1.85),
    target: new THREE.Vector3(plan.widthM / 2, 0.35, plan.heightM / 2),
  };
}

function topView(plan: Floorplan): { pos: THREE.Vector3; target: THREE.Vector3 } {
  const span = Math.max(plan.widthM, plan.heightM);
  return {
    pos: new THREE.Vector3(plan.widthM / 2, span * 1.72, plan.heightM / 2 + span * 0.42),
    target: new THREE.Vector3(plan.widthM / 2, 0, plan.heightM / 2),
  };
}

function disposeObject(root: THREE.Object3D): void {
  root.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
    else if (material) material.dispose();
  });
}

export function Apartment3DView(props: Apartment3DViewProps) {
  const { floorplan, roomMetrics, onSwitchTo2D } = props;
  const mountRef = useRef<HTMLDivElement | null>(null);
  const badgeEls = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const engineRef = useRef<FdtdWaveEngine | null>(null);
  const rebuildRef = useRef(true);
  const latestRef = useRef(props);
  latestRef.current = props;

  const [wallMode, setWallMode] = useState<WallHeightMode>('cutaway');
  const [autoOrbit, setAutoOrbit] = useState(false);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [cameraPreset, setCameraPreset] = useState<'iso' | 'top'>('iso');

  const wallModeRef = useRef<WallHeightMode>('cutaway');
  wallModeRef.current = wallMode;
  const autoOrbitRef = useRef(false);
  autoOrbitRef.current = autoOrbit;
  const cameraPresetRef = useRef<'iso' | 'top'>('iso');
  cameraPresetRef.current = cameraPreset;

  const apiRef = useRef<{
    goToPreset: (preset: 'iso' | 'top') => void;
    setAutoOrbit: (enabled: boolean) => void;
  }>({
    goToPreset: () => {},
    setAutoOrbit: () => {},
  });

  // Latest FDTD engine, 100% consistent with the 2D studio physics.
  useEffect(() => {
    engineRef.current = new FdtdWaveEngine(props.floorplan, props.nodes, props.band);
    rebuildRef.current = true;
    return () => { engineRef.current = null; };
  }, [props.floorplan, props.nodes, props.band]);

  useEffect(() => {
    rebuildRef.current = true;
  }, [props.floorplan, props.displayCoverage, props.displayMode, props.isDark, props.backhaul, wallMode]);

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

    const size = { w: Math.max(1, container.clientWidth), h: Math.max(1, container.clientHeight) };
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(size.w, size.h, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.setAttribute('aria-hidden', 'true');
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const benchColor = props.isDark ? 0x0e131a : 0xeceff4;
    scene.background = new THREE.Color(benchColor);

    const camera = new THREE.PerspectiveCamera(38, size.w / size.h, 0.1, 240);
    const initialIso = isoView(props.floorplan);
    camera.position.copy(initialIso.pos);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.085;
    controls.minDistance = 3.5;
    controls.maxDistance = 48;
    controls.maxPolarAngle = Math.PI / 2 - 0.05;
    controls.target.copy(initialIso.target);
    controls.update();

    let camTween: CameraTween | null = null;
    const onControlStart = () => { camTween = null; };
    controls.addEventListener('start', onControlStart);

    const hemi = new THREE.HemisphereLight(0xffffff, props.isDark ? 0x1b2432 : 0x9aa7b8, 1.35);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xffffff, 2.1);
    sun.position.set(props.floorplan.widthM * 0.2, 16, props.floorplan.heightM * 1.5);
    sun.target.position.set(props.floorplan.widthM / 2, 0, props.floorplan.heightM / 2);
    scene.add(sun);
    scene.add(sun.target);
    const fill = new THREE.DirectionalLight(props.isDark ? 0x93c5fd : 0xffffff, 0.55);
    fill.position.set(-props.floorplan.widthM * 0.6, 8, -props.floorplan.heightM * 0.6);
    scene.add(fill);

    // Heatmap canvas texture, re-rendered from the live FDTD field every frame.
    const textureCanvas = document.createElement('canvas');
    textureCanvas.width = FDTD_WIDTH;
    textureCanvas.height = FDTD_HEIGHT;
    const textureCtx = textureCanvas.getContext('2d');
    const heatTexture = new THREE.CanvasTexture(textureCanvas);
    heatTexture.colorSpace = THREE.SRGBColorSpace;
    heatTexture.minFilter = THREE.LinearFilter;
    heatTexture.magFilter = THREE.LinearFilter;
    heatTexture.generateMipmaps = false;
    heatTexture.wrapS = THREE.ClampToEdgeWrapping;
    heatTexture.wrapT = THREE.ClampToEdgeWrapping;

    let textureImage: ImageData | null = textureCtx
      ? textureCtx.createImageData(FDTD_WIDTH, FDTD_HEIGHT)
      : null;

    const paintHeatTexture = () => {
      const engine = engineRef.current;
      const { displayCoverage, displayMode, isDark } = latestRef.current;
      if (!textureCtx || !textureImage || !engine) return;
      renderCompositeToRgba(textureImage.data, displayCoverage, {
        mode: displayMode, width: FDTD_WIDTH, height: FDTD_HEIGHT, field: engine.field, waveGain: 2.2,
      });
      gradeComposite(textureImage.data, displayCoverage, engine.field, FDTD_WIDTH, FDTD_HEIGHT, displayMode, isDark);
      textureCtx.putImageData(textureImage, 0, 0);
      heatTexture.needsUpdate = true;
    };

    let world = new THREE.Group();
    scene.add(world);
    let halos: HaloEntry[] = [];

    const rebuildWorld = () => {
      const current = latestRef.current;
      const plan = current.floorplan;
      const dark = current.isDark;
      if (world.parent) scene.remove(world);
      disposeObject(world);
      world = new THREE.Group();
      scene.add(world);
      halos = [];

      scene.background = new THREE.Color(dark ? 0x0e131a : 0xeceff4);
      hemi.groundColor.set(dark ? 0x1b2432 : 0x9aa7b8);
      fill.color.set(dark ? 0x93c5fd : 0xffffff);
      scene.fog = new THREE.Fog(dark ? 0x0e131a : 0xeceff4, Math.max(plan.widthM, plan.heightM) * 3.2, Math.max(plan.widthM, plan.heightM) * 7.5);

      // Studio plinth + clean architectural floor slab.
      const plinth = new THREE.Mesh(
        new THREE.BoxGeometry(plan.widthM + 0.9, 0.12, plan.heightM + 0.9),
        new THREE.MeshStandardMaterial({ color: dark ? 0x0b1118 : 0xcbd3df, roughness: 0.92, metalness: 0.02 }),
      );
      plinth.position.set(plan.widthM / 2, -0.2, plan.heightM / 2);
      world.add(plinth);

      const slab = new THREE.Mesh(
        new THREE.BoxGeometry(plan.widthM, 0.14, plan.heightM),
        new THREE.MeshStandardMaterial({ color: dark ? 0x18212d : 0xe9edf3, roughness: 0.9, metalness: 0.03 }),
      );
      slab.position.set(plan.widthM / 2, -0.07, plan.heightM / 2);
      world.add(slab);

      // Heatmap plane: plane local +y -> world -z, so canvas row 0 (plan y = 0) sits at north.
      const heatPlane = new THREE.Mesh(
        new THREE.PlaneGeometry(plan.widthM, plan.heightM),
        new THREE.MeshBasicMaterial({ map: heatTexture, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
      );
      heatPlane.rotation.x = -Math.PI / 2;
      heatPlane.position.set(plan.widthM / 2, 0.008, plan.heightM / 2);
      world.add(heatPlane);

      // Matte extruded cutaway walls with contrasting section caps.
      for (const wall of computeWallTransforms(plan.walls, wallModeRef.current)) {
        const height = Math.max(0.02, wall.heightM);
        const material = new THREE.MeshStandardMaterial({
          color: new THREE.Color(wall.colorHex),
          roughness: wall.isMetal ? 0.34 : wall.material === 'glass' ? 0.12 : 0.84,
          metalness: wall.isMetal ? 0.86 : wall.material === 'glass' ? 0.08 : 0,
          transparent: wall.opacity < 1,
          opacity: wall.opacity,
          depthWrite: wall.opacity >= 1,
        });
        if (wall.material === 'glass') {
          material.emissive = new THREE.Color('#0e7490');
          material.emissiveIntensity = dark ? 0.35 : 0.12;
        }
        const body = new THREE.Mesh(
          new THREE.BoxGeometry(Math.max(0.02, wall.lengthM), height, Math.max(0.02, wall.thicknessM)),
          material,
        );
        body.position.set(wall.centerX, height / 2, wall.centerZ);
        body.rotation.y = wall.yawRad;
        world.add(body);

        if (!wall.isDoorway) {
          const cap = new THREE.Mesh(
            new THREE.BoxGeometry(wall.lengthM + 0.012, 0.045, wall.thicknessM + 0.014),
            new THREE.MeshStandardMaterial({
              color: new THREE.Color(wall.topCapHex),
              roughness: 0.52,
              metalness: wall.isMetal ? 0.7 : 0.06,
              transparent: wall.material === 'glass',
              opacity: wall.material === 'glass' ? 0.85 : 1,
            }),
          );
          cap.position.set(wall.centerX, wall.heightM + 0.0225, wall.centerZ);
          cap.rotation.y = wall.yawRad;
          world.add(cap);
        }
      }

      // Glowing router + mesh satellite beacons.
      for (const node of current.nodes) {
        const isPrimary = node.id !== 'satellite';
        const accent = new THREE.Color(isPrimary ? (dark ? '#38bdf8' : '#0284c7') : '#059669');
        const x = node.position.x;
        const z = node.position.y;

        const base = new THREE.Mesh(
          new THREE.CylinderGeometry(0.2, 0.25, 0.07, 28),
          new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.48, metalness: 0.4 }),
        );
        base.position.set(x, 0.035, z);
        world.add(base);

        const body = new THREE.Mesh(
          new THREE.CylinderGeometry(0.125, 0.155, 0.18, 28),
          new THREE.MeshStandardMaterial({
            color: 0xf8fafc, roughness: 0.32, metalness: 0.18, emissive: accent, emissiveIntensity: 0.32,
          }),
        );
        body.position.set(x, 0.16, z);
        world.add(body);

        const collar = new THREE.Mesh(
          new THREE.CylinderGeometry(0.135, 0.135, 0.03, 28),
          new THREE.MeshStandardMaterial({ color: accent, emissive: accent, emissiveIntensity: 0.8, roughness: 0.3, metalness: 0.2 }),
        );
        collar.position.set(x, 0.262, z);
        world.add(collar);

        for (const dx of [-0.07, 0.07]) {
          const antenna = new THREE.Mesh(
            new THREE.CylinderGeometry(0.013, 0.013, 0.4, 12),
            new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4, metalness: 0.55 }),
          );
          antenna.position.set(x + dx, 0.46, z - 0.02);
          antenna.rotation.x = -0.12;
          world.add(antenna);

          const tip = new THREE.Mesh(
            new THREE.SphereGeometry(0.026, 14, 10),
            new THREE.MeshBasicMaterial({ color: accent, toneMapped: false }),
          );
          tip.position.set(x + dx, 0.662, z - 0.044);
          world.add(tip);
        }

        const halo = new THREE.Mesh(
          new THREE.RingGeometry(0.3, 0.38, 48),
          new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false, toneMapped: false }),
        );
        halo.rotation.x = -Math.PI / 2;
        halo.position.set(x, 0.02, z);
        world.add(halo);
        halos.push({ mesh: halo, phase: isPrimary ? 0 : Math.PI });

        const outerRing = new THREE.Mesh(
          new THREE.RingGeometry(0.52, 0.55, 48),
          new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false, toneMapped: false }),
        );
        outerRing.rotation.x = -Math.PI / 2;
        outerRing.position.set(x, 0.016, z);
        world.add(outerRing);

        const beaconLight = new THREE.PointLight(accent, dark ? 2.2 : 1.4, 3.4, 2);
        beaconLight.position.set(x, 0.55, z);
        world.add(beaconLight);
      }

      // Glowing arched backhaul beam between Node 1 and Node 2.
      const primary = current.nodes.find((node) => node.id === 'primary');
      const satellite = current.nodes.find((node) => node.id === 'satellite');
      if (primary && satellite && current.backhaul) {
        const beam = computeBackhaulBeam(primary.position, satellite.position, current.backhaul.status);
        const start = new THREE.Vector3(beam.start.x, 0.24, beam.start.y);
        const end = new THREE.Vector3(beam.end.x, 0.24, beam.end.y);
        const arch = Math.min(1.9, 0.55 + beam.lengthM * 0.12);
        const mid = new THREE.Vector3(beam.midpoint.x, 0.24 + arch, beam.midpoint.y);
        const curve = new THREE.QuadraticBezierCurve3(start, mid, end);
        const glow = new THREE.Mesh(
          new THREE.TubeGeometry(curve, 44, 0.075, 8, false),
          new THREE.MeshBasicMaterial({ color: beam.colorHex, transparent: true, opacity: 0.22, depthWrite: false, toneMapped: false }),
        );
        world.add(glow);
        const core = new THREE.Mesh(
          new THREE.TubeGeometry(curve, 44, 0.028, 8, false),
          new THREE.MeshBasicMaterial({ color: beam.colorHex, toneMapped: false }),
        );
        world.add(core);
      }

      paintHeatTexture();
    };

    apiRef.current = {
      goToPreset: (preset) => {
        const plan = latestRef.current.floorplan;
        const target = preset === 'top' ? topView(plan) : isoView(plan);
        camTween = {
          fromPos: camera.position.clone(), toPos: target.pos,
          fromTarget: controls.target.clone(), toTarget: target.target,
          start: performance.now(), duration: 560,
        };
      },
      setAutoOrbit: (enabled) => {
        controls.autoRotate = enabled;
        controls.autoRotateSpeed = 0.9;
      },
    };

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      if (w === size.w && h === size.h) return;
      size.w = w;
      size.h = h;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();

    const projected = new THREE.Vector3();
    const updateBadges = () => {
      const rooms = latestRef.current.floorplan.rooms;
      for (const room of rooms) {
        const el = badgeEls.current.get(room.id);
        if (!el) continue;
        projected.set(room.samplePoint.x, 0.85, room.samplePoint.y).project(camera);
        const onScreen = projected.z < 1 && projected.x > -1.2 && projected.x < 1.2 && projected.y > -1.2 && projected.y < 1.2;
        if (!onScreen) {
          el.style.opacity = '0';
          continue;
        }
        const sx = (projected.x * 0.5 + 0.5) * size.w;
        const sy = (-projected.y * 0.5 + 0.5) * size.h;
        el.style.opacity = '1';
        el.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px) translate(-50%, -50%)`;
      }
    };

    let raf = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (document.hidden) return;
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
        const scale = 0.94 + 0.22 * pulse;
        entry.mesh.scale.set(scale, scale, 1);
        (entry.mesh.material as THREE.MeshBasicMaterial).opacity = 0.34 + 0.36 * pulse;
      });
      if (camTween) {
        const t = Math.min(1, (now - camTween.start) / camTween.duration);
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

    // Keep the auto-orbit flag in sync if its effect ran before mount setup.
    controls.autoRotate = autoOrbitRef.current;

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      controls.removeEventListener('start', onControlStart);
      controls.dispose();
      if (world.parent) scene.remove(world);
      disposeObject(world);
      heatTexture.dispose();
      if (renderer.domElement.parentElement === container) container.removeChild(renderer.domElement);
      renderer.dispose();
      apiRef.current = { goToPreset: () => {}, setAutoOrbit: () => {} };
    };
  }, [props.floorplan.id]);

  // A new apartment remounts the scene at the isometric camera.
  useEffect(() => {
    setCameraPreset('iso');
  }, [props.floorplan.id]);

  // Camera preset + auto-orbit side effects.
  useEffect(() => {
    apiRef.current.goToPreset(cameraPreset);
  }, [cameraPreset]);
  useEffect(() => {
    apiRef.current.setAutoOrbit(autoOrbit);
  }, [autoOrbit]);

  const metricById = new Map(roomMetrics.map((metric) => [metric.roomId, metric]));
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
          <div className="pointer-events-none absolute inset-x-4 top-3 z-10 flex items-start justify-between gap-3">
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
            <div className="numeral hidden shrink-0 rounded-[6px] border border-hairline bg-panel/85 px-2.5 py-1.5 font-mono text-[10.5px] text-muted backdrop-blur-[2px] md:block">
              {floorplan.name} · {floorplan.widthM} × {floorplan.heightM} m
            </div>
          </div>

          {/* Projected room badges: HTML overlay, zero z-fighting. */}
          <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
            {floorplan.rooms.map((room) => {
              const metric = metricById.get(room.id);
              if (!metric) return null;
              const accent = qualityColor(metric.rssiDbm);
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
                  <div className="flex items-center gap-1.5 rounded-[5px] border border-hairline bg-panel/95 px-1.5 py-1 shadow-[0_2px_10px_rgba(8,12,18,0.16)] backdrop-blur-[2px]">
                    <span className="h-[6px] w-[6px] shrink-0 rounded-full" style={{ backgroundColor: accent }} aria-hidden="true" />
                    <span className="text-[10px] font-semibold text-ink">{room.name}</span>
                    <span className="numeral font-mono text-[9.5px] font-semibold" style={{ color: accent }}>
                      {formatDbm(metric.rssiDbm)} dBm
                    </span>
                    <span className="numeral font-mono text-[9.5px] text-muted">{Math.round(metric.mbps)} Mbps</span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center px-3">
            <div className="panel-shadow pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-[10px] border border-hairline bg-panel/95 px-2 py-1.5">
              <button
                type="button"
                aria-pressed={cameraPreset === 'iso'}
                onClick={() => { setAutoOrbit(false); setCameraPreset('iso'); }}
                title="Snap to isometric cutaway camera"
                className={`${dockButton} ${cameraPreset === 'iso' ? 'bg-ink text-bench' : 'text-muted hover:bg-seg hover:text-ink'}`}
              >
                <Compass size={12} strokeWidth={2.1} aria-hidden="true" />
                Isometric
              </button>
              <button
                type="button"
                aria-pressed={cameraPreset === 'top'}
                onClick={() => { setAutoOrbit(false); setCameraPreset('top'); }}
                title="Snap to top-down plan camera"
                className={`${dockButton} ${cameraPreset === 'top' ? 'bg-ink text-bench' : 'text-muted hover:bg-seg hover:text-ink'}`}
              >
                <Layers size={12} strokeWidth={2.1} aria-hidden="true" />
                Top
              </button>
              <button
                type="button"
                aria-pressed={autoOrbit}
                onClick={() => setAutoOrbit((enabled) => !enabled)}
                title="Slowly orbit the camera around the apartment"
                className={`${dockButton} ${autoOrbit ? 'bg-ink text-bench' : 'text-muted hover:bg-seg hover:text-ink'}`}
              >
                <Orbit size={12} strokeWidth={2.1} aria-hidden="true" />
                Auto-Orbit
              </button>

              <span className="mx-0.5 h-5 w-px shrink-0 bg-hairline" aria-hidden="true" />

              <button
                type="button"
                aria-pressed={wallMode === 'cutaway'}
                onClick={() => setWallMode('cutaway')}
                title="Extrude walls to architectural cutaway height"
                className={`${dockButton} ${wallMode === 'cutaway' ? 'bg-ink text-bench' : 'text-muted hover:bg-seg hover:text-ink'}`}
              >
                {cutawayLabel}
              </button>
              <button
                type="button"
                aria-pressed={wallMode === 'full'}
                onClick={() => setWallMode('full')}
                title="Extrude walls to full ceiling height"
                className={`${dockButton} ${wallMode === 'full' ? 'bg-ink text-bench' : 'text-muted hover:bg-seg hover:text-ink'}`}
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

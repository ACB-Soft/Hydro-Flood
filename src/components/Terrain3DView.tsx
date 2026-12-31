import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  ChevronDown,
  ChevronUp,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Compass,
  Droplets,
  Mountain,
  AlertTriangle,
  RotateCcw,
} from 'lucide-react';
import {
  CrossSection,
  DynamicRoutingResult,
  HydraulicStructure,
  RoutingResult,
} from '../utils/OneDEngine';
import {
  DamReservoirResult,
  WaterBodyStats,
  WatershedStats,
} from '../utils/watershedHydrology';
import {
  ReachGridMapping,
  StaticDEMInput,
  Terrain3DGrid,
  build1DWaterMeshForResults,
  buildDrapedBoundaryRibbonBuffers,
  buildReservoirWaterMesh,
  buildStaticWaterMesh,
  buildTerrainGridFromFile,
  buildTerrainGridFromStaticDEM,
  buildTerrainMeshBuffers,
  buildWaterBodyMesh,
  drapePolylineOverTerrain,
  drapeRibbonStripOverTerrain,
  precompute1DReachGridMapping,
  resolveStructureWorldPositions,
  sampleElevationAtGrid,
  wgs84ToTerrainGridPixel,
  wgs84ToWorldPoint,
  worldXZToLatLon,
} from '../utils/terrain3dBuilder';

export interface Terrain3DViewProps {
  title?: string;
  mode: 'static' | 'dynamic1d' | 'watershed';
  crsDef: string;
  headerRightSlot?: React.ReactNode;

  // Static Flood Inputs
  staticDem?: StaticDEMInput | null;
  waterDepth?: Float32Array | null;
  connectedFloodMask?: Uint8Array | null;
  sourceWgs?: [number, number] | null;
  sourceElevation?: number | null;
  staticWse?: number | null;
  staticRiverCoords?: [number, number][];
  staticAreaCoords?: [number, number][];

  // Watershed Analysis Inputs
  watersheds?: WatershedStats[];
  activeWatershedId?: string | null;
  waterBodies?: WaterBodyStats[];
  rawStreamLinesWgs?: [number, number][][];
  showLongestPath?: boolean;
  damReservoir?: DamReservoirResult | null;
  onSelectWatershed?: (id: string) => void;

  // 1D Dynamic Analysis Inputs
  demFile?: File | null;
  sections?: CrossSection[];
  selectedSectionIdx?: number;
  centerlineCoords?: [number, number][];
  leftBankCoords?: [number, number][];
  rightBankCoords?: [number, number][];
  structures?: HydraulicStructure[];
  studyAreaPolygons?: [number, number][][];
  dynamicResults?: DynamicRoutingResult | null;
  static1DResults?: RoutingResult[];
  currentStepIdx?: number;
  onChangeStepIdx?: (idx: number) => void;
  resultDisplayMode?: 'dynamic' | 'peak';
  onChangeResultDisplayMode?: (mode: 'dynamic' | 'peak') => void;
}

type CameraPreset = 'isometric' | 'top' | 'valley';

interface CursorReadout {
  lat: number;
  lon: number;
  terrainZ: number;
  waterZ: number | null;
  depthM: number | null;
}

// Pre-allocated math helpers (Zero GC in render loop)
const _rayMouse = new THREE.Vector2();
const _raycaster = new THREE.Raycaster();
const _zoomAnchor = new THREE.Vector3();
const _zoomCamPrev = new THREE.Vector3();
const _zoomForward = new THREE.Vector3();
const _zoomGroundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const _zoomWorldUp = new THREE.Vector3(0, 1, 0);

function detectSoftwareWebGL(): boolean {
  try {
    const probeCanvas = document.createElement('canvas');
    const gl = probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function disposeObject3DTree(root: THREE.Object3D) {
  root.traverse((obj) => {
    const anyObj = obj as any;
    if (anyObj.geometry && typeof anyObj.geometry.dispose === 'function') {
      anyObj.geometry.dispose();
    }
    if (anyObj.material) {
      if (Array.isArray(anyObj.material)) {
        anyObj.material.forEach((m: any) => m?.dispose?.());
      } else {
        anyObj.material.dispose?.();
      }
    }
  });
}

function createMarkerBeaconGroup(
  ringHex = 0x06b6d4,
  headHex = 0x22d3ee,
  emissiveHex = 0x0891b2,
  scale = 1
): THREE.Group {
  const group = new THREE.Group();

  const ringMat = new THREE.MeshLambertMaterial({
    color: ringHex,
  });
  const stemMat = new THREE.MeshLambertMaterial({
    color: 0xe2e8f0,
  });
  const headMat = new THREE.MeshLambertMaterial({
    color: headHex,
    emissive: emissiveHex,
    emissiveIntensity: 0.45,
  });

  const base = new THREE.Mesh(
    new THREE.CylinderGeometry(1.1 * scale, 1.35 * scale, 0.35 * scale, 24),
    ringMat
  );
  base.position.y = 0.175 * scale;
  group.add(base);

  const mast = new THREE.Mesh(
    new THREE.CylinderGeometry(0.16 * scale, 0.22 * scale, 4.2 * scale, 12),
    stemMat
  );
  mast.position.y = 2.35 * scale;
  group.add(mast);

  const head = new THREE.Mesh(new THREE.OctahedronGeometry(0.95 * scale, 0), headMat);
  head.position.y = 5.0 * scale;
  group.add(head);

  return group;
}

function createStructureGroup(
  widthWorld: number,
  isBridge: boolean,
  yawRad: number
): THREE.Group {
  const group = new THREE.Group();
  const concreteMat = new THREE.MeshLambertMaterial({
    color: 0xd97706,
  });
  const deckMat = new THREE.MeshLambertMaterial({
    color: isBridge ? 0xf59e0b : 0xfbbf24,
  });
  const railMat = new THREE.MeshLambertMaterial({
    color: 0xfef3c7,
  });

  const span = Math.max(2.6, widthWorld);
  const deckDepth = 1.6;
  const pierH = 2.0;

  const pierGeo = new THREE.BoxGeometry(0.65, pierH, deckDepth * 0.9);
  const leftPier = new THREE.Mesh(pierGeo, concreteMat);
  leftPier.position.set(-span * 0.45, -pierH * 0.5, 0);
  group.add(leftPier);

  const rightPier = new THREE.Mesh(pierGeo, concreteMat);
  rightPier.position.set(span * 0.45, -pierH * 0.5, 0);
  group.add(rightPier);

  const deck = new THREE.Mesh(new THREE.BoxGeometry(span, 0.4, deckDepth), deckMat);
  deck.position.y = 0.2;
  group.add(deck);

  const railGeo = new THREE.BoxGeometry(span, 0.22, 0.14);
  const frontRail = new THREE.Mesh(railGeo, railMat);
  frontRail.position.set(0, 0.51, deckDepth * 0.44);
  group.add(frontRail);

  const backRail = new THREE.Mesh(railGeo, railMat);
  backRail.position.set(0, 0.51, -deckDepth * 0.44);
  group.add(backRail);

  group.rotation.y = -yawRad;
  return group;
}

function createDamEmbankmentGroup(
  terrainGrid: Terrain3DGrid,
  reservoir: DamReservoirResult
): THREE.Group | null {
  if (!reservoir.damAxisWgs || reservoir.damAxisWgs.length < 2) return null;
  const pA = wgs84ToWorldPoint(
    terrainGrid,
    reservoir.damAxisWgs[0][0],
    reservoir.damAxisWgs[0][1],
    reservoir.baseElevM
  );
  const pB = wgs84ToWorldPoint(
    terrainGrid,
    reservoir.damAxisWgs[1][0],
    reservoir.damAxisWgs[1][1],
    reservoir.baseElevM
  );
  if (!pA || !pB) return null;

  const ax = pA[0];
  const az = pA[2];
  const bx = pB[0];
  const bz = pB[2];
  const dx = bx - ax;
  const dz = bz - az;
  const spanWorld = Math.hypot(dx, dz);
  if (spanWorld < 0.05) return null;

  const nx = -dz / spanWorld;
  const nz = dx / spanWorld;

  const crestY = (reservoir.crestElevM - terrainGrid.minElev) * terrainGrid.metersToWorld;
  const topY = crestY + Math.max(0.03, 0.35 * terrainGrid.metersToWorld);
  const crestHalfW = Math.max(0.32, (reservoir.damHeightM * 0.16 + 3.5) * terrainGrid.metersToWorld);
  const baseHalfW = crestHalfW + Math.max(0.55, reservoir.damHeightM * 0.42 * terrainGrid.metersToWorld);

  const segs = 24;
  const bodyPos: number[] = [];
  const bodyIdx: number[] = [];
  const roadPos: number[] = [];
  const roadIdx: number[] = [];
  const railLPos: number[] = [];
  const railRPos: number[] = [];
  const railIdx: number[] = [];

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const cx = ax + dx * t;
    const cz = az + dz * t;
    const [lat, lon] = worldXZToLatLon(terrainGrid, cx, cz);
    const [gx, gy] = wgs84ToTerrainGridPixel(terrainGrid, lat, lon);
    const terrElev = sampleElevationAtGrid(terrainGrid, gx, gy);
    const safeElev = terrElev !== null ? terrElev : reservoir.baseElevM;
    const botElev = Math.min(safeElev, reservoir.crestElevM) - Math.max(2.0, reservoir.damHeightM * 0.18);
    const botY = (botElev - terrainGrid.minElev) * terrainGrid.metersToWorld;

    // 4 vertices per cross-section: 0=baseL, 1=crestL, 2=crestR, 3=baseR
    bodyPos.push(
      cx + nx * baseHalfW, botY, cz + nz * baseHalfW,
      cx + nx * crestHalfW, topY, cz + nz * crestHalfW,
      cx - nx * crestHalfW, topY, cz - nz * crestHalfW,
      cx - nx * baseHalfW, botY, cz - nz * baseHalfW
    );

    const roadY = topY + 0.025;
    roadPos.push(
      cx + nx * (crestHalfW * 0.88), roadY, cz + nz * (crestHalfW * 0.88),
      cx - nx * (crestHalfW * 0.88), roadY, cz - nz * (crestHalfW * 0.88)
    );

    const railH = Math.max(0.08, 0.8 * terrainGrid.metersToWorld);
    const rW = Math.max(0.05, crestHalfW * 0.14);
    railLPos.push(
      cx + nx * crestHalfW, topY, cz + nz * crestHalfW,
      cx + nx * (crestHalfW - rW), topY + railH, cz + nz * (crestHalfW - rW)
    );
    railRPos.push(
      cx - nx * crestHalfW, topY, cz - nz * crestHalfW,
      cx - nx * (crestHalfW - rW), topY + railH, cz - nz * (crestHalfW - rW)
    );

    if (i < segs) {
      const a = i * 4;
      const b = (i + 1) * 4;
      // Left battered face (0-1)
      bodyIdx.push(a, b, a + 1, a + 1, b, b + 1);
      // Right battered face (2-3)
      bodyIdx.push(a + 2, b + 2, a + 3, a + 3, b + 2, b + 3);
      // Top cap under road (1-2)
      bodyIdx.push(a + 1, b + 1, a + 2, a + 2, b + 1, b + 2);

      const ra = i * 2;
      const rb = (i + 1) * 2;
      roadIdx.push(ra, rb, ra + 1, ra + 1, rb, rb + 1);
      railIdx.push(ra, rb, ra + 1, ra + 1, rb, rb + 1);
    }
  }

  // End caps
  bodyIdx.push(0, 1, 2, 0, 2, 3);
  const last = segs * 4;
  bodyIdx.push(last, last + 2, last + 1, last, last + 3, last + 2);

  const group = new THREE.Group();

  const bodyGeo = new THREE.BufferGeometry();
  bodyGeo.setAttribute('position', new THREE.Float32BufferAttribute(bodyPos, 3));
  bodyGeo.setIndex(bodyIdx);
  bodyGeo.computeVertexNormals();
  const bodyMesh = new THREE.Mesh(
    bodyGeo,
    new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.86,
      metalness: 0.05,
      side: THREE.DoubleSide,
    })
  );
  bodyMesh.renderOrder = 11;
  group.add(bodyMesh);

  const roadGeo = new THREE.BufferGeometry();
  roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(roadPos, 3));
  roadGeo.setIndex(roadIdx);
  roadGeo.computeVertexNormals();
  const roadMesh = new THREE.Mesh(
    roadGeo,
    new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.52,
      metalness: 0.08,
      side: THREE.DoubleSide,
    })
  );
  roadMesh.renderOrder = 12;
  group.add(roadMesh);

  const railMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    roughness: 0.42,
    metalness: 0.12,
    side: THREE.DoubleSide,
  });

  const railLGeo = new THREE.BufferGeometry();
  railLGeo.setAttribute('position', new THREE.Float32BufferAttribute(railLPos, 3));
  railLGeo.setIndex(railIdx);
  railLGeo.computeVertexNormals();
  const railLMesh = new THREE.Mesh(railLGeo, railMat);
  railLMesh.renderOrder = 13;
  group.add(railLMesh);

  const railRGeo = new THREE.BufferGeometry();
  railRGeo.setAttribute('position', new THREE.Float32BufferAttribute(railRPos, 3));
  railRGeo.setIndex(railIdx);
  railRGeo.computeVertexNormals();
  const railRMesh = new THREE.Mesh(railRGeo, railMat);
  railRMesh.renderOrder = 13;
  group.add(railRMesh);

  return group;
}

export const Terrain3DView: React.FC<Terrain3DViewProps> = ({
  title = '3B Arazi Modeli',
  mode,
  crsDef,
  headerRightSlot,
  staticDem,
  waterDepth,
  connectedFloodMask,
  sourceWgs,
  sourceElevation,
  staticWse,
  staticRiverCoords,
  staticAreaCoords,
  demFile,
  watersheds = [],
  activeWatershedId = null,
  waterBodies = [],
  rawStreamLinesWgs = [],
  showLongestPath = false,
  damReservoir = null,
  onSelectWatershed,
  sections = [],
  selectedSectionIdx = 0,
  centerlineCoords = [],
  leftBankCoords = [],
  rightBankCoords = [],
  structures = [],
  studyAreaPolygons = [],
  dynamicResults,
  static1DResults = [],
  currentStepIdx = 0,
  onChangeStepIdx,
  resultDisplayMode = 'dynamic',
  onChangeResultDisplayMode,
}) => {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);

  const [terrainGrid, setTerrainGrid] = useState<Terrain3DGrid | null>(null);
  const [isLoadingTerrain, setIsLoadingTerrain] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [webglLost, setWebglLost] = useState<boolean>(false);

  // Interactive Controls
  const [zExaggeration, setZExaggeration] = useState<number>(2.5);
  const [activePreset, setActivePreset] = useState<CameraPreset>('isometric');
  const [showWater, setShowWater] = useState<boolean>(true);
  const [showCenterline, setShowCenterline] = useState<boolean>(true);
  const [showWatershedBounds, setShowWatershedBounds] = useState<boolean>(true);
  const [showLongestPath3D, setShowLongestPath3D] = useState<boolean>(showLongestPath);
  const [showReservoir3D, setShowReservoir3D] = useState<boolean>(true);
  const [showSections, setShowSections] = useState<boolean>(true);
  const [showStructures, setShowStructures] = useState<boolean>(true);
  const [showStudyArea, setShowStudyArea] = useState<boolean>(true);
  const [isDockCollapsed, setIsDockCollapsed] = useState<boolean>(false);
  const [isPlaying3D, setIsPlaying3D] = useState<boolean>(false);
  const [cursorInfo, setCursorInfo] = useState<CursorReadout | null>(null);
  const [waterStats, setWaterStats] = useState<{ maxDepth: number; areaM2: number; hasWater: boolean }>({
    maxDepth: 0,
    areaM2: 0,
    hasWater: false,
  });

  useEffect(() => {
    setShowLongestPath3D(showLongestPath);
  }, [showLongestPath]);

  const onSelectWatershedRef = useRef(onSelectWatershed);
  onSelectWatershedRef.current = onSelectWatershed;

  const activeWatershed = useMemo<WatershedStats | null>(
    () => watersheds.find((w) => w.id === activeWatershedId) || watersheds[0] || null,
    [watersheds, activeWatershedId]
  );

  // Scene refs for imperative updates without tearing down WebGL
  const sceneRefs = useRef<{
    renderer: THREE.WebGLRenderer | null;
    scene: THREE.Scene | null;
    camera: THREE.PerspectiveCamera | null;
    controls: OrbitControls | null;
    terrainRootGroup: THREE.Group | null;
    terrainMesh: THREE.Mesh | null;
    skirtMesh: THREE.Mesh | null;
    waterMesh: THREE.Mesh | null;
    vectorGroup: THREE.Group | null;
    markersGroup: THREE.Group | null;
    sourceBeacon: THREE.Group | null;
    beaconItems: Array<{ group: THREE.Group; baseY: number; watershedId?: string }>;
    structureItems: Array<{ group: THREE.Group; baseY: number }>;
    requestRender: (() => void) | null;
    isAnimatingCam: boolean;
    targetZExag: number;
    currentZExag: number;
    targetCamPos: THREE.Vector3;
    targetCamLook: THREE.Vector3;
  }>({
    renderer: null,
    scene: null,
    camera: null,
    controls: null,
    terrainRootGroup: null,
    terrainMesh: null,
    skirtMesh: null,
    waterMesh: null,
    vectorGroup: null,
    markersGroup: null,
    sourceBeacon: null,
    beaconItems: [],
    structureItems: [],
    requestRender: null,
    isAnimatingCam: false,
    targetZExag: 2.5,
    currentZExag: 2.5,
    targetCamPos: new THREE.Vector3(95, 70, 95),
    targetCamLook: new THREE.Vector3(0, 6, 0),
  });

  const terrainGridRef = useRef<Terrain3DGrid | null>(null);
  terrainGridRef.current = terrainGrid;

  // Build Terrain3DGrid when DEM input / CRS changes
  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    setCursorInfo(null);

    if (mode === 'static' || mode === 'watershed') {
      if (!staticDem) {
        setTerrainGrid(null);
        setLoadError('3B görünüm için yüklenmiş DEM verisi bulunamadı.');
        return;
      }
      const grid = buildTerrainGridFromStaticDEM(staticDem, crsDef);
      if (!grid) {
        setLoadError('DEM matrisi 3B yüzeye dönüştürülemedi.');
      }
      setTerrainGrid(grid);
      return;
    }

    if (!demFile) {
      setTerrainGrid(null);
      setLoadError('3B görünüm için önce 1B analiz panelinden bir DEM dosyası yükleyin.');
      return;
    }

    setIsLoadingTerrain(true);
    buildTerrainGridFromFile(demFile, crsDef)
      .then((grid) => {
        if (cancelled) return;
        if (!grid) {
          setLoadError('DEM dosyası okunamadı veya geçerli yükseklik değeri içermiyor.');
        }
        setTerrainGrid(grid);
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err?.message || 'DEM 3B dönüştürme sırasında hata oluştu.');
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoadingTerrain(false);
      });

    return () => {
      cancelled = true;
    };
  }, [mode, staticDem, demFile, crsDef]);

  // Precompute 1D reach mapping once when terrainGrid & sections change
  const reachMapping = useMemo<ReachGridMapping | null>(() => {
    if (mode !== 'dynamic1d' || !terrainGrid || sections.length < 2) return null;
    return precompute1DReachGridMapping(terrainGrid, sections);
  }, [mode, terrainGrid, sections]);

  // Determine active 1D results snapshot (dynamic step vs peak vs steady)
  const active1DResults = useMemo<RoutingResult[]>(() => {
    if (mode !== 'dynamic1d') return [];
    if (dynamicResults) {
      if (resultDisplayMode === 'peak') return dynamicResults.peakResults;
      const step = dynamicResults.timeSteps[currentStepIdx];
      return step ? step.results : dynamicResults.peakResults;
    }
    return static1DResults;
  }, [mode, dynamicResults, resultDisplayMode, currentStepIdx, static1DResults]);

  // Keyboard shortcut: H toggles bottom dock (only when not typing in inputs)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'h' || e.key === 'H') {
        setIsDockCollapsed((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // 1D Dynamic playback timer inside 3D view
  useEffect(() => {
    if (!isPlaying3D || mode !== 'dynamic1d' || !dynamicResults || !onChangeStepIdx) {
      return;
    }
    const maxIdx = Math.max(0, dynamicResults.timeSteps.length - 1);
    const id = window.setInterval(() => {
      const next = currentStepIdx + 1;
      if (next > maxIdx) {
        setIsPlaying3D(false);
      } else {
        onChangeResultDisplayMode?.('dynamic');
        onChangeStepIdx(next);
      }
    }, 450);
    return () => window.clearInterval(id);
  }, [isPlaying3D, mode, dynamicResults, currentStepIdx, onChangeStepIdx, onChangeResultDisplayMode]);

  const computePresetCamera = (
    preset: CameraPreset,
    grid: Terrain3DGrid,
    exag: number
  ): { pos: THREE.Vector3; target: THREE.Vector3 } => {
    const midY = ((grid.maxElev - grid.minElev) * grid.metersToWorld * exag) * 0.35;
    const target = new THREE.Vector3(0, midY, 0);

    if (preset === 'top') {
      return {
        pos: new THREE.Vector3(0, 148, 0.5),
        target: new THREE.Vector3(0, midY * 0.5, 0),
      };
    }
    if (preset === 'valley' && mode === 'dynamic1d' && centerlineCoords.length >= 2) {
      const pStart = wgs84ToWorldPoint(grid, centerlineCoords[0][0], centerlineCoords[0][1]);
      const pEnd = wgs84ToWorldPoint(
        grid,
        centerlineCoords[centerlineCoords.length - 1][0],
        centerlineCoords[centerlineCoords.length - 1][1]
      );
      if (pStart && pEnd) {
        const dx = pStart[0] - pEnd[0];
        const dz = pStart[2] - pEnd[2];
        const len = Math.max(1, Math.hypot(dx, dz));
        const nx = dx / len;
        const nz = dz / len;
        const lookAt = new THREE.Vector3(
          (pStart[0] + pEnd[0]) * 0.5,
          ((pStart[1] + pEnd[1]) * 0.5) * exag,
          (pStart[2] + pEnd[2]) * 0.5
        );
        const camPos = new THREE.Vector3(
          pEnd[0] - nx * 42 + nz * 18,
          Math.max(26, pEnd[1] * exag + 32),
          pEnd[2] - nz * 42 - nx * 18
        );
        return { pos: camPos, target: lookAt };
      }
    }
    if (preset === 'valley' && mode === 'watershed' && activeWatershed) {
      const pathCoords =
        activeWatershed.longestPathWgs.length >= 2
          ? activeWatershed.longestPathWgs
          : activeWatershed.mainStreamsWgs?.[0] || [];
      if (pathCoords.length >= 2) {
        const first = pathCoords[0];
        const last = pathCoords[pathCoords.length - 1];
        const [pLat, pLon] = activeWatershed.pourPointWgs;
        const distFirst = Math.hypot(first[0] - pLat, first[1] - pLon);
        const distLast = Math.hypot(last[0] - pLat, last[1] - pLon);
        const outletCoord = distFirst <= distLast ? first : last;
        const headCoord = distFirst <= distLast ? last : first;
        const pOutlet = wgs84ToWorldPoint(grid, outletCoord[0], outletCoord[1], activeWatershed.pourElevM);
        const pHead = wgs84ToWorldPoint(grid, headCoord[0], headCoord[1]);
        if (pOutlet && pHead) {
          const dx = pHead[0] - pOutlet[0];
          const dz = pHead[2] - pOutlet[2];
          const len = Math.max(1, Math.hypot(dx, dz));
          const nx = dx / len;
          const nz = dz / len;
          const lookAt = new THREE.Vector3(
            (pHead[0] + pOutlet[0]) * 0.5,
            ((pHead[1] + pOutlet[1]) * 0.5) * exag,
            (pHead[2] + pOutlet[2]) * 0.5
          );
          const camPos = new THREE.Vector3(
            pOutlet[0] - nx * 40 + nz * 18,
            Math.max(26, pOutlet[1] * exag + 32),
            pOutlet[2] - nz * 40 - nx * 18
          );
          return { pos: camPos, target: lookAt };
        }
      }
    }
    return {
      pos: new THREE.Vector3(88, Math.max(58, midY + 55), 88),
      target,
    };
  };

  const handleSelectPreset = (preset: CameraPreset) => {
    setActivePreset(preset);
    if (!terrainGrid) return;
    const { pos, target } = computePresetCamera(preset, terrainGrid, zExaggeration);
    sceneRefs.current.targetCamPos.copy(pos);
    sceneRefs.current.targetCamLook.copy(target);
    sceneRefs.current.isAnimatingCam = true;
    sceneRefs.current.requestRender?.();
  };

  // Initialize Three.js WebGL scene when terrainGrid is ready
  useEffect(() => {
    if (!terrainGrid || !canvasMountRef.current) return;

    const mountEl = canvasMountRef.current;
    const isSoftwareGl = detectSoftwareWebGL();

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.96;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setSize(mountEl.clientWidth || 960, mountEl.clientHeight || 600);
    mountEl.innerHTML = '';
    mountEl.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b111a);
    scene.fog = new THREE.FogExp2(0x0b111a, 0.0017);

    const camera = new THREE.PerspectiveCamera(
      45,
      (mountEl.clientWidth || 960) / Math.max(1, mountEl.clientHeight || 600),
      0.25,
      1200
    );

    const initCam = computePresetCamera('isometric', terrainGrid, zExaggeration);
    camera.position.copy(initCam.pos);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(initCam.target);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.zoomToCursor = true;
    controls.zoomSpeed = 1.2;
    controls.minPolarAngle = 0.06;
    controls.maxPolarAngle = Math.PI / 2 - 0.04;
    controls.minDistance = 2.5;
    controls.maxDistance = 360;
    controls.update();

    // Matte diffuse 3-point lighting rig (no specular glare / no IBL reflections)
    const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x26201a, 0.72);
    hemiLight.position.set(0, 120, 0);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff5e4, 1.15);
    keyLight.position.set(-75, 110, -55);
    if (!isSoftwareGl) {
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.near = 10;
      keyLight.shadow.camera.far = 320;
      keyLight.shadow.camera.left = -80;
      keyLight.shadow.camera.right = 80;
      keyLight.shadow.camera.top = 80;
      keyLight.shadow.camera.bottom = -80;
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.02;
    }
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.28);
    rimLight.position.set(85, 55, 80);
    scene.add(rimLight);

    const gridHelper = new THREE.GridHelper(180, 24, 0x1e293b, 0x111a29);
    gridHelper.position.y = -4.6;
    scene.add(gridHelper);

    const terrainRootGroup = new THREE.Group();
    terrainRootGroup.scale.y = zExaggeration;
    scene.add(terrainRootGroup);

    const { terrain: terrBuf, skirt: skirtBuf } = buildTerrainMeshBuffers(terrainGrid);
    const terrGeo = new THREE.BufferGeometry();
    terrGeo.setAttribute('position', new THREE.BufferAttribute(terrBuf.positions, 3));
    terrGeo.setAttribute('color', new THREE.BufferAttribute(terrBuf.colors, 3));
    terrGeo.setIndex(new THREE.BufferAttribute(terrBuf.indices, 1));
    terrGeo.computeVertexNormals();
    terrGeo.computeBoundingBox();
    terrGeo.computeBoundingSphere();

    const terrMat = new THREE.MeshLambertMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
    });
    const terrainMesh = new THREE.Mesh(terrGeo, terrMat);
    terrainMesh.receiveShadow = !isSoftwareGl;
    terrainMesh.castShadow = !isSoftwareGl;
    terrainMesh.layers.enable(1);
    terrainRootGroup.add(terrainMesh);

    let skirtMesh: THREE.Mesh | null = null;
    if (skirtBuf) {
      const skirtGeo = new THREE.BufferGeometry();
      skirtGeo.setAttribute('position', new THREE.BufferAttribute(skirtBuf.positions, 3));
      skirtGeo.setAttribute('color', new THREE.BufferAttribute(skirtBuf.colors, 3));
      skirtGeo.setIndex(new THREE.BufferAttribute(skirtBuf.indices, 1));
      skirtGeo.computeVertexNormals();
      const skirtMat = new THREE.MeshLambertMaterial({
        vertexColors: true,
        side: THREE.DoubleSide,
      });
      skirtMesh = new THREE.Mesh(skirtGeo, skirtMat);
      terrainRootGroup.add(skirtMesh);
    }

    const waterGeo = new THREE.BufferGeometry();
    const waterMat = new THREE.MeshLambertMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const waterMesh = new THREE.Mesh(waterGeo, waterMat);
    waterMesh.renderOrder = 5;
    waterMesh.visible = showWater;
    waterMesh.layers.enable(1);
    terrainRootGroup.add(waterMesh);

    const vectorGroup = new THREE.Group();
    terrainRootGroup.add(vectorGroup);

    const markersGroup = new THREE.Group();
    scene.add(markersGroup);

    sceneRefs.current = {
      ...sceneRefs.current,
      renderer,
      scene,
      camera,
      controls,
      terrainRootGroup,
      terrainMesh,
      skirtMesh,
      waterMesh,
      vectorGroup,
      markersGroup,
      sourceBeacon: null,
      beaconItems: [],
      structureItems: [],
      targetZExag: zExaggeration,
      currentZExag: zExaggeration,
      targetCamPos: initCam.pos.clone(),
      targetCamLook: initCam.target.clone(),
      isAnimatingCam: false,
    };

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let disposed = false;
    let lastClockMs = performance.now();

    function afterDraw(cb: () => void) {
      try {
        const gl = renderer.getContext() as WebGL2RenderingContext;
        if (!gl || typeof gl.fenceSync !== 'function') {
          frameId = window.setTimeout(cb, 80);
          return;
        }
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const poll = () => {
          if (disposed) return;
          const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
          if (state === gl.UNSIGNALED) {
            frameId = window.setTimeout(poll, 5);
          } else {
            if (sync) gl.deleteSync(sync);
            frameId = window.setTimeout(cb, 80);
          }
        };
        frameId = window.setTimeout(poll, 5);
      } catch {
        frameId = window.setTimeout(cb, 80);
      }
    }

    function requestRender() {
      if (disposed) return;
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = requestAnimationFrame((nowMs) => {
        if (disposed) return;
        renderDirty = false;
        const dt = Math.min(0.1, Math.max(0.001, (nowMs - lastClockMs) / 1000));
        lastClockMs = nowMs;

        const refs = sceneRefs.current;
        let needsFollowUp = false;

        if (Math.abs(refs.currentZExag - refs.targetZExag) > 0.004) {
          refs.currentZExag = THREE.MathUtils.damp(
            refs.currentZExag,
            refs.targetZExag,
            10,
            dt
          );
          if (Math.abs(refs.currentZExag - refs.targetZExag) <= 0.004) {
            refs.currentZExag = refs.targetZExag;
          } else {
            needsFollowUp = true;
          }
          if (refs.terrainRootGroup) {
            refs.terrainRootGroup.scale.y = refs.currentZExag;
          }
          if (refs.sourceBeacon) {
            refs.sourceBeacon.position.y =
              (refs.sourceBeacon.userData.baseY || 0) * refs.currentZExag;
          }
          for (const b of refs.beaconItems) {
            b.group.position.y = b.baseY * refs.currentZExag;
          }
          for (const st of refs.structureItems) {
            st.group.position.y = st.baseY * refs.currentZExag;
          }
        }

        if (refs.isAnimatingCam) {
          camera.position.x = THREE.MathUtils.damp(camera.position.x, refs.targetCamPos.x, 7.5, dt);
          camera.position.y = THREE.MathUtils.damp(camera.position.y, refs.targetCamPos.y, 7.5, dt);
          camera.position.z = THREE.MathUtils.damp(camera.position.z, refs.targetCamPos.z, 7.5, dt);

          controls.target.x = THREE.MathUtils.damp(controls.target.x, refs.targetCamLook.x, 7.5, dt);
          controls.target.y = THREE.MathUtils.damp(controls.target.y, refs.targetCamLook.y, 7.5, dt);
          controls.target.z = THREE.MathUtils.damp(controls.target.z, refs.targetCamLook.z, 7.5, dt);

          const distPos = camera.position.distanceTo(refs.targetCamPos);
          const distTarget = controls.target.distanceTo(refs.targetCamLook);
          if (distPos < 0.12 && distTarget < 0.12) {
            camera.position.copy(refs.targetCamPos);
            controls.target.copy(refs.targetCamLook);
            refs.isAnimatingCam = false;
          } else {
            needsFollowUp = true;
          }
        }

        if (controls.update()) {
          needsFollowUp = true;
        }

        renderer.render(scene, camera);

        const done = () => {
          renderBusy = false;
          if (disposed) return;
          if (renderDirty || needsFollowUp) {
            requestRender();
          }
        };

        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    }

    sceneRefs.current.requestRender = requestRender;

    const onControlsChange = () => requestRender();
    const onControlsStart = () => {
      sceneRefs.current.isAnimatingCam = false;
    };
    controls.addEventListener('change', onControlsChange);
    controls.addEventListener('start', onControlsStart);

    let lastRaycastMs = 0;
    const onPointerMove = (ev: PointerEvent) => {
      const now = performance.now();
      if (now - lastRaycastMs < 50) return;
      lastRaycastMs = now;

      const gridNow = terrainGridRef.current;
      const tMesh = sceneRefs.current.terrainMesh;
      if (!gridNow || !tMesh) return;

      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      _rayMouse.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      _rayMouse.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;

      _raycaster.layers.set(1);
      _raycaster.setFromCamera(_rayMouse, camera);
      const hits = _raycaster.intersectObject(tMesh, false);
      if (hits.length === 0) {
        setCursorInfo(null);
        return;
      }

      const pt = hits[0].point;
      const [lat, lon] = worldXZToLatLon(gridNow, pt.x, pt.z);
      const [gx, gy] = wgs84ToTerrainGridPixel(gridNow, lat, lon);
      const terrainZ = sampleElevationAtGrid(gridNow, gx, gy);
      if (terrainZ === null) {
        setCursorInfo(null);
        return;
      }

      let waterZ: number | null = null;
      let depthM: number | null = null;
      const wMesh = sceneRefs.current.waterMesh;
      if (wMesh && wMesh.visible && wMesh.geometry.attributes.position) {
        const ix = Math.max(0, Math.min(gridNow.gridW - 1, Math.round(gx)));
        const iy = Math.max(0, Math.min(gridNow.gridH - 1, Math.round(gy)));
        const vIdx = iy * gridNow.gridW + ix;
        const posAttr = wMesh.geometry.attributes.position as THREE.BufferAttribute;
        if (vIdx < posAttr.count) {
          const waterBaseY = posAttr.getY(vIdx);
          const candidateWse = gridNow.minElev + waterBaseY / gridNow.metersToWorld;
          if (candidateWse - terrainZ > 0.015) {
            waterZ = candidateWse;
            depthM = candidateWse - terrainZ;
          }
        }
      }

      setCursorInfo({ lat, lon, terrainZ, waterZ, depthM });
    };

    const onPointerLeave = () => setCursorInfo(null);

    // Raycast-anchored wheel zoom toward the exact 3D terrain/water location under the mouse cursor
    const onWheel = (ev: WheelEvent) => {
      if (ev.deltaY === 0) return;
      ev.preventDefault();
      ev.stopPropagation();

      sceneRefs.current.isAnimatingCam = false;
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;

      _rayMouse.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      _rayMouse.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;

      const tMesh = sceneRefs.current.terrainMesh;
      const wMesh = sceneRefs.current.waterMesh;
      _raycaster.layers.set(1);
      _raycaster.setFromCamera(_rayMouse, camera);

      let hasAnchor = false;
      if (wMesh && wMesh.visible && wMesh.geometry.index) {
        const wHits = _raycaster.intersectObject(wMesh, false);
        if (wHits.length > 0) {
          _zoomAnchor.copy(wHits[0].point);
          hasAnchor = true;
        }
      }
      if (!hasAnchor && tMesh) {
        const tHits = _raycaster.intersectObject(tMesh, false);
        if (tHits.length > 0) {
          _zoomAnchor.copy(tHits[0].point);
          hasAnchor = true;
        }
      }
      if (!hasAnchor) {
        _zoomGroundPlane.set(_zoomWorldUp, -controls.target.y);
        if (_raycaster.ray.intersectPlane(_zoomGroundPlane, _zoomAnchor)) {
          hasAnchor = true;
        } else {
          const fallbackDist = Math.max(20, camera.position.distanceTo(controls.target));
          _zoomAnchor.copy(_raycaster.ray.origin).addScaledVector(_raycaster.ray.direction, fallbackDist);
          hasAnchor = true;
        }
      }
      if (!hasAnchor) return;

      const distToAnchor = camera.position.distanceTo(_zoomAnchor);
      if (distToAnchor < 1e-4) return;

      const deltaNorm =
        ev.deltaMode === 1 ? ev.deltaY * 32 : ev.deltaMode === 2 ? ev.deltaY * 120 : ev.deltaY;
      const clampedDelta = THREE.MathUtils.clamp(deltaNorm, -180, 180);
      const scale = Math.exp(clampedDelta * 0.00145);

      const minSurfaceDist = 2.2;
      const maxSurfaceDist = 360;
      const newDist = THREE.MathUtils.clamp(distToAnchor * scale, minSurfaceDist, maxSurfaceDist);
      if (Math.abs(newDist - distToAnchor) < 1e-5) return;

      const ratio = newDist / distToAnchor;
      _zoomCamPrev.copy(camera.position);
      _zoomForward.subVectors(controls.target, _zoomCamPrev);
      const prevTargetDist = Math.max(controls.minDistance, _zoomForward.length());
      _zoomForward.normalize();

      camera.position.lerpVectors(_zoomAnchor, _zoomCamPrev, ratio);

      // Keep camera cleanly above terrain surface under camera XZ
      const gridNow = terrainGridRef.current;
      if (gridNow) {
        const halfW = gridNow.worldWidth * 0.5;
        const halfD = gridNow.worldDepth * 0.5;
        if (Math.abs(camera.position.x) <= halfW && Math.abs(camera.position.z) <= halfD) {
          const [lat, lon] = worldXZToLatLon(gridNow, camera.position.x, camera.position.z);
          const [gx, gy] = wgs84ToTerrainGridPixel(gridNow, lat, lon);
          const elev = sampleElevationAtGrid(gridNow, gx, gy);
          if (elev !== null) {
            const minCamY =
              (elev - gridNow.minElev) * gridNow.metersToWorld * sceneRefs.current.currentZExag + 0.65;
            if (camera.position.y < minCamY) {
              camera.position.y = minCamY;
            }
          }
        }
      }

      // Keep camera orientation identical so cursor point stays pinned while maintaining healthy orbit radius
      const nextTargetDist = THREE.MathUtils.clamp(
        scale < 1 && prevTargetDist < 8 && distToAnchor > 12
          ? distToAnchor * ratio
          : prevTargetDist * ratio,
        controls.minDistance,
        controls.maxDistance
      );
      controls.target.copy(camera.position).addScaledVector(_zoomForward, nextTargetDist);
      camera.updateMatrixWorld();
      requestRender();
    };

    let downX = 0;
    let downY = 0;
    const onPointerDown = (ev: PointerEvent) => {
      downX = ev.clientX;
      downY = ev.clientY;
    };
    const onPointerUp = (ev: PointerEvent) => {
      if (mode !== 'watershed' || !onSelectWatershedRef.current) return;
      if (Math.hypot(ev.clientX - downX, ev.clientY - downY) >= 6) return;
      const mGrp = sceneRefs.current.markersGroup;
      if (!mGrp || mGrp.children.length === 0) return;

      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      _rayMouse.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      _rayMouse.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;

      _raycaster.layers.set(0);
      _raycaster.setFromCamera(_rayMouse, camera);
      const hits = _raycaster.intersectObjects(mGrp.children, true);
      for (const hit of hits) {
        let cur: THREE.Object3D | null = hit.object;
        while (cur) {
          if (typeof cur.userData?.watershedId === 'string') {
            onSelectWatershedRef.current(cur.userData.watershedId);
            return;
          }
          cur = cur.parent;
        }
      }
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerleave', onPointerLeave);
    renderer.domElement.addEventListener('wheel', onWheel, { passive: false, capture: true });

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setWebglLost(true);
    };
    const onContextRestored = () => {
      setWebglLost(false);
      requestRender();
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    const resizeObserver = new ResizeObserver(() => {
      if (disposed || !mountEl) return;
      const w = mountEl.clientWidth;
      const h = mountEl.clientHeight;
      if (w <= 0 || h <= 0) return;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      requestRender();
    });
    resizeObserver.observe(mountEl);

    requestRender();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObserver.disconnect();
      controls.removeEventListener('change', onControlsChange);
      controls.removeEventListener('start', onControlsStart);
      controls.dispose();

      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      renderer.domElement.removeEventListener('wheel', onWheel, { capture: true });
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);

      disposeObject3DTree(scene);
      renderer.dispose();
      mountEl.innerHTML = '';

      sceneRefs.current.renderer = null;
      sceneRefs.current.scene = null;
      sceneRefs.current.camera = null;
      sceneRefs.current.controls = null;
      sceneRefs.current.requestRender = null;
    };
  }, [terrainGrid]);

  // Sync Z exaggeration target
  useEffect(() => {
    sceneRefs.current.targetZExag = zExaggeration;
    sceneRefs.current.requestRender?.();
  }, [zExaggeration]);

  // Sync water visibility
  useEffect(() => {
    if (sceneRefs.current.waterMesh) {
      sceneRefs.current.waterMesh.visible = showWater;
      sceneRefs.current.requestRender?.();
    }
  }, [showWater]);

  // Rebuild vector overlays
  useEffect(() => {
    const { vectorGroup, markersGroup, requestRender } = sceneRefs.current;
    if (!terrainGrid || !vectorGroup || !markersGroup) return;

    while (vectorGroup.children.length > 0) {
      const ch = vectorGroup.children[0];
      vectorGroup.remove(ch);
      disposeObject3DTree(ch);
    }
    while (markersGroup.children.length > 0) {
      const ch = markersGroup.children[0];
      markersGroup.remove(ch);
      disposeObject3DTree(ch);
    }
    sceneRefs.current.sourceBeacon = null;
    sceneRefs.current.beaconItems = [];
    sceneRefs.current.structureItems = [];

    if (mode !== 'watershed') {
      const riverLineCoords = mode === 'static' ? staticRiverCoords : centerlineCoords;
      if (showCenterline && riverLineCoords && riverLineCoords.length >= 2) {
        const pts = drapePolylineOverTerrain(terrainGrid, riverLineCoords, 0.04, 10);
        if (pts) {
          const lineGeo = new THREE.BufferGeometry();
          lineGeo.setAttribute('position', new THREE.BufferAttribute(pts, 3));
          const lineMat = new THREE.LineBasicMaterial({ color: 0x38bdf8 });
          const line = new THREE.Line(lineGeo, lineMat);
          line.renderOrder = 6;
          vectorGroup.add(line);
        }
      }
    }

    if (mode === 'dynamic1d' && showCenterline) {
      for (const bank of [leftBankCoords, rightBankCoords]) {
        if (bank && bank.length >= 2) {
          const pts = drapePolylineOverTerrain(terrainGrid, bank, 0.035, 6);
          if (pts) {
            const bGeo = new THREE.BufferGeometry();
            bGeo.setAttribute('position', new THREE.BufferAttribute(pts, 3));
            const bMat = new THREE.LineBasicMaterial({
              color: 0x34d399,
              transparent: true,
              opacity: 0.78,
            });
            vectorGroup.add(new THREE.Line(bGeo, bMat));
          }
        }
      }
    }

    if (mode === 'dynamic1d' && showSections && sections.length > 0) {
      sections.forEach((sec, idx) => {
        if (!sec.cutLine) return;
        const pts = drapePolylineOverTerrain(
          terrainGrid,
          [sec.cutLine[0], sec.cutLine[1]],
          0.035,
          12
        );
        if (!pts) return;
        const isSelected = idx === selectedSectionIdx;
        const sGeo = new THREE.BufferGeometry();
        sGeo.setAttribute('position', new THREE.BufferAttribute(pts, 3));
        const sMat = new THREE.LineBasicMaterial({
          color: isSelected ? 0xfbbf24 : 0x94a3b8,
          transparent: true,
          opacity: isSelected ? 1.0 : 0.65,
        });
        const sLine = new THREE.Line(sGeo, sMat);
        sLine.renderOrder = isSelected ? 8 : 4;
        vectorGroup.add(sLine);
      });
    }

    // Watershed boundaries, stream hierarchy (Ana Dere / Yan Dereler), & longest flow path
    if (mode === 'watershed') {
      if (showWatershedBounds && watersheds.length > 0) {
        for (const ws of watersheds) {
          const isSelected = ws.id === activeWatershed?.id;
          const wsColorHex = ws.color || '#10b981';
          for (const ring of ws.polygonsWgs) {
            if (!ring || ring.length < 3) continue;
            const closed =
              Math.hypot(
                ring[0][0] - ring[ring.length - 1][0],
                ring[0][1] - ring[ring.length - 1][1]
              ) < 1e-7
                ? ring
                : [...ring, ring[0]];

            const ribbonBuf = buildDrapedBoundaryRibbonBuffers(
              terrainGrid,
              closed,
              -0.04,
              isSelected ? 0.16 : 0.10
            );
            if (ribbonBuf) {
              const rGeo = new THREE.BufferGeometry();
              rGeo.setAttribute('position', new THREE.BufferAttribute(ribbonBuf.positions, 3));
              rGeo.setIndex(new THREE.BufferAttribute(ribbonBuf.indices, 1));
              const rMat = new THREE.MeshBasicMaterial({
                color: wsColorHex,
                transparent: true,
                opacity: isSelected ? 0.42 : 0.24,
                side: THREE.DoubleSide,
                depthWrite: false,
              });
              const rMesh = new THREE.Mesh(rGeo, rMat);
              rMesh.renderOrder = 6;
              vectorGroup.add(rMesh);
            }

            const groundPts = drapePolylineOverTerrain(terrainGrid, closed, 0.035, 6);
            if (groundPts) {
              const gGeo = new THREE.BufferGeometry();
              gGeo.setAttribute('position', new THREE.BufferAttribute(groundPts, 3));
              const gMat = new THREE.LineBasicMaterial({
                color: wsColorHex,
                transparent: true,
                opacity: isSelected ? 0.98 : 0.78,
              });
              const gLine = new THREE.Line(gGeo, gMat);
              gLine.renderOrder = 7;
              vectorGroup.add(gLine);
            }

            const topPts = drapePolylineOverTerrain(
              terrainGrid,
              closed,
              isSelected ? 0.165 : 0.105,
              6
            );
            if (topPts) {
              const tGeo = new THREE.BufferGeometry();
              tGeo.setAttribute('position', new THREE.BufferAttribute(topPts, 3));
              const tMat = new THREE.LineBasicMaterial({
                color: wsColorHex,
                transparent: true,
                opacity: isSelected ? 0.9 : 0.65,
              });
              const tLine = new THREE.Line(tGeo, tMat);
              tLine.renderOrder = 7;
              vectorGroup.add(tLine);
            }
          }
        }
      }

      if (showCenterline) {
        if (watersheds.length > 0) {
          for (const ws of watersheds) {
            const isSelected = ws.id === activeWatershed?.id;
            for (const trib of ws.tributaryStreamsWgs || []) {
              const strip = drapeRibbonStripOverTerrain(
                terrainGrid,
                trib,
                isSelected ? 0.17 : 0.13,
                0.055,
                4
              );
              if (!strip) continue;
              const sGeo = new THREE.BufferGeometry();
              sGeo.setAttribute('position', new THREE.BufferAttribute(strip.positions, 3));
              sGeo.setIndex(new THREE.BufferAttribute(strip.indices, 1));
              const sMat = new THREE.MeshBasicMaterial({
                color: 0xf59e0b,
                transparent: true,
                opacity: isSelected ? 0.95 : 0.78,
                side: THREE.DoubleSide,
              });
              const sMesh = new THREE.Mesh(sGeo, sMat);
              sMesh.renderOrder = 8;
              vectorGroup.add(sMesh);
            }

            for (const mainLine of ws.mainStreamsWgs || []) {
              const strip = drapeRibbonStripOverTerrain(
                terrainGrid,
                mainLine,
                isSelected ? 0.30 : 0.22,
                0.075,
                5
              );
              if (!strip) continue;
              const mGeo = new THREE.BufferGeometry();
              mGeo.setAttribute('position', new THREE.BufferAttribute(strip.positions, 3));
              mGeo.setIndex(new THREE.BufferAttribute(strip.indices, 1));
              const mMat = new THREE.MeshBasicMaterial({
                color: 0x3b82f6,
                transparent: true,
                opacity: isSelected ? 1.0 : 0.85,
                side: THREE.DoubleSide,
              });
              const mMesh = new THREE.Mesh(mGeo, mMat);
              mMesh.renderOrder = 9;
              vectorGroup.add(mMesh);
            }
          }
        } else if (rawStreamLinesWgs.length > 0) {
          for (const rawLine of rawStreamLinesWgs) {
            const strip = drapeRibbonStripOverTerrain(terrainGrid, rawLine, 0.18, 0.055, 4);
            if (!strip) continue;
            const rGeo = new THREE.BufferGeometry();
            rGeo.setAttribute('position', new THREE.BufferAttribute(strip.positions, 3));
            rGeo.setIndex(new THREE.BufferAttribute(strip.indices, 1));
            const rMat = new THREE.MeshBasicMaterial({
              color: 0x0ea5e9,
              transparent: true,
              opacity: 0.9,
              side: THREE.DoubleSide,
            });
            const rMesh = new THREE.Mesh(rGeo, rMat);
            rMesh.renderOrder = 8;
            vectorGroup.add(rMesh);
          }
        }
      }

      if (showLongestPath3D && activeWatershed && activeWatershed.longestPathWgs.length >= 2) {
        const lpStrip = drapeRibbonStripOverTerrain(
          terrainGrid,
          activeWatershed.longestPathWgs,
          0.22,
          0.095,
          6
        );
        if (lpStrip) {
          const lpGeo = new THREE.BufferGeometry();
          lpGeo.setAttribute('position', new THREE.BufferAttribute(lpStrip.positions, 3));
          lpGeo.setIndex(new THREE.BufferAttribute(lpStrip.indices, 1));
          const lpMat = new THREE.MeshBasicMaterial({
            color: 0xec4899,
            side: THREE.DoubleSide,
          });
          const lpMesh = new THREE.Mesh(lpGeo, lpMat);
          lpMesh.renderOrder = 10;
          vectorGroup.add(lpMesh);
        }
      }

      if (showReservoir3D && damReservoir && damReservoir.polygonsWgs.length > 0) {
        const resWater = buildReservoirWaterMesh(terrainGrid, damReservoir);
        if (resWater.buffers) {
          const wGeo = new THREE.BufferGeometry();
          wGeo.setAttribute('position', new THREE.BufferAttribute(resWater.buffers.positions, 3));
          wGeo.setAttribute('color', new THREE.BufferAttribute(resWater.buffers.colors, 3));
          wGeo.setIndex(new THREE.BufferAttribute(resWater.buffers.indices, 1));
          wGeo.computeVertexNormals();
          const wMat = new THREE.MeshStandardMaterial({
            vertexColors: true,
            transparent: true,
            opacity: 0.84,
            roughness: 0.16,
            metalness: 0.18,
            side: THREE.DoubleSide,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -1,
          });
          const wMesh = new THREE.Mesh(wGeo, wMat);
          wMesh.renderOrder = 10;
          vectorGroup.add(wMesh);
        }

        const damWall = createDamEmbankmentGroup(terrainGrid, damReservoir);
        if (damWall) {
          vectorGroup.add(damWall);
        }
      }
    }

    const areaRings =
      mode === 'static' || mode === 'watershed'
        ? staticAreaCoords && staticAreaCoords.length >= 3
          ? [staticAreaCoords]
          : []
        : studyAreaPolygons;
    if (showStudyArea) {
      for (const ring of areaRings) {
        if (ring.length >= 3) {
          const closed =
            Math.hypot(
              ring[0][0] - ring[ring.length - 1][0],
              ring[0][1] - ring[ring.length - 1][1]
            ) < 1e-7
              ? ring
              : [...ring, ring[0]];

          // 1. Terrain-anchored translucent perimeter ribbon rooted into DEM surface
          const ribbonBuf = buildDrapedBoundaryRibbonBuffers(terrainGrid, closed, -0.04, 0.12);
          if (ribbonBuf) {
            const rGeo = new THREE.BufferGeometry();
            rGeo.setAttribute('position', new THREE.BufferAttribute(ribbonBuf.positions, 3));
            rGeo.setIndex(new THREE.BufferAttribute(ribbonBuf.indices, 1));
            const rMat = new THREE.MeshBasicMaterial({
              color: 0x10b981,
              transparent: true,
              opacity: 0.38,
              side: THREE.DoubleSide,
              depthWrite: false,
            });
            const rMesh = new THREE.Mesh(rGeo, rMat);
            rMesh.renderOrder = 6;
            vectorGroup.add(rMesh);
          }

          // 2. Ground-contact contour line flush on DEM surface
          const groundPts = drapePolylineOverTerrain(terrainGrid, closed, 0.03, 6);
          if (groundPts) {
            const aGeo = new THREE.BufferGeometry();
            aGeo.setAttribute('position', new THREE.BufferAttribute(groundPts, 3));
            const aMat = new THREE.LineBasicMaterial({
              color: 0x34d399,
              transparent: true,
              opacity: 0.95,
            });
            const aLine = new THREE.Line(aGeo, aMat);
            aLine.renderOrder = 7;
            vectorGroup.add(aLine);
          }

          // 3. Upper rim contour line along ribbon top
          const topPts = drapePolylineOverTerrain(terrainGrid, closed, 0.125, 6);
          if (topPts) {
            const tGeo = new THREE.BufferGeometry();
            tGeo.setAttribute('position', new THREE.BufferAttribute(topPts, 3));
            const tMat = new THREE.LineBasicMaterial({
              color: 0x6ee7b7,
              transparent: true,
              opacity: 0.85,
            });
            const tLine = new THREE.Line(tGeo, tMat);
            tLine.renderOrder = 7;
            vectorGroup.add(tLine);
          }
        }
      }
    }

    if (mode === 'static' && sourceWgs) {
      const wp = wgs84ToWorldPoint(terrainGrid, sourceWgs[0], sourceWgs[1], sourceElevation);
      if (wp) {
        const beacon = createMarkerBeaconGroup();
        beacon.userData.baseY = wp[1];
        beacon.position.set(wp[0], wp[1] * sceneRefs.current.currentZExag, wp[2]);
        markersGroup.add(beacon);
        sceneRefs.current.sourceBeacon = beacon;
      }
    }

    if (mode === 'watershed') {
      const beacons: Array<{ group: THREE.Group; baseY: number; watershedId?: string }> = [];
      if (watersheds.length > 0) {
        for (const ws of watersheds) {
          const isSelected = ws.id === activeWatershed?.id;
          const wp = wgs84ToWorldPoint(
            terrainGrid,
            ws.pourPointWgs[0],
            ws.pourPointWgs[1],
            ws.pourElevM
          );
          if (!wp) continue;
          const beacon = createMarkerBeaconGroup(
            isSelected ? 0xef4444 : 0xf97316,
            isSelected ? 0xf87171 : 0xfb923c,
            isSelected ? 0xdc2626 : 0xea580c,
            isSelected ? 1.05 : 0.78
          );
          beacon.userData.baseY = wp[1];
          beacon.userData.watershedId = ws.id;
          beacon.position.set(wp[0], wp[1] * sceneRefs.current.currentZExag, wp[2]);
          markersGroup.add(beacon);
          beacons.push({ group: beacon, baseY: wp[1], watershedId: ws.id });
        }
      } else if (sourceWgs) {
        const wp = wgs84ToWorldPoint(terrainGrid, sourceWgs[0], sourceWgs[1], sourceElevation);
        if (wp) {
          const beacon = createMarkerBeaconGroup(0x64748b, 0x94a3b8, 0x475569, 0.85);
          beacon.userData.baseY = wp[1];
          beacon.position.set(wp[0], wp[1] * sceneRefs.current.currentZExag, wp[2]);
          markersGroup.add(beacon);
          beacons.push({ group: beacon, baseY: wp[1] });
        }
      }
      sceneRefs.current.beaconItems = beacons;
    }

    if (mode === 'dynamic1d' && showStructures && structures.length > 0) {
      const placed = resolveStructureWorldPositions(terrainGrid, structures, sections);
      const list: Array<{ group: THREE.Group; baseY: number }> = [];
      for (const item of placed) {
        const grp = createStructureGroup(
          item.widthWorld,
          item.structure.type === 'bridge',
          item.yawRad
        );
        grp.position.set(
          item.x,
          item.baseY * sceneRefs.current.currentZExag,
          item.z
        );
        markersGroup.add(grp);
        list.push({ group: grp, baseY: item.baseY });
      }
      sceneRefs.current.structureItems = list;
    }

    requestRender?.();
  }, [
    terrainGrid,
    mode,
    showCenterline,
    showWatershedBounds,
    showLongestPath3D,
    showReservoir3D,
    damReservoir,
    showSections,
    showStructures,
    showStudyArea,
    staticRiverCoords,
    staticAreaCoords,
    sourceWgs,
    sourceElevation,
    watersheds,
    activeWatershed,
    rawStreamLinesWgs,
    centerlineCoords,
    leftBankCoords,
    rightBankCoords,
    sections,
    selectedSectionIdx,
    studyAreaPolygons,
    structures,
  ]);

  // Update 3D water surface mesh when flood results, time step, or water bodies change
  useEffect(() => {
    const { waterMesh, requestRender } = sceneRefs.current;
    if (!terrainGrid || !waterMesh) return;

    let result = { buffers: null as any, wetVertexCount: 0, maxDepth: 0, floodAreaM2: 0 };

    if (mode === 'static' && staticDem) {
      result = buildStaticWaterMesh(terrainGrid, staticDem, waterDepth, connectedFloodMask);
    } else if (mode === 'dynamic1d' && reachMapping && active1DResults.length >= 2) {
      result = build1DWaterMeshForResults(terrainGrid, reachMapping, active1DResults);
    } else if (mode === 'watershed' && waterBodies.length > 0) {
      result = buildWaterBodyMesh(terrainGrid, waterBodies);
    }

    if (!result.buffers) {
      waterMesh.visible = false;
      setWaterStats({ maxDepth: 0, areaM2: 0, hasWater: false });
      requestRender?.();
      return;
    }

    const geo = waterMesh.geometry;
    geo.setAttribute('position', new THREE.BufferAttribute(result.buffers.positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(result.buffers.colors, 3));
    geo.setIndex(new THREE.BufferAttribute(result.buffers.indices, 1));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();

    waterMesh.visible = showWater;
    setWaterStats({
      maxDepth: result.maxDepth,
      areaM2: result.floodAreaM2,
      hasWater: true,
    });
    requestRender?.();
  }, [
    terrainGrid,
    mode,
    staticDem,
    waterDepth,
    connectedFloodMask,
    reachMapping,
    active1DResults,
    waterBodies,
    showWater,
  ]);

  const activeTimeStep =
    mode === 'dynamic1d' && dynamicResults && dynamicResults.timeSteps.length > 0
      ? dynamicResults.timeSteps[currentStepIdx] || dynamicResults.timeSteps[0]
      : null;

  return (
    <div className="w-full h-full flex flex-col relative select-none text-slate-100 bg-[#0B111A] rounded-xl overflow-hidden">
      {/* Compact Top Telemetry Strip (zero pills, tabular-nums, no backdrop-filter over WebGL) */}
      <div className="h-10 px-3 bg-[#0F172A] border-b border-slate-800 flex items-center justify-between gap-3 shrink-0 z-20">
        <div className="flex items-center gap-2.5 min-w-0">
          <Mountain size={15} className="text-cyan-400 shrink-0" />
          <span className="text-xs font-bold text-slate-100 whitespace-nowrap truncate">
            {title}
          </span>
          {terrainGrid && (
            <div className="hidden lg:flex items-center gap-2 text-[11px] font-mono tabular-nums text-slate-400 whitespace-nowrap">
              <span aria-hidden="true">·</span>
              <span>
                {Math.round(terrainGrid.spanMetersX)} × {Math.round(terrainGrid.spanMetersZ)} m
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Kot: {terrainGrid.minElev.toFixed(1)} – {terrainGrid.maxElev.toFixed(1)} m
              </span>
              {waterStats.hasWater && mode !== 'watershed' && waterStats.maxDepth > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-cyan-300">
                    Maks. Derinlik: {waterStats.maxDepth.toFixed(2)} m
                  </span>
                </>
              )}
              {waterStats.hasWater && mode === 'watershed' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-cyan-300">
                    Su Kütlesi: {waterBodies.length} ({(waterStats.areaM2 / 1e6).toFixed(2)} km²)
                  </span>
                </>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {cursorInfo && (
            <div className="hidden sm:flex items-center gap-2 text-[11px] font-mono tabular-nums text-slate-300 whitespace-nowrap">
              <span>
                Z: <strong className="text-amber-300">{cursorInfo.terrainZ.toFixed(2)} m</strong>
              </span>
              {cursorInfo.waterZ !== null && mode !== 'watershed' && cursorInfo.depthM !== null && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    WSE: <strong className="text-cyan-300">{cursorInfo.waterZ.toFixed(2)} m</strong>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    h: <strong className="text-sky-400">{cursorInfo.depthM.toFixed(2)} m</strong>
                  </span>
                </>
              )}
              {cursorInfo.waterZ !== null && mode === 'watershed' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    Su Kotu: <strong className="text-cyan-300">{cursorInfo.waterZ.toFixed(2)} m</strong>
                  </span>
                </>
              )}
            </div>
          )}

          {headerRightSlot}
        </div>
      </div>

      {/* 3D WebGL Viewport Container */}
      <div className="flex-1 w-full min-h-0 relative bg-[#0B111A]">
        <div ref={canvasMountRef} className="w-full h-full" />

        {isLoadingTerrain && (
          <div className="absolute inset-0 z-30 bg-[#0B111A]/90 flex flex-col items-center justify-center gap-3 text-center p-6">
            <div className="w-8 h-8 border-2 border-cyan-400 border-t-transparent rounded-full animate-spin" />
            <div className="text-xs font-semibold text-slate-200">
              3B Arazi ve Taşkın Geometrisi Hazırlanıyor...
            </div>
          </div>
        )}

        {(loadError || webglLost) && !isLoadingTerrain && (
          <div className="absolute inset-0 z-30 bg-[#0B111A]/95 flex flex-col items-center justify-center gap-3 text-center p-6">
            <AlertTriangle size={28} className="text-amber-400" />
            <div className="text-sm font-bold text-slate-100">
              {webglLost
                ? 'WebGL Grafik Bağlamı Kesintiye Uğradı'
                : '3B Sahne Oluşturulamadı'}
            </div>
            <p className="text-xs text-slate-400 max-w-md">
              {loadError ||
                'Tarayıcı grafik sürücüsü sıfırlandı. 2B Harita görünümüne geçip tekrar 3B sekmeyi açabilirsiniz.'}
            </p>
          </div>
        )}

        {/* Mouse Helper Hint (Top-Left) */}
        {terrainGrid && !loadError && !webglLost && (
          <div className="hidden sm:flex absolute top-2.5 left-2.5 z-10 pointer-events-none text-[11px] text-slate-400 bg-[#0F172A]/90 border border-slate-800 rounded-lg px-2.5 py-1 items-center gap-2 font-sans">
            <span>Sol Sürükle: Döndür</span>
            <span aria-hidden="true">·</span>
            <span>Sağ Sürükle: Kaydır</span>
            <span aria-hidden="true">·</span>
            <span>Tekerlek: Yakınlaş</span>
          </div>
        )}

        {/* Static WSE Info (Top-Right inside 3D canvas) */}
        {mode === 'static' && staticWse !== null && staticWse !== undefined && terrainGrid && (
          <div className="absolute top-2.5 right-2.5 z-10 pointer-events-none text-[11px] font-mono tabular-nums text-slate-200 bg-[#0F172A]/90 border border-slate-800 rounded-lg px-2.5 py-1 flex items-center gap-2">
            <Droplets size={13} className="text-cyan-400 shrink-0" />
            <span>Hedef WSE: {staticWse.toFixed(2)} m</span>
            {waterStats.hasWater && (
              <>
                <span aria-hidden="true">·</span>
                <span>Alan: {Math.round(waterStats.areaM2).toLocaleString()} m²</span>
              </>
            )}
          </div>
        )}

        {/* Active Watershed Badge (Top-Right inside 3D canvas) */}
        {mode === 'watershed' && activeWatershed && terrainGrid && (
          <div className="absolute top-2.5 right-2.5 z-10 pointer-events-none text-[11px] font-mono tabular-nums text-slate-200 bg-[#0F172A]/90 border border-slate-800 rounded-lg px-2.5 py-1 flex items-center gap-2">
            <span
              className="w-2.5 h-2.5 rounded-xs shrink-0"
              style={{ backgroundColor: activeWatershed.color || '#10b981' }}
            />
            <span className="font-sans font-semibold text-white">{activeWatershed.label}</span>
            <span aria-hidden="true">·</span>
            <span>{activeWatershed.areaKm2.toFixed(2)} km²</span>
            <span aria-hidden="true">·</span>
            <span>ΔH: {activeWatershed.elevationDropM.toFixed(0)} m</span>
            {watersheds.length > 1 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-slate-400">{watersheds.length} havza</span>
              </>
            )}
          </div>
        )}

        {/* Collapsible Bottom Control Dock */}
        {terrainGrid && !loadError && (
          <div
            className={`absolute bottom-2.5 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center transition-transform duration-200 ${
              isDockCollapsed ? 'translate-y-[calc(100%-30px)]' : 'translate-y-0'
            }`}
            style={{ maxWidth: 'min(940px, 95%)' }}
          >
            <button
              type="button"
              onClick={() => setIsDockCollapsed((p) => !p)}
              className="px-3 py-1 bg-[#0F172A]/95 hover:bg-slate-800 text-slate-300 border border-b-0 border-slate-700 rounded-t-lg text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer transition-colors"
              title="Kontrol Panelini Gizle/Göster (H)"
            >
              {isDockCollapsed ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              <span>{isDockCollapsed ? 'Kontrolleri Göster' : 'Kontrolleri Gizle'}</span>
            </button>

            <div className="w-full bg-[#0F172A]/95 border border-slate-700 rounded-xl p-2 shadow-2xl space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                {/* Z Exaggeration Slider */}
                <div className="flex items-center gap-2 bg-slate-900/90 border border-slate-800 rounded-lg px-2.5 py-1">
                  <span className="text-[11px] font-semibold text-slate-300 whitespace-nowrap">
                    Düşey Abartı (Z)
                  </span>
                  <input
                    type="range"
                    min="1"
                    max="10"
                    step="0.25"
                    value={zExaggeration}
                    onChange={(e) => setZExaggeration(Number(e.target.value))}
                    className="w-20 sm:w-24 h-1.5 bg-slate-700 rounded-full appearance-none cursor-pointer accent-cyan-500"
                  />
                  <span className="text-[11px] font-mono tabular-nums font-bold text-cyan-300 w-9 text-right">
                    {zExaggeration.toFixed(1)}x
                  </span>
                </div>

                {/* Camera Presets */}
                <div className="flex items-center gap-1 bg-slate-900/90 border border-slate-800 rounded-lg p-1">
                  <Compass size={13} className="text-slate-400 mx-1 shrink-0" />
                  {(
                    [
                      { id: 'isometric', label: 'İzometrik' },
                      { id: 'top', label: 'Kuşbakışı' },
                      ...((mode === 'dynamic1d' && centerlineCoords.length >= 2) ||
                      (mode === 'watershed' &&
                        activeWatershed &&
                        ((activeWatershed.longestPathWgs?.length ?? 0) >= 2 ||
                          (activeWatershed.mainStreamsWgs?.[0]?.length ?? 0) >= 2))
                        ? [{ id: 'valley', label: 'Vadi Boyu' }]
                        : []),
                    ] as Array<{ id: CameraPreset; label: string }>
                  ).map((cam) => (
                    <button
                      key={cam.id}
                      type="button"
                      onClick={() => handleSelectPreset(cam.id)}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                        activePreset === cam.id
                          ? 'bg-cyan-700 text-white'
                          : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                      }`}
                    >
                      {cam.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => handleSelectPreset(activePreset)}
                    className="p-1 text-slate-400 hover:text-white hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
                    title="Kamerayı Sıfırla"
                  >
                    <RotateCcw size={12} />
                  </button>
                </div>

                {/* Layer Toggles */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {waterStats.hasWater && (
                    <button
                      type="button"
                      onClick={() => setShowWater((v) => !v)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer whitespace-nowrap flex items-center gap-1 ${
                        showWater
                          ? 'bg-cyan-700 text-white border-cyan-600'
                          : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                      }`}
                    >
                      <Droplets size={12} />
                      <span>Su Yüzeyi</span>
                    </button>
                  )}

                  {mode === 'watershed' && watersheds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowWatershedBounds((v) => !v)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                        showWatershedBounds
                          ? 'bg-emerald-700 text-white border-emerald-600'
                          : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                      }`}
                    >
                      Havza Sınırları ({watersheds.length})
                    </button>
                  )}

                  {((mode === 'static' && staticRiverCoords && staticRiverCoords.length >= 2) ||
                    (mode === 'dynamic1d' && centerlineCoords.length >= 2) ||
                    (mode === 'watershed' &&
                      (watersheds.length > 0 || rawStreamLinesWgs.length > 0))) && (
                    <button
                      type="button"
                      onClick={() => setShowCenterline((v) => !v)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                        showCenterline
                          ? 'bg-sky-700 text-white border-sky-600'
                          : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                      }`}
                    >
                      {mode === 'watershed' ? 'Dere Ağı' : 'Dere Aksı'}
                    </button>
                  )}

                  {mode === 'watershed' &&
                    activeWatershed &&
                    activeWatershed.longestPathWgs.length >= 2 && (
                      <button
                        type="button"
                        onClick={() => setShowLongestPath3D((v) => !v)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                          showLongestPath3D
                            ? 'bg-pink-700 text-white border-pink-600'
                            : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                        }`}
                      >
                        En Uzun Akış
                      </button>
                    )}

                  {mode === 'watershed' && damReservoir && damReservoir.polygonsWgs.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowReservoir3D((v) => !v)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                        showReservoir3D
                          ? 'bg-amber-600 text-white border-amber-500'
                          : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                      }`}
                    >
                      Baraj &amp; Göl ({damReservoir.damHeightM.toFixed(0)} m)
                    </button>
                  )}

                  {mode === 'dynamic1d' && sections.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowSections((v) => !v)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                        showSections
                          ? 'bg-amber-700 text-white border-amber-600'
                          : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                      }`}
                    >
                      Enkesitler
                    </button>
                  )}

                  {mode === 'dynamic1d' && structures.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowStructures((v) => !v)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                        showStructures
                          ? 'bg-orange-700 text-white border-orange-600'
                          : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                      }`}
                    >
                      Yapılar ({structures.length})
                    </button>
                  )}

                  {(((mode === 'static' || mode === 'watershed') &&
                    staticAreaCoords &&
                    staticAreaCoords.length >= 3) ||
                    (mode === 'dynamic1d' && studyAreaPolygons.length > 0)) && (
                    <button
                      type="button"
                      onClick={() => setShowStudyArea((v) => !v)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                        showStudyArea
                          ? 'bg-emerald-700 text-white border-emerald-600'
                          : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                      }`}
                    >
                      İnceleme Alanı
                    </button>
                  )}
                </div>
              </div>

              {/* 1D Dynamic Time Animation Controls */}
              {mode === 'dynamic1d' && dynamicResults && dynamicResults.timeSteps.length > 0 && onChangeStepIdx && (
                <div className="pt-2 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setIsPlaying3D(false);
                        onChangeResultDisplayMode?.('dynamic');
                        onChangeStepIdx(Math.max(0, currentStepIdx - 1));
                      }}
                      disabled={currentStepIdx === 0}
                      className="p-1.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-slate-200 rounded-md border border-slate-800 cursor-pointer"
                      title="Önceki Zaman Adımı"
                    >
                      <SkipBack size={13} />
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        if (isPlaying3D) {
                          setIsPlaying3D(false);
                        } else {
                          onChangeResultDisplayMode?.('dynamic');
                          if (currentStepIdx >= dynamicResults.timeSteps.length - 1) {
                            onChangeStepIdx(0);
                          }
                          setIsPlaying3D(true);
                        }
                      }}
                      className={`px-3 py-1.5 rounded-md text-[11px] font-bold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                        isPlaying3D
                          ? 'bg-amber-600 hover:bg-amber-700 text-white'
                          : 'bg-cyan-700 hover:bg-cyan-600 text-white'
                      }`}
                    >
                      {isPlaying3D ? <Pause size={12} /> : <Play size={12} className="fill-white" />}
                      <span>{isPlaying3D ? 'Durdur' : 'Oynat'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setIsPlaying3D(false);
                        onChangeResultDisplayMode?.('dynamic');
                        onChangeStepIdx(
                          Math.min(dynamicResults.timeSteps.length - 1, currentStepIdx + 1)
                        );
                      }}
                      disabled={currentStepIdx >= dynamicResults.timeSteps.length - 1}
                      className="p-1.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-slate-200 rounded-md border border-slate-800 cursor-pointer"
                      title="Sonraki Zaman Adımı"
                    >
                      <SkipForward size={13} />
                    </button>
                  </div>

                  <div className="flex items-center gap-2.5 flex-1 min-w-[160px]">
                    <input
                      type="range"
                      min="0"
                      max={Math.max(1, dynamicResults.timeSteps.length - 1)}
                      step="1"
                      value={currentStepIdx}
                      onChange={(e) => {
                        setIsPlaying3D(false);
                        onChangeResultDisplayMode?.('dynamic');
                        onChangeStepIdx(Number(e.target.value));
                      }}
                      className="flex-1 h-1.5 bg-slate-700 rounded-full appearance-none cursor-pointer accent-cyan-500"
                    />
                  </div>

                  <div className="flex items-center gap-2.5 text-[11px] font-mono tabular-nums text-slate-300 whitespace-nowrap">
                    <span>
                      {resultDisplayMode === 'peak'
                        ? 'Pik Zarfı'
                        : activeTimeStep?.timeFormatted || `Saat ${currentStepIdx}`}
                    </span>
                    {activeTimeStep && resultDisplayMode !== 'peak' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          Giriş: <strong className="text-cyan-300">{activeTimeStep.inflowQ} m³/s</strong>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          Çıkış: <strong className="text-emerald-300">{activeTimeStep.outflowQ} m³/s</strong>
                        </span>
                      </>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setIsPlaying3D(false);
                        onChangeResultDisplayMode?.(
                          resultDisplayMode === 'peak' ? 'dynamic' : 'peak'
                        );
                      }}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold font-sans border transition-colors cursor-pointer whitespace-nowrap ${
                        resultDisplayMode === 'peak'
                          ? 'bg-amber-600 text-white border-amber-500'
                          : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-800'
                      }`}
                    >
                      Pik Zarfı
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default Terrain3DView;

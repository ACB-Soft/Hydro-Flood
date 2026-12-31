import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import proj4 from 'proj4';
import {
  AlertTriangle,
  BarChart3,
  Box,
  CheckCircle2,
  ChevronDown,
  Crosshair,
  Download,
  Eye,
  FileText,
  Flame,
  Globe,
  Layers,
  Map as MapIcon,
  MapPin,
  Mountain,
  PenTool,
  Play,
  Plus,
  RefreshCw,
  Sliders,
  Trash2,
  Waves,
} from 'lucide-react';
import {
  CircleMarker,
  ImageOverlay,
  MapContainer,
  Polygon,
  Polyline,
  TileLayer,
  Tooltip,
} from 'react-leaflet';
import WatershedWorker from '../workers/watershed-worker?worker';
import { CRSItem, CRS_LIST, ED50_TM3_CODES } from '../utils/crsList';
import { loadAndMergeDemFiles } from '../utils/demMosaic';
import { buildGeoTIFFBuffer } from '../utils/demGenerator';
import { reprojectCanvasToWgs84 } from '../utils/geoReproject';
import { extractDemBoundaryPolygons } from '../utils/demBoundary';
import {
  computePolygonAreaM2,
  computePolylineLengthM,
  formatDistanceMeters,
} from '../utils/kmlDrawing';
import {
  DamReservoirResult,
  RATIONAL_C_PRESETS,
  SCS_CN_PRESETS,
  StreamSegmentInfo,
  WaterBodyStats,
  WatershedDEM,
  WatershedPreprocessSummary,
  WatershedStats,
  buildWatershedKmlString,
  computeRationalRunoff,
  computeScsHydrograph,
  computeTcMetrics,
  computeWgsRingPerimeterM,
  getEffectiveCellSizeMeters,
  gridCoordToWgs84,
  wgs84ToGridCoord,
} from '../utils/watershedHydrology';
import { MapAutoCenter, MapClickHandler, MapResizeSync } from './MapHelpers';
import { VectorDrawLayer, VectorDrawMode, VectorDrawToolbar } from './VectorDrawLayer';
import DemSourceModal from './DemSourceModal';
import Terrain3DView from './Terrain3DView';
import StreamThresholdControl from './StreamThresholdControl';

interface BasemapOption {
  id: string;
  label: string;
  url: string;
  attribution: string;
  subdomains?: string[];
  maxNativeZoom: number;
}

const BASEMAP_OPTIONS: BasemapOption[] = [
  {
    id: 'hybrid',
    label: 'Uydu Hibrit (Google)',
    url: 'https://mt{s}.google.com/vt/lyrs=y&hl=tr&gl=TR&x={x}&y={y}&z={z}',
    attribution: '&copy; Google Maps',
    subdomains: ['0', '1', '2', '3'],
    maxNativeZoom: 19,
  },
  {
    id: 'satellite',
    label: 'Uydu Saf (Google)',
    url: 'https://mt{s}.google.com/vt/lyrs=s&hl=tr&gl=TR&x={x}&y={y}&z={z}',
    attribution: '&copy; Google Maps',
    subdomains: ['0', '1', '2', '3'],
    maxNativeZoom: 19,
  },
  {
    id: 'esri',
    label: 'Esri World Imagery',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: '&copy; Esri',
    maxNativeZoom: 18,
  },
  {
    id: 'topo',
    label: 'Topografik (OpenTopo)',
    url: 'https://{s}.tile.opentopomap.org/{z}/{y}/{x}.png',
    attribution: '&copy; OpenTopoMap',
    subdomains: ['a', 'b', 'c'],
    maxNativeZoom: 17,
  },
  {
    id: 'street',
    label: 'Standart Sokak (OSM)',
    url: 'https://{s}.tile.openstreetmap.org/{z}/{y}/{x}.png',
    attribution: '&copy; OpenStreetMap',
    subdomains: ['a', 'b', 'c'],
    maxNativeZoom: 19,
  },
];

const SNAP_RADIUS_OPTIONS = [15, 30, 50, 100, 150] as const;

type WatershedMode = 'watershed' | 'stream' | 'basin';
type RasterOverlayMode = 'hillshade' | 'flowacc' | 'off';
type TcMethod = 'kirpich' | 'giandotti' | 'scs';

function parseKmlCoordinates(xmlText: string): [number, number][] {
  try {
    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(xmlText, 'text/xml');
    const coordNodes = xmlDoc.getElementsByTagName('coordinates');
    const coords: [number, number][] = [];
    for (let i = 0; i < coordNodes.length; i++) {
      const text = coordNodes[i].textContent || '';
      const pairs = text.trim().split(/\s+/);
      for (const p of pairs) {
        if (!p) continue;
        const parts = p.split(',').map(Number);
        if (parts.length >= 2 && !Number.isNaN(parts[0]) && !Number.isNaN(parts[1])) {
          coords.push([parts[1], parts[0]]);
        }
      }
    }
    return coords;
  } catch {
    return [];
  }
}

function formatDurationMinutes(hours: number): string {
  const mins = hours * 60;
  if (mins >= 120) {
    return `${hours.toFixed(2)} sa (${Math.round(mins)} dk)`;
  }
  return `${mins.toFixed(1)} dk (${hours.toFixed(2)} sa)`;
}

const WatershedAnalysis: React.FC = () => {
  // Responsive mobile tab + desktop main view tab
  const [mobileTab, setMobileTab] = useState<'controls' | 'map'>('controls');
  const [rightViewTab, setRightViewTab] = useState<'map' | '3d' | 'hydrograph'>('map');
  const [activeBasemap, setActiveBasemap] = useState<string>('hybrid');
  const [showBasemapMenu, setShowBasemapMenu] = useState<boolean>(false);

  // 1. Vectors & CRS (Isolated from App.tsx)
  const [selectedCRS, setSelectedCRS] = useState<CRSItem>(CRS_LIST[0]);
  const [areaKml, setAreaKml] = useState<{ name: string; coords: [number, number][] } | null>(null);
  const [riverKml, setRiverKml] = useState<{ name: string; coords: [number, number][] } | null>(null);
  const [sourceWgs, setSourceWgs] = useState<[number, number] | null>(null);
  const [sourceKmlName, setSourceKmlName] = useState<string | null>(null);
  const [vectorDrawMode, setVectorDrawMode] = useState<VectorDrawMode>('none');
  const [draftDrawCoords, setDraftDrawCoords] = useState<[number, number][]>([]);
  const [isPickingLocationPoint, setIsPickingLocationPoint] = useState<boolean>(false);

  // 2. DEM State & DemSourceModal
  const [dem, setDem] = useState<WatershedDEM | null>(null);
  const [demFileName, setDemFileName] = useState<string | null>(null);
  const [demSourceFiles, setDemSourceFiles] = useState<File[]>([]);
  const [mergedTileNames, setMergedTileNames] = useState<string[]>([]);
  const [demDownsampledNotice, setDemDownsampledNotice] = useState<string | null>(null);
  const [isDemLoading, setIsDemLoading] = useState<boolean>(false);
  const [demUploadProgress, setDemUploadProgress] = useState<number>(0);
  const [demLoadingStatus, setDemLoadingStatus] = useState<string>('');
  const [demError, setDemError] = useState<string | null>(null);
  const [isDemSourceModalOpen, setIsDemSourceModalOpen] = useState<boolean>(false);

  // Visual overlays
  const [hillshadeImage, setHillshadeImage] = useState<string | null>(null);
  const [flowAccImage, setFlowAccImage] = useState<string | null>(null);
  const [rasterOverlayMode, setRasterOverlayMode] = useState<RasterOverlayMode>('off');
  const [showLongestPath, setShowLongestPath] = useState<boolean>(false);

  // 3. Hydrological Preprocessing & Stream Network
  const workerRef = useRef<Worker | null>(null);
  const [burnEnabled, setBurnEnabled] = useState<boolean>(false);
  const [burnDepthM, setBurnDepthM] = useState<number>(3.0);
  const [isPreprocessing, setIsPreprocessing] = useState<boolean>(false);
  const [preprocessProgress, setPreprocessProgress] = useState<number>(0);
  const [preprocessStatus, setPreprocessStatus] = useState<string>('');
  const [preprocessSummary, setPreprocessSummary] = useState<WatershedPreprocessSummary | null>(null);
  const [flowAccGrid, setFlowAccGrid] = useState<Float32Array | null>(null);
  const [workerError, setWorkerError] = useState<string | null>(null);

  // Stream extraction threshold (in cells, derived or slid)
  const [streamThresholdCells, setStreamThresholdCells] = useState<number>(150);
  const [streamLinesWgs, setStreamLinesWgs] = useState<[number, number][][]>([]);
  const [streamSegments, setStreamSegments] = useState<StreamSegmentInfo[]>([]);
  const [selectedStreamIds, setSelectedStreamIds] = useState<string[]>([]);
  const [streamTraceMode, setStreamTraceMode] = useState<'outlet' | 'clicked'>('outlet');
  const [streamTotalFound, setStreamTotalFound] = useState<number>(0);
  const [streamTruncated, setStreamTruncated] = useState<boolean>(false);
  const [waterBodies, setWaterBodies] = useState<WaterBodyStats[]>([]);

  // 4. Basin Delineation Mode
  const [basinMode, setBasinMode] = useState<WatershedMode>('watershed');
  const [isPickingOutletOnMap, setIsPickingOutletOnMap] = useState<boolean>(false);
  const [snapRadiusM, setSnapRadiusM] = useState<number>(50);
  const [minBasinAreaKm2, setMinBasinAreaKm2] = useState<number>(0.05);
  const [isDelineating, setIsDelineating] = useState<boolean>(false);

  const [watersheds, setWatersheds] = useState<WatershedStats[]>([]);
  const [activeWatershedId, setActiveWatershedId] = useState<string | null>(null);
  const [totalOutletsFound, setTotalOutletsFound] = useState<number | null>(null);

  // 5. Runoff Estimation Parameters
  const [tcMethod, setTcMethod] = useState<TcMethod>('kirpich');
  const [rationalC, setRationalC] = useState<number>(0.45);
  const [rationalIntensityMmH, setRationalIntensityMmH] = useState<number>(45);
  const [scsCn, setScsCn] = useState<number>(75);
  const [scsRainfallMm, setScsRainfallMm] = useState<number>(80);
  const [scsDurationHours, setScsDurationHours] = useState<number>(2.0);

  // 6. Dam & Reservoir Simulation Parameters
  const [damHeightM, setDamHeightM] = useState<number>(20);
  const [isSimulatingReservoir, setIsSimulatingReservoir] = useState<boolean>(false);
  const [damReservoir, setDamReservoir] = useState<DamReservoirResult | null>(null);

  // Terminate worker on unmount
  useEffect(() => {
    return () => {
      if (workerRef.current) {
        workerRef.current.terminate();
        workerRef.current = null;
      }
    };
  }, []);

  // WGS84 bounds for current DEM
  const wgs84Bounds = useMemo<[[number, number], [number, number]] | null>(() => {
    if (!dem) return null;
    try {
      const fromCRS = selectedCRS.def;
      const toCRS = '+proj=longlat +datum=WGS84 +no_defs';
      const pSW = proj4(fromCRS, toCRS, [dem.xll, dem.yll]);
      const pNW = proj4(fromCRS, toCRS, [dem.xll, dem.yll + dem.height * dem.cellSize]);
      const pNE = proj4(
        fromCRS,
        toCRS,
        [dem.xll + dem.width * dem.cellSize, dem.yll + dem.height * dem.cellSize]
      );
      const pSE = proj4(fromCRS, toCRS, [dem.xll + dem.width * dem.cellSize, dem.yll]);
      const lats = [pSW[1], pNW[1], pNE[1], pSE[1]];
      const lons = [pSW[0], pNW[0], pNE[0], pSE[0]];
      return [
        [Math.min(...lats), Math.min(...lons)],
        [Math.max(...lats), Math.max(...lons)],
      ];
    } catch {
      return null;
    }
  }, [dem, selectedCRS.def]);

  const demBoundaryWgs = useMemo(() => {
    if (!dem) return null;
    return extractDemBoundaryPolygons(dem, selectedCRS.def);
  }, [dem, selectedCRS.def]);

  const vectorBounds = useMemo<[[number, number], [number, number]] | null>(() => {
    const pts: [number, number][] = [];
    if (areaKml?.coords?.length) pts.push(...areaKml.coords);
    if (riverKml?.coords?.length) pts.push(...riverKml.coords);
    if (pts.length === 0 && sourceWgs) pts.push(sourceWgs);
    if (pts.length === 0) return null;

    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLon = Infinity;
    let maxLon = -Infinity;
    for (const [lat, lon] of pts) {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    }
    const padLat = Math.max(0.002, (maxLat - minLat) * 0.14);
    const padLon = Math.max(0.002, (maxLon - minLon) * 0.14);
    return [
      [minLat - padLat, minLon - padLon],
      [maxLat + padLat, maxLon + padLon],
    ];
  }, [areaKml, riverKml, sourceWgs]);

  const effectiveMapBounds = wgs84Bounds || vectorBounds;
  const effectiveCellSizeM = useMemo(
    () => (dem ? getEffectiveCellSizeMeters(dem, selectedCRS.code) : 0),
    [dem, selectedCRS.code]
  );

  // Build shaded relief overlay when DEM or CRS changes
  useEffect(() => {
    if (!dem || !wgs84Bounds) {
      setHillshadeImage(null);
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = dem.width;
    canvas.height = dem.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const imageData = ctx.createImageData(dem.width, dem.height);
    const d = imageData.data;
    const { width, height, data } = dem;
    const effCell = getEffectiveCellSizeMeters(dem, selectedCRS.code);
    const zenithRad = ((90 - 45) * Math.PI) / 180;
    const azimuthRad = ((360 - 315 + 90) * Math.PI) / 180;
    const zFactor = 2.0;
    const range = Math.max(0.001, dem.max - dem.min);

    const stops = [
      { pos: 0.0, color: [24, 122, 68] },
      { pos: 0.25, color: [96, 178, 86] },
      { pos: 0.5, color: [224, 218, 120] },
      { pos: 0.75, color: [192, 134, 72] },
      { pos: 1.0, color: [244, 244, 245] },
    ];

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const idx = i * 4;
        const cellVal = data[i];
        if (Number.isNaN(cellVal) || cellVal <= -9000) {
          d[idx + 3] = 0;
          continue;
        }

        let hillshade = 0.75;
        if (x > 0 && x < width - 1 && y > 0 && y < height - 1) {
          const safe = (ix: number) => (!Number.isNaN(data[ix]) && data[ix] > -9000 ? data[ix] : cellVal);
          const a = safe((y - 1) * width + (x - 1));
          const b = safe((y - 1) * width + x);
          const c = safe((y - 1) * width + (x + 1));
          const dv = safe(y * width + (x - 1));
          const f = safe(y * width + (x + 1));
          const g = safe((y + 1) * width + (x - 1));
          const h = safe((y + 1) * width + x);
          const k = safe((y + 1) * width + (x + 1));

          const dzdx = (c + 2 * f + k - (a + 2 * dv + g)) / (8 * effCell);
          const dzdy = (g + 2 * h + k - (a + 2 * b + c)) / (8 * effCell);
          const slopeRad = Math.atan(zFactor * Math.sqrt(dzdx * dzdx + dzdy * dzdy));
          let aspectRad = 0;
          if (dzdx !== 0) {
            aspectRad = Math.atan2(dzdy, -dzdx);
            if (aspectRad < 0) aspectRad += 2 * Math.PI;
          } else {
            aspectRad = dzdy > 0 ? Math.PI / 2 : dzdy < 0 ? 1.5 * Math.PI : 0;
          }
          hillshade = Math.max(
            0,
            Math.cos(zenithRad) * Math.cos(slopeRad) +
              Math.sin(zenithRad) * Math.sin(slopeRad) * Math.cos(azimuthRad - aspectRad)
          );
        }

        const t = Math.max(0, Math.min(1, (cellVal - dem.min) / range));
        let r = 244;
        let gCol = 244;
        let bCol = 245;
        for (let s = 0; s < stops.length - 1; s++) {
          const s1 = stops[s];
          const s2 = stops[s + 1];
          if (t >= s1.pos && t <= s2.pos) {
            const frac = (t - s1.pos) / (s2.pos - s1.pos);
            r = s1.color[0] + (s2.color[0] - s1.color[0]) * frac;
            gCol = s1.color[1] + (s2.color[1] - s1.color[1]) * frac;
            bCol = s1.color[2] + (s2.color[2] - s1.color[2]) * frac;
            break;
          }
        }

        const shade = 0.58 + hillshade * 0.5;
        d[idx] = Math.min(255, r * shade);
        d[idx + 1] = Math.min(255, gCol * shade);
        d[idx + 2] = Math.min(255, bCol * shade);
        d[idx + 3] = 220;
      }
    }

    ctx.putImageData(imageData, 0, 0);
    setHillshadeImage(reprojectCanvasToWgs84(canvas, dem, selectedCRS.def, wgs84Bounds));
  }, [dem, selectedCRS.def, selectedCRS.code, wgs84Bounds]);

  // Build log Flow Accumulation raster overlay only when active (avoids lag on big DEMs)
  useEffect(() => {
    if (!dem || !flowAccGrid || !wgs84Bounds || !preprocessSummary || rasterOverlayMode !== 'flowacc') {
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = dem.width;
    canvas.height = dem.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const imageData = ctx.createImageData(dem.width, dem.height);
    const d = imageData.data;
    const logMax = Math.log10(Math.max(10, preprocessSummary.maxFlowAccCells));

    for (let i = 0; i < flowAccGrid.length; i++) {
      const idx = i * 4;
      const acc = flowAccGrid[i];
      if (acc <= 0) {
        d[idx + 3] = 0;
        continue;
      }
      const norm = Math.min(1, Math.log10(Math.max(1, acc)) / logMax);
      if (acc >= streamThresholdCells) {
        d[idx] = 14;
        d[idx + 1] = 165;
        d[idx + 2] = 233;
        d[idx + 3] = 240;
      } else {
        d[idx] = Math.round(15 + norm * 35);
        d[idx + 1] = Math.round(23 + norm * 90);
        d[idx + 2] = Math.round(42 + norm * 165);
        d[idx + 3] = Math.round(95 + norm * 115);
      }
    }

    ctx.putImageData(imageData, 0, 0);
    setFlowAccImage(
      reprojectCanvasToWgs84(canvas, dem, selectedCRS.def, wgs84Bounds, {
        maxOutputDim: 1600,
        preserveOpaqueFeatures: true,
      })
    );
  }, [dem, flowAccGrid, wgs84Bounds, preprocessSummary, streamThresholdCells, rasterOverlayMode, selectedCRS.def]);

  // Convert raw worker watershed object into full WGS84 + morphometry WatershedStats
  const hydrateWorkerWatershed = (raw: any): WatershedStats | null => {
    if (!raw || !dem) return null;

    const polygonsWgs: [number, number][][] = (raw.polygonsGrid || []).map((ring: [number, number][]) =>
      ring.map(([gx, gy]) => gridCoordToWgs84(gx, gy, dem, selectedCRS.def, selectedCRS.code))
    );

    const perimeterM = polygonsWgs.reduce((acc, ring) => acc + computeWgsRingPerimeterM(ring), 0);

    const longestPathWgs: [number, number][] = (raw.longestPathGrid || []).map(([gx, gy]: [number, number]) =>
      gridCoordToWgs84(gx, gy, dem, selectedCRS.def, selectedCRS.code)
    );

    const mainStreamsWgs: [number, number][][] = (raw.mainStreamsGrid || []).map((poly: [number, number][]) =>
      poly.map(([gx, gy]) => gridCoordToWgs84(gx, gy, dem, selectedCRS.def, selectedCRS.code))
    );

    const tributaryStreamsWgs: [number, number][][] = (raw.tributaryStreamsGrid || []).map(
      (poly: [number, number][]) =>
        poly.map(([gx, gy]) => gridCoordToWgs84(gx, gy, dem, selectedCRS.def, selectedCRS.code))
    );

    const pourPointWgs = gridCoordToWgs84(
      raw.pourGrid[0],
      raw.pourGrid[1],
      dem,
      selectedCRS.def,
      selectedCRS.code
    );

    const clickedPointWgs = raw.clickedGrid
      ? gridCoordToWgs84(raw.clickedGrid[0], raw.clickedGrid[1], dem, selectedCRS.def, selectedCRS.code)
      : undefined;

    const tc = computeTcMetrics({
      areaKm2: raw.areaKm2,
      longestPathM: raw.longestPathM,
      elevationDropM: raw.elevationDropM,
      meanElevM: raw.meanElevM,
      pourElevM: raw.pourElevM,
      meanSlopePct: raw.meanSlopePct,
      cn: scsCn,
    });

    return {
      id: raw.id,
      label: raw.label,
      color: raw.color,
      cellCount: raw.cellCount,
      areaM2: raw.areaM2,
      areaHa: raw.areaHa,
      areaKm2: raw.areaKm2,
      perimeterM,
      minElevM: raw.minElevM,
      maxElevM: raw.maxElevM,
      meanElevM: raw.meanElevM,
      meanSlopePct: raw.meanSlopePct,
      pourElevM: raw.pourElevM,
      longestPathM: raw.longestPathM,
      elevationDropM: raw.elevationDropM,
      thalwegSlopeRatio: raw.thalwegSlopeRatio,
      thalwegSlopePct: raw.thalwegSlopePct,
      touchesBoundary: raw.touchesBoundary,
      tc,
      polygonsWgs,
      longestPathWgs,
      mainStreamsWgs,
      tributaryStreamsWgs,
      pourPointWgs,
      clickedPointWgs,
      snapDistanceM: raw.snapDistanceM,
    };
  };

  // Keep Tc SCS lag synced if user changes CN
  const activeWatershedRaw = useMemo(
    () => watersheds.find((w) => w.id === activeWatershedId) || watersheds[0] || null,
    [watersheds, activeWatershedId]
  );

  const activeWatershed = useMemo(() => {
    if (!activeWatershedRaw) return null;
    const updatedTc = computeTcMetrics({
      areaKm2: activeWatershedRaw.areaKm2,
      longestPathM: activeWatershedRaw.longestPathM,
      elevationDropM: activeWatershedRaw.elevationDropM,
      meanElevM: activeWatershedRaw.meanElevM,
      pourElevM: activeWatershedRaw.pourElevM,
      meanSlopePct: activeWatershedRaw.meanSlopePct,
      cn: scsCn,
    });
    return { ...activeWatershedRaw, tc: updatedTc };
  }, [activeWatershedRaw, scsCn]);

  const activeTcHours = useMemo(() => {
    if (!activeWatershed) return 0.5;
    if (tcMethod === 'giandotti') return activeWatershed.tc.giandottiHours;
    if (tcMethod === 'scs') return activeWatershed.tc.scsTcHours;
    return activeWatershed.tc.kirpichHours;
  }, [activeWatershed, tcMethod]);

  const rationalResult = useMemo(() => {
    if (!activeWatershed) return null;
    return computeRationalRunoff(activeWatershed.areaKm2, rationalC, rationalIntensityMmH);
  }, [activeWatershed, rationalC, rationalIntensityMmH]);

  const scsResult = useMemo(() => {
    if (!activeWatershed) return null;
    return computeScsHydrograph({
      areaKm2: activeWatershed.areaKm2,
      tcHours: activeTcHours,
      cn: scsCn,
      rainfallMm: scsRainfallMm,
      stormDurationHours: scsDurationHours,
    });
  }, [activeWatershed, activeTcHours, scsCn, scsRainfallMm, scsDurationHours]);

  // Reset hydrologic derived state when a brand-new DEM is loaded
  const resetHydrologyState = () => {
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
    setPreprocessSummary(null);
    setFlowAccGrid(null);
    setStreamLinesWgs([]);
    setWaterBodies([]);
    setWatersheds([]);
    setActiveWatershedId(null);
    setDamReservoir(null);
    setTotalOutletsFound(null);
    setWorkerError(null);
    setIsPickingOutletOnMap(false);
  };

  // Load 1 or multiple DEM pafta files (.tif/.tiff/.asc)
  const loadDemFiles = async (
    files: File[],
    options?: { overrideCrs?: CRSItem; append?: boolean }
  ) => {
    if (!files || files.length === 0) return;

    const append = Boolean(options?.append);
    let targetFiles: File[];
    if (append && demSourceFiles.length > 0) {
      const seen = new Set(demSourceFiles.map((f) => `${f.name}_${f.size}`));
      const additions = files.filter((f) => !seen.has(`${f.name}_${f.size}`));
      targetFiles = [...demSourceFiles, ...additions];
      if (additions.length === 0) {
        setDemError('Seçilen paftalar zaten yüklü DEM listesinde bulunuyor.');
        return;
      }
    } else {
      targetFiles = [...files];
    }

    setDemError(null);
    setDemDownsampledNotice(null);
    setIsDemLoading(true);
    setDemUploadProgress(5);
    setDemLoadingStatus(
      targetFiles.length > 1
        ? `${targetFiles.length} pafta hazırlanıyor...`
        : 'Dosya okunuyor...'
    );

    try {
      const merged = await loadAndMergeDemFiles(targetFiles, (pct, msg) => {
        setDemUploadProgress(pct);
        setDemLoadingStatus(msg);
      });

      resetHydrologyState();

      if (options?.overrideCrs) {
        setSelectedCRS(options.overrideCrs);
      }

      setDem(merged.dem);
      setDemFileName(merged.mergedFileName);
      setDemSourceFiles(targetFiles);
      setMergedTileNames(merged.fileNames);

      if (merged.wasDownsampled) {
        const resLabel =
          merged.dem.cellSize >= 0.05
            ? `${merged.dem.cellSize.toFixed(1)} m`
            : `${merged.dem.cellSize.toFixed(6)}°`;
        setDemDownsampledNotice(
          `Toplam alan 2560×2560 px sınırını aştığı için birleşik grid çözünürlüğü otomatik olarak ${resLabel} değerine uyarlandı.`
        );
      }

      const totalValidApprox = merged.dem.width * merged.dem.height;
      const defaultThresh = Math.max(25, Math.min(2500, Math.round(totalValidApprox * 0.008)));
      setStreamThresholdCells(defaultThresh);
      setDemUploadProgress(100);
      setDemLoadingStatus(
        merged.fileCount > 1 ? `${merged.fileCount} pafta birleştirildi` : 'DEM hazır'
      );
      setMobileTab('map');
    } catch (err: any) {
      setDemError(err?.message || 'DEM paftaları yüklenirken hata oluştu.');
    } finally {
      setIsDemLoading(false);
    }
  };

  const handleDemInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (fileList.length === 0) return;
    await loadDemFiles(fileList, { append: false });
  };

  const handleAppendDemInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (fileList.length === 0) return;
    await loadDemFiles(fileList, { append: true });
  };

  const handleDownloadMergedGeoTiff = () => {
    if (!dem) return;
    const bottomUp = new Float32Array(dem.width * dem.height);
    for (let tr = 0; tr < dem.height; tr++) {
      const srcRow = tr * dem.width;
      const dstRow = (dem.height - 1 - tr) * dem.width;
      for (let c = 0; c < dem.width; c++) {
        bottomUp[dstRow + c] = dem.data[srcRow + c];
      }
    }
    const buffer = buildGeoTIFFBuffer({
      cols: dem.width,
      rows: dem.height,
      cellSize: dem.cellSize,
      minX: dem.xll,
      minY: dem.yll,
      grid: bottomUp,
    });
    const blob = new Blob([buffer], { type: 'image/tiff' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download =
      mergedTileNames.length > 1
        ? `birlesik_dem_${mergedTileNames.length}_pafta.tif`
        : 'dem_export.tif';
    link.click();
    URL.revokeObjectURL(url);
  };

  // KML Uploads
  const handleAreaKmlUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const coords = parseKmlCoordinates(String(ev.target?.result || ''));
      if (coords.length >= 3) {
        setAreaKml({ name: file.name, coords });
        setMobileTab('map');
      } else {
        setDemError('İnceleme alanı KML dosyasında en az 3 köşe koordinatı bulunmalıdır.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleRiverKmlUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const coords = parseKmlCoordinates(String(ev.target?.result || ''));
      if (coords.length >= 2) {
        setRiverKml({ name: file.name, coords });
        setBurnEnabled(true);
        setMobileTab('map');
      } else {
        setDemError('Dere ekseni KML dosyasında en az 2 nokta bulunmalıdır.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleSourceKmlUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const coords = parseKmlCoordinates(String(ev.target?.result || ''));
      if (coords.length >= 1) {
        setSourceKmlName(file.name);
        setSourceWgs(coords[0]);
        setMobileTab('map');
      } else {
        setDemError('Çıkış noktası KML dosyasında geçerli bir koordinat bulunamadı.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  // Draw controls
  const handleToggleDrawMode = (target: 'area' | 'river') => {
    if (vectorDrawMode === target) {
      setVectorDrawMode('none');
      setDraftDrawCoords([]);
      return;
    }
    setIsPickingLocationPoint(false);
    setIsPickingOutletOnMap(false);
    setVectorDrawMode(target);
    setDraftDrawCoords([]);
    setRightViewTab('map');
    setMobileTab('map');
  };

  const handleCompleteVectorDraw = () => {
    if (vectorDrawMode === 'area' && draftDrawCoords.length >= 3) {
      setAreaKml({ name: 'Haritadan Çizilen Alan', coords: draftDrawCoords });
      setVectorDrawMode('none');
      setDraftDrawCoords([]);
    } else if (vectorDrawMode === 'river' && draftDrawCoords.length >= 2) {
      setRiverKml({ name: 'Haritadan Çizilen Dere', coords: draftDrawCoords });
      setBurnEnabled(true);
      setVectorDrawMode('none');
      setDraftDrawCoords([]);
    }
  };

  const drawMetricText = useMemo(() => {
    if (vectorDrawMode === 'area' && draftDrawCoords.length >= 3) {
      return `${(computePolygonAreaM2(draftDrawCoords) / 10000).toFixed(2)} ha`;
    }
    if (vectorDrawMode === 'river' && draftDrawCoords.length >= 2) {
      return formatDistanceMeters(computePolylineLengthM(draftDrawCoords));
    }
    return '';
  }, [vectorDrawMode, draftDrawCoords]);

  // Run hydrological preprocessing in Web Worker
  const runPreprocess = () => {
    if (!dem) return;
    setWorkerError(null);
    setIsPreprocessing(true);
    setPreprocessProgress(5);
    setPreprocessStatus('Hidrolojik motor başlatılıyor...');
    setWatersheds([]);
    setWaterBodies([]);
    setStreamSegments([]);
    setSelectedStreamIds([]);
    setActiveWatershedId(null);
    setDamReservoir(null);
    setTotalOutletsFound(null);

    if (workerRef.current) {
      workerRef.current.terminate();
    }

    const worker = new WatershedWorker();
    workerRef.current = worker;

    worker.onerror = (err) => {
      setIsPreprocessing(false);
      setIsDelineating(false);
      setWorkerError(err.message || 'Web Worker beklenmedik şekilde sonlandı.');
    };

    worker.onmessage = (e) => {
      const msg = e.data;
      if (msg.type === 'progress') {
        setPreprocessProgress(msg.percent);
        setPreprocessStatus(msg.status);
        return;
      }

      if (msg.type === 'preprocess_complete') {
        setIsPreprocessing(false);
        setPreprocessProgress(100);
        setPreprocessStatus('Hazır');
        setFlowAccGrid(msg.flowAcc);
        setPreprocessSummary(msg.summary);

        const hydratedWaterBodies: WaterBodyStats[] = (msg.waterBodies || []).map((wb: any) => ({
          id: wb.id,
          kind: wb.kind,
          label: wb.label,
          areaKm2: wb.areaKm2,
          meanElevM: wb.meanElevM,
          polygonsWgs: (wb.polygonsGrid || []).map((ring: [number, number][]) =>
            ring.map(([gx, gy]) => gridCoordToWgs84(gx, gy, dem, selectedCRS.def, selectedCRS.code))
          ),
        }));
        setWaterBodies(hydratedWaterBodies);

        // Immediately extract streams using exact curve-recommended threshold
        const valid = Math.max(100, msg.summary.validCells);
        const fallbackThresh = Math.max(
          20,
          Math.min(Math.floor(msg.summary.maxFlowAccCells * 0.4), Math.round(valid * 0.008))
        );
        const suggestedThresh = msg.summary.recommendedThresholdCells ?? fallbackThresh;
        setStreamThresholdCells(suggestedThresh);
        setStreamTotalFound(0);
        setStreamTruncated(false);
        worker.postMessage({ type: 'extract_streams', thresholdCells: suggestedThresh });
        return;
      }

      if (msg.type === 'streams_extracted') {
        const linesWgs: [number, number][][] = (msg.streamPolylinesGrid || []).map(
          (poly: [number, number][]) =>
            poly.map(([gx, gy]) => gridCoordToWgs84(gx, gy, dem, selectedCRS.def, selectedCRS.code))
        );
        const segsWgs: StreamSegmentInfo[] = (msg.streamSegmentsGrid || []).map((seg: any) => ({
          id: seg.id,
          label: seg.label,
          outletIdx: seg.outletIdx,
          outletWgs: gridCoordToWgs84(
            seg.outletGrid[0],
            seg.outletGrid[1],
            dem,
            selectedCRS.def,
            selectedCRS.code
          ),
          headWgs: gridCoordToWgs84(
            seg.headGrid[0],
            seg.headGrid[1],
            dem,
            selectedCRS.def,
            selectedCRS.code
          ),
          lengthM: seg.lengthM,
          areaKm2: seg.areaKm2,
          peakAcc: seg.peakAcc,
          lineWgs: (seg.line || []).map(([gx, gy]: [number, number]) =>
            gridCoordToWgs84(gx, gy, dem, selectedCRS.def, selectedCRS.code)
          ),
        }));
        setStreamLinesWgs(linesWgs);
        setStreamSegments(segsWgs);
        setSelectedStreamIds((prev) => prev.filter((id) => segsWgs.some((s) => s.id === id)));
        setStreamTotalFound(msg.totalFound ?? linesWgs.length);
        setStreamTruncated(Boolean(msg.truncated));
        return;
      }

      if (msg.type === 'streams_traced') {
        setIsDelineating(false);
        const hydratedList = (msg.basins || [])
          .map((b: any) => hydrateWorkerWatershed(b))
          .filter((b: WatershedStats | null): b is WatershedStats => Boolean(b));
        setWatersheds(hydratedList);
        setDamReservoir((prev) =>
          prev && hydratedList.some((w) => w.id === prev.watershedId) ? prev : null
        );
        setActiveWatershedId((prev) =>
          prev && hydratedList.some((w) => w.id === prev) ? prev : hydratedList[0]?.id ?? null
        );
        setStreamTotalFound(msg.streamTotalFound ?? 0);
        setStreamTruncated(Boolean(msg.streamTruncated));
        return;
      }

      if (msg.type === 'watershed_streams_extracted') {
        const streamsById: Record<
          string,
          {
            mainStreamsGrid: [number, number][][];
            tributaryStreamsGrid: [number, number][][];
          }
        > = msg.streamsById || {};

        setWatersheds((prev) =>
          prev.map((ws) => {
            const entry = streamsById[ws.id];
            if (!entry) return ws;
            return {
              ...ws,
              mainStreamsWgs: (entry.mainStreamsGrid || []).map((poly) =>
                poly.map(([gx, gy]) => gridCoordToWgs84(gx, gy, dem, selectedCRS.def, selectedCRS.code))
              ),
              tributaryStreamsWgs: (entry.tributaryStreamsGrid || []).map((poly) =>
                poly.map(([gx, gy]) => gridCoordToWgs84(gx, gy, dem, selectedCRS.def, selectedCRS.code))
              ),
            };
          })
        );
        setStreamTotalFound(msg.totalFound ?? 0);
        setStreamTruncated(Boolean(msg.truncated));
        return;
      }

      if (msg.type === 'watershed_traced') {
        setIsDelineating(false);
        setIsPickingOutletOnMap(false);
        const hydrated = hydrateWorkerWatershed(msg.watershed);
        if (hydrated) {
          setWatersheds([hydrated]);
          setDamReservoir(null);
          setActiveWatershedId(hydrated.id);
        }
        setStreamTotalFound(msg.streamTotalFound ?? 0);
        setStreamTruncated(Boolean(msg.streamTruncated));
        return;
      }

      if (msg.type === 'basins_traced') {
        setIsDelineating(false);
        setTotalOutletsFound(msg.totalOutletsFound ?? null);
        const hydratedList = (msg.basins || [])
          .map((b: any) => hydrateWorkerWatershed(b))
          .filter((b: WatershedStats | null): b is WatershedStats => Boolean(b));
        setWatersheds(hydratedList);
        setDamReservoir(null);
        setActiveWatershedId(hydratedList[0]?.id ?? null);
        setStreamTotalFound(msg.streamTotalFound ?? 0);
        setStreamTruncated(Boolean(msg.streamTruncated));
        return;
      }

      if (msg.type === 'reservoir_simulated') {
        setIsSimulatingReservoir(false);
        const rawRes = msg.reservoir;
        if (rawRes && dem) {
          const targetWs = watersheds.find((w) => w.id === rawRes.watershedId);
          const hydratedRes: DamReservoirResult = {
            watershedId: rawRes.watershedId,
            watershedLabel: targetWs?.label || 'Seçili Havza',
            damHeightM: rawRes.damHeightM,
            baseElevM: rawRes.baseElevM,
            crestElevM: rawRes.crestElevM,
            cellCount: rawRes.cellCount,
            surfaceAreaM2: rawRes.surfaceAreaM2,
            surfaceAreaHa: rawRes.surfaceAreaHa,
            surfaceAreaKm2: rawRes.surfaceAreaKm2,
            volumeM3: rawRes.volumeM3,
            volumeMillionM3: rawRes.volumeMillionM3,
            maxDepthM: rawRes.maxDepthM,
            meanDepthM: rawRes.meanDepthM,
            reservoirLengthM: rawRes.reservoirLengthM,
            damLengthM: rawRes.damLengthM,
            abutsClosed: Boolean(rawRes.abutsClosed),
            hasRimSpillRisk: Boolean(rawRes.hasRimSpillRisk),
            rimSpillElevM: rawRes.rimSpillElevM,
            maxSafeHeightM: rawRes.maxSafeHeightM,
            usedContainedFallback: Boolean(rawRes.usedContainedFallback),
            spillPointWgs: rawRes.spillGrid
              ? gridCoordToWgs84(
                  rawRes.spillGrid[0],
                  rawRes.spillGrid[1],
                  dem,
                  selectedCRS.def,
                  selectedCRS.code
                )
              : undefined,
            damAxisWgs: (rawRes.damAxisGrid || []).map(([gx, gy]: [number, number]) =>
              gridCoordToWgs84(gx, gy, dem, selectedCRS.def, selectedCRS.code)
            ),
            polygonsWgs: (rawRes.polygonsGrid || []).map((ring: [number, number][]) =>
              ring.map(([gx, gy]) =>
                gridCoordToWgs84(gx, gy, dem, selectedCRS.def, selectedCRS.code)
              )
            ),
            storageCurve: rawRes.storageCurve || [],
          };
          setDamReservoir(hydratedRes);
        }
        return;
      }

      if (msg.type === 'error') {
        setIsPreprocessing(false);
        setIsDelineating(false);
        setIsSimulatingReservoir(false);
        setWorkerError(msg.error || 'Hesaplama sırasında hata oluştu.');
      }
    };

    const demCopy = new Float32Array(dem.data);
    let burnPolylinesGrid: Array<[number, number][]> | undefined;
    if (burnEnabled && riverKml && riverKml.coords.length >= 2) {
      burnPolylinesGrid = [
        riverKml.coords.map(([lat, lon]) =>
          wgs84ToGridCoord(lat, lon, dem, selectedCRS.def, selectedCRS.code)
        ),
      ];
    }

    worker.postMessage(
      {
        type: 'preprocess',
        dem: demCopy,
        width: dem.width,
        height: dem.height,
        effectiveCellSizeM,
        burnPolylinesGrid,
        burnDepthM: burnEnabled ? burnDepthM : 0,
      },
      [demCopy.buffer]
    );
  };

  // Commit new stream threshold to worker (already debounced inside StreamThresholdControl)
  const handleCommitStreamThreshold = (nextCells: number) => {
    setStreamThresholdCells(nextCells);
    if (!preprocessSummary || !workerRef.current) return;
    workerRef.current.postMessage({
      type: 'extract_streams',
      thresholdCells: nextCells,
      includeGlobalStreams: basinMode === 'stream',
    });
  };

  const triggerStreamsDelineation = (targetIds: string[]) => {
    if (!dem || !preprocessSummary || !workerRef.current) return;
    const chosen = streamSegments.filter((s) => targetIds.includes(s.id));
    if (chosen.length === 0) {
      setWatersheds([]);
      setActiveWatershedId(null);
      return;
    }
    setWorkerError(null);
    setIsDelineating(true);
    setIsPickingOutletOnMap(false);
    workerRef.current.postMessage({
      type: 'trace_streams',
      thresholdCells: streamThresholdCells,
      streams: chosen.map((s) => ({
        id: s.id,
        label: s.label,
        outletIdx: s.outletIdx,
      })),
    });
  };

  const handleToggleStreamSelection = (
    seg: StreamSegmentInfo,
    clickedLatLng?: { lat: number; lng: number }
  ) => {
    if (!dem || !preprocessSummary || !workerRef.current) return;

    if (streamTraceMode === 'clicked' && clickedLatLng) {
      setSelectedStreamIds([seg.id]);
      setSourceKmlName(null);
      setSourceWgs([clickedLatLng.lat, clickedLatLng.lng]);
      triggerSingleWatershed(clickedLatLng.lat, clickedLatLng.lng, Math.min(snapRadiusM, 30));
      return;
    }

    const exists = selectedStreamIds.includes(seg.id);
    const nextIds = exists
      ? selectedStreamIds.filter((id) => id !== seg.id)
      : [...selectedStreamIds, seg.id];
    setSelectedStreamIds(nextIds);
    triggerStreamsDelineation(nextIds);
  };

  const triggerSingleWatershed = (lat: number, lon: number, customSnapM?: number) => {
    if (!dem || !preprocessSummary || !workerRef.current) return;
    const [gx, gy] = wgs84ToGridCoord(lat, lon, dem, selectedCRS.def, selectedCRS.code);
    if (gx < 0 || gx >= dem.width || gy < 0 || gy >= dem.height) {
      setWorkerError('Seçilen nokta yüklenen DEM sınırlarının dışında kalıyor.');
      return;
    }
    setWorkerError(null);
    setIsDelineating(true);
    workerRef.current.postMessage({
      type: 'trace_watershed',
      clickX: gx,
      clickY: gy,
      snapRadiusM: customSnapM ?? snapRadiusM,
      thresholdCells: streamThresholdCells,
    });
  };

  const triggerAllBasins = () => {
    if (!dem || !preprocessSummary || !workerRef.current) return;
    setWorkerError(null);
    setIsDelineating(true);
    setIsPickingOutletOnMap(false);

    const studyPolygonGrid =
      areaKml && areaKml.coords.length >= 3
        ? areaKml.coords.map(([lat, lon]) => wgs84ToGridCoord(lat, lon, dem, selectedCRS.def, selectedCRS.code))
        : undefined;
    const studyLineGrid =
      riverKml && riverKml.coords.length >= 2
        ? riverKml.coords.map(([lat, lon]) => wgs84ToGridCoord(lat, lon, dem, selectedCRS.def, selectedCRS.code))
        : undefined;
    const studyPointGrid = sourceWgs
      ? wgs84ToGridCoord(sourceWgs[0], sourceWgs[1], dem, selectedCRS.def, selectedCRS.code)
      : undefined;

    workerRef.current.postMessage({
      type: 'trace_basins',
      minAreaKm2: minBasinAreaKm2,
      thresholdCells: streamThresholdCells,
      studyPolygonGrid,
      studyLineGrid,
      studyPointGrid,
    });
  };

  const handleMapClick = (lat: number, lon: number) => {
    if (vectorDrawMode !== 'none') return;

    if (isPickingLocationPoint) {
      setSourceKmlName(null);
      setSourceWgs([lat, lon]);
      setIsPickingLocationPoint(false);
      return;
    }

    if (basinMode === 'watershed' && preprocessSummary && (isPickingOutletOnMap || watersheds.length === 0)) {
      setSourceKmlName(null);
      setSourceWgs([lat, lon]);
      triggerSingleWatershed(lat, lon);
      return;
    }
  };

  const activeDamReservoir = useMemo(
    () =>
      damReservoir && activeWatershed && damReservoir.watershedId === activeWatershed.id
        ? damReservoir
        : null,
    [damReservoir, activeWatershed]
  );

  const handleSimulateReservoir = (overrideHeightM?: number) => {
    if (!activeWatershed || !workerRef.current || !preprocessSummary) return;
    const h = Math.max(0.5, Math.min(500, overrideHeightM ?? damHeightM));
    if (overrideHeightM !== undefined) setDamHeightM(h);
    setWorkerError(null);
    setIsSimulatingReservoir(true);
    workerRef.current.postMessage({
      type: 'simulate_reservoir',
      watershedId: activeWatershed.id,
      damHeightM: h,
    });
  };

  // Keep watershedLabel synced when activeWatershed changes
  const activeReservoirForExport = useMemo(() => {
    if (!activeDamReservoir || !activeWatershed) return null;
    return { ...activeDamReservoir, watershedLabel: activeWatershed.label };
  }, [activeDamReservoir, activeWatershed]);

  const handleExportKml = () => {
    if (watersheds.length === 0 && streamLinesWgs.length === 0 && waterBodies.length === 0) return;
    const exportWatersheds = watersheds;
    const kml = buildWatershedKmlString({
      watersheds: exportWatersheds,
      streamLinesWgs,
      waterBodies,
      reservoir: activeReservoirForExport,
      crsCode: selectedCRS.code,
      rationalResult,
      scsResult,
      activeWatershedId: activeWatershed?.id ?? null,
    });

    const blob = new Blob([kml], { type: 'application/vnd.google-earth.kml+xml' });
    const url = URL.createObjectURL(blob);
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${pad(d.getDate())}${pad(d.getMonth() + 1)}${d.getFullYear()}_${pad(d.getHours())}${pad(d.getMinutes())}`;
    const a = document.createElement('a');
    a.href = url;
    a.download = `HydroFlood_Havza_${stamp}.kml`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const currentBasemap = BASEMAP_OPTIONS.find((b) => b.id === activeBasemap) || BASEMAP_OPTIONS[0];
  const totalMainStreamCount = useMemo(
    () => watersheds.reduce((s, w) => s + (w.mainStreamsWgs?.length ?? 0), 0),
    [watersheds]
  );
  const totalTribStreamCount = useMemo(
    () => watersheds.reduce((s, w) => s + (w.tributaryStreamsWgs?.length ?? 0), 0),
    [watersheds]
  );
  const orderedStreamList = useMemo(() => {
    const selectedSet = new Set(selectedStreamIds);
    const pinned = streamSegments.filter((s) => selectedSet.has(s.id));
    const others = streamSegments.filter((s) => !selectedSet.has(s.id)).slice(0, 35);
    return [...pinned, ...others];
  }, [streamSegments, selectedStreamIds]);

  // SVG chart scaling for SCS-CN Hydrograph
  const hydrographChart = useMemo(() => {
    if (!scsResult || scsResult.points.length < 2) return null;
    const width = 760;
    const height = 270;
    const padL = 56;
    const padR = 24;
    const padT = 22;
    const padB = 42;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    const maxT = Math.max(0.5, scsResult.points[scsResult.points.length - 1].timeHours);
    const maxQ = Math.max(0.1, scsResult.peakFlowM3s * 1.15);

    const toX = (t: number) => padL + (t / maxT) * plotW;
    const toY = (q: number) => padT + plotH - (q / maxQ) * plotH;

    const linePath = scsResult.points
      .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${toX(pt.timeHours).toFixed(1)} ${toY(pt.flowM3s).toFixed(1)}`)
      .join(' ');

    const areaPath = `${linePath} L ${toX(maxT).toFixed(1)} ${(padT + plotH).toFixed(1)} L ${padL.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
      val: maxQ * frac,
      y: padT + plotH - frac * plotH,
    }));

    const xTicks = [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
      val: maxT * frac,
      x: padL + frac * plotW,
    }));

    const peakX = toX(scsResult.timeToPeakHours);
    const peakY = toY(scsResult.peakFlowM3s);

    return {
      width,
      height,
      padL,
      padT,
      plotW,
      plotH,
      linePath,
      areaPath,
      yTicks,
      xTicks,
      peakX,
      peakY,
    };
  }, [scsResult]);

  // SVG chart scaling for Reservoir Elevation–Area–Volume storage curve
  const storageCurveChart = useMemo(() => {
    if (!activeDamReservoir || activeDamReservoir.storageCurve.length < 2) return null;
    const pts = activeDamReservoir.storageCurve;
    const width = 760;
    const height = 240;
    const padL = 62;
    const padR = 62;
    const padT = 22;
    const padB = 38;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    const minH = 0;
    const maxH = Math.max(1, pts[pts.length - 1].heightM);
    const maxVol = Math.max(0.001, Math.max(...pts.map((p) => p.volumeMillionM3)) * 1.1);
    const maxArea = Math.max(0.1, Math.max(...pts.map((p) => p.areaHa)) * 1.1);

    const toY = (h: number) => padT + plotH - ((h - minH) / (maxH - minH)) * plotH;
    const toVolX = (v: number) => padL + (v / maxVol) * plotW;
    const toAreaX = (a: number) => padL + (a / maxArea) * plotW;

    const volPath = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${toVolX(p.volumeMillionM3).toFixed(1)} ${toY(p.heightM).toFixed(1)}`)
      .join(' ');
    const areaPath = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${toAreaX(p.areaHa).toFixed(1)} ${toY(p.heightM).toFixed(1)}`)
      .join(' ');

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => {
      const h = minH + f * (maxH - minH);
      return {
        h,
        elev: activeDamReservoir.baseElevM + h,
        y: toY(h),
      };
    });
    const xTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => ({
      x: padL + f * plotW,
      vol: maxVol * f,
      area: maxArea * f,
    }));

    return { width, height, padL, padR, padT, padB, plotW, plotH, volPath, areaPath, yTicks, xTicks };
  }, [activeDamReservoir]);

  return (
    <div className="w-full h-full flex flex-col min-h-0 overflow-hidden space-y-2">
      {/* Mobile Switcher (< lg) */}
      <div className="flex lg:hidden bg-white border border-slate-300 rounded-xl p-1 shrink-0 shadow-sm">
        <button
          type="button"
          onClick={() => setMobileTab('controls')}
          className={`flex-1 py-1.5 text-xs font-bold rounded-lg flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
            mobileTab === 'controls' ? 'bg-cyan-700 text-white' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Sliders size={13} />
          <span>Veri &amp; Hidroloji Paneli</span>
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('map')}
          className={`flex-1 py-1.5 text-xs font-bold rounded-lg flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
            mobileTab === 'map' ? 'bg-cyan-700 text-white' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Eye size={13} />
          <span>Harita &amp; Sonuçlar</span>
        </button>
      </div>

      {/* Main 3 / 9 Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 sm:gap-4 h-full min-h-0 flex-1">
        {/* LEFT SIDEBAR: PARAMETERS */}
        <div
          className={`lg:col-span-3 flex flex-col gap-2.5 h-full min-h-0 overflow-y-auto custom-scrollbar pr-0.5 ${
            mobileTab === 'controls' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          {/* 1. Konum / Vektör & Projeksiyon */}
          <section className="bg-white rounded-2xl p-3 border border-slate-300 shadow-sm space-y-2.5 shrink-0">
            <div className="pb-1.5 border-b border-slate-200 flex items-center justify-between gap-2">
              <h2 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                <MapPin size={14} className="text-cyan-700 shrink-0" />
                <span>1. Konum, Vektör &amp; CRS</span>
              </h2>
              <span className="text-[10px] font-mono tabular-nums text-slate-500">
                {[areaKml, riverKml, sourceWgs].filter(Boolean).length} vektör
              </span>
            </div>

            {/* Study Area (for Internet DEM extent) */}
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-bold text-slate-700">İnceleme Alanı (Poligon)</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleToggleDrawMode('area')}
                    className={`text-[10px] font-bold flex items-center gap-1 px-2 py-0.5 rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                      vectorDrawMode === 'area'
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-white hover:bg-slate-100 text-emerald-800 border-slate-300'
                    }`}
                  >
                    <PenTool size={10} />
                    <span>{vectorDrawMode === 'area' ? 'Çizim Aktif' : 'Alan Çiz'}</span>
                  </button>
                  {areaKml && (
                    <button
                      type="button"
                      onClick={() => setAreaKml(null)}
                      className="text-rose-600 hover:text-rose-800 cursor-pointer"
                      title="İnceleme alanını temizle"
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                </div>
              </div>
              <label
                className={`flex items-center justify-between gap-2 p-2 border rounded-xl cursor-pointer transition-colors ${
                  areaKml
                    ? 'bg-emerald-50/70 border-emerald-300'
                    : 'bg-slate-50 border-dashed border-slate-300 hover:bg-slate-100'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <FileText size={13} className={areaKml ? 'text-emerald-700 shrink-0' : 'text-slate-500 shrink-0'} />
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 truncate">
                      {areaKml ? areaKml.name : 'Alan KML Yükle (Opsiyonel)'}
                    </div>
                    <div className="text-[10px] text-slate-500 font-mono tabular-nums truncate">
                      {areaKml
                        ? `${areaKml.coords.length} köşe · ${(computePolygonAreaM2(areaKml.coords) / 10000).toFixed(1)} ha`
                        : 'İnternetten DEM çekimi için kapsam'}
                    </div>
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded-lg text-[10px] font-bold bg-white border border-slate-300 text-slate-800 shrink-0">
                  {areaKml ? 'Değiştir' : 'Gözat'}
                </span>
                <input type="file" accept=".kml" onChange={handleAreaKmlUpload} className="hidden" />
              </label>
            </div>

            {/* River / Burn Polyline */}
            <div className="space-y-1 pt-1 border-t border-slate-100">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-bold text-slate-700">Dere Ekseni (Dere Yakma KML)</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleToggleDrawMode('river')}
                    className={`text-[10px] font-bold flex items-center gap-1 px-2 py-0.5 rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                      vectorDrawMode === 'river'
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-white hover:bg-slate-100 text-blue-800 border-slate-300'
                    }`}
                  >
                    <PenTool size={10} />
                    <span>{vectorDrawMode === 'river' ? 'Çizim Aktif' : 'Dere Çiz'}</span>
                  </button>
                  {riverKml && (
                    <button
                      type="button"
                      onClick={() => {
                        setRiverKml(null);
                        setBurnEnabled(false);
                      }}
                      className="text-rose-600 hover:text-rose-800 cursor-pointer"
                      title="Dere eksenini temizle"
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                </div>
              </div>
              <label
                className={`flex items-center justify-between gap-2 p-2 border rounded-xl cursor-pointer transition-colors ${
                  riverKml
                    ? 'bg-blue-50/70 border-blue-300'
                    : 'bg-slate-50 border-dashed border-slate-300 hover:bg-slate-100'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Waves size={13} className={riverKml ? 'text-blue-700 shrink-0' : 'text-slate-500 shrink-0'} />
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 truncate">
                      {riverKml ? riverKml.name : 'Dere Ekseni KML Yükle'}
                    </div>
                    <div className="text-[10px] text-slate-500 font-mono tabular-nums truncate">
                      {riverKml
                        ? `${riverKml.coords.length} nokta · ${formatDistanceMeters(computePolylineLengthM(riverKml.coords))}`
                        : 'Düz arazide Dere Yakma için'}
                    </div>
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded-lg text-[10px] font-bold bg-white border border-slate-300 text-slate-800 shrink-0">
                  {riverKml ? 'Değiştir' : 'Gözat'}
                </span>
                <input type="file" accept=".kml" onChange={handleRiverKmlUpload} className="hidden" />
              </label>
            </div>

            {/* Outlet / Location Point */}
            <div className="space-y-1 pt-1 border-t border-slate-100">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-bold text-slate-700">Çıkış / Konum Noktası</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setVectorDrawMode('none');
                      setDraftDrawCoords([]);
                      setIsPickingOutletOnMap(false);
                      setIsPickingLocationPoint((v) => !v);
                      setRightViewTab('map');
                      setMobileTab('map');
                    }}
                    className={`text-[10px] font-bold flex items-center gap-1 px-2 py-0.5 rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                      isPickingLocationPoint
                        ? 'bg-cyan-700 text-white border-cyan-700'
                        : 'bg-white hover:bg-slate-100 text-cyan-800 border-slate-300'
                    }`}
                  >
                    <Crosshair size={10} />
                    <span>{isPickingLocationPoint ? 'Haritaya Tıklayın' : 'Nokta Seç'}</span>
                  </button>
                  {sourceWgs && (
                    <button
                      type="button"
                      onClick={() => {
                        setSourceWgs(null);
                        setSourceKmlName(null);
                      }}
                      className="text-rose-600 hover:text-rose-800 cursor-pointer"
                      title="Noktayı temizle"
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                </div>
              </div>
              <label
                className={`flex items-center justify-between gap-2 p-2 border rounded-xl cursor-pointer transition-colors ${
                  sourceWgs
                    ? 'bg-cyan-50/70 border-cyan-300'
                    : 'bg-slate-50 border-dashed border-slate-300 hover:bg-slate-100'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <MapPin size={13} className={sourceWgs ? 'text-cyan-700 shrink-0' : 'text-slate-500 shrink-0'} />
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 truncate">
                      {sourceKmlName || (sourceWgs ? 'Seçilen Çıkış Noktası' : 'Çıkış Noktası KML')}
                    </div>
                    <div className="text-[10px] text-slate-500 font-mono tabular-nums truncate">
                      {sourceWgs
                        ? `${sourceWgs[0].toFixed(5)}°, ${sourceWgs[1].toFixed(5)}°`
                        : 'KML yükle veya haritadan işaretle'}
                    </div>
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded-lg text-[10px] font-bold bg-white border border-slate-300 text-slate-800 shrink-0">
                  {sourceWgs ? 'Değiştir' : 'Gözat'}
                </span>
                <input type="file" accept=".kml" onChange={handleSourceKmlUpload} className="hidden" />
              </label>
            </div>
          </section>

          {/* 2. DEM Veri Kaynağı & Projeksiyon */}
          <section className="bg-white rounded-2xl p-3 border border-slate-300 shadow-sm space-y-2.5 shrink-0">
            <div className="pb-1.5 border-b border-slate-200 flex items-center justify-between gap-2">
              <h2 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                <Mountain size={14} className="text-cyan-700 shrink-0" />
                <span>2. Sayısal Yükseklik Modeli (DEM)</span>
              </h2>
              {dem && (
                <span className="text-[10px] font-semibold text-emerald-700 flex items-center gap-1">
                  <CheckCircle2 size={11} />
                  <span>Yüklü</span>
                </span>
              )}
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-bold text-slate-700">Veri Kaynağı (.tif, .tiff, .asc)</span>
              <button
                type="button"
                onClick={() => setIsDemSourceModalOpen(true)}
                className="text-[10px] font-bold flex items-center gap-1 px-2 py-1 rounded-lg border bg-white hover:bg-cyan-50 text-cyan-800 border-slate-300 hover:border-cyan-500 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Globe size={11} />
                <span>İnternetten DEM Al</span>
              </button>
            </div>

            {isDemLoading ? (
              <div className="bg-cyan-50 border border-cyan-300 p-2.5 rounded-xl space-y-1.5">
                <div className="flex items-center justify-between text-xs font-bold text-slate-900">
                  <div className="flex items-center gap-1.5 overflow-hidden">
                    <RefreshCw size={13} className="animate-spin text-cyan-700 shrink-0" />
                    <span className="text-[11px] truncate">{demLoadingStatus || 'Okunuyor...'}</span>
                  </div>
                  <span className="font-mono tabular-nums text-[11px] text-cyan-800">%{Math.round(demUploadProgress)}</span>
                </div>
                <div className="w-full bg-slate-200 rounded-full h-2 overflow-hidden">
                  <div
                    className="bg-cyan-700 h-full transition-all duration-150"
                    style={{ width: `${Math.min(100, Math.max(0, demUploadProgress))}%` }}
                  />
                </div>
              </div>
            ) : dem ? (
              <div className="bg-emerald-50/70 border border-emerald-200 p-2.5 rounded-xl space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-xs font-bold text-slate-900 truncate">{demFileName || 'DEM Matrisi'}</div>
                    <div className="text-[10px] text-slate-600 font-mono tabular-nums">
                      {dem.width}×{dem.height} px · {effectiveCellSizeM.toFixed(1)} m · {dem.min.toFixed(1)}–{dem.max.toFixed(1)} m
                    </div>
                  </div>
                </div>

                {mergedTileNames.length > 1 && (
                  <div className="bg-white/80 border border-emerald-200/80 rounded-lg px-2 py-1.5 space-y-1">
                    <div className="text-[10px] font-bold text-emerald-900">
                      Birleştirilen Paftalar ({mergedTileNames.length})
                    </div>
                    <div className="text-[10px] text-slate-600 max-h-14 overflow-y-auto leading-snug break-all">
                      {mergedTileNames.join(' · ')}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-1.5">
                  <label className="px-2 py-1 bg-cyan-700 hover:bg-cyan-800 text-white rounded-lg text-[10px] font-bold cursor-pointer flex items-center gap-1 transition-colors">
                    <Plus size={11} />
                    <span>Pafta Ekle</span>
                    <input type="file" multiple accept=".tif,.tiff,.asc" onChange={handleAppendDemInputChange} className="hidden" />
                  </label>
                  <label className="px-2 py-1 bg-white hover:bg-slate-100 text-slate-800 rounded-lg text-[10px] font-bold cursor-pointer border border-slate-300 transition-colors">
                    Değiştir
                    <input type="file" multiple accept=".tif,.tiff,.asc" onChange={handleDemInputChange} className="hidden" />
                  </label>
                  {mergedTileNames.length > 1 && (
                    <button
                      type="button"
                      onClick={handleDownloadMergedGeoTiff}
                      className="px-2 py-1 bg-white hover:bg-emerald-100 text-emerald-900 rounded-lg text-[10px] font-bold cursor-pointer border border-emerald-300 flex items-center gap-1 transition-colors ml-auto"
                      title="Birleştirilmiş DEM verisini tek GeoTIFF olarak indir"
                    >
                      <Download size={10} />
                      <span>Birleşik .tif</span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <label className="flex items-center justify-between gap-2 p-2.5 border border-dashed border-slate-300 rounded-xl hover:bg-slate-100 transition-colors cursor-pointer bg-slate-50">
                <div className="flex items-center gap-2 min-w-0">
                  <Download size={14} className="text-cyan-700 shrink-0" />
                  <div className="min-w-0">
                    <div className="font-bold text-xs text-slate-800 truncate">Bilgisayardan DEM / Pafta Seç</div>
                    <div className="text-[10px] text-slate-500 truncate">Tek veya çoklu .tif, .tiff, .asc (pafta birleştirme)</div>
                  </div>
                </div>
                <span className="px-2.5 py-0.5 bg-cyan-700 text-white rounded-lg text-[10px] font-bold shrink-0">
                  Gözat
                </span>
                <input type="file" multiple accept=".tif,.tiff,.asc" onChange={handleDemInputChange} className="hidden" />
              </label>
            )}

            {demDownsampledNotice && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-2 text-[10px] text-amber-900 leading-snug">
                {demDownsampledNotice}
              </div>
            )}

            {demError && (
              <div className="bg-rose-50 border border-rose-200 rounded-xl p-2 text-[11px] text-rose-900 flex items-start gap-1.5">
                <AlertTriangle size={13} className="text-rose-600 shrink-0 mt-0.5" />
                <span>{demError}</span>
              </div>
            )}

            {/* CRS Dropdown */}
            <div>
              <label className="text-[10px] font-bold text-slate-700 block mb-1">Koordinat Sistemi (CRS):</label>
              <div className="relative">
                <select
                  value={selectedCRS.code}
                  onChange={(e) => {
                    const found = CRS_LIST.find((c) => c.code === e.target.value);
                    if (found) setSelectedCRS(found);
                  }}
                  className="w-full bg-white border border-slate-300 rounded-xl px-2.5 py-1.5 text-xs font-bold text-slate-900 focus:outline-none focus:ring-1 focus:ring-cyan-700 appearance-none cursor-pointer pr-7"
                >
                  <optgroup label="TUREF / TM (3° - Türkiye)">
                    {CRS_LIST.filter((c) => c.code.startsWith('EPSG:525')).map((crs) => (
                      <option key={crs.code} value={crs.code}>
                        {crs.code} - {crs.name}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="ED50 / TM (3° - Türkiye)">
                    {CRS_LIST.filter((c) => (ED50_TM3_CODES as readonly string[]).includes(c.code)).map((crs) => (
                      <option key={crs.code} value={crs.code}>
                        {crs.code} - {crs.name}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="WGS 84 / UTM (6° - Türkiye & Bölgesel)">
                    {CRS_LIST.filter((c) => ['EPSG:32635', 'EPSG:32636', 'EPSG:32637', 'EPSG:32638'].includes(c.code)).map((crs) => (
                      <option key={crs.code} value={crs.code}>
                        {crs.code} - {crs.name}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="ED50 / UTM (6° - Türkiye & Bölgesel)">
                    {CRS_LIST.filter((c) => ['EPSG:23035', 'EPSG:23036', 'EPSG:23037', 'EPSG:23038'].includes(c.code)).map((crs) => (
                      <option key={crs.code} value={crs.code}>
                        {crs.code} - {crs.name}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="Global & Standartlar">
                    {CRS_LIST.filter((c) => ['EPSG:4326', 'EPSG:3857'].includes(c.code)).map((crs) => (
                      <option key={crs.code} value={crs.code}>
                        {crs.code} - {crs.name}
                      </option>
                    ))}
                  </optgroup>
                </select>
                <div className="absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-slate-500">
                  <ChevronDown size={13} />
                </div>
              </div>
            </div>
          </section>

          {/* 3. Hidrolojik Ön İşleme & Dere Ağı */}
          <section className="bg-white rounded-2xl p-3 border border-slate-300 shadow-sm space-y-2.5 shrink-0">
            <div className="pb-1.5 border-b border-slate-200 flex items-center justify-between gap-2">
              <h2 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                <Waves size={14} className="text-cyan-700 shrink-0" />
                <span>3. Hidrolojik Ön İşleme &amp; Dere Ağı</span>
              </h2>
              {preprocessSummary && (
                <span className="text-[10px] font-semibold text-emerald-700">Hazır</span>
              )}
            </div>

            {/* Optional Stream Burning */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 space-y-2">
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={burnEnabled}
                  disabled={!riverKml}
                  onChange={(e) => setBurnEnabled(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-cyan-700 focus:ring-cyan-700"
                />
                <div className="space-y-0.5">
                  <div className="text-[11px] font-bold text-slate-900 flex items-center gap-1">
                    <Flame size={12} className="text-amber-600 shrink-0" />
                    <span>Dere Yakma (Stream Burning)</span>
                  </div>
                  <p className="text-[10px] text-slate-500 leading-snug">
                    {riverKml
                      ? 'Düz ovalarda akış çizgisini yüklü Dere Ekseni boyunca DEM içine kazır.'
                      : 'Aktif etmek için 1. adımdan Dere Ekseni KML yükleyin veya çizin.'}
                  </p>
                </div>
              </label>

              {burnEnabled && riverKml && (
                <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200">
                  <span className="text-[10px] font-bold text-slate-700">Kazıma Derinliği (m):</span>
                  <input
                    type="number"
                    min={0.5}
                    max={25}
                    step={0.5}
                    value={burnDepthM}
                    onChange={(e) => setBurnDepthM(Math.max(0.5, Number(e.target.value) || 3))}
                    className="w-20 bg-white border border-slate-300 rounded-lg px-2 py-1 text-xs font-mono tabular-nums font-bold text-slate-900 text-right"
                  />
                </div>
              )}
            </div>

            <button
              type="button"
              disabled={!dem || isPreprocessing}
              onClick={runPreprocess}
              className="w-full py-2.5 px-3 bg-cyan-700 hover:bg-cyan-800 disabled:bg-slate-300 text-white rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              {isPreprocessing ? (
                <>
                  <RefreshCw size={14} className="animate-spin" />
                  <span>{preprocessStatus || 'Hesaplanıyor...'} %{preprocessProgress}</span>
                </>
              ) : (
                <>
                  <Play size={14} />
                  <span>{preprocessSummary ? 'Ön İşlemeyi Yenile (Fill + D8)' : 'Ön İşlemeyi Başlat (Fill + D8)'}</span>
                </>
              )}
            </button>

            {workerError && (
              <div className="bg-rose-50 border border-rose-200 rounded-xl p-2 text-[11px] text-rose-900 flex items-start gap-1.5">
                <AlertTriangle size={13} className="text-rose-600 shrink-0 mt-0.5" />
                <span>{workerError}</span>
              </div>
            )}

            {preprocessSummary && (
              <div className="space-y-2.5 pt-1">
                <div className="grid grid-cols-2 gap-1.5 text-[10px] font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-xl p-2">
                  <div>
                    <span className="text-slate-500 font-sans block">Doldurulan Çukur</span>
                    <strong className="text-slate-900">{preprocessSummary.sinkCellsFilled.toLocaleString('tr-TR')} hcr</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 font-sans block">Toplam Kara Drenajı</span>
                    <strong className="text-slate-900">{preprocessSummary.totalDrainageAreaKm2.toFixed(2)} km²</strong>
                  </div>
                </div>

                {waterBodies.length > 0 && (
                  <div className="bg-sky-50 border border-sky-200 rounded-xl p-2 text-[10px] space-y-1">
                    <div className="font-bold text-sky-900">
                      Tespit Edilen Su Kütleleri ({waterBodies.length})
                    </div>
                    <div className="space-y-0.5 text-sky-800 font-mono tabular-nums">
                      {waterBodies.slice(0, 4).map((wb) => (
                        <div key={wb.id} className="flex items-center justify-between gap-2">
                          <span className="font-sans truncate">{wb.label}</span>
                          <span className="shrink-0">{wb.areaKm2.toFixed(2)} km²</span>
                        </div>
                      ))}
                      {waterBodies.length > 4 && (
                        <div className="font-sans text-[9px] text-sky-700">
                          +{waterBodies.length - 4} su kütlesi daha
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Logarithmic Stream Threshold Control */}
                <StreamThresholdControl
                  value={streamThresholdCells}
                  onCommit={handleCommitStreamThreshold}
                  effectiveCellSizeM={effectiveCellSizeM}
                  summary={preprocessSummary}
                  mainCount={totalMainStreamCount}
                  tribCount={totalTribStreamCount}
                  rawStreamCount={streamLinesWgs.length}
                  streamTotalFound={streamTotalFound}
                  streamTruncated={streamTruncated}
                  hasWatersheds={watersheds.length > 0}
                />

                {/* Raster Overlay Switch */}
                <div className="space-y-1">
                  <span className="text-[10px] font-bold text-slate-700 block">Altlık Raster Görünümü</span>
                  <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-xl border border-slate-200 text-[10px] font-bold">
                    <button
                      type="button"
                      onClick={() => setRasterOverlayMode('hillshade')}
                      className={`py-1 rounded-lg cursor-pointer transition-colors ${
                        rasterOverlayMode === 'hillshade' ? 'bg-white text-cyan-800 shadow-xs' : 'text-slate-600'
                      }`}
                    >
                      Kabartma
                    </button>
                    <button
                      type="button"
                      onClick={() => setRasterOverlayMode('flowacc')}
                      className={`py-1 rounded-lg cursor-pointer transition-colors ${
                        rasterOverlayMode === 'flowacc' ? 'bg-white text-cyan-800 shadow-xs' : 'text-slate-600'
                      }`}
                    >
                      Akış (Log)
                    </button>
                    <button
                      type="button"
                      onClick={() => setRasterOverlayMode('off')}
                      className={`py-1 rounded-lg cursor-pointer transition-colors ${
                        rasterOverlayMode === 'off' ? 'bg-white text-cyan-800 shadow-xs' : 'text-slate-600'
                      }`}
                    >
                      Kapalı
                    </button>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* 4. Havza Belirleme Modu */}
          <section
            className={`rounded-2xl p-3 border shadow-sm space-y-2.5 shrink-0 ${
              preprocessSummary ? 'bg-white border-slate-300' : 'bg-slate-50 border-slate-200 opacity-65'
            }`}
          >
            <div className="pb-1.5 border-b border-slate-200 flex items-center justify-between gap-2">
              <h2 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                <Layers size={14} className="text-cyan-700 shrink-0" />
                <span>4. Havza Belirleme</span>
              </h2>
              {isDelineating && <RefreshCw size={12} className="animate-spin text-cyan-700" />}
            </div>

            <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-xl border border-slate-200 text-[10px] font-bold">
              <button
                type="button"
                disabled={!preprocessSummary}
                onClick={() => {
                  setBasinMode('watershed');
                  setIsPickingOutletOnMap(false);
                }}
                className={`py-1.5 px-1 rounded-lg cursor-pointer transition-colors ${
                  basinMode === 'watershed' ? 'bg-white text-cyan-800 shadow-xs' : 'text-slate-600'
                }`}
              >
                Nokta Bazlı
              </button>
              <button
                type="button"
                disabled={!preprocessSummary}
                onClick={() => {
                  setBasinMode('stream');
                  setIsPickingOutletOnMap(false);
                  setRightViewTab('map');
                  setMobileTab('map');
                  if (workerRef.current && preprocessSummary && streamSegments.length === 0) {
                    workerRef.current.postMessage({
                      type: 'extract_streams',
                      thresholdCells: streamThresholdCells,
                      includeGlobalStreams: true,
                    });
                  }
                }}
                className={`py-1.5 px-1 rounded-lg cursor-pointer transition-colors ${
                  basinMode === 'stream' ? 'bg-white text-cyan-800 shadow-xs' : 'text-slate-600'
                }`}
              >
                Dere Bazlı
              </button>
              <button
                type="button"
                disabled={!preprocessSummary}
                onClick={() => {
                  setBasinMode('basin');
                  setIsPickingOutletOnMap(false);
                }}
                className={`py-1.5 px-1 rounded-lg cursor-pointer transition-colors ${
                  basinMode === 'basin' ? 'bg-white text-cyan-800 shadow-xs' : 'text-slate-600'
                }`}
              >
                Tüm Saha
              </button>
            </div>

            {basinMode === 'watershed' ? (
              <div className="space-y-2">
                <div className="space-y-1">
                  <span className="text-[10px] font-bold text-slate-700 block">
                    Dere Kenetleme Yarıçapı (Snap Pour Point)
                  </span>
                  <div className="flex flex-wrap gap-1">
                    {SNAP_RADIUS_OPTIONS.map((r) => (
                      <button
                        key={r}
                        type="button"
                        disabled={!preprocessSummary}
                        onClick={() => setSnapRadiusM(r)}
                        className={`px-2 py-1 rounded-lg text-[10px] font-mono tabular-nums font-bold border cursor-pointer ${
                          snapRadiusM === r
                            ? 'bg-cyan-700 text-white border-cyan-700'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                        }`}
                      >
                        {r} m
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={!preprocessSummary || isDelineating}
                  onClick={() => {
                    setVectorDrawMode('none');
                    setIsPickingLocationPoint(false);
                    setIsPickingOutletOnMap((v) => !v);
                    setRightViewTab('map');
                    setMobileTab('map');
                  }}
                  className={`w-full py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer border ${
                    isPickingOutletOnMap
                      ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600'
                      : 'bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white border-slate-900'
                  }`}
                >
                  <Crosshair size={14} />
                  <span>
                    {isPickingOutletOnMap
                      ? 'Haritada Çıkış Noktasına Tıklayın...'
                      : 'Haritadan Çıkış Noktası Seç'}
                  </span>
                </button>

                {sourceWgs && preprocessSummary && (
                  <button
                    type="button"
                    disabled={isDelineating}
                    onClick={() => triggerSingleWatershed(sourceWgs[0], sourceWgs[1])}
                    className="w-full py-1.5 px-3 bg-white hover:bg-slate-100 text-cyan-800 border border-cyan-300 rounded-xl font-bold text-[11px] cursor-pointer"
                  >
                    Yüklü Çıkış Noktası ile Havza Çıkar
                  </button>
                )}
              </div>
            ) : basinMode === 'stream' ? (
              <div className="space-y-2">
                <p className="text-[10px] text-slate-600 leading-snug bg-sky-50 border border-sky-200 rounded-lg p-2">
                  Haritada herhangi bir dere koluna tıklayarak o derenin alt havzasını çıkarabilirsiniz. Birden fazla dere seçip karşılaştırabilirsiniz.
                </p>

                <div className="space-y-1">
                  <span className="text-[10px] font-bold text-slate-700 block">
                    Alt Havza Çıkış Noktası
                  </span>
                  <div className="grid grid-cols-2 gap-1 p-0.5 bg-slate-100 rounded-lg border border-slate-200 text-[10px] font-bold">
                    <button
                      type="button"
                      onClick={() => setStreamTraceMode('outlet')}
                      className={`py-1 rounded-md cursor-pointer transition-colors ${
                        streamTraceMode === 'outlet'
                          ? 'bg-white text-cyan-800 shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      Mansaptan (Tam Kol)
                    </button>
                    <button
                      type="button"
                      onClick={() => setStreamTraceMode('clicked')}
                      className={`py-1 rounded-md cursor-pointer transition-colors ${
                        streamTraceMode === 'clicked'
                          ? 'bg-white text-cyan-800 shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      Tıklanan Kesitten
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between text-[10px] font-bold text-slate-700 pt-0.5">
                  <span>
                    Dereler ({selectedStreamIds.length} seçili / {streamSegments.length})
                  </span>
                  {selectedStreamIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedStreamIds([]);
                        setWatersheds([]);
                        setActiveWatershedId(null);
                      }}
                      className="text-rose-700 hover:text-rose-900 cursor-pointer flex items-center gap-0.5"
                    >
                      <Trash2 size={10} />
                      <span>Temizle</span>
                    </button>
                  )}
                </div>

                {orderedStreamList.length > 0 ? (
                  <div className="space-y-1 max-h-40 overflow-y-auto custom-scrollbar pr-1">
                    {orderedStreamList.map((seg) => {
                      const isSel = selectedStreamIds.includes(seg.id);
                      const matchedWs = watersheds.find((w) => w.id === seg.id);
                      return (
                        <button
                          key={seg.id}
                          type="button"
                          onClick={() => handleToggleStreamSelection(seg)}
                          className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-left text-[10px] cursor-pointer transition-colors ${
                            isSel
                              ? 'bg-cyan-50 border-cyan-500 font-bold text-slate-900'
                              : 'bg-white border-slate-200 hover:bg-slate-50 text-slate-700'
                          }`}
                        >
                          <span className="flex items-center gap-1.5 truncate">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0 border border-white ring-1 ring-slate-300"
                              style={{
                                backgroundColor: matchedWs?.color || (isSel ? '#0284c7' : '#cbd5e1'),
                              }}
                            />
                            <span className="truncate">{seg.label}</span>
                          </span>
                          <span className="font-mono tabular-nums text-[10px] text-slate-600 shrink-0">
                            {seg.areaKm2.toFixed(2)} km² · {Math.round(seg.lengthM)} m
                          </span>
                        </button>
                      );
                    })}
                    {streamSegments.length > 35 && (
                      <div className="text-[9px] text-slate-500 px-1">
                        Listede en büyük 35 dere gösteriliyor; tüm dereler haritadan seçilebilir.
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="text-[10px] text-slate-500 bg-slate-50 border border-dashed border-slate-300 rounded-lg p-2 text-center">
                    Mevcut eşik ile çıkarılmış dere bulunamadı. Yukarıdan dere ağı eşiğini küçültebilirsiniz.
                  </div>
                )}

                {watersheds.length > 1 && (
                  <div className="space-y-1 pt-1 border-t border-slate-200">
                    <span className="text-[10px] font-bold text-slate-700 block">
                      Aktif Alt Havza (Morfometri &amp; Debi)
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {watersheds.map((ws) => (
                        <button
                          key={ws.id}
                          type="button"
                          onClick={() => setActiveWatershedId(ws.id)}
                          className={`px-2 py-1 rounded-lg text-[10px] font-bold border cursor-pointer flex items-center gap-1 ${
                            activeWatershed?.id === ws.id
                              ? 'bg-slate-900 text-white border-slate-900'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                          }`}
                        >
                          <span
                            className="w-2 h-2 rounded-xs shrink-0"
                            style={{ backgroundColor: ws.color }}
                          />
                          <span>{ws.label.replace(' Havzası', '')}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[10px] font-bold text-slate-700">Min. Havza Alanı (km²):</label>
                  <input
                    type="number"
                    min={0.005}
                    step={0.01}
                    value={minBasinAreaKm2}
                    disabled={!preprocessSummary}
                    onChange={(e) => setMinBasinAreaKm2(Math.max(0.001, Number(e.target.value) || 0.05))}
                    className="w-24 bg-white border border-slate-300 rounded-lg px-2 py-1 text-xs font-mono tabular-nums font-bold text-slate-900 text-right"
                  />
                </div>
                <button
                  type="button"
                  disabled={!preprocessSummary || isDelineating}
                  onClick={triggerAllBasins}
                  className="w-full py-2 px-3 bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <Layers size={14} />
                  <span>Tüm Havzaları Çıkar</span>
                </button>

                {watersheds.length > 0 && (
                  <div className="space-y-1 max-h-40 overflow-y-auto custom-scrollbar pr-1">
                    {totalOutletsFound !== null && totalOutletsFound > watersheds.length && (
                      <div className="text-[10px] text-slate-500">
                        En büyük {watersheds.length} / {totalOutletsFound} havza listeleniyor.
                      </div>
                    )}
                    {watersheds.map((ws) => (
                      <button
                        key={ws.id}
                        type="button"
                        onClick={() => setActiveWatershedId(ws.id)}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-left text-[11px] cursor-pointer transition-colors ${
                          activeWatershed?.id === ws.id
                            ? 'bg-cyan-50 border-cyan-500 font-bold text-slate-900'
                            : 'bg-white border-slate-200 hover:bg-slate-50 text-slate-700'
                        }`}
                      >
                        <span className="flex items-center gap-1.5 truncate">
                          <span
                            className="w-2.5 h-2.5 rounded-sm shrink-0"
                            style={{ backgroundColor: ws.color }}
                          />
                          <span className="truncate">{ws.label}</span>
                        </span>
                        <span className="font-mono tabular-nums text-[10px] text-slate-600 shrink-0">
                          {ws.areaKm2.toFixed(3)} km²
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* 5. Morfometri, Debi (Q) & KML Çıktısı */}
          {activeWatershed && (
            <section className="bg-white rounded-2xl p-3 border border-slate-300 shadow-sm space-y-2.5 shrink-0">
              <div className="pb-1.5 border-b border-slate-200 flex items-center justify-between gap-2">
                <h2 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                  <BarChart3 size={14} className="text-cyan-700 shrink-0" />
                  <span>5. Morfometri, Debi &amp; KML</span>
                </h2>
                <button
                  type="button"
                  onClick={() => setRightViewTab('hydrograph')}
                  className="text-[10px] font-bold text-cyan-700 hover:text-cyan-900 cursor-pointer"
                >
                  Hidrografı Aç
                </button>
              </div>

              {activeWatershed.touchesBoundary && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-2 text-[11px] text-amber-900 flex items-start gap-1.5">
                  <AlertTriangle size={13} className="text-amber-700 shrink-0 mt-0.5" />
                  <span>
                    Havza sınırı DEM kenarına ulaşıyor. Gerçek drenaj alanı daha büyük olabilir.
                  </span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-1.5 text-[11px] bg-slate-50 border border-slate-200 rounded-xl p-2.5 font-mono tabular-nums">
                <div>
                  <span className="text-[10px] text-slate-500 font-sans block">Havza Alanı</span>
                  <strong className="text-slate-900">{activeWatershed.areaKm2.toFixed(3)} km²</strong>
                  <span className="block text-[9px] text-slate-500">({activeWatershed.areaHa.toFixed(1)} ha)</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 font-sans block">En Uzun Akış (L)</span>
                  <strong className="text-slate-900">{Math.round(activeWatershed.longestPathM).toLocaleString('tr-TR')} m</strong>
                  <span className="block text-[9px] text-slate-500">ΔH: {activeWatershed.elevationDropM.toFixed(1)} m</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 font-sans block">Ort. Eğim / Talveg</span>
                  <strong className="text-slate-900">%{activeWatershed.meanSlopePct.toFixed(1)}</strong>
                  <span className="block text-[9px] text-slate-500">S: %{activeWatershed.thalwegSlopePct.toFixed(2)}</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 font-sans block">Çıkış Kotu</span>
                  <strong className="text-slate-900">{activeWatershed.pourElevM.toFixed(2)} m</strong>
                  {activeWatershed.snapDistanceM !== undefined && (
                    <span className="block text-[9px] text-slate-500">
                      Snap: {activeWatershed.snapDistanceM.toFixed(1)} m
                    </span>
                  )}
                </div>
              </div>

              {/* Tc Selector */}
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-700 block">Toplanma Süresi (Tc) Formülü:</label>
                <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-xl border border-slate-200 text-[10px] font-bold">
                  <button
                    type="button"
                    onClick={() => setTcMethod('kirpich')}
                    className={`py-1 rounded-lg cursor-pointer ${
                      tcMethod === 'kirpich' ? 'bg-white text-cyan-800 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    Kirpich
                  </button>
                  <button
                    type="button"
                    onClick={() => setTcMethod('giandotti')}
                    className={`py-1 rounded-lg cursor-pointer ${
                      tcMethod === 'giandotti' ? 'bg-white text-cyan-800 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    Giandotti
                  </button>
                  <button
                    type="button"
                    onClick={() => setTcMethod('scs')}
                    className={`py-1 rounded-lg cursor-pointer ${
                      tcMethod === 'scs' ? 'bg-white text-cyan-800 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    SCS Lag
                  </button>
                </div>
                <div className="text-[11px] font-mono tabular-nums text-cyan-800 font-bold text-right">
                  Tc = {formatDurationMinutes(activeTcHours)}
                </div>
              </div>

              {/* Rasyonel & SCS-CN Quick Inputs */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 space-y-2">
                <div className="text-[10px] font-bold text-slate-800 flex items-center justify-between">
                  <span>Rasyonel Yöntem (Q = 0.278·C·i·A)</span>
                  {rationalResult && (
                    <span className="font-mono tabular-nums text-blue-700 text-xs">
                      {rationalResult.peakFlowM3s.toFixed(2)} m³/s
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <div>
                    <label className="text-[9px] text-slate-500 block">Akış Katsayısı (C)</label>
                    <input
                      type="number"
                      min={0.05}
                      max={1.0}
                      step={0.05}
                      value={rationalC}
                      onChange={(e) => setRationalC(Number(e.target.value) || 0.45)}
                      className="w-full bg-white border border-slate-300 rounded-lg px-2 py-1 text-xs font-mono tabular-nums font-bold"
                    />
                  </div>
                  <div>
                    <label className="text-[9px] text-slate-500 block">Şiddet i (mm/sa)</label>
                    <input
                      type="number"
                      min={1}
                      step={1}
                      value={rationalIntensityMmH}
                      onChange={(e) => setRationalIntensityMmH(Number(e.target.value) || 45)}
                      className="w-full bg-white border border-slate-300 rounded-lg px-2 py-1 text-xs font-mono tabular-nums font-bold"
                    />
                  </div>
                </div>
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 space-y-2">
                <div className="text-[10px] font-bold text-slate-800 flex items-center justify-between">
                  <span>SCS-CN Sentetik Hidrograf</span>
                  {scsResult && (
                    <span className="font-mono tabular-nums text-emerald-700 text-xs">
                      Qp = {scsResult.peakFlowM3s.toFixed(2)} m³/s
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <div>
                    <label className="text-[9px] text-slate-500 block">Eğri No (CN)</label>
                    <input
                      type="number"
                      min={30}
                      max={98}
                      step={1}
                      value={scsCn}
                      onChange={(e) => setScsCn(Math.min(98, Math.max(30, Number(e.target.value) || 75)))}
                      className="w-full bg-white border border-slate-300 rounded-lg px-1.5 py-1 text-xs font-mono tabular-nums font-bold"
                    />
                  </div>
                  <div>
                    <label className="text-[9px] text-slate-500 block">Yağış P (mm)</label>
                    <input
                      type="number"
                      min={1}
                      step={5}
                      value={scsRainfallMm}
                      onChange={(e) => setScsRainfallMm(Math.max(0, Number(e.target.value) || 0))}
                      className="w-full bg-white border border-slate-300 rounded-lg px-1.5 py-1 text-xs font-mono tabular-nums font-bold"
                    />
                  </div>
                  <div>
                    <label className="text-[9px] text-slate-500 block">Süre D (sa)</label>
                    <input
                      type="number"
                      min={0.25}
                      step={0.25}
                      value={scsDurationHours}
                      onChange={(e) => setScsDurationHours(Math.max(0.25, Number(e.target.value) || 2))}
                      className="w-full bg-white border border-slate-300 rounded-lg px-1.5 py-1 text-xs font-mono tabular-nums font-bold"
                    />
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={handleExportKml}
                className="w-full py-2.5 px-3 bg-cyan-700 hover:bg-cyan-800 text-white rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <Download size={14} />
                <span>KML İndir (Havza + Dere + Debi)</span>
              </button>
            </section>
          )}

          {/* 6. Baraj / Sed & Rezervuar Simülasyonu */}
          {activeWatershed && (
            <section className="bg-white rounded-2xl p-3 border border-slate-300 shadow-sm space-y-2.5 shrink-0">
              <div className="pb-1.5 border-b border-slate-200 flex items-center justify-between gap-2">
                <h2 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                  <Mountain size={14} className="text-amber-600 shrink-0" />
                  <span>6. Baraj Sed &amp; Rezervuar</span>
                </h2>
                {activeDamReservoir && (
                  <button
                    type="button"
                    onClick={() => setDamReservoir(null)}
                    className="text-[10px] font-bold text-rose-700 hover:text-rose-900 cursor-pointer flex items-center gap-0.5"
                    title="Rezervuar simülasyonunu temizle"
                  >
                    <Trash2 size={10} />
                    <span>Temizle</span>
                  </button>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[10px] font-bold text-slate-700">Sed Yüksekliği (H)</label>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min={1}
                      max={300}
                      step={1}
                      value={damHeightM}
                      onChange={(e) =>
                        setDamHeightM(Math.max(1, Math.min(300, Number(e.target.value) || 20)))
                      }
                      className="w-16 bg-white border border-slate-300 rounded-lg px-1.5 py-0.5 text-xs font-mono tabular-nums font-bold text-right text-slate-900"
                    />
                    <span className="text-[10px] font-mono text-slate-600">m</span>
                  </div>
                </div>
                <input
                  type="range"
                  min={2}
                  max={Math.max(
                    60,
                    Math.min(200, Math.round(activeWatershed.maxElevM - activeWatershed.pourElevM))
                  )}
                  step={1}
                  value={Math.min(
                    damHeightM,
                    Math.max(
                      60,
                      Math.min(200, Math.round(activeWatershed.maxElevM - activeWatershed.pourElevM))
                    )
                  )}
                  onChange={(e) => setDamHeightM(Number(e.target.value))}
                  className="w-full h-1.5 bg-slate-200 rounded-full appearance-none cursor-pointer accent-amber-600"
                />
                <div className="flex items-center justify-between gap-1">
                  {[10, 20, 35, 50].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      disabled={isSimulatingReservoir}
                      onClick={() => handleSimulateReservoir(preset)}
                      className={`flex-1 py-1 rounded-lg text-[10px] font-mono tabular-nums font-bold border cursor-pointer transition-colors ${
                        Math.round(damHeightM) === preset
                          ? 'bg-amber-600 text-white border-amber-600'
                          : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-amber-50'
                      }`}
                    >
                      {preset} m
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                disabled={isSimulatingReservoir || !preprocessSummary}
                onClick={() => handleSimulateReservoir()}
                className="w-full py-2 px-3 bg-amber-600 hover:bg-amber-700 disabled:bg-slate-300 text-white rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                {isSimulatingReservoir ? (
                  <>
                    <RefreshCw size={13} className="animate-spin" />
                    <span>Rezervuar Hesaplanıyor...</span>
                  </>
                ) : (
                  <>
                    <Waves size={13} />
                    <span>
                      {activeDamReservoir
                        ? `Rezervuarı Güncelle (${damHeightM} m)`
                        : `Sed İnşa Et & Hesapla (${damHeightM} m)`}
                    </span>
                  </>
                )}
              </button>

              {activeDamReservoir && (
                <div className="space-y-2 pt-0.5">
                  <div className="grid grid-cols-2 gap-1.5 text-[10px] bg-sky-50/70 border border-sky-200 rounded-xl p-2 font-mono tabular-nums">
                    <div>
                      <span className="font-sans text-slate-500 block">Depolama Hacmi</span>
                      <strong className="text-sky-900 text-xs">
                        {activeDamReservoir.volumeMillionM3.toFixed(3)} hm³
                      </strong>
                      <span className="block text-[9px] text-slate-500">
                        {Math.round(activeDamReservoir.volumeM3).toLocaleString('tr-TR')} m³
                      </span>
                    </div>
                    <div>
                      <span className="font-sans text-slate-500 block">Göl Yüzey Alanı</span>
                      <strong className="text-sky-900 text-xs">
                        {activeDamReservoir.surfaceAreaHa.toFixed(2)} ha
                      </strong>
                      <span className="block text-[9px] text-slate-500">
                        {activeDamReservoir.surfaceAreaKm2.toFixed(4)} km²
                      </span>
                    </div>
                    <div>
                      <span className="font-sans text-slate-500 block">Kret Kotu / Boyu</span>
                      <strong className="text-slate-900">
                        {activeDamReservoir.crestElevM.toFixed(1)} m
                      </strong>
                      <span className="block text-[9px] text-slate-500">
                        L={Math.round(activeDamReservoir.damLengthM)} m
                      </span>
                    </div>
                    <div>
                      <span className="font-sans text-slate-500 block">Maks / Ort Der.</span>
                      <strong className="text-slate-900">
                        {activeDamReservoir.maxDepthM.toFixed(1)} / {activeDamReservoir.meanDepthM.toFixed(1)} m
                      </strong>
                      <span className="block text-[9px] text-slate-500">
                        Göl: {Math.round(activeDamReservoir.reservoirLengthM)} m
                      </span>
                    </div>
                  </div>

                  {scsResult && scsResult.runoffVolumeM3 > 0 && activeDamReservoir.volumeM3 > 0 && (
                    <div className="text-[10px] text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 leading-snug">
                      SCS tasarım yağışı hacmine göre yaklaşık{' '}
                      <strong className="font-mono tabular-nums text-slate-900">
                        {(activeDamReservoir.volumeM3 / scsResult.runoffVolumeM3).toFixed(1)}
                      </strong>{' '}
                      taşkın olayında dolar.
                    </div>
                  )}

                  {!activeDamReservoir.abutsClosed && (
                    <div className="bg-amber-50 border border-amber-200 rounded-lg p-2 text-[10px] text-amber-900 flex items-start gap-1.5 leading-snug">
                      <AlertTriangle size={12} className="text-amber-700 shrink-0 mt-0.5" />
                      <span>
                        Sed ekseni uçlarından en az biri vadi yamacında kret kotuna ulaşamadı.
                      </span>
                    </div>
                  )}

                  {activeDamReservoir.hasRimSpillRisk &&
                    activeDamReservoir.rimSpillElevM !== undefined && (
                      <div className="bg-rose-50 border border-rose-200 rounded-lg p-2 text-[10px] text-rose-900 flex items-start gap-1.5 leading-snug">
                        <AlertTriangle size={12} className="text-rose-700 shrink-0 mt-0.5" />
                        <div className="space-y-0.5">
                          <div>
                            Havza kenarında{' '}
                            <strong className="font-mono tabular-nums">
                              {activeDamReservoir.rimSpillElevM.toFixed(1)} m
                            </strong>{' '}
                            kotunda yan gedik taşma riski tespit edildi.
                          </div>
                          {activeDamReservoir.maxSafeHeightM !== undefined && (
                            <div className="text-rose-800">
                              Maks. güvenli sed yüksekliği:{' '}
                              <strong className="font-mono tabular-nums">
                                ~{activeDamReservoir.maxSafeHeightM.toFixed(1)} m
                              </strong>
                            </div>
                          )}
                          {activeDamReservoir.usedContainedFallback && (
                            <div className="text-[9px] text-rose-700/90">
                              Su sınırı aşacağından hacim ve alan havza içi tutulan göle göre
                              hesaplandı.
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setRightViewTab('3d');
                        setMobileTab('map');
                      }}
                      className="py-1.5 px-2 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-[10px] font-bold flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <Box size={11} />
                      <span>3B İncele</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRightViewTab('hydrograph');
                        setMobileTab('map');
                      }}
                      className="py-1.5 px-2 bg-white hover:bg-slate-100 text-cyan-800 border border-cyan-300 rounded-lg text-[10px] font-bold flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <BarChart3 size={11} />
                      <span>Depolama Eğrisi</span>
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}
        </div>

        {/* RIGHT VIEWPORT: MAP & HYDROGRAPH */}
        <div
          className={`lg:col-span-9 bg-white rounded-2xl p-2 sm:p-2.5 border border-slate-300 shadow-sm relative overflow-hidden flex flex-col h-full min-h-0 ${
            mobileTab === 'map' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          {/* Top Bar inside Right Viewport */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 mb-2 border-b border-slate-200 shrink-0">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl border border-slate-200 text-xs font-bold">
              <button
                type="button"
                onClick={() => setRightViewTab('map')}
                className={`px-3 py-1 rounded-lg flex items-center gap-1.5 cursor-pointer transition-colors ${
                  rightViewTab === 'map' ? 'bg-white text-cyan-800 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <MapIcon size={13} />
                <span>Harita Görünümü</span>
              </button>
              <button
                type="button"
                onClick={() => setRightViewTab('3d')}
                className={`px-3 py-1 rounded-lg flex items-center gap-1.5 cursor-pointer transition-colors ${
                  rightViewTab === '3d' ? 'bg-white text-cyan-800 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Box size={13} />
                <span>3B Arazi</span>
              </button>
              <button
                type="button"
                onClick={() => setRightViewTab('hydrograph')}
                className={`px-3 py-1 rounded-lg flex items-center gap-1.5 cursor-pointer transition-colors ${
                  rightViewTab === 'hydrograph' ? 'bg-white text-cyan-800 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <BarChart3 size={13} />
                <span>Morfometri &amp; Debi Hidrografı</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              {activeWatershed && (
                <div className="hidden sm:flex items-center gap-3 text-xs font-mono tabular-nums text-slate-700 bg-slate-50 border border-slate-200 rounded-xl px-3 py-1">
                  <span>
                    <strong className="text-slate-900">{activeWatershed.areaKm2.toFixed(3)}</strong> km²
                  </span>
                  <span className="text-slate-300">·</span>
                  <span>
                    L=<strong className="text-slate-900">{Math.round(activeWatershed.longestPathM)}</strong> m
                  </span>
                  {scsResult && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span>
                        Qp=<strong className="text-emerald-700">{scsResult.peakFlowM3s.toFixed(2)}</strong> m³/s
                      </span>
                    </>
                  )}
                </div>
              )}

              {(watersheds.length > 0 || streamLinesWgs.length > 0 || waterBodies.length > 0) && (
                <button
                  type="button"
                  onClick={handleExportKml}
                  className="px-3 py-1.5 bg-cyan-700 hover:bg-cyan-800 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Download size={13} />
                  <span>KML İndir</span>
                </button>
              )}

              {rightViewTab === 'map' && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setShowBasemapMenu((v) => !v)}
                    className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Globe size={13} className="text-cyan-700" />
                    <span className="hidden sm:inline">{currentBasemap.label}</span>
                    <ChevronDown size={12} />
                  </button>

                  {showBasemapMenu && (
                    <div className="absolute right-0 mt-1 w-48 bg-white border border-slate-300 rounded-xl shadow-xl py-1 z-[1200]">
                      {BASEMAP_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setActiveBasemap(opt.id);
                            setShowBasemapMenu(false);
                          }}
                          className={`w-full text-left px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                            activeBasemap === opt.id
                              ? 'bg-cyan-50 text-cyan-800 font-bold'
                              : 'text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* RIGHT CONTENT AREA */}
          {rightViewTab === 'map' ? (
            <div className="flex-1 w-full h-full min-h-0 rounded-xl overflow-hidden relative border border-slate-200">
              {vectorDrawMode !== 'none' && (
                <VectorDrawToolbar
                  mode={vectorDrawMode}
                  pointCount={draftDrawCoords.length}
                  metricText={drawMetricText}
                  canComplete={
                    vectorDrawMode === 'area' ? draftDrawCoords.length >= 3 : draftDrawCoords.length >= 2
                  }
                  onUndo={() => setDraftDrawCoords((prev) => prev.slice(0, -1))}
                  onClear={() => setDraftDrawCoords([])}
                  onComplete={handleCompleteVectorDraw}
                  onCancel={() => {
                    setVectorDrawMode('none');
                    setDraftDrawCoords([]);
                  }}
                />
              )}

              {(isPickingOutletOnMap || isPickingLocationPoint) && vectorDrawMode === 'none' && (
                <div className="absolute top-2.5 left-2.5 z-[1150] bg-slate-900/90 text-white px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 border border-slate-700 shadow-lg">
                  <Crosshair size={14} className="text-emerald-400 shrink-0" />
                  <span>
                    {isPickingLocationPoint
                      ? 'Haritada çıkış / konum noktasına tıklayın.'
                      : `Haritada çıkış noktasına tıklayın (Snap: ${snapRadiusM} m).`}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setIsPickingLocationPoint(false);
                      setIsPickingOutletOnMap(false);
                    }}
                    className="ml-2 px-2 py-0.5 rounded bg-white/15 hover:bg-white/25 text-[11px] cursor-pointer"
                  >
                    Vazgeç
                  </button>
                </div>
              )}

              {basinMode === 'stream' &&
                preprocessSummary &&
                !isPickingOutletOnMap &&
                !isPickingLocationPoint &&
                vectorDrawMode === 'none' && (
                  <div className="absolute top-2.5 left-2.5 z-[1150] bg-slate-900/90 text-white px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 border border-slate-700 shadow-lg">
                    <Waves size={14} className="text-sky-400 shrink-0" />
                    <span>
                      Dere Bazlı Mod: Alt havzasını çıkarmak için bir dere koluna tıklayın
                      {selectedStreamIds.length > 0 ? ` (${selectedStreamIds.length} seçili)` : ''}.
                    </span>
                  </div>
                )}

              <MapContainer
                center={[39.0, 35.0]}
                zoom={6}
                maxZoom={22}
                preferCanvas={true}
                className="w-full h-full z-0"
              >
                <TileLayer
                  key={currentBasemap.id}
                  url={currentBasemap.url}
                  attribution={currentBasemap.attribution}
                  subdomains={currentBasemap.subdomains ?? ['a', 'b', 'c']}
                  maxNativeZoom={currentBasemap.maxNativeZoom}
                  maxZoom={22}
                  keepBuffer={6}
                  updateWhenIdle={false}
                />

                <MapResizeSync />
                {effectiveMapBounds && <MapAutoCenter bounds={effectiveMapBounds} />}

                <MapClickHandler onMapClick={handleMapClick} />

                <VectorDrawLayer
                  mode={vectorDrawMode}
                  draftCoords={draftDrawCoords}
                  onAddPoint={(pt) => setDraftDrawCoords((prev) => [...prev, pt])}
                  onCompletePolygon={handleCompleteVectorDraw}
                />

                {/* Raster Overlay (Hillshade or Flow Accumulation Log) */}
                {wgs84Bounds && rasterOverlayMode === 'hillshade' && hillshadeImage && (
                  <ImageOverlay url={hillshadeImage} bounds={wgs84Bounds} opacity={0.48} />
                )}
                {wgs84Bounds && rasterOverlayMode === 'flowacc' && flowAccImage && (
                  <ImageOverlay url={flowAccImage} bounds={wgs84Bounds} opacity={0.78} />
                )}

                {/* DEM Outer Boundary (hidden once watershed is delineated so map stays clean) */}
                {!activeWatershed &&
                  demBoundaryWgs &&
                  demBoundaryWgs.map((ring, idx) => (
                    <Polyline
                      key={`dem-bnd-${idx}`}
                      positions={ring.map(([lon, lat]) => [lat, lon] as [number, number])}
                      pathOptions={{ color: '#64748b', weight: 1.5, dashArray: '5, 5' }}
                      interactive={false}
                    />
                  ))}

                {/* Study Area Polygon */}
                {areaKml && areaKml.coords.length >= 3 && (
                  <Polygon
                    positions={areaKml.coords}
                    pathOptions={{
                      color: '#10b981',
                      fillColor: '#10b981',
                      fillOpacity: activeWatershed ? 0.04 : 0.08,
                      weight: 2,
                      dashArray: '6, 4',
                    }}
                    interactive={false}
                  />
                )}

                {/* Stream Burning Input Polyline (only visible when no watershed or burn enabled before trace) */}
                {!activeWatershed && riverKml && riverKml.coords.length >= 2 && (
                  <Polyline
                    positions={riverKml.coords}
                    pathOptions={{
                      color: burnEnabled ? '#f59e0b' : '#6366f1',
                      weight: 2.5,
                      dashArray: '4, 4',
                    }}
                    interactive={false}
                  />
                )}

                {/* Global D8 Stream Network (non-interactive preview before delineation; clickable layer is rendered above polygons in Dere Bazlı mode) */}
                {!activeWatershed &&
                  basinMode !== 'stream' &&
                  streamLinesWgs.map((line, idx) => (
                    <Polyline
                      key={`stream-${idx}`}
                      positions={line}
                      pathOptions={{ color: '#0284c7', weight: 2.2, opacity: 0.9 }}
                      interactive={false}
                    />
                  ))}

                {/* Detected Sea & Large Lake Water Bodies */}
                {waterBodies.map((wb) =>
                  wb.polygonsWgs.map((ring, rIdx) => (
                    <Polygon
                      key={`wb-${wb.id}-${rIdx}`}
                      positions={ring}
                      interactive={vectorDrawMode === 'none'}
                      pathOptions={{
                        color: wb.kind === 'sea' ? '#0369a1' : '#0891b2',
                        fillColor: wb.kind === 'sea' ? '#0284c7' : '#06b6d4',
                        fillOpacity: wb.kind === 'sea' ? 0.34 : 0.22,
                        weight: wb.kind === 'sea' ? 1.8 : 1.5,
                      }}
                    >
                      <Tooltip sticky>
                        <div className="text-xs font-sans">
                          <div className="font-bold text-sky-900">{wb.label}</div>
                          <div className="font-mono tabular-nums text-slate-700">
                            {wb.areaKm2.toFixed(2)} km² · Ort. Kot: {wb.meanElevM.toFixed(1)} m
                          </div>
                        </div>
                      </Tooltip>
                    </Polygon>
                  ))
                )}

                {/* All Delineated Watershed Boundaries */}
                {watersheds.map((ws) => {
                  const isSelected = ws.id === activeWatershed?.id;
                  const canSelect =
                    basinMode !== 'stream' &&
                    vectorDrawMode === 'none' &&
                    !isPickingLocationPoint &&
                    !isPickingOutletOnMap;
                  return ws.polygonsWgs.map((ring, rIdx) => (
                    <Polygon
                      key={`ws-${ws.id}-${rIdx}`}
                      positions={ring}
                      interactive={canSelect}
                      eventHandlers={
                        canSelect
                          ? {
                              click: () => setActiveWatershedId(ws.id),
                            }
                          : undefined
                      }
                      pathOptions={{
                        color: ws.color || '#10b981',
                        fillColor: ws.color || '#10b981',
                        fillOpacity: isSelected ? 0.22 : 0.11,
                        weight: isSelected ? 3.2 : 1.8,
                        opacity: isSelected ? 1 : 0.85,
                      }}
                    >
                      <Tooltip sticky>
                        <div className="text-xs font-sans">
                          <div className="font-bold">
                            {ws.label}
                            {isSelected && watersheds.length > 1 ? ' (Seçili)' : ''}
                          </div>
                          <div className="font-mono tabular-nums">
                            {ws.areaKm2.toFixed(3)} km² · Kot:{' '}
                            {ws.minElevM.toFixed(0)}–{ws.maxElevM.toFixed(0)} m
                          </div>
                        </div>
                      </Tooltip>
                    </Polygon>
                  ));
                })}

                {/* Tributary Streams (Yan Dereler) across All Watersheds — Amber/Gold */}
                {basinMode !== 'stream' &&
                  watersheds.map((ws) => {
                  const isSelected = ws.id === activeWatershed?.id;
                  const attachTooltips = totalTribStreamCount <= 350;
                  return ws.tributaryStreamsWgs?.map((line, idx) => (
                    <React.Fragment key={`trib-${ws.id}-${idx}`}>
                      <Polyline
                        positions={line}
                        pathOptions={{
                          color: '#0f172a',
                          weight: isSelected ? 4.5 : 3.4,
                          opacity: isSelected ? 0.45 : 0.3,
                        }}
                        interactive={false}
                      />
                      <Polyline
                        positions={line}
                        interactive={attachTooltips}
                        pathOptions={{
                          color: '#f59e0b',
                          weight: isSelected ? 2.6 : 2.0,
                          opacity: isSelected ? 0.95 : 0.82,
                        }}
                      >
                        {attachTooltips && (
                          <Tooltip sticky>
                            <span className="text-xs font-semibold">
                              Yan Dere #{idx + 1}
                              {watersheds.length > 1 ? ` (${ws.label})` : ''}
                            </span>
                          </Tooltip>
                        )}
                      </Polyline>
                    </React.Fragment>
                  ));
                })}

                {/* Main Stem Streams (Ana Dere) across All Watersheds — Cobalt Blue with White Halo */}
                {basinMode !== 'stream' &&
                  watersheds.map((ws) => {
                  const isSelected = ws.id === activeWatershed?.id;
                  return ws.mainStreamsWgs?.map((line, idx) => (
                    <React.Fragment key={`main-${ws.id}-${idx}`}>
                      <Polyline
                        positions={line}
                        pathOptions={{
                          color: '#ffffff',
                          weight: isSelected ? 6.5 : 5,
                          opacity: isSelected ? 0.85 : 0.72,
                        }}
                        interactive={false}
                      />
                      <Polyline
                        positions={line}
                        pathOptions={{
                          color: '#2563eb',
                          weight: isSelected ? 4 : 3.1,
                          opacity: isSelected ? 1 : 0.88,
                        }}
                      >
                        <Tooltip sticky>
                          <span className="text-xs font-bold text-blue-800">
                            Ana Dere{watersheds.length > 1 ? ` (${ws.label})` : ''}
                          </span>
                        </Tooltip>
                      </Polyline>
                    </React.Fragment>
                  ));
                })}

                {/* Interactive Clickable Stream Network (rendered on top of polygons in Dere Bazlı mode) */}
                {basinMode === 'stream' &&
                  streamSegments.map((seg) => {
                    const isSelected = selectedStreamIds.includes(seg.id);
                    const matchedWs = watersheds.find((w) => w.id === seg.id);
                    const canClickStream = vectorDrawMode === 'none' && !isPickingLocationPoint;
                    const attachTooltips = canClickStream && streamSegments.length <= 350;
                    return (
                      <React.Fragment key={`seg-${seg.id}`}>
                        {isSelected && (
                          <Polyline
                            positions={seg.lineWgs}
                            pathOptions={{
                              color: '#ffffff',
                              weight: 7,
                              opacity: 0.92,
                            }}
                            interactive={false}
                          />
                        )}
                        <Polyline
                          positions={seg.lineWgs}
                          interactive={canClickStream}
                          eventHandlers={
                            canClickStream
                              ? {
                                  click: (e) => {
                                    L.DomEvent.stopPropagation(e);
                                    handleToggleStreamSelection(seg, e.latlng);
                                  },
                                }
                              : undefined
                          }
                          pathOptions={{
                            color: isSelected ? matchedWs?.color || '#0284c7' : '#0284c7',
                            weight: isSelected ? 4.4 : 3.0,
                            opacity: isSelected ? 1 : 0.85,
                          }}
                        >
                          {attachTooltips && (
                            <Tooltip sticky>
                              <div className="text-xs font-sans">
                                <div className="font-bold text-sky-900">
                                  {seg.label}
                                  {isSelected ? ' (Seçili)' : ''}
                                </div>
                                <div className="font-mono tabular-nums text-slate-700">
                                  ~{seg.areaKm2.toFixed(2)} km² · {Math.round(seg.lengthM)} m
                                </div>
                                <div className="text-[10px] text-slate-500">
                                  {streamTraceMode === 'clicked'
                                    ? 'Tıklanan kesitten havza çıkar'
                                    : isSelected
                                      ? 'Kaldırmak için tıklayın'
                                      : 'Alt havzasını çıkarmak için tıklayın'}
                                </div>
                              </div>
                            </Tooltip>
                          )}
                        </Polyline>
                      </React.Fragment>
                    );
                  })}

                {/* Optional Longest Flow Path of Active Watershed */}
                {showLongestPath && activeWatershed && activeWatershed.longestPathWgs.length >= 2 && (
                  <Polyline
                    positions={activeWatershed.longestPathWgs}
                    pathOptions={{ color: '#db2777', weight: 2.8, dashArray: '6, 5', opacity: 0.95 }}
                    interactive={false}
                  >
                    <Tooltip sticky>
                      <span className="text-xs font-mono">
                        En Uzun Akış Yolu: {Math.round(activeWatershed.longestPathM)} m
                      </span>
                    </Tooltip>
                  </Polyline>
                )}

                {/* Simulated Dam Reservoir Lake & Dam Axis Wall */}
                {activeDamReservoir &&
                  activeDamReservoir.polygonsWgs.map((ring, rIdx) => (
                    <Polygon
                      key={`dam-res-${rIdx}`}
                      positions={ring}
                      pathOptions={{
                        color: '#0369a1',
                        fillColor: '#0284c7',
                        fillOpacity: 0.56,
                        weight: 2,
                      }}
                    >
                      <Tooltip sticky>
                        <div className="text-xs font-sans">
                          <div className="font-bold text-sky-900">
                            Baraj Rezervuarı (H={activeDamReservoir.damHeightM.toFixed(1)} m)
                          </div>
                          <div className="font-mono tabular-nums text-slate-700">
                            {activeDamReservoir.volumeMillionM3.toFixed(3)} hm³ ·{' '}
                            {activeDamReservoir.surfaceAreaHa.toFixed(2)} ha · Kret:{' '}
                            {activeDamReservoir.crestElevM.toFixed(1)} m
                          </div>
                        </div>
                      </Tooltip>
                    </Polygon>
                  ))}

                {activeDamReservoir && activeDamReservoir.damAxisWgs.length >= 2 && (
                  <>
                    <Polyline
                      positions={activeDamReservoir.damAxisWgs}
                      pathOptions={{ color: '#0f172a', weight: 10, opacity: 0.9, lineCap: 'butt' }}
                      interactive={false}
                    />
                    <Polyline
                      positions={activeDamReservoir.damAxisWgs}
                      pathOptions={{ color: '#f59e0b', weight: 5, opacity: 1, lineCap: 'butt' }}
                    >
                      <Tooltip sticky>
                        <div className="text-xs font-sans">
                          <div className="font-bold text-amber-900">Baraj Sed Ekseni</div>
                          <div className="font-mono tabular-nums text-slate-700">
                            H={activeDamReservoir.damHeightM.toFixed(1)} m · Kret:{' '}
                            {activeDamReservoir.crestElevM.toFixed(1)} m · Boy:{' '}
                            {Math.round(activeDamReservoir.damLengthM)} m
                          </div>
                        </div>
                      </Tooltip>
                    </Polyline>
                  </>
                )}

                {activeDamReservoir?.hasRimSpillRisk && activeDamReservoir.spillPointWgs && (
                  <CircleMarker
                    center={activeDamReservoir.spillPointWgs}
                    radius={6}
                    pathOptions={{
                      color: '#ffffff',
                      fillColor: '#e11d48',
                      fillOpacity: 0.95,
                      weight: 2,
                    }}
                  >
                    <Tooltip direction="top">
                      <span className="text-[11px] font-semibold text-rose-800">
                        Gedik / Yan Taşma Noktası ({activeDamReservoir.rimSpillElevM?.toFixed(1)} m)
                      </span>
                    </Tooltip>
                  </CircleMarker>
                )}

                {/* Selected raw location point */}
                {sourceWgs && (
                  <CircleMarker
                    center={sourceWgs}
                    radius={5}
                    pathOptions={{
                      color: '#ffffff',
                      fillColor: '#64748b',
                      fillOpacity: 0.9,
                      weight: 2,
                    }}
                  >
                    <Tooltip direction="top">
                      <span className="text-[11px] font-semibold">Seçilen Ham Nokta</span>
                    </Tooltip>
                  </CircleMarker>
                )}

                {/* Snapped Pour Points across All Watersheds */}
                {watersheds.map((ws) => {
                  const isSelected = ws.id === activeWatershed?.id;
                  const canSelect =
                    vectorDrawMode === 'none' && !isPickingLocationPoint && !isPickingOutletOnMap;
                  return (
                    <CircleMarker
                      key={`pour-${ws.id}`}
                      center={ws.pourPointWgs}
                      radius={isSelected ? 7 : 5}
                      interactive={canSelect}
                      eventHandlers={
                        canSelect
                          ? {
                              click: () => setActiveWatershedId(ws.id),
                            }
                          : undefined
                      }
                      pathOptions={{
                        color: '#ffffff',
                        fillColor: isSelected ? '#dc2626' : '#ea580c',
                        fillOpacity: isSelected ? 1 : 0.85,
                        weight: 2,
                      }}
                    >
                      <Tooltip direction="top">
                        <div className="text-[11px]">
                          <div className="font-bold">Çıkış Noktası ({ws.label})</div>
                          <div className="font-mono tabular-nums">
                            Kot: {ws.pourElevM.toFixed(2)} m
                            {ws.snapDistanceM !== undefined
                              ? ` · Snap: ${ws.snapDistanceM.toFixed(1)} m`
                              : ''}
                          </div>
                        </div>
                      </Tooltip>
                    </CircleMarker>
                  );
                })}
              </MapContainer>

              {/* Map Legend Overlay for Delineated Watersheds & Water Bodies */}
              {(watersheds.length > 0 || waterBodies.length > 0) && (
                <div className="absolute bottom-3 left-3 z-[1050] bg-white/95 backdrop-blur-sm border border-slate-300 rounded-xl shadow-lg px-3 py-2 text-[11px] space-y-1.5 max-w-[235px]">
                  <div className="font-bold text-slate-900 border-b border-slate-200 pb-1">
                    Harita Lejantı
                  </div>
                  {watersheds.length > 0 && (
                    <>
                      <div className="flex items-center gap-2">
                        <span className="w-4 h-2.5 rounded-xs border-2 border-emerald-500 bg-emerald-500/20 shrink-0" />
                        <span className="text-slate-800 font-medium">
                          {watersheds.length > 1
                            ? `Havza Sınırları (${watersheds.length})`
                            : 'Havza Sınırı'}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="w-4 h-1.5 rounded-full bg-blue-600 ring-1 ring-slate-300 shrink-0" />
                        <span className="text-slate-900 font-semibold">Ana Dere</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="w-4 h-1 rounded-full bg-amber-500 shrink-0" />
                        <span className="text-slate-800 font-medium">
                          Yan Dereler (
                          {watersheds.reduce(
                            (sum, w) => sum + (w.tributaryStreamsWgs?.length ?? 0),
                            0
                          )}
                          )
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-full bg-red-600 border border-white ring-1 ring-slate-300 ml-0.5 mr-1 shrink-0" />
                        <span className="text-slate-800 font-medium">
                          {watersheds.length > 1 ? 'Çıkış Noktaları' : 'Çıkış Noktası'}
                        </span>
                      </div>
                    </>
                  )}
                  {waterBodies.length > 0 && (
                    <div className="flex items-center gap-2">
                      <span className="w-4 h-2.5 rounded-xs border-2 border-sky-700 bg-sky-500/35 shrink-0" />
                      <span className="text-slate-800 font-medium">
                        Deniz / Göl ({waterBodies.length})
                      </span>
                    </div>
                  )}
                  {activeDamReservoir && (
                    <>
                      <div className="flex items-center gap-2">
                        <span className="w-4 h-2.5 rounded-xs border-2 border-sky-700 bg-sky-600/60 shrink-0" />
                        <span className="text-slate-900 font-semibold">
                          Rezervuar ({activeDamReservoir.volumeMillionM3.toFixed(2)} hm³)
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="w-4 h-1.5 bg-amber-500 border-y border-slate-900 shrink-0" />
                        <span className="text-slate-800 font-medium">
                          Sed Ekseni ({activeDamReservoir.damHeightM.toFixed(0)} m)
                        </span>
                      </div>
                    </>
                  )}
                  {activeWatershed && (
                    <label className="flex items-center gap-1.5 pt-1 border-t border-slate-200 cursor-pointer text-[10px] text-slate-600">
                      <input
                        type="checkbox"
                        checked={showLongestPath}
                        onChange={(e) => setShowLongestPath(e.target.checked)}
                        className="rounded border-slate-300 text-pink-600 focus:ring-pink-500"
                      />
                      <span>En Uzun Akış Yolunu Göster</span>
                    </label>
                  )}
                </div>
              )}
            </div>
          ) : rightViewTab === '3d' ? (
            <div className="flex-1 w-full h-full min-h-0 rounded-xl overflow-hidden relative border border-slate-200">
              <Terrain3DView
                title={
                  activeWatershed
                    ? `Havza 3B Modeli — ${activeWatershed.label}`
                    : 'Havza 3B Arazi Modeli'
                }
                mode="watershed"
                crsDef={selectedCRS.def}
                staticDem={dem}
                staticAreaCoords={areaKml?.coords}
                sourceWgs={sourceWgs}
                watersheds={watersheds}
                activeWatershedId={activeWatershed?.id ?? null}
                waterBodies={waterBodies}
                rawStreamLinesWgs={streamLinesWgs}
                showLongestPath={showLongestPath}
                damReservoir={activeDamReservoir}
                onSelectWatershed={(id) => setActiveWatershedId(id)}
              />
            </div>
          ) : (
            /* HYDROGRAPH & MORPHOMETRY VIEW */
            <div className="flex-1 overflow-y-auto custom-scrollbar p-2 space-y-4">
              {!activeWatershed ? (
                <div className="h-full flex flex-col items-center justify-center text-center p-8 text-slate-500 space-y-2">
                  <BarChart3 size={36} className="text-slate-300" />
                  <p className="text-sm font-bold text-slate-700">Henüz Havza Belirlenmedi</p>
                  <p className="text-xs max-w-md">
                    Morfometrik parametreleri, toplanma süresini ve Rasyonel / SCS-CN debi hidrografını görmek için DEM ön işlemesini çalıştırıp haritadan bir çıkış noktası seçin veya Tüm Saha havzalarını çıkarın.
                  </p>
                </div>
              ) : (
                <>
                  {/* Key KPI Row */}
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                      <div className="text-[10px] font-bold text-slate-500 uppercase">Drenaj Alanı</div>
                      <div className="text-lg font-display font-bold text-slate-900 font-mono tabular-nums mt-0.5">
                        {activeWatershed.areaKm2.toFixed(3)} km²
                      </div>
                      <div className="text-[11px] text-slate-600 font-mono tabular-nums">
                        {activeWatershed.areaHa.toFixed(2)} ha · Çevre {Math.round(activeWatershed.perimeterM).toLocaleString('tr-TR')} m
                      </div>
                    </div>

                    <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                      <div className="text-[10px] font-bold text-slate-500 uppercase">Talveg &amp; Rölyef</div>
                      <div className="text-lg font-display font-bold text-slate-900 font-mono tabular-nums mt-0.5">
                        {Math.round(activeWatershed.longestPathM).toLocaleString('tr-TR')} m
                      </div>
                      <div className="text-[11px] text-slate-600 font-mono tabular-nums">
                        ΔH: {activeWatershed.elevationDropM.toFixed(1)} m · Eğim %{activeWatershed.thalwegSlopePct.toFixed(2)}
                      </div>
                    </div>

                    <div className="bg-blue-50/70 border border-blue-200 rounded-xl p-3">
                      <div className="text-[10px] font-bold text-blue-800 uppercase">Rasyonel Pik Debi</div>
                      <div className="text-lg font-display font-bold text-blue-900 font-mono tabular-nums mt-0.5">
                        {rationalResult ? `${rationalResult.peakFlowM3s.toFixed(2)} m³/s` : '-'}
                      </div>
                      <div className="text-[11px] text-blue-700 font-mono tabular-nums">
                        C={rationalC.toFixed(2)} · i={rationalIntensityMmH} mm/sa
                      </div>
                    </div>

                    <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-3">
                      <div className="text-[10px] font-bold text-emerald-800 uppercase">SCS-CN Pik Debi (Qp)</div>
                      <div className="text-lg font-display font-bold text-emerald-900 font-mono tabular-nums mt-0.5">
                        {scsResult ? `${scsResult.peakFlowM3s.toFixed(2)} m³/s` : '-'}
                      </div>
                      <div className="text-[11px] text-emerald-700 font-mono tabular-nums">
                        {scsResult
                          ? `Tp: ${(scsResult.timeToPeakHours * 60).toFixed(0)} dk · Qd: ${scsResult.runoffDepthMm.toFixed(1)} mm`
                          : '-'}
                      </div>
                    </div>
                  </div>

                  {/* Rational large basin notice */}
                  {rationalResult?.largeBasinWarning && (
                    <div className="bg-amber-50 border border-amber-200 rounded-xl p-2.5 text-xs text-amber-900 flex items-center gap-2">
                      <AlertTriangle size={14} className="text-amber-700 shrink-0" />
                      <span>
                        Havza alanı 25 km² sınırını aştığından Rasyonel Yöntem yerine <strong>SCS-CN Sentetik Birim Hidrografı</strong> esas alınmalıdır.
                      </span>
                    </div>
                  )}

                  {/* Preset Selectors + Tc Comparison */}
                  <div className="grid grid-cols-1 xl:grid-cols-12 gap-3">
                    <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-3.5 space-y-3">
                      <h3 className="text-xs font-bold text-slate-900 border-b border-slate-200 pb-1.5">
                        Toplanma Süresi (Tc) &amp; Arazi Kullanımı
                      </h3>

                      <div className="space-y-1.5 text-xs font-mono tabular-nums">
                        <div className="flex justify-between py-1 border-b border-slate-100">
                          <span className="font-sans text-slate-600">Kirpich (1940)</span>
                          <strong className={tcMethod === 'kirpich' ? 'text-cyan-800' : 'text-slate-900'}>
                            {formatDurationMinutes(activeWatershed.tc.kirpichHours)}
                          </strong>
                        </div>
                        <div className="flex justify-between py-1 border-b border-slate-100">
                          <span className="font-sans text-slate-600">Giandotti (DSİ)</span>
                          <strong className={tcMethod === 'giandotti' ? 'text-cyan-800' : 'text-slate-900'}>
                            {formatDurationMinutes(activeWatershed.tc.giandottiHours)}
                          </strong>
                        </div>
                        <div className="flex justify-between py-1">
                          <span className="font-sans text-slate-600">SCS Lag / Tc</span>
                          <strong className={tcMethod === 'scs' ? 'text-cyan-800' : 'text-slate-900'}>
                            {formatDurationMinutes(activeWatershed.tc.scsTcHours)}
                          </strong>
                        </div>
                      </div>

                      <div className="space-y-2 pt-2 border-t border-slate-200">
                        <div>
                          <label className="text-[10px] font-bold text-slate-600 block mb-1">
                            Hazır Rasyonel C Sınıfı
                          </label>
                          <select
                            value={rationalC}
                            onChange={(e) => setRationalC(Number(e.target.value))}
                            className="w-full bg-slate-50 border border-slate-300 rounded-lg px-2 py-1.5 text-xs font-semibold"
                          >
                            {!RATIONAL_C_PRESETS.some((p) => p.value === rationalC) && (
                              <option value={rationalC}>Özel Değer (C = {rationalC})</option>
                            )}
                            {RATIONAL_C_PRESETS.map((p) => (
                              <option key={p.label} value={p.value}>
                                {p.label}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="text-[10px] font-bold text-slate-600 block mb-1">
                            Hazır SCS Eğri Numarası (CN)
                          </label>
                          <select
                            value={scsCn}
                            onChange={(e) => setScsCn(Number(e.target.value))}
                            className="w-full bg-slate-50 border border-slate-300 rounded-lg px-2 py-1.5 text-xs font-semibold"
                          >
                            {!SCS_CN_PRESETS.some((p) => p.value === scsCn) && (
                              <option value={scsCn}>Özel Değer (CN = {scsCn})</option>
                            )}
                            {SCS_CN_PRESETS.map((p) => (
                              <option key={p.label} value={p.value}>
                                {p.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>

                    {/* SVG Hydrograph */}
                    <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl p-3.5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-1.5">
                        <h3 className="text-xs font-bold text-slate-900">
                          SCS-CN Sentetik Taşkın Hidrografı (Q - Zaman)
                        </h3>
                        {scsResult && (
                          <span className="text-[11px] font-mono tabular-nums text-slate-600">
                            Toplam Hacim: <strong>{Math.round(scsResult.runoffVolumeM3).toLocaleString('tr-TR')} m³</strong> · S={scsResult.retentionSMm.toFixed(1)} mm · Ia={scsResult.iaMm.toFixed(1)} mm
                          </span>
                        )}
                      </div>

                      {hydrographChart && scsResult ? (
                        <svg
                          viewBox={`0 0 ${hydrographChart.width} ${hydrographChart.height}`}
                          className="w-full h-64 select-none"
                          role="img"
                          aria-label="SCS-CN Sentetik Taşkın Hidrografı"
                        >
                          <defs>
                            <linearGradient id="scsAreaGrad" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="0%" stopColor="#0891b2" stopOpacity="0.32" />
                              <stop offset="100%" stopColor="#0891b2" stopOpacity="0.03" />
                            </linearGradient>
                          </defs>

                          {/* Horizontal Gridlines & Y Labels */}
                          {hydrographChart.yTicks.map((tick, idx) => (
                            <g key={`yt-${idx}`}>
                              <line
                                x1={hydrographChart.padL}
                                y1={tick.y}
                                x2={hydrographChart.width - 24}
                                y2={tick.y}
                                stroke="#e2e8f0"
                                strokeWidth="1"
                              />
                              <text
                                x={hydrographChart.padL - 8}
                                y={tick.y + 4}
                                textAnchor="end"
                                className="fill-slate-500 text-[10px] font-mono"
                              >
                                {tick.val.toFixed(1)}
                              </text>
                            </g>
                          ))}

                          {/* Vertical X Ticks */}
                          {hydrographChart.xTicks.map((tick, idx) => (
                            <g key={`xt-${idx}`}>
                              <line
                                x1={tick.x}
                                y1={hydrographChart.padT}
                                x2={tick.x}
                                y2={hydrographChart.padT + hydrographChart.plotH}
                                stroke="#f1f5f9"
                                strokeWidth="1"
                              />
                              <text
                                x={tick.x}
                                y={hydrographChart.padT + hydrographChart.plotH + 18}
                                textAnchor="middle"
                                className="fill-slate-500 text-[10px] font-mono"
                              >
                                {tick.val.toFixed(1)} sa
                              </text>
                            </g>
                          ))}

                          {/* Axes */}
                          <line
                            x1={hydrographChart.padL}
                            y1={hydrographChart.padT}
                            x2={hydrographChart.padL}
                            y2={hydrographChart.padT + hydrographChart.plotH}
                            stroke="#94a3b8"
                            strokeWidth="1.2"
                          />
                          <line
                            x1={hydrographChart.padL}
                            y1={hydrographChart.padT + hydrographChart.plotH}
                            x2={hydrographChart.width - 24}
                            y2={hydrographChart.padT + hydrographChart.plotH}
                            stroke="#94a3b8"
                            strokeWidth="1.2"
                          />

                          {/* Hydrograph Area & Curve */}
                          <path d={hydrographChart.areaPath} fill="url(#scsAreaGrad)" />
                          <path
                            d={hydrographChart.linePath}
                            fill="none"
                            stroke="#0e7490"
                            strokeWidth="2.5"
                            strokeLinejoin="round"
                          />

                          {/* Peak Marker */}
                          <line
                            x1={hydrographChart.peakX}
                            y1={hydrographChart.peakY}
                            x2={hydrographChart.peakX}
                            y2={hydrographChart.padT + hydrographChart.plotH}
                            stroke="#dc2626"
                            strokeDasharray="4,3"
                            strokeWidth="1.2"
                          />
                          <circle
                            cx={hydrographChart.peakX}
                            cy={hydrographChart.peakY}
                            r="4.5"
                            fill="#dc2626"
                            stroke="#ffffff"
                            strokeWidth="1.5"
                          />
                          <text
                            x={Math.min(hydrographChart.width - 110, hydrographChart.peakX + 8)}
                            y={Math.max(20, hydrographChart.peakY - 6)}
                            className="fill-rose-700 text-[11px] font-bold font-mono"
                          >
                            Qp = {scsResult.peakFlowM3s.toFixed(2)} m³/s
                          </text>

                          {/* Axis Titles */}
                          <text
                            x={14}
                            y={hydrographChart.padT + hydrographChart.plotH / 2}
                            transform={`rotate(-90 14 ${hydrographChart.padT + hydrographChart.plotH / 2})`}
                            textAnchor="middle"
                            className="fill-slate-600 text-[10px] font-bold"
                          >
                            Debi (m³/s)
                          </text>
                        </svg>
                      ) : (
                        <div className="h-56 flex items-center justify-center text-xs text-slate-400">
                          Hidrograf için yağış yüksekliğini (P) artırın.
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Detailed Morphometry Table */}
                  <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                    <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-900">
                      Havza Morfometrik Parametre Özeti — {activeWatershed.label}
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-slate-200 text-xs font-mono tabular-nums">
                      <div className="bg-white p-3">
                        <span className="font-sans text-[10px] text-slate-500 block">Min / Ort / Maks Kot</span>
                        <strong className="text-slate-900">
                          {activeWatershed.minElevM.toFixed(1)} / {activeWatershed.meanElevM.toFixed(1)} / {activeWatershed.maxElevM.toFixed(1)} m
                        </strong>
                      </div>
                      <div className="bg-white p-3">
                        <span className="font-sans text-[10px] text-slate-500 block">Çıkış Noktası Kotu</span>
                        <strong className="text-slate-900">{activeWatershed.pourElevM.toFixed(2)} m</strong>
                      </div>
                      <div className="bg-white p-3">
                        <span className="font-sans text-[10px] text-slate-500 block">Hücre Sayısı</span>
                        <strong className="text-slate-900">{activeWatershed.cellCount.toLocaleString('tr-TR')}</strong>
                      </div>
                      <div className="bg-white p-3">
                        <span className="font-sans text-[10px] text-slate-500 block">Aktif Projeksiyon</span>
                        <strong className="text-slate-900">{selectedCRS.code}</strong>
                      </div>
                    </div>
                  </div>

                  {/* Reservoir Elevation–Area–Volume Storage Curve */}
                  {activeDamReservoir && storageCurveChart && (
                    <div className="bg-white border border-slate-200 rounded-xl p-3.5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-1.5">
                        <h3 className="text-xs font-bold text-slate-900">
                          Baraj Depolama Eğrisi (Kot – Hacim – Alan) — H={activeDamReservoir.damHeightM.toFixed(1)} m
                        </h3>
                        <span className="text-[11px] font-mono tabular-nums text-slate-600">
                          V=<strong className="text-sky-800">{activeDamReservoir.volumeMillionM3.toFixed(3)} hm³</strong> · A=
                          <strong className="text-amber-700">{activeDamReservoir.surfaceAreaHa.toFixed(2)} ha</strong> · Kret=
                          <strong>{activeDamReservoir.crestElevM.toFixed(1)} m</strong>
                        </span>
                      </div>

                      <svg
                        viewBox={`0 0 ${storageCurveChart.width} ${storageCurveChart.height}`}
                        className="w-full h-56 select-none"
                        role="img"
                        aria-label="Kot-Alan-Hacim Eğrisi"
                      >
                        {storageCurveChart.yTicks.map((t, idx) => (
                          <g key={`ry-${idx}`}>
                            <line
                              x1={storageCurveChart.padL}
                              y1={t.y}
                              x2={storageCurveChart.width - storageCurveChart.padR}
                              y2={t.y}
                              stroke="#e2e8f0"
                              strokeWidth="1"
                            />
                            <text
                              x={storageCurveChart.padL - 8}
                              y={t.y + 4}
                              textAnchor="end"
                              className="fill-slate-600 text-[10px] font-mono"
                            >
                              {t.elev.toFixed(0)} m
                            </text>
                            <text
                              x={storageCurveChart.width - storageCurveChart.padR + 8}
                              y={t.y + 4}
                              textAnchor="start"
                              className="fill-slate-500 text-[10px] font-mono"
                            >
                              +{t.h.toFixed(0)} m
                            </text>
                          </g>
                        ))}
                        {storageCurveChart.xTicks.map((t, idx) => (
                          <g key={`rx-${idx}`}>
                            <line
                              x1={t.x}
                              y1={storageCurveChart.padT}
                              x2={t.x}
                              y2={storageCurveChart.padT + storageCurveChart.plotH}
                              stroke="#f1f5f9"
                              strokeWidth="1"
                            />
                            <text
                              x={t.x}
                              y={storageCurveChart.padT + storageCurveChart.plotH + 16}
                              textAnchor="middle"
                              className="fill-sky-800 text-[9px] font-mono"
                            >
                              {t.vol.toFixed(2)} hm³
                            </text>
                            <text
                              x={t.x}
                              y={storageCurveChart.padT + storageCurveChart.plotH + 28}
                              textAnchor="middle"
                              className="fill-amber-700 text-[9px] font-mono"
                            >
                              {t.area.toFixed(1)} ha
                            </text>
                          </g>
                        ))}
                        <line
                          x1={storageCurveChart.padL}
                          y1={storageCurveChart.padT}
                          x2={storageCurveChart.padL}
                          y2={storageCurveChart.padT + storageCurveChart.plotH}
                          stroke="#94a3b8"
                          strokeWidth="1.2"
                        />
                        <line
                          x1={storageCurveChart.padL}
                          y1={storageCurveChart.padT + storageCurveChart.plotH}
                          x2={storageCurveChart.width - storageCurveChart.padR}
                          y2={storageCurveChart.padT + storageCurveChart.plotH}
                          stroke="#94a3b8"
                          strokeWidth="1.2"
                        />
                        <path
                          d={storageCurveChart.volPath}
                          fill="none"
                          stroke="#0284c7"
                          strokeWidth="2.5"
                          strokeLinejoin="round"
                        />
                        <path
                          d={storageCurveChart.areaPath}
                          fill="none"
                          stroke="#d97706"
                          strokeWidth="2.2"
                          strokeDasharray="6,4"
                          strokeLinejoin="round"
                        />
                      </svg>
                      <div className="flex items-center justify-center gap-5 text-[10px] text-slate-600">
                        <span className="flex items-center gap-1.5">
                          <span className="w-4 h-0.5 bg-sky-600 inline-block" />
                          <span>Depolama Hacmi (hm³)</span>
                        </span>
                        <span className="flex items-center gap-1.5">
                          <span className="w-4 border-t-2 border-dashed border-amber-600 inline-block" />
                          <span>Göl Yüzey Alanı (ha)</span>
                        </span>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Shared Internet DEM Modal (Identical infrastructure to other modules) */}
      <DemSourceModal
        isOpen={isDemSourceModalOpen}
        onClose={() => setIsDemSourceModalOpen(false)}
        vectors={{
          areaRings: areaKml ? [areaKml.coords] : undefined,
          riverCoords: riverKml ? riverKml.coords : undefined,
          sourceCoord: sourceWgs,
        }}
        currentCrs={selectedCRS}
        moduleTitle="Havza Analizleri"
        onApplyDem={(file, crs) => {
          loadDemFiles([file], { overrideCrs: crs, append: false });
        }}
      />
    </div>
  );
};

export default WatershedAnalysis;

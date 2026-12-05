import React, { useState, useMemo, useEffect, useRef } from 'react';
import { motion } from 'motion/react';
import {
  Activity,
  Droplets,
  Map as MapIcon,
  Ruler,
  Clock,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  CheckCircle2,
  Upload,
  SplitSquareVertical,
  FileText,
  Download,
  RefreshCw,
  Info,
  BarChart3,
  Sliders,
  Check,
  Compass,
  Globe,
  Layers,
  Eye,
  FileCode,
  FileSpreadsheet,
  Layers as LayersIcon,
  TrendingUp,
  AlertCircle,
  Plus,
  Trash2,
  Edit3,
  ShieldAlert,
  ShieldCheck,
  ChevronDown,
  ChevronUp,
  X,
  Sparkles,
  ArrowUpDown,
  BookOpen,
  Navigation,
  Wand2,
  ListFilter,
  RotateCcw,
  MapPin,
  Scissors,
  Box,
  Lock,
  Crosshair,
  Mountain,
  Waves,
  PenTool,
  FileArchive
} from 'lucide-react';
import { MapContainer, TileLayer, ImageOverlay, Polyline, Polygon, CircleMarker, Popup, Tooltip, useMapEvents } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import * as XLSX from 'xlsx';
import { 
  generateCrossSections, 
  parseManualCrossSections,
  runRouting, 
  runDynamicRouting,
  generateSyntheticHydrograph,
  DynamicRoutingResult,
  DynamicTimeStepResult,
  parseKMLCoordinates, 
  parseKMLStructures,
  parseKMLBankLines,
  calibrateSectionsWithBankLines,
  calibrateSectionsWithCenterline,
  calculateDownstreamSlopeFromDEM,
  detectThalwegCenterline,
  coordsToKMLFile,
  ThalwegDetectionResult,
  detectBankTopsFromDEM,
  BankTopsDetectionResult,
  bankCoordsToKMLFile,
  extractBankLinesFromSections,
  detectBankStationsFromProfile,
  buildDEMReliefOverlays,
  DEMReliefOverlays,
  buildDEMFloodDepthOverlay,
  DEMFloodDepthOverlay,
  DEMFloodPolygonPart,
  clipDEMFloodPolygonsToStudyArea,
  computeChannelBedElevation,
  getChannelBedElevation,
  BankLineItem,
  BankLinesParseResult,
  CrossSection, 
  RoutingResult,
  HydraulicStructure,
  StructureHydraulicResult,
  StructureType,
  checkCrossSectionIntersections,
  deconflictExistingCrossSections,
  DeconflictReport,
  IntersectionCheckResult,
  StudyAreaKMLData,
  parseStudyAreaKML,
  computeStudyAreaFloodOverlap
} from '../utils/OneDEngine';
import { CRS_LIST, CRSItem } from '../utils/crsList';
import { MapAutoCenter } from './MapHelpers';
import ManningLibraryModal from './ManningLibraryModal';
import { CrossSectionManagerModal } from './CrossSectionManagerModal';
import { HydrographSourceModal, HydrographSourceCoord } from './HydrographSourceModal';
import { parseHydrographPointKML } from '../utils/hydrographFetcher';
import { VectorDrawLayer, VectorDrawMode, VectorDrawToolbar } from './VectorDrawLayer';
import { buildPolylineKmlFile, computePolygonAreaM2, computePolylineLengthM, formatDistanceMeters } from '../utils/kmlDrawing';
import Terrain3DView from './Terrain3DView';
import DemSourceModal from './DemSourceModal';
import ExportTemplateModal from './ExportTemplateModal';
import { ExportProjectSnapshot } from '../utils/projectExportTypes';

interface OneDAnalysisProps {
  onBackToDashboard: () => void;
}

// Leaflet Map Click Listener for interactive placement
function MapLocationPicker({ onMapClick, active }: { onMapClick: (lat: number, lon: number) => void; active: boolean }) {
  useMapEvents({
    click(e) {
      if (active) {
        onMapClick(e.latlng.lat, e.latlng.lng);
      }
    }
  });
  return null;
}

// Helper to find nearest cross-section and station distance
function findNearestStationOnReach(
  lat: number,
  lon: number,
  sectionsList: CrossSection[]
): { station: number; coordinates: [number, number]; nearestSec: CrossSection | null } {
  if (sectionsList.length > 0) {
    let closestSec = sectionsList[0];
    let minD = Infinity;
    for (const sec of sectionsList) {
      if (sec.centerCoord) {
        const d = Math.hypot(sec.centerCoord[0] - lat, sec.centerCoord[1] - lon);
        if (d < minD) {
          minD = d;
          closestSec = sec;
        }
      }
    }
    return {
      station: Math.round(closestSec.station),
      coordinates: closestSec.centerCoord || [lat, lon],
      nearestSec: closestSec
    };
  }
  return {
    station: 0,
    coordinates: [lat, lon],
    nearestSec: null
  };
}

const BASEMAP_OPTIONS = [
  { id: 'hybrid', label: 'Uydu Hibrit (Google)', url: 'https://mt1.google.com/vt/lyrs=y&hl=tr&gl=TR&x={x}&y={y}&z={z}', attribution: '&copy; Google Maps' },
  { id: 'satellite', label: 'Uydu Saf (Google)', url: 'https://mt1.google.com/vt/lyrs=s&hl=tr&gl=TR&x={x}&y={y}&z={z}', attribution: '&copy; Google Maps' },
  { id: 'esri', label: 'Esri World Imagery', url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', attribution: '&copy; Esri' },
  { id: 'topo', label: 'Topografik (OpenTopo)', url: 'https://{s}.tile.opentopomap.org/{z}/{y}/{x}.png', attribution: '&copy; OpenTopoMap' },
  { id: 'street', label: 'Standart Sokak (OSM)', url: 'https://{s}.tile.openstreetmap.org/{z}/{y}/{x}.png', attribution: '&copy; OpenStreetMap' }
];

export interface HydrographPoint {
  time: number; // Hours
  flow: number; // m3/s
}

const OneDAnalysis: React.FC<OneDAnalysisProps> = ({ onBackToDashboard }) => {
  // Navigation & View Mode
  const [isResultPage, setIsResultPage] = useState<boolean>(false);
  const [mobileTab, setMobileTab] = useState<'controls' | 'preview'>('controls');
  const [rightPanelTab, setRightPanelTab] = useState<'map' | 'section' | 'hydrograph'>('map');
  const [resultTab, setResultTab] = useState<'profile' | 'section' | 'map' | 'hydrograph'>('profile');
  const [activeBasemap, setActiveBasemap] = useState<string>('hybrid');
  const [showBasemapMenu, setShowBasemapMenu] = useState<boolean>(false);
  const [isFileOpened, setIsFileOpened] = useState<boolean>(false);
  const [mapDimension, setMapDimension] = useState<'2d' | '3d'>('2d');

  // Flood Inundation Map Layer Toggles
  const [showDemReliefLayer, setShowDemReliefLayer] = useState<boolean>(true);
  const [demReliefStyle, setDemReliefStyle] = useState<'color' | 'relief'>('color');
  const [showDemFloodDepthLayer, setShowDemFloodDepthLayer] = useState<boolean>(true);
  const [demFloodOverlay, setDemFloodOverlay] = useState<DEMFloodDepthOverlay | null>(null);
  const [isComputingDemFlood, setIsComputingDemFlood] = useState<boolean>(false);
  const [showFloodPolygons, setShowFloodPolygons] = useState<boolean>(false);
  const [showFloodBoundary, setShowFloodBoundary] = useState<boolean>(false);
  const [showWettedWidths, setShowWettedWidths] = useState<boolean>(true);
  const [showCenterlineLayer, setShowCenterlineLayer] = useState<boolean>(true);
  const [showTransectLines, setShowTransectLines] = useState<boolean>(false);
  const [showStructuresLayer, setShowStructuresLayer] = useState<boolean>(true);
  const [showStudyAreaLayer, setShowStudyAreaLayer] = useState<boolean>(true);
  const [clipFloodToStudyArea, setClipFloodToStudyArea] = useState<boolean>(false);

  // Coordinate System (CRS) Selection (defaults to TUREF / TM36 (3°) EPSG:5256)
  const [selectedCRS, setSelectedCRS] = useState<CRSItem>(
    CRS_LIST.find(c => c.code === 'EPSG:5256') || CRS_LIST[0]
  );

  // File Inputs & DEM Shaded Relief Overlays
  const [demFile, setDemFile] = useState<File | null>(null);
  const [demOverlay, setDemOverlay] = useState<DEMReliefOverlays | null>(null);
  const [centerlineFile, setCenterlineFile] = useState<File | null>(null);
  const [originalCenterlineFile, setOriginalCenterlineFile] = useState<File | null>(null);
  const [originalCenterlineCoords, setOriginalCenterlineCoords] = useState<[number, number][]>([]);
  const [detectedThalwegCoords, setDetectedThalwegCoords] = useState<[number, number][]>([]);
  const [thalwegResult, setThalwegResult] = useState<ThalwegDetectionResult | null>(null);
  const [isDetectingThalweg, setIsDetectingThalweg] = useState<boolean>(false);
  const [useDetectedThalweg, setUseDetectedThalweg] = useState<boolean>(false);
  const [showOriginalCenterline, setShowOriginalCenterline] = useState<boolean>(true);
  const [banksFile, setBanksFile] = useState<File | null>(null);
  const [studyAreaKml, setStudyAreaKml] = useState<StudyAreaKMLData | null>(null);
  const [studyAreaError, setStudyAreaError] = useState<string | null>(null);
  const [centerlineCoords, setCenterlineCoords] = useState<[number, number][]>([]);
  const [bankCoords, setBankCoords] = useState<[number, number][]>([]);
  const [leftBankCoords, setLeftBankCoords] = useState<[number, number][]>([]);
  const [rightBankCoords, setRightBankCoords] = useState<[number, number][]>([]);
  const [bankLinesInfo, setBankLinesInfo] = useState<{
    leftName?: string;
    rightName?: string;
    totalLines: number;
    totalPoints: number;
  } | null>(null);
  const [showBankLinesLayer, setShowBankLinesLayer] = useState<boolean>(true);
  const [isDetectingBankTops, setIsDetectingBankTops] = useState<boolean>(false);
  const [bankTopsResult, setBankTopsResult] = useState<BankTopsDetectionResult | null>(null);
  const [bankTopsCorridorWidth, setBankTopsCorridorWidth] = useState<number>(80);
  const [draggingProfileMarker, setDraggingProfileMarker] = useState<'bankLeft' | 'centerline' | 'bankRight' | null>(null);
  const profileSvgRef = useRef<SVGSVGElement | null>(null);

  // Manning Library Modal State
  const [isManningModalOpen, setIsManningModalOpen] = useState<boolean>(false);

  // DEM Downstream Bed Slope Calculation Info
  const [slopeCalculationInfo, setSlopeCalculationInfo] = useState<{
    slope: number;
    percent: number;
    method: string;
    deltaZ: number;
    reachLength: number;
    upstreamZ?: number;
    downstreamZ?: number;
  } | null>(null);

  // Cross-Section Settings & Manual KML
  const [crossSectionMode, setCrossSectionMode] = useState<'auto' | 'manual'>('auto');
  const [manualKmlFile, setManualKmlFile] = useState<File | null>(null);
  const [crossSectionInterval, setCrossSectionInterval] = useState<number>(50);
  const [sectionWidth, setSectionWidth] = useState<number>(200);
  const [sections, setSections] = useState<CrossSection[]>([]);
  const [originalSections, setOriginalSections] = useState<CrossSection[]>([]);
  const [deletedSectionsList, setDeletedSectionsList] = useState<CrossSection[]>([]);
  const [showDeletedSections, setShowDeletedSections] = useState<boolean>(true);
  const [isSectionManagerModalOpen, setIsSectionManagerModalOpen] = useState<boolean>(false);
  const [isExtracting, setIsExtracting] = useState<boolean>(false);
  const [selectedSectionIdx, setSelectedSectionIdx] = useState<number>(0);
  const sectionsRef = useRef<CrossSection[]>(sections);
  sectionsRef.current = sections;
  const centerlineCoordsRef = useRef<[number, number][]>(centerlineCoords);
  centerlineCoordsRef.current = centerlineCoords;
  const [jsonStatusMessage, setJsonStatusMessage] = useState<string | null>(null);

  // Cross-Section Deconfliction Settings (Açı Düzeltmesi, Boy Kısaltma Yok)
  const [autoDeconflictSections, setAutoDeconflictSections] = useState<boolean>(true);
  const [maxAngleAdjustment, setMaxAngleAdjustment] = useState<number>(15);
  const [isDeconflicting, setIsDeconflicting] = useState<boolean>(false);
  const [deconflictReport, setDeconflictReport] = useState<DeconflictReport | null>(null);

  // Real-time intersection analysis across all active cross-sections
  const intersectionCheck = useMemo<IntersectionCheckResult>(() => {
    return checkCrossSectionIntersections(sections);
  }, [sections]);

  // Manning Roughness Coefficients (n)
  const [manningLOB, setManningLOB] = useState<number>(0.060); // Sol Taşkın Yatağı
  const [manningMain, setManningMain] = useState<number>(0.035); // Ana Kanal
  const [manningROB, setManningROB] = useState<number>(0.060); // Sağ Taşkın Yatağı

  // Flow / Hydrograph Mode
  const [flowMode, setFlowMode] = useState<'steady' | 'hydrograph'>('steady');
  const [peakFlow, setPeakFlow] = useState<number>(150); // m3/s
  const [downstreamSlope, setDownstreamSlope] = useState<number>(0.001); // m/m
  const [simDuration, setSimDuration] = useState<number>(24); // hours
  const [hydrographData, setHydrographData] = useState<HydrographPoint[]>([]);
  const [hydrographFileName, setHydrographFileName] = useState<string | null>(null);
  const [hydroPasteOpen, setHydroPasteOpen] = useState<boolean>(false);
  const [hydroPasteText, setHydroPasteText] = useState<string>('');
  const [hydroPasteError, setHydroPasteError] = useState<string | null>(null);
  const [isHydrographSourceModalOpen, setIsHydrographSourceModalOpen] = useState<boolean>(false);
  const [isSelectingHydrographLocationOnMap, setIsSelectingHydrographLocationOnMap] = useState<boolean>(false);
  const [hydrographSourcePoint, setHydrographSourcePoint] = useState<HydrographSourceCoord | null>(null);
  const [hydrographSourceError, setHydrographSourceError] = useState<string | null>(null);
  const [returnToHydrographModalOnPick, setReturnToHydrographModalOnPick] = useState<boolean>(false);
  const [vectorDrawMode, setVectorDrawMode] = useState<VectorDrawMode>('none');
  const [draftDrawCoords, setDraftDrawCoords] = useState<[number, number][]>([]);
  const [isDemSourceModalOpen, setIsDemSourceModalOpen] = useState<boolean>(false);

  const hasAnyKml = Boolean(studyAreaKml || centerlineFile || centerlineCoords.length > 0 || hydrographSourcePoint);

  const handleToggleDrawMode = (target: 'area' | 'river') => {
    if (vectorDrawMode === target) {
      setVectorDrawMode('none');
      setDraftDrawCoords([]);
      return;
    }
    setIsSelectingHydrographLocationOnMap(false);
    setIsSelectingLocationOnMap(false);
    setReturnToHydrographModalOnPick(false);
    setVectorDrawMode(target);
    setDraftDrawCoords([]);
    setRightPanelTab('map');
    setMapDimension('2d');
    setMobileTab('preview');
    setIsFileOpened(true);
  };

  const handleCompleteVectorDraw = () => {
    if (vectorDrawMode === 'area' && draftDrawCoords.length >= 3) {
      const areaM2 = computePolygonAreaM2(draftDrawCoords);
      setStudyAreaError(null);
      setStudyAreaKml({
        name: 'Haritadan Çizilen İnceleme Alanı',
        polygons: [draftDrawCoords],
        areaM2,
        areaHa: areaM2 / 10000,
      });
      setShowStudyAreaLayer(true);
      setVectorDrawMode('none');
      setDraftDrawCoords([]);
      setIsFileOpened(true);
    } else if (vectorDrawMode === 'river' && draftDrawCoords.length >= 2) {
      const file = buildPolylineKmlFile(draftDrawCoords, 'Haritadan Çizilen Dere Ekseni');
      setCenterlineFile(file);
      setOriginalCenterlineFile(file);
      setCenterlineCoords(draftDrawCoords);
      setOriginalCenterlineCoords(draftDrawCoords);
      setDetectedThalwegCoords([]);
      setThalwegResult(null);
      setUseDetectedThalweg(false);
      if (sections.length > 0) {
        const updated = calibrateSectionsWithCenterline(
          sections,
          draftDrawCoords,
          crossSectionMode === 'manual'
        );
        setSections(updated);
        setOriginalSections(updated);
      }
      setVectorDrawMode('none');
      setDraftDrawCoords([]);
      setIsFileOpened(true);
    }
  };

  const drawMetricText = useMemo(() => {
    if (vectorDrawMode === 'area' && draftDrawCoords.length >= 3) {
      const ha = computePolygonAreaM2(draftDrawCoords) / 10000;
      return `${ha.toFixed(2)} ha`;
    }
    if (vectorDrawMode === 'river' && draftDrawCoords.length >= 2) {
      return formatDistanceMeters(computePolylineLengthM(draftDrawCoords));
    }
    return '';
  }, [vectorDrawMode, draftDrawCoords]);

  // Computed topographic bed slope from cross sections (uses main channel bed)
  const detectedBedSlope = useMemo(() => {
    if (sections.length < 2) return null;
    const sStart = sections[0];
    const sEnd = sections[sections.length - 1];
    const dStat = Math.abs(sEnd.station - sStart.station);
    if (dStat <= 0) return null;
    const dZ = Math.abs(getChannelBedElevation(sStart) - getChannelBedElevation(sEnd));
    const s = dZ / dStat;
    return Math.max(0.0001, Math.min(0.2, Number(s.toFixed(5))));
  }, [sections]);

  // Simulation State & Results
  const [isSimulating, setIsSimulating] = useState<boolean>(false);
  const [simResults, setSimResults] = useState<RoutingResult[]>([]);
  const [dynamicResults, setDynamicResults] = useState<DynamicRoutingResult | null>(null);
  const [currentStepIdx, setCurrentStepIdx] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [resultDisplayMode, setResultDisplayMode] = useState<'peak' | 'dynamic'>('peak');

  // Hydraulic Structures (Bridges & Culverts)
  const [structures, setStructures] = useState<HydraulicStructure[]>([]);
  const [structureResults, setStructureResults] = useState<StructureHydraulicResult[]>([]);
  const [structuresKmlFile, setStructuresKmlFile] = useState<File | null>(null);
  const [isStructureModalOpen, setIsStructureModalOpen] = useState<boolean>(false);
  const [editingStructure, setEditingStructure] = useState<HydraulicStructure | null>(null);
  const [isSelectingLocationOnMap, setIsSelectingLocationOnMap] = useState<boolean>(false);
  const [expandedStructureId, setExpandedStructureId] = useState<string | null>(null);
  const [isZipModalOpen, setIsZipModalOpen] = useState<boolean>(false);
  const [zipSnapshot, setZipSnapshot] = useState<ExportProjectSnapshot | null>(null);

  const currentBasemap = BASEMAP_OPTIONS.find(b => b.id === activeBasemap) || BASEMAP_OPTIONS[0];

  // Build DEM Shaded Relief (Kabartma) Overlays matching Static Flood Simulation
  useEffect(() => {
    if (!demFile) {
      setDemOverlay(null);
      return;
    }
    let cancelled = false;
    buildDEMReliefOverlays(demFile, selectedCRS.def)
      .then((res) => {
        if (!cancelled) setDemOverlay(res);
      })
      .catch((err) => {
        console.error('DEM kabartma görüntüsü oluşturulamadı:', err);
        if (!cancelled) setDemOverlay(null);
      });
    return () => {
      cancelled = true;
    };
  }, [demFile, selectedCRS.def]);

  // Compute map bounds from centerline, bank lines, cross-sections, or DEM bounds
  const mapBounds = useMemo<[[number, number], [number, number]] | null>(() => {
    const allPoints: [number, number][] = [];
    if (centerlineCoords.length > 0) {
      allPoints.push(...centerlineCoords);
    }
    if (leftBankCoords.length > 0) {
      allPoints.push(...leftBankCoords);
    }
    if (rightBankCoords.length > 0) {
      allPoints.push(...rightBankCoords);
    }
    if (sections.length > 0) {
      sections.forEach(s => {
        if (s.cutLine) {
          allPoints.push(s.cutLine[0], s.cutLine[1]);
        }
      });
    }
    structures.forEach(s => {
      if (s.coordinates) {
        allPoints.push(s.coordinates);
      }
    });
    if (detectedThalwegCoords.length > 0) {
      allPoints.push(...detectedThalwegCoords);
    }
    if (studyAreaKml && studyAreaKml.polygons.length > 0) {
      studyAreaKml.polygons.forEach(ring => {
        allPoints.push(...ring);
      });
    }
    if (hydrographSourcePoint) {
      allPoints.push([hydrographSourcePoint.lat, hydrographSourcePoint.lon]);
    }
    if (allPoints.length === 0) {
      return demOverlay?.wgs84Bounds || null;
    }

    let minLat = Infinity, maxLat = -Infinity;
    let minLon = Infinity, maxLon = -Infinity;
    allPoints.forEach(([lat, lon]) => {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    });

    return [
      [minLat - 0.002, minLon - 0.002],
      [maxLat + 0.002, maxLon + 0.002]
    ];
  }, [centerlineCoords, detectedThalwegCoords, leftBankCoords, rightBankCoords, sections, structures, demOverlay, studyAreaKml, hydrographSourcePoint]);

  // Handle Centerline KML Upload
  const handleCenterlineUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.target;
    if (inputEl.files && inputEl.files[0]) {
      const file = inputEl.files[0];
      setCenterlineFile(file);
      setOriginalCenterlineFile(file);
      setDetectedThalwegCoords([]);
      setThalwegResult(null);
      setUseDetectedThalweg(false);
      setIsFileOpened(true);
      try {
        const coords = await parseKMLCoordinates(file);
        setCenterlineCoords(coords);
        setOriginalCenterlineCoords(coords);
        if (sections.length > 0) {
          const updated = calibrateSectionsWithCenterline(
            sections,
            coords,
            crossSectionMode === 'manual'
          );
          setSections(updated);
          setOriginalSections(updated);
        }
      } catch (err) {
        console.error("KML koordinatları okunamadı:", err);
      } finally {
        inputEl.value = '';
      }
    }
  };

  // Handle Study Area (İnceleme Alanı) KML Upload
  const handleStudyAreaUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.target;
    if (inputEl.files && inputEl.files[0]) {
      const file = inputEl.files[0];
      setStudyAreaError(null);
      try {
        const parsed = await parseStudyAreaKML(file);
        if (parsed.polygons.length === 0) {
          setStudyAreaError("KML dosyasında geçerli bir inceleme alanı poligonu bulunamadı.");
          return;
        }
        setStudyAreaKml(parsed);
        setShowStudyAreaLayer(true);
        setIsFileOpened(true);
      } catch (err) {
        console.error("İnceleme alanı KML dosyası okunamadı:", err);
        setStudyAreaError("İnceleme alanı KML dosyası okunurken hata oluştu.");
      } finally {
        inputEl.value = '';
      }
    }
  };

  const handleClearStudyArea = () => {
    setStudyAreaKml(null);
    setStudyAreaError(null);
    setClipFloodToStudyArea(false);
  };

  const handleClearCenterline = () => {
    setCenterlineFile(null);
    setOriginalCenterlineFile(null);
    setCenterlineCoords([]);
    setOriginalCenterlineCoords([]);
    setDetectedThalwegCoords([]);
    setThalwegResult(null);
    setUseDetectedThalweg(false);
  };

  const handleStep1SourceKmlUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setHydrographSourceError(null);
    try {
      const parsed = await parseHydrographPointKML(file);
      setHydrographSourcePoint({
        lat: Number(parsed.lat.toFixed(6)),
        lon: Number(parsed.lon.toFixed(6)),
        label: parsed.label || file.name.replace(/\.kml$/i, ''),
      });
      setIsFileOpened(true);
    } catch (err: any) {
      setHydrographSourceError(err?.message || 'Kaynak nokta KML dosyası okunamadı.');
    } finally {
      e.target.value = '';
    }
  };

  // Detect True River Thalweg (Yatak Tabanı) from DEM strictly within detected stream bed
  const handleDetectThalwegCenterline = async (searchCorridorWidth: number = 40) => {
    if (!demFile) {
      alert("Lütfen önce bir DEM (GeoTIFF) dosyası yükleyin.");
      return;
    }
    const targetFile = originalCenterlineFile || centerlineFile;
    if (!targetFile) {
      alert("Lütfen önce bir Nehir Merkez Aksı (KML) yükleyin.");
      return;
    }

    setIsDetectingThalweg(true);
    try {
      const result = await detectThalwegCenterline(
        demFile,
        targetFile,
        searchCorridorWidth,
        10, // 10m spacing
        selectedCRS.def,
        {
          leftBankCoords: leftBankCoords.length >= 2 ? leftBankCoords : undefined,
          rightBankCoords: rightBankCoords.length >= 2 ? rightBankCoords : undefined,
          sections: sections.length >= 2 ? sections : undefined
        }
      );

      setThalwegResult(result);
      setDetectedThalwegCoords(result.adjustedCoords);

      // Automatically construct KML File object from detected coordinates
      const thalwegFile = coordsToKMLFile(
        result.adjustedCoords,
        `dem_talveg_${targetFile.name.replace('.kml', '')}.kml`
      );

      // Switch active centerline to the detected thalweg
      setCenterlineFile(thalwegFile);
      setCenterlineCoords(result.adjustedCoords);
      setUseDetectedThalweg(true);

      // Recalibrate existing cross-sections to anchor Ana Kanal on the newly detected thalweg
      if (sections.length > 0) {
        const updated = calibrateSectionsWithCenterline(sections, result.adjustedCoords);
        setSections(updated);
        setOriginalSections(updated);
      }
    } catch (err: any) {
      console.error("DEM Thalweg tespiti hatası:", err);
      alert("DEM verisinden dere ekseni tespit edilirken bir hata oluştu: " + (err.message || err));
    } finally {
      setIsDetectingThalweg(false);
    }
  };

  // Toggle between original KML centerline and DEM detected Thalweg centerline
  const handleToggleCenterlineSource = (useThalweg: boolean) => {
    if (useThalweg && thalwegResult && detectedThalwegCoords.length > 0) {
      const targetFile = originalCenterlineFile || centerlineFile;
      const fileName = targetFile ? `dem_talveg_${targetFile.name.replace('.kml', '')}.kml` : 'dem_talveg_eksen.kml';
      const thalwegFile = coordsToKMLFile(detectedThalwegCoords, fileName);
      setCenterlineFile(thalwegFile);
      setCenterlineCoords(detectedThalwegCoords);
      setUseDetectedThalweg(true);
      if (sections.length > 0) {
        const updated = calibrateSectionsWithCenterline(sections, detectedThalwegCoords);
        setSections(updated);
        setOriginalSections(updated);
      }
    } else if (!useThalweg && originalCenterlineFile && originalCenterlineCoords.length > 0) {
      setCenterlineFile(originalCenterlineFile);
      setCenterlineCoords(originalCenterlineCoords);
      setUseDetectedThalweg(false);
      if (sections.length > 0) {
        const updated = calibrateSectionsWithCenterline(sections, originalCenterlineCoords);
        setSections(updated);
        setOriginalSections(updated);
      }
    }
  };

  // Download detected thalweg centerline as KML
  const handleDownloadThalwegKML = () => {
    if (!detectedThalwegCoords || detectedThalwegCoords.length === 0) return;
    const targetFile = originalCenterlineFile || centerlineFile;
    const fileName = targetFile ? `dem_talveg_${targetFile.name.replace('.kml', '')}.kml` : 'dem_talveg_eksen.kml';
    const kmlFile = coordsToKMLFile(detectedThalwegCoords, fileName);
    
    const url = URL.createObjectURL(kmlFile);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // Handle Bank Stations KML Upload (Fixed: Both Left & Right Banks parsed & calibrated)
  const handleBanksUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0];
      setBanksFile(file);
      try {
        const parsed = await parseKMLBankLines(file, centerlineCoords);
        const lCoords = parsed.leftBank?.coords || [];
        const rCoords = parsed.rightBank?.coords || [];
        
        setLeftBankCoords(lCoords);
        setRightBankCoords(rCoords);
        setBankCoords(lCoords.length > 0 ? lCoords : rCoords);
        setBankLinesInfo({
          leftName: parsed.leftBank?.name || (lCoords.length > 0 ? 'Sol Kıyı' : undefined),
          rightName: parsed.rightBank?.name || (rCoords.length > 0 ? 'Sağ Kıyı' : undefined),
          totalLines: parsed.allLines.length,
          totalPoints: parsed.totalPoints
        });

        // Automatically calibrate existing cross sections with true bank lines!
        if (sections.length > 0 && (lCoords.length > 0 || rCoords.length > 0)) {
          const calibrated = calibrateSectionsWithBankLines(sections, lCoords, rCoords);
          setSections(calibrated);
        }
      } catch (err: any) {
        console.error("Kıyı KML koordinatları okunamadı:", err);
        alert("Kıyı çizgileri KML dosyası okunamadı: " + err.message);
      }
    }
  };

  // Swap Left & Right bank lines
  const handleSwapBankLines = () => {
    const tempL = [...leftBankCoords];
    const tempR = [...rightBankCoords];
    setLeftBankCoords(tempR);
    setRightBankCoords(tempL);
    if (bankLinesInfo) {
      setBankLinesInfo({
        ...bankLinesInfo,
        leftName: bankLinesInfo.rightName || 'Sol Şev Üstü',
        rightName: bankLinesInfo.leftName || 'Sağ Şev Üstü'
      });
    }
    if (sections.length > 0) {
      const calibrated = calibrateSectionsWithBankLines(sections, tempR, tempL);
      setSections(calibrated);
    }
  };

  // Automatically detect river bank tops (şev üstleri / breaklines) from DEM and Centerline
  const handleDetectBankTops = async (searchCorridor: number = bankTopsCorridorWidth) => {
    if (!demFile) {
      alert("Lütfen önce bir DEM (Topografya) GeoTIFF dosyası yükleyin.");
      return;
    }
    if (!centerlineFile && centerlineCoords.length === 0) {
      alert("Lütfen önce Dere Ekseni (KML) yükleyin.");
      return;
    }

    const effectiveCorridor = Math.max(10, Math.min(600, Math.round(searchCorridor || 80)));
    setBankTopsCorridorWidth(effectiveCorridor);
    setIsDetectingBankTops(true);
    try {
      const targetInput = centerlineFile || centerlineCoords;
      const result = await detectBankTopsFromDEM(
        demFile,
        targetInput,
        effectiveCorridor,
        10, // 10m spacing along river
        selectedCRS.def
      );

      setBankTopsResult(result);
      setLeftBankCoords(result.leftBankCoords);
      setRightBankCoords(result.rightBankCoords);
      setBankCoords(result.leftBankCoords);

      // Construct a KML file object for the detected bank lines
      const kmlFile = bankCoordsToKMLFile(
        result.leftBankCoords,
        result.rightBankCoords,
        'dem_tespit_sev_ustleri.kml'
      );
      setBanksFile(kmlFile);

      setBankLinesInfo({
        leftName: 'Sol Şev Üstü (DEM)',
        rightName: 'Sağ Şev Üstü (DEM)',
        totalLines: 2,
        totalPoints: result.leftBankCoords.length + result.rightBankCoords.length
      });

      // Automatically calibrate existing cross sections with true bank lines!
      if (sections.length > 0) {
        const calibrated = calibrateSectionsWithBankLines(sections, result.leftBankCoords, result.rightBankCoords);
        setSections(calibrated);
        setOriginalSections(calibrated);
      }
      if (deletedSectionsList.length > 0) {
        const calDeleted = calibrateSectionsWithBankLines(deletedSectionsList, result.leftBankCoords, result.rightBankCoords);
        setDeletedSectionsList(calDeleted);
      }
    } catch (err: any) {
      console.error("DEM Şev Üstü Tespiti Hatası:", err);
      alert("DEM verisinden dere şev üstleri tespit edilirken hata oluştu: " + (err.message || err));
    } finally {
      setIsDetectingBankTops(false);
    }
  };

  // Download detected bank tops as KML file
  const handleDownloadBankTopsKML = () => {
    if (leftBankCoords.length === 0 && rightBankCoords.length === 0) return;
    const kmlFile = bankCoordsToKMLFile(
      leftBankCoords,
      rightBankCoords,
      'dem_tespit_sev_ustleri.kml'
    );
    const url = URL.createObjectURL(kmlFile);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'dem_tespit_sev_ustleri.kml';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // Unified Cross-Section Calibration Handler: updates Sol Şev Üstü, Dere Talveg/Ekseni, Sağ Şev Üstü & syncs map polylines
  const handleUpdateSectionGeometry = (
    stationOrIndex: number,
    patch: { bankLeftX?: number; centerlineX?: number; bankRightX?: number }
  ) => {
    const currentSections = sectionsRef.current;
    if (!currentSections || currentSections.length === 0) return;

    const targetIdx = currentSections.findIndex(
      (sec, idx) => sec.station === stationOrIndex || idx === stationOrIndex
    );
    if (targetIdx < 0) return;

    const prevSec = targetIdx > 0 ? currentSections[targetIdx - 1] : null;
    const nextSec = targetIdx < currentSections.length - 1 ? currentSections[targetIdx + 1] : null;
    const targetBefore = currentSections[targetIdx];

    const minX = targetBefore.profile[0]?.x ?? 0;
    const maxX = targetBefore.profile[targetBefore.profile.length - 1]?.x ?? 100;
    const curCenterX =
      targetBefore.centerlineX != null && !Number.isNaN(targetBefore.centerlineX)
        ? targetBefore.centerlineX
        : (targetBefore.bankLeftX + targetBefore.bankRightX) / 2;

    const minGap = 0.5;
    let nextLeft =
      patch.bankLeftX !== undefined && !Number.isNaN(patch.bankLeftX)
        ? patch.bankLeftX
        : targetBefore.bankLeftX;
    let nextRight =
      patch.bankRightX !== undefined && !Number.isNaN(patch.bankRightX)
        ? patch.bankRightX
        : targetBefore.bankRightX;
    let nextCenter =
      patch.centerlineX !== undefined && !Number.isNaN(patch.centerlineX)
        ? patch.centerlineX
        : curCenterX;

    // Clamp to cross-section bounds
    nextLeft = Math.max(minX, Math.min(maxX - minGap * 2, nextLeft));
    nextRight = Math.min(maxX, Math.max(minX + minGap * 2, nextRight));

    if (patch.centerlineX !== undefined && patch.bankLeftX === undefined && patch.bankRightX === undefined) {
      nextCenter = Math.max(nextLeft + minGap, Math.min(nextRight - minGap, nextCenter));
    } else {
      if (patch.bankLeftX !== undefined && patch.bankRightX === undefined) {
        nextLeft = Math.min(nextLeft, nextCenter - minGap);
      }
      if (patch.bankRightX !== undefined && patch.bankLeftX === undefined) {
        nextRight = Math.max(nextRight, nextCenter + minGap);
      }
      if (nextRight < nextLeft + minGap * 2) {
        if (patch.bankLeftX !== undefined && patch.bankRightX === undefined) {
          nextLeft = Math.max(minX, nextRight - minGap * 2);
        } else {
          nextRight = Math.min(maxX, nextLeft + minGap * 2);
        }
      }
      nextCenter = Math.max(nextLeft + minGap, Math.min(nextRight - minGap, nextCenter));
    }

    const round2 = (v: number) => Math.round(v * 100) / 100;
    const validLeftX = round2(nextLeft);
    const validCenterX = round2(nextCenter);
    const validRightX = round2(nextRight);

    const totalW = maxX - minX;
    let updatedCenterCoord = targetBefore.centerCoord;
    if (targetBefore.cutLine && targetBefore.cutLine.length >= 2 && totalW > 0) {
      const [ptL, ptR] = targetBefore.cutLine;
      const fracC = Math.max(0, Math.min(1, (validCenterX - minX) / totalW));
      updatedCenterCoord = [
        ptL[0] + fracC * (ptR[0] - ptL[0]),
        ptL[1] + fracC * (ptR[1] - ptL[1])
      ];
    }

    const updatedSections = currentSections.map((sec, idx) => {
      if (idx !== targetIdx) return sec;
      const reclassifiedProfile = sec.profile.map(pt => ({
        ...pt,
        type:
          pt.x < validLeftX
            ? ('LOB' as const)
            : pt.x > validRightX
              ? ('ROB' as const)
              : ('MAIN' as const)
      }));
      const channelBedElevation = computeChannelBedElevation(
        reclassifiedProfile,
        validLeftX,
        validRightX,
        sec.minElevation
      );
      return {
        ...sec,
        bankLeftX: validLeftX,
        bankRightX: validRightX,
        centerlineX: validCenterX,
        talvegX: validCenterX,
        channelBedElevation,
        centerCoord: updatedCenterCoord,
        profile: reclassifiedProfile
      };
    });

    sectionsRef.current = updatedSections;
    setSections(updatedSections);
    setOriginalSections(updatedSections);

    const extracted = extractBankLinesFromSections(updatedSections);
    setLeftBankCoords(extracted.leftBankCoords);
    setRightBankCoords(extracted.rightBankCoords);
    setBankCoords(extracted.leftBankCoords);

    if (patch.centerlineX !== undefined) {
      const prevCoords = centerlineCoordsRef.current;
      const oldC = targetBefore.centerCoord || extracted.centerlineCoords[targetIdx];
      const newC = extracted.centerlineCoords[targetIdx] || updatedCenterCoord;

      let nextCoords: [number, number][];
      if (!prevCoords || prevCoords.length <= updatedSections.length + 2 || !oldC || !newC) {
        nextCoords = extracted.centerlineCoords;
      } else {
        const distM = (a: [number, number], b: [number, number]) => {
          const dLat = (b[0] - a[0]) * 111320;
          const dLon = (b[1] - a[1]) * 111320 * Math.cos((a[0] * Math.PI) / 180);
          return Math.hypot(dLat, dLon);
        };
        let closestIdx = 0;
        let minD = Infinity;
        for (let k = 0; k < prevCoords.length; k++) {
          const d = distM(prevCoords[k], oldC);
          if (d < minD) {
            minD = d;
            closestIdx = k;
          }
        }
        const neighborDists: number[] = [];
        if (prevSec?.centerCoord) neighborDists.push(distM(oldC, prevSec.centerCoord));
        if (nextSec?.centerCoord) neighborDists.push(distM(oldC, nextSec.centerCoord));
        const minNeighborDist = neighborDists.length > 0 ? Math.min(...neighborDists) : 50;
        const influenceRadius = Math.max(8, minNeighborDist * 0.85);
        const dLat = newC[0] - oldC[0];
        const dLon = newC[1] - oldC[1];

        nextCoords = prevCoords.map((pt, k) => {
          if (k === closestIdx) return [newC[0], newC[1]];
          const d = distM(pt, oldC);
          if (d < influenceRadius) {
            const w = 1 - d / influenceRadius;
            return [pt[0] + w * dLat, pt[1] + w * dLon];
          }
          return pt;
        });
      }

      centerlineCoordsRef.current = nextCoords;
      setCenterlineCoords(nextCoords);
      setCenterlineFile(coordsToKMLFile(nextCoords, 'kalibre_dere_ekseni.kml'));
    }
  };

  // Backwards-compatible wrapper for CrossSectionManagerModal
  const handleUpdateSectionBankTops = (stationOrIndex: number, newBankLeftX: number, newBankRightX: number) => {
    handleUpdateSectionGeometry(stationOrIndex, {
      bankLeftX: newBankLeftX,
      bankRightX: newBankRightX
    });
  };

  // Per-section Manning roughness (nLOB, nMain, nROB) editor handler
  const handleUpdateSectionManning = (
    stationOrIndex: number,
    patch: { nLOB?: number; nMain?: number; nROB?: number }
  ) => {
    const currentSections = sectionsRef.current;
    let targetIdx = currentSections.findIndex(s => Math.abs(s.station - stationOrIndex) < 0.5);
    if (targetIdx === -1 && stationOrIndex >= 0 && stationOrIndex < currentSections.length) {
      targetIdx = stationOrIndex;
    }
    if (targetIdx === -1) return;

    const cleanVal = (val: number | undefined) =>
      val !== undefined && !Number.isNaN(val) && val > 0 ? Number(val.toFixed(4)) : undefined;

    const updated = currentSections.map((sec, idx) => {
      if (idx !== targetIdx) return sec;
      return {
        ...sec,
        ...('nLOB' in patch ? { nLOB: cleanVal(patch.nLOB) } : {}),
        ...('nMain' in patch ? { nMain: cleanVal(patch.nMain) } : {}),
        ...('nROB' in patch ? { nROB: cleanVal(patch.nROB) } : {})
      };
    });
    sectionsRef.current = updated;
    setSections(updated);
    setOriginalSections(updated);
  };

  // Export all cross-sections (plus deleted sections & calibrated geometry lines) as a .json backup
  const handleExportCrossSectionsJSON = () => {
    if (sections.length === 0) return;
    const payload = {
      format: 'hidrogis-1d-cross-sections',
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: {
        crossSectionMode,
        crossSectionInterval,
        sectionWidth,
        downstreamSlope
      },
      sections,
      deletedSections: deletedSectionsList,
      geometry: {
        centerlineCoords,
        leftBankCoords,
        rightBankCoords
      }
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `enkesit_yedek_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    setJsonStatusMessage(`${sections.length} enkesit .json formatında yedeklendi.`);
    setTimeout(() => setJsonStatusMessage(null), 4000);
  };

  // Import cross-sections from a .json backup file and restore map lines & hydraulic properties
  const handleImportCrossSectionsJSON = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const rawText = await file.text();
      const parsed = JSON.parse(rawText);

      const rawActiveList: any[] = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.sections)
          ? parsed.sections
          : [];
      const rawDeletedList: any[] = !Array.isArray(parsed) && Array.isArray(parsed?.deletedSections)
        ? parsed.deletedSections
        : [];

      const normalizeSection = (item: any, idx: number): CrossSection | null => {
        if (!item || !Array.isArray(item.profile) || item.profile.length < 2) return null;
        const cleanProfile = item.profile
          .filter((p: any) => p && typeof p.x === 'number' && !Number.isNaN(p.x) && typeof p.z === 'number' && !Number.isNaN(p.z))
          .map((p: any) => ({
            x: Number(p.x),
            z: Number(p.z),
            type: (p.type === 'LOB' || p.type === 'MAIN' || p.type === 'ROB' ? p.type : 'MAIN') as 'LOB' | 'MAIN' | 'ROB'
          }))
          .sort((a: { x: number }, b: { x: number }) => a.x - b.x);

        if (cleanProfile.length < 2) return null;

        const minX = cleanProfile[0].x;
        const maxX = cleanProfile[cleanProfile.length - 1].x;
        const zValues = cleanProfile.map((p: { z: number }) => p.z);
        const minElevation = typeof item.minElevation === 'number' && !Number.isNaN(item.minElevation)
          ? item.minElevation
          : Math.min(...zValues);
        const maxElevation = typeof item.maxElevation === 'number' && !Number.isNaN(item.maxElevation)
          ? item.maxElevation
          : Math.max(...zValues);

        const defaultCenterX = (minX + maxX) / 2;
        const bankLeftX = typeof item.bankLeftX === 'number' && !Number.isNaN(item.bankLeftX)
          ? Math.max(minX, Math.min(maxX - 1, item.bankLeftX))
          : minX + (maxX - minX) * 0.35;
        const bankRightX = typeof item.bankRightX === 'number' && !Number.isNaN(item.bankRightX)
          ? Math.min(maxX, Math.max(bankLeftX + 1, item.bankRightX))
          : minX + (maxX - minX) * 0.65;
        const centerlineX = typeof item.centerlineX === 'number' && !Number.isNaN(item.centerlineX)
          ? item.centerlineX
          : defaultCenterX;

        let talvegX = typeof item.talvegX === 'number' && !Number.isNaN(item.talvegX)
          ? item.talvegX
          : centerlineX;
        if (item.talvegX === undefined || Number.isNaN(item.talvegX)) {
          let bestZ = Infinity;
          for (const p of cleanProfile) {
            if (p.x >= bankLeftX && p.x <= bankRightX && p.z < bestZ) {
              bestZ = p.z;
              talvegX = p.x;
            }
          }
        }

        const taggedProfile = cleanProfile.map((p: { x: number; z: number }) => ({
          x: p.x,
          z: p.z,
          type: p.x < bankLeftX ? ('LOB' as const) : p.x > bankRightX ? ('ROB' as const) : ('MAIN' as const)
        }));

        const station = typeof item.station === 'number' && !Number.isNaN(item.station)
          ? item.station
          : idx * 50;

        const cutLine = Array.isArray(item.cutLine) && item.cutLine.length === 2
          ? item.cutLine as [[number, number], [number, number]]
          : undefined;
        const centerCoord = Array.isArray(item.centerCoord) && item.centerCoord.length === 2
          ? item.centerCoord as [number, number]
          : undefined;

        const channelBedElevation =
          typeof item.channelBedElevation === 'number' && !Number.isNaN(item.channelBedElevation)
            ? item.channelBedElevation
            : computeChannelBedElevation(taggedProfile, bankLeftX, bankRightX, minElevation);

        return {
          station,
          profile: taggedProfile,
          centerCoord,
          cutLine,
          minElevation,
          channelBedElevation,
          maxElevation,
          bankLeftX: Number(bankLeftX.toFixed(2)),
          bankRightX: Number(bankRightX.toFixed(2)),
          centerlineX: Number(centerlineX.toFixed(2)),
          talvegX: Number(talvegX.toFixed(2)),
          ...(typeof item.nMain === 'number' && item.nMain > 0 ? { nMain: item.nMain } : {}),
          ...(typeof item.nLOB === 'number' && item.nLOB > 0 ? { nLOB: item.nLOB } : {}),
          ...(typeof item.nROB === 'number' && item.nROB > 0 ? { nROB: item.nROB } : {}),
          angleAdjustment: typeof item.angleAdjustment === 'number' ? item.angleAdjustment : undefined,
          isTrimmed: Boolean(item.isTrimmed),
          isIntersecting: Boolean(item.isIntersecting)
        };
      };

      const normalizedSections = rawActiveList
        .map((item, idx) => normalizeSection(item, idx))
        .filter((s): s is CrossSection => s !== null);

      if (normalizedSections.length === 0) {
        alert("Seçilen JSON dosyasında geçerli enkesit verisi bulunamadı.");
        return;
      }

      const normalizedDeleted = rawDeletedList
        .map((item, idx) => normalizeSection(item, idx))
        .filter((s): s is CrossSection => s !== null);

      sectionsRef.current = normalizedSections;
      setSections(normalizedSections);
      setOriginalSections(normalizedSections);
      setDeletedSectionsList(normalizedDeleted);
      setSelectedSectionIdx(0);
      setIsFileOpened(true);
      setSimResults([]);
      setDynamicResults(null);

      // Restore or re-extract river centerline and bank lines for the map
      const extracted = extractBankLinesFromSections(normalizedSections);
      const geom = !Array.isArray(parsed) ? parsed?.geometry : null;

      const restoredLeft = Array.isArray(geom?.leftBankCoords) && geom.leftBankCoords.length >= 2
        ? geom.leftBankCoords
        : extracted.leftBankCoords;
      const restoredRight = Array.isArray(geom?.rightBankCoords) && geom.rightBankCoords.length >= 2
        ? geom.rightBankCoords
        : extracted.rightBankCoords;
      const restoredCenter = Array.isArray(geom?.centerlineCoords) && geom.centerlineCoords.length >= 2
        ? geom.centerlineCoords
        : extracted.centerlineCoords;

      if (restoredLeft.length > 0 || restoredRight.length > 0) {
        setLeftBankCoords(restoredLeft);
        setRightBankCoords(restoredRight);
        setBankCoords(restoredLeft.length > 0 ? restoredLeft : restoredRight);
        setBankLinesInfo({
          leftName: 'Sol Şev Üstü (JSON Yedek)',
          rightName: 'Sağ Şev Üstü (JSON Yedek)',
          totalLines: 2,
          totalPoints: restoredLeft.length + restoredRight.length
        });
      }

      if (restoredCenter.length >= 2) {
        centerlineCoordsRef.current = restoredCenter;
        setCenterlineCoords(restoredCenter);
        const restoredKmlFile = coordsToKMLFile(restoredCenter, 'yedek_dere_ekseni.kml');
        setCenterlineFile(restoredKmlFile);
        if (!originalCenterlineFile) {
          setOriginalCenterlineFile(restoredKmlFile);
          setOriginalCenterlineCoords(restoredCenter);
        }
      }

      // Restore optional settings if present in backup
      const savedSettings = !Array.isArray(parsed) ? parsed?.settings : null;
      if (savedSettings) {
        if (savedSettings.crossSectionMode === 'auto' || savedSettings.crossSectionMode === 'manual') {
          setCrossSectionMode(savedSettings.crossSectionMode);
        }
        if (typeof savedSettings.crossSectionInterval === 'number' && savedSettings.crossSectionInterval > 0) {
          setCrossSectionInterval(savedSettings.crossSectionInterval);
        }
        if (typeof savedSettings.sectionWidth === 'number' && savedSettings.sectionWidth > 0) {
          setSectionWidth(savedSettings.sectionWidth);
        }
        if (typeof savedSettings.downstreamSlope === 'number' && savedSettings.downstreamSlope > 0) {
          setDownstreamSlope(savedSettings.downstreamSlope);
        }
      }

      if (normalizedSections.length >= 2) {
        const slopeCalc = calculateDownstreamSlopeFromDEM(normalizedSections);
        if (!savedSettings?.downstreamSlope) {
          setDownstreamSlope(slopeCalc.slope);
        }
        setSlopeCalculationInfo(slopeCalc);
      }

      setJsonStatusMessage(`${normalizedSections.length} enkesit "${file.name}" dosyasından içeri aktarıldı.`);
      setTimeout(() => setJsonStatusMessage(null), 4000);
    } catch (err: any) {
      console.error("JSON enkesit içe aktarma hatası:", err);
      alert("JSON dosyası okunamadı veya formatı geçersiz: " + (err.message || err));
    } finally {
      e.target.value = '';
    }
  };

  // Manual Trigger: Compute Downstream Slope from DEM Cross-Sections
  const handleCalculateSlopeFromDEM = () => {
    if (sections.length < 2) {
      alert("Mansap eğimi hesaplamak için en az 2 enkesit gereklidir. Lütfen önce enkesitleri üretin.");
      return;
    }
    const res = calculateDownstreamSlopeFromDEM(sections);
    setDownstreamSlope(res.slope);
    setSlopeCalculationInfo(res);
  };

  // Handle Manual Cross Sections KML Upload
  const handleManualCrossSectionsUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0];
      setManualKmlFile(file);
      if (!demFile) {
        alert("Lütfen önce bir DEM dosyası yükleyin.");
        return;
      }
      setIsExtracting(true);
      try {
        let data = await parseManualCrossSections(demFile, file, selectedCRS.def, centerlineCoords);
        if (data.length === 0) {
          alert("KML dosyasında geçerli enkesit çizgileri bulunamadı.");
        } else {
          // Calibrate with bank lines if available
          if (leftBankCoords.length > 0 || rightBankCoords.length > 0) {
            data = calibrateSectionsWithBankLines(data, leftBankCoords, rightBankCoords);
          } else {
            const extracted = extractBankLinesFromSections(data);
            setLeftBankCoords(extracted.leftBankCoords);
            setRightBankCoords(extracted.rightBankCoords);
            setBankCoords(extracted.leftBankCoords);
            setBankLinesInfo({
              leftName: 'Sol Şev Üstü (Manuel)',
              rightName: 'Sağ Şev Üstü (Manuel)',
              totalLines: 2,
              totalPoints: extracted.leftBankCoords.length + extracted.rightBankCoords.length
            });
          }
          setSections(data);
          setOriginalSections(data);
          setDeletedSectionsList([]);
          setSelectedSectionIdx(0);
          setIsFileOpened(true);

          // Auto-calculate downstream slope from DEM
          if (data.length >= 2) {
            const slopeCalc = calculateDownstreamSlopeFromDEM(data);
            setDownstreamSlope(slopeCalc.slope);
            setSlopeCalculationInfo(slopeCalc);
          }
        }
      } catch (err: any) {
        console.error(err);
        alert("Manuel enkesit ayrıştırma hatası: " + err.message);
      } finally {
        setIsExtracting(false);
      }
    }
  };

  // Generate Cross Sections from DEM and Centerline (Automatic mode)
  const handleGenerateSections = async (): Promise<CrossSection[] | null> => {
    if (!demFile) {
      alert("Lütfen önce bir DEM (Topografya) dosyası yükleyin.");
      return null;
    }
    if (crossSectionMode === 'manual') {
      if (!manualKmlFile) {
        alert("Lütfen manuel enkesit KML dosyasını seçin.");
        return null;
      }
      setIsExtracting(true);
      try {
        let data = await parseManualCrossSections(
          demFile,
          manualKmlFile,
          selectedCRS.def,
          centerlineCoords
        );
        if (leftBankCoords.length > 0 || rightBankCoords.length > 0) {
          data = calibrateSectionsWithBankLines(data, leftBankCoords, rightBankCoords);
        } else {
          const extracted = extractBankLinesFromSections(data);
          setLeftBankCoords(extracted.leftBankCoords);
          setRightBankCoords(extracted.rightBankCoords);
          setBankCoords(extracted.leftBankCoords);
          setBankLinesInfo({
            leftName: 'Sol Şev Üstü (Manuel)',
            rightName: 'Sağ Şev Üstü (Manuel)',
            totalLines: 2,
            totalPoints: extracted.leftBankCoords.length + extracted.rightBankCoords.length
          });
        }
        setSections(data);
        setOriginalSections(data);
        setDeletedSectionsList([]);
        setSelectedSectionIdx(0);
        setIsFileOpened(true);

        // Auto-calculate downstream slope from DEM
        if (data.length >= 2) {
          const slopeCalc = calculateDownstreamSlopeFromDEM(data);
          setDownstreamSlope(slopeCalc.slope);
          setSlopeCalculationInfo(slopeCalc);
        }
        return data;
      } catch (err: any) {
        console.error(err);
        alert("Manuel enkesit ayrıştırma hatası: " + err.message);
        return null;
      } finally {
        setIsExtracting(false);
      }
    }

    if (!centerlineFile) {
      alert("Lütfen Nehir Merkez Hattı KML dosyasını yükleyin.");
      return null;
    }
    setIsExtracting(true);
    try {
      const result = await generateCrossSections(
        demFile,
        centerlineFile,
        banksFile,
        null,
        crossSectionInterval,
        sectionWidth,
        selectedCRS?.def,
        autoDeconflictSections,
        maxAngleAdjustment
      );
      let data = result.sections;
      let deletedData = result.deletedSections || [];

      if (leftBankCoords.length > 0 || rightBankCoords.length > 0) {
        data = calibrateSectionsWithBankLines(data, leftBankCoords, rightBankCoords);
        if (deletedData.length > 0) {
          deletedData = calibrateSectionsWithBankLines(deletedData, leftBankCoords, rightBankCoords);
        }
      } else {
        const extracted = extractBankLinesFromSections(data);
        setLeftBankCoords(extracted.leftBankCoords);
        setRightBankCoords(extracted.rightBankCoords);
        setBankCoords(extracted.leftBankCoords);
        setBankLinesInfo({
          leftName: 'Sol Şev Üstü (Otomatik)',
          rightName: 'Sağ Şev Üstü (Otomatik)',
          totalLines: 2,
          totalPoints: extracted.leftBankCoords.length + extracted.rightBankCoords.length
        });
      }
      setSections(data);
      setOriginalSections(data);
      setDeletedSectionsList(deletedData);
      setSelectedSectionIdx(0);
      setIsFileOpened(true);

      if (result.report) {
        setDeconflictReport(result.report);
      } else {
        const check = checkCrossSectionIntersections(data);
        if (check.hasIntersections) {
          setDeconflictReport({
            initialCollisions: check.totalIntersections,
            angleAdjustedCount: data.filter(s => s.angleAdjustment).length,
            trimmedCount: 0,
            remainingCollisions: check.totalIntersections,
            summary: `${check.totalIntersections} adet kesişme noktası mevcut.`
          });
        } else {
          const adjusted = data.filter(s => s.angleAdjustment).length;
          if (adjusted > 0) {
            setDeconflictReport({
              initialCollisions: adjusted,
              angleAdjustedCount: adjusted,
              trimmedCount: 0,
              remainingCollisions: 0,
              summary: `Tüm kesişmeler giderildi (${adjusted} kesite ±${maxAngleAdjustment}° açı düzeltmesi uygulandı, kesit boyları orijinal genişliklerinde korundu).`
            });
          } else {
            setDeconflictReport(null);
          }
        }
      }

      // Auto-calculate downstream slope from DEM
      if (data.length >= 2) {
        const slopeCalc = calculateDownstreamSlopeFromDEM(data);
        setDownstreamSlope(slopeCalc.slope);
        setSlopeCalculationInfo(slopeCalc);
      }
      return data;
    } catch (err: any) {
      console.error(err);
      alert("Enkesit çıkarımı sırasında hata oluştu: " + err.message);
      return null;
    } finally {
      setIsExtracting(false);
    }
  };

  // Manual deconflict trigger for existing or manual cross-sections
  const handleResolveIntersections = async () => {
    if (!demFile) {
      alert("Enkesit kotlarını yeniden hesaplamak için bir DEM (GeoTIFF) dosyası gereklidir.");
      return;
    }
    if (sections.length < 2) {
      alert("Düzeltilecek enkesit bulunamadı.");
      return;
    }
    setIsDeconflicting(true);
    try {
      const { sections: resolvedSections, report } = await deconflictExistingCrossSections(
        sections,
        demFile,
        selectedCRS?.def,
        maxAngleAdjustment
      );

      // If any sections were deleted by fallback logic, track them in deletedSectionsList
      if (report.deletedStations && report.deletedStations.length > 0) {
        const deletedSet = new Set(report.deletedStations);
        const removedFromCurrent = sections.filter(s => deletedSet.has(s.station));
        if (removedFromCurrent.length > 0) {
          setDeletedSectionsList(prev => [
            ...removedFromCurrent,
            ...prev.filter(d => !deletedSet.has(d.station))
          ]);
        }
      }

      setSections(resolvedSections);
      setOriginalSections(resolvedSections);
      setDeconflictReport(report);

      if (selectedSectionIdx >= resolvedSections.length) {
        setSelectedSectionIdx(Math.max(0, resolvedSections.length - 1));
      }

      if (resolvedSections.length >= 2) {
        const slopeCalc = calculateDownstreamSlopeFromDEM(resolvedSections);
        setDownstreamSlope(slopeCalc.slope);
        setSlopeCalculationInfo(slopeCalc);
      }
    } catch (err: any) {
      console.error(err);
      alert("Kesişme düzeltme sırasında hata oluştu: " + err.message);
    } finally {
      setIsDeconflicting(false);
    }
  };

  // Section Deletion & Management Methods
  const handleDeleteSection = (indexOrStation: number) => {
    let targetIdx = -1;
    if (indexOrStation >= 0 && indexOrStation < sections.length) {
      targetIdx = indexOrStation;
    } else {
      targetIdx = sections.findIndex(s => s.station === indexOrStation);
    }
    if (targetIdx === -1 || !sections[targetIdx]) return;

    const deleted = sections[targetIdx];
    const newSections = sections.filter((_, i) => i !== targetIdx);
    setSections(newSections);
    setDeletedSectionsList(prev => [deleted, ...prev.filter(d => d.station !== deleted.station)]);

    if (selectedSectionIdx >= newSections.length) {
      setSelectedSectionIdx(Math.max(0, newSections.length - 1));
    }

    if (newSections.length >= 2) {
      const slopeCalc = calculateDownstreamSlopeFromDEM(newSections);
      setDownstreamSlope(slopeCalc.slope);
      setSlopeCalculationInfo(slopeCalc);
    }
  };

  const handleBulkDeleteSections = (stationsToDelete: number[]) => {
    if (stationsToDelete.length === 0) return;
    const stationsSet = new Set(stationsToDelete);
    const toDelete = sections.filter(s => stationsSet.has(s.station));
    const newSections = sections.filter(s => !stationsSet.has(s.station));

    setSections(newSections);
    setDeletedSectionsList(prev => [...toDelete, ...prev.filter(d => !stationsSet.has(d.station))]);
    setSelectedSectionIdx(0);

    if (newSections.length >= 2) {
      const slopeCalc = calculateDownstreamSlopeFromDEM(newSections);
      setDownstreamSlope(slopeCalc.slope);
      setSlopeCalculationInfo(slopeCalc);
    }
  };

  const handleRestoreSection = (station: number) => {
    const toRestore = deletedSectionsList.find(s => s.station === station);
    if (!toRestore) return;

    const newSections = [...sections, toRestore].sort((a, b) => a.station - b.station);
    setSections(newSections);
    setDeletedSectionsList(prev => prev.filter(s => s.station !== station));

    if (newSections.length >= 2) {
      const slopeCalc = calculateDownstreamSlopeFromDEM(newSections);
      setDownstreamSlope(slopeCalc.slope);
      setSlopeCalculationInfo(slopeCalc);
    }
  };

  const handleRestoreAllDeletedSections = () => {
    if (originalSections.length > 0) {
      setSections([...originalSections]);
      setDeletedSectionsList([]);
      if (originalSections.length >= 2) {
        const slopeCalc = calculateDownstreamSlopeFromDEM(originalSections);
        setDownstreamSlope(slopeCalc.slope);
        setSlopeCalculationInfo(slopeCalc);
      }
    } else if (deletedSectionsList.length > 0) {
      const newSections = [...sections, ...deletedSectionsList].sort((a, b) => a.station - b.station);
      setSections(newSections);
      setDeletedSectionsList([]);
      if (newSections.length >= 2) {
        const slopeCalc = calculateDownstreamSlopeFromDEM(newSections);
        setDownstreamSlope(slopeCalc.slope);
        setSlopeCalculationInfo(slopeCalc);
      }
    }
  };

  // Download Sample Hydrograph Template (.xlsx)
  const downloadHydrographTemplate = () => {
    const sampleData = [
      { 'Zaman (Saat)': 0, 'Debi (m3/s)': 20.0 },
      { 'Zaman (Saat)': 2, 'Debi (m3/s)': 35.0 },
      { 'Zaman (Saat)': 4, 'Debi (m3/s)': 65.0 },
      { 'Zaman (Saat)': 6, 'Debi (m3/s)': 120.0 },
      { 'Zaman (Saat)': 8, 'Debi (m3/s)': 210.0 },
      { 'Zaman (Saat)': 10, 'Debi (m3/s)': 330.0 },
      { 'Zaman (Saat)': 12, 'Debi (m3/s)': 450.0 }, // Peak
      { 'Zaman (Saat)': 14, 'Debi (m3/s)': 390.0 },
      { 'Zaman (Saat)': 16, 'Debi (m3/s)': 280.0 },
      { 'Zaman (Saat)': 18, 'Debi (m3/s)': 180.0 },
      { 'Zaman (Saat)': 20, 'Debi (m3/s)': 110.0 },
      { 'Zaman (Saat)': 22, 'Debi (m3/s)': 60.0 },
      { 'Zaman (Saat)': 24, 'Debi (m3/s)': 30.0 }
    ];

    const ws = XLSX.utils.json_to_sheet(sampleData);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Debi_Hidrografi");
    XLSX.writeFile(wb, "Ornek_Debi_Hidrografi_Sablonu.xlsx");
  };

  // Handle Hydrograph File Upload (.xlsx, .xls, .csv)
  const handleHydrographUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0];
      setHydrographFileName(file.name);
      try {
        const arrayBuffer = await file.arrayBuffer();
        const wb = XLSX.read(arrayBuffer, { type: 'array' });
        const firstSheetName = wb.SheetNames[0];
        const ws = wb.Sheets[firstSheetName];
        const rawData = XLSX.utils.sheet_to_json(ws, { header: 1 }) as any[][];

        const parsedPoints: HydrographPoint[] = [];

        for (let i = 0; i < rawData.length; i++) {
          const row = rawData[i];
          if (!row || row.length < 2) continue;
          const valTime = parseFloat(String(row[0]).replace(',', '.'));
          const valFlow = parseFloat(String(row[1]).replace(',', '.'));
          if (!isNaN(valTime) && !isNaN(valFlow)) {
            parsedPoints.push({ time: valTime, flow: valFlow });
          }
        }

        if (parsedPoints.length < 2) {
          alert("Yüklenen dosyada geçerli zaman ve debi değerleri bulunamadı. Lütfen şablonu referans alınız.");
          return;
        }

        // Sort by time
        parsedPoints.sort((a, b) => a.time - b.time);
        setHydrographData(parsedPoints);

        // Calculate peak flow and duration
        const maxQ = Math.max(...parsedPoints.map(p => p.flow));
        const maxT = Math.max(...parsedPoints.map(p => p.time));
        setPeakFlow(Number(maxQ.toFixed(2)));
        setSimDuration(Number(maxT.toFixed(2)));
      } catch (err: any) {
        console.error("Hidrograf okuma hatası:", err);
        alert("Hidrograf dosyası ayrıştırılamadı: " + err.message);
      }
    }
  };

  // Sync peak flow & duration metrics whenever manual hydrograph points change
  const applyHydrographPoints = (nextPoints: HydrographPoint[], customLabel?: string) => {
    setHydrographData(nextPoints);
    if (customLabel) {
      setHydrographFileName(customLabel);
    } else if (!hydrographFileName || hydrographFileName === 'Sentetik Taşkın Hidrografı') {
      setHydrographFileName('Manuel Hidrograf');
    }
    const valid = nextPoints.filter(p => Number.isFinite(p.time) && Number.isFinite(p.flow));
    if (valid.length > 0) {
      const maxQ = Math.max(...valid.map(p => p.flow));
      const maxT = Math.max(...valid.map(p => p.time));
      setPeakFlow(Number(maxQ.toFixed(2)));
      if (maxT > 0) {
        setSimDuration(Number(maxT.toFixed(2)));
      }
    }
  };

  const handleUpdateHydrographPoint = (idx: number, field: 'time' | 'flow', rawVal: string) => {
    const val = Number(rawVal);
    if (Number.isNaN(val) || val < 0) return;
    const next = hydrographData.map((pt, i) => (i === idx ? { ...pt, [field]: val } : pt));
    applyHydrographPoints(next);
  };

  const handleAddHydrographRow = () => {
    let nextTime = 0;
    let nextFlow = 15;
    if (hydrographData.length >= 2) {
      const last = hydrographData[hydrographData.length - 1];
      const prev = hydrographData[hydrographData.length - 2];
      const step = Math.max(0.5, Number((last.time - prev.time).toFixed(2)));
      nextTime = Number((last.time + step).toFixed(2));
      nextFlow = last.flow;
    } else if (hydrographData.length === 1) {
      nextTime = Number((hydrographData[0].time + 2).toFixed(2));
      nextFlow = hydrographData[0].flow;
    }
    applyHydrographPoints([...hydrographData, { time: nextTime, flow: nextFlow }]);
  };

  const handleDeleteHydrographRow = (idx: number) => {
    const next = hydrographData.filter((_, i) => i !== idx);
    applyHydrographPoints(next);
  };

  const handleSortHydrograph = () => {
    const sorted = [...hydrographData].sort((a, b) => a.time - b.time);
    applyHydrographPoints(sorted);
  };

  const handleResetManualHydrograph = () => {
    const tMid = Math.max(1, Number((simDuration * 0.35).toFixed(1)));
    const tEnd = Math.max(tMid + 2, simDuration || 24);
    const baseQ = Math.max(5, Math.round(peakFlow * 0.1));
    const starter: HydrographPoint[] = [
      { time: 0, flow: baseQ },
      { time: Number((tMid * 0.5).toFixed(1)), flow: Math.round(peakFlow * 0.45) },
      { time: tMid, flow: peakFlow },
      { time: Number(((tMid + tEnd) * 0.5).toFixed(1)), flow: Math.round(peakFlow * 0.4) },
      { time: tEnd, flow: baseQ }
    ];
    applyHydrographPoints(starter, 'Manuel Hidrograf');
  };

  const handleApplyHydrographPaste = () => {
    setHydroPasteError(null);
    const lines = hydroPasteText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const parsed: HydrographPoint[] = [];

    for (const line of lines) {
      let cols: string[];
      if (line.includes('\t') || line.includes(';')) {
        cols = line.split(/[\t;]+/).map(c => c.trim().replace(',', '.'));
      } else if (/\s+/.test(line)) {
        cols = line.split(/\s+/).map(c => c.trim().replace(',', '.'));
      } else if (line.includes(',')) {
        cols = line.split(',').map(c => c.trim());
      } else {
        continue;
      }
      if (cols.length < 2) continue;
      const t = parseFloat(cols[0]);
      const q = parseFloat(cols[1]);
      if (Number.isFinite(t) && Number.isFinite(q) && t >= 0 && q >= 0) {
        parsed.push({ time: t, flow: q });
      }
    }

    if (parsed.length < 2) {
      setHydroPasteError('En az 2 geçerli "Saat  Debi" satırı giriniz (örn: 0  15).');
      return;
    }

    parsed.sort((a, b) => a.time - b.time);
    applyHydrographPoints(parsed, 'Yapıştırılan Hidrograf');
    setHydroPasteText('');
    setHydroPasteOpen(false);
  };

  // Handle Point-type KML Upload for Hydraulic Structures (Köprü & Menfez)
  const handleStructuresKmlUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0];
      setStructuresKmlFile(file);
      try {
        const parsed = await parseKMLStructures(file, sections, centerlineCoords);
        if (parsed.length === 0) {
          alert("KML dosyasında nokta (Point / Placemark) tipinde sanat yapısı bulunamadı.");
          return;
        }
        setStructures(prev => {
          // Merge or replace
          return [...prev, ...parsed];
        });
      } catch (err: any) {
        console.error("Sanat yapısı KML okunamadı:", err);
        alert("KML dosyası okunamadı: " + err.message);
      }
    }
  };

  // Download Sample Structures Point KML
  const downloadSampleStructuresKML = () => {
    let refLat = 39.9200;
    let refLon = 32.8500;
    if (centerlineCoords.length > 0) {
      const midIdx = Math.floor(centerlineCoords.length / 2);
      refLat = centerlineCoords[midIdx][0];
      refLon = centerlineCoords[midIdx][1];
    } else if (sections.length > 0 && sections[0].centerCoord) {
      refLat = sections[0].centerCoord[0];
      refLon = sections[0].centerCoord[1];
    }

    const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Örnek Sanat Yapıları (Köprü ve Menfezler)</name>
    <description>Hidrodinamik Taşkın Analizi için Nokta (Point) Sanat Yapısı KML Dosyası</description>
    <Placemark>
      <name>K-1 Karayolu Köprüsü</name>
      <description>Genişlik: 16m, Tabliye Kotu: +4m, Ayak Sayısı: 1</description>
      <Point>
        <coordinates>${(refLon + 0.0012).toFixed(6)},${(refLat + 0.0012).toFixed(6)},105.0</coordinates>
      </Point>
    </Placemark>
    <Placemark>
      <name>M-1 Kutu Menfez (3x2m)</name>
      <description>Göz: 2x, Genişlik: 6m, Yükseklik: 2.5m</description>
      <Point>
        <coordinates>${(refLon - 0.0015).toFixed(6)},${(refLat - 0.0015).toFixed(6)},102.0</coordinates>
      </Point>
    </Placemark>
  </Document>
</kml>`;

    const blob = new Blob([kml], { type: 'application/vnd.google-earth.kml+xml;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", "Ornek_Sanat_Yapilari_Nokta.kml");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Add Manual Structure (optionally at a target station)
  const handleAddStructure = (type: StructureType = 'bridge', targetStation?: number) => {
    let defaultStation = targetStation !== undefined ? Math.round(targetStation) : 0;
    if (targetStation === undefined) {
      if (sections.length > 0) {
        defaultStation = Math.round(sections[Math.floor(sections.length / 2)].station);
      } else {
        defaultStation = (structures.length + 1) * 250;
      }
    }

    const matchedSec = sections.find(s => Math.abs(s.station - defaultStation) < 60) || sections[0];
    const bedZ = matchedSec ? getChannelBedElevation(matchedSec) : 100;
    const defaultLowChord = type === 'bridge' ? bedZ + 3.0 : bedZ + 2.0;
    const defaultRoadElev = defaultLowChord + (type === 'bridge' ? 1.2 : 0.8);

    const newStruct: HydraulicStructure = {
      id: `struct_${Date.now()}`,
      name: type === 'bridge' ? `Köprü ${structures.length + 1}` : `Menfez ${structures.length + 1}`,
      type,
      station: defaultStation,
      coordinates: matchedSec?.centerCoord,
      invertElevation: Number(bedZ.toFixed(2)),
      lowChordElevation: Number(defaultLowChord.toFixed(2)),
      roadElevation: Number(defaultRoadElev.toFixed(2)),
      openingWidth: type === 'bridge' ? 16.0 : 6.0,
      openingHeight: type === 'bridge' ? 3.0 : 2.0,
      barrelCount: 1,
      pierCount: type === 'bridge' ? 1 : 0,
      pierWidth: 0.8,
      orificeCoefficient: 0.8,
      weirCoefficient: 1.7,
      isActive: true
    };

    setStructures([...structures, newStruct]);
    setEditingStructure(newStruct);
    setIsStructureModalOpen(true);
  };

  // Interactive Map Click Handler for Structure Placement
  const handleMapLocationSelected = (lat: number, lon: number) => {
    if (editingStructure) {
      const { station, coordinates, nearestSec } = findNearestStationOnReach(lat, lon, sections);
      const bed = nearestSec ? Number(getChannelBedElevation(nearestSec).toFixed(2)) : editingStructure.invertElevation;
      const diff = editingStructure.lowChordElevation - editingStructure.invertElevation;
      const newLow = Number((bed + (diff > 0.5 ? diff : (editingStructure.type === 'bridge' ? 3.0 : 2.0))).toFixed(2));
      const roadDiff = editingStructure.roadElevation - editingStructure.lowChordElevation;
      const newRoad = Number((newLow + (roadDiff > 0.3 ? roadDiff : 1.0)).toFixed(2));

      const updated: HydraulicStructure = {
        ...editingStructure,
        station,
        coordinates,
        invertElevation: bed,
        lowChordElevation: newLow,
        roadElevation: newRoad
      };

      setEditingStructure(updated);
      setStructures(structures.map(s => s.id === updated.id ? updated : s));
    }
    setIsSelectingLocationOnMap(false);
    setIsStructureModalOpen(true);
  };

  // Interactive Map Click Handler for Source Point / Automated Hydrograph
  const handleMapHydrographLocationSelected = (lat: number, lon: number) => {
    setHydrographSourceError(null);
    setHydrographSourcePoint({
      lat: Number(lat.toFixed(6)),
      lon: Number(lon.toFixed(6)),
      label: 'Haritadan Seçilen Nokta',
    });
    setIsSelectingHydrographLocationOnMap(false);
    setIsFileOpened(true);
    if (returnToHydrographModalOnPick) {
      setReturnToHydrographModalOnPick(false);
      setIsHydrographSourceModalOpen(true);
    }
  };

  // Save Edited Structure
  const handleSaveStructure = (updated: HydraulicStructure) => {
    setStructures(structures.map(s => s.id === updated.id ? updated : s));
    setEditingStructure(null);
    setIsStructureModalOpen(false);
  };

  // Delete Structure
  const handleDeleteStructure = (id: string) => {
    setStructures(structures.filter(s => s.id !== id));
  };

  // Toggle Structure Active
  const handleToggleStructure = (id: string) => {
    setStructures(structures.map(s => s.id === id ? { ...s, isActive: !s.isActive } : s));
  };

  // Run 1D Hydrodynamic Simulation
  const handleStartAnalysis = async () => {
    let targetSections = sections;
    if (sections.length === 0) {
      if (!demFile) {
        alert("Lütfen önce bir DEM dosyası yükleyip enkesitleri çıkarın.");
        return;
      }
      const generated = await handleGenerateSections();
      if (!generated || generated.length === 0) {
        return;
      }
      targetSections = generated;
    }
    executeRouting(targetSections);
  };

  const executeRouting = (customSections?: CrossSection[]) => {
    const activeSecs = customSections || sections;
    if (activeSecs.length === 0) {
      alert("Simülasyon için en az 1 adet enkesit gereklidir.");
      return;
    }

    setIsSimulating(true);
    setTimeout(() => {
      try {
        if (flowMode === 'hydrograph') {
          // Dynamic Unsteady Routing (Saint-Venant / Hydrograph Time Stepping)
          let hydro = hydrographData;
          if (!hydro || hydro.length < 2) {
            hydro = generateSyntheticHydrograph(peakFlow, simDuration);
            setHydrographData(hydro);
          }
          const dyn = runDynamicRouting(
            activeSecs,
            hydro,
            peakFlow,
            simDuration,
            manningMain,
            manningLOB,
            manningROB,
            downstreamSlope,
            structures
          );
          setDynamicResults(dyn);
          setCurrentStepIdx(0);
          setResultDisplayMode('peak');
          setSimResults(dyn.peakResults);
          setStructureResults(dyn.structureResults);
        } else {
          // Steady 1D Standard Step Backwater Routing
          const { results, structureResults: structRes } = runRouting(
            activeSecs,
            peakFlow,
            manningMain,
            manningLOB,
            manningROB,
            downstreamSlope,
            structures
          );
          setDynamicResults(null);
          setSimResults(results);
          setStructureResults(structRes);
        }

        setIsSimulating(false);
        setIsResultPage(true);
        setResultTab('map');
        setMobileTab('preview');
      } catch (err: any) {
        console.error(err);
        alert("Simülasyon hesaplama hatası: " + err.message);
        setIsSimulating(false);
      }
    }, 1200);
  };

  // Playback timer for Dynamic Simulation
  useEffect(() => {
    let timer: any = null;
    if (isPlaying && dynamicResults && dynamicResults.timeSteps.length > 0) {
      timer = setInterval(() => {
        setCurrentStepIdx((prev) => {
          const next = prev + 1;
          if (next >= dynamicResults.timeSteps.length) {
            setIsPlaying(false);
            return prev;
          }
          return next;
        });
      }, 1000);
    }
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [isPlaying, dynamicResults]);

  // Sync displayed results with dynamic time step / peak mode
  useEffect(() => {
    if (!dynamicResults) return;
    if (resultDisplayMode === 'peak') {
      setSimResults(dynamicResults.peakResults);
      setStructureResults(dynamicResults.structureResults);
    } else if (dynamicResults.timeSteps[currentStepIdx]) {
      const step = dynamicResults.timeSteps[currentStepIdx];
      setSimResults(step.results);
      setStructureResults(step.structureResults);
    }
  }, [currentStepIdx, resultDisplayMode, dynamicResults]);

  // RAS Mapper style DEM-based Flood Depth Raster Overlay (h = WSE - DEM > 0)
  useEffect(() => {
    if (!isResultPage || !demFile || sections.length < 2 || simResults.length < 2) {
      setDemFloodOverlay(null);
      return;
    }
    let cancelled = false;
    setIsComputingDemFlood(true);
    buildDEMFloodDepthOverlay(demFile, sections, simResults, selectedCRS.def, studyAreaKml?.polygons)
      .then((overlay) => {
        if (!cancelled) setDemFloodOverlay(overlay);
      })
      .catch((err) => {
        console.error('DEM su derinliği haritası oluşturulamadı:', err);
        if (!cancelled) setDemFloodOverlay(null);
      })
      .finally(() => {
        if (!cancelled) setIsComputingDemFlood(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isResultPage, demFile, sections, simResults, selectedCRS.def, studyAreaKml]);

  // 1D Flood Inundation Polygons & Extents Computation
  const floodMapData = useMemo(() => {
    if (sections.length === 0 || simResults.length === 0) return null;

    interface SectionExtent {
      station: number;
      cutLine: [[number, number], [number, number]];
      wetLeftCoord: [number, number];
      wetRightCoord: [number, number];
      wettedWidth: number;
      waterElevation: number;
      maxDepth: number;
      velocity: number;
      isOverbank: boolean;
      idx: number;
    }

    const sectionExtents: SectionExtent[] = [];

    for (let i = 0; i < sections.length; i++) {
      const sec = sections[i];
      const res = simResults[i];
      if (!sec.cutLine || !res || sec.profile.length < 2) continue;

      const profile = sec.profile;
      const x0 = profile[0].x;
      const x1 = profile[profile.length - 1].x;
      const spanX = Math.max(1, x1 - x0);

      // Use exact hydraulic water contact boundaries from solver (avoids far-away DEM depression artifacts)
      const wetMinX = (res.waterLeftX !== undefined && !isNaN(res.waterLeftX))
        ? res.waterLeftX
        : Math.max(x0, (sec.bankLeftX + sec.bankRightX) / 2 - (res.topWidth || 5) / 2);

      const wetMaxX = (res.waterRightX !== undefined && !isNaN(res.waterRightX))
        ? res.waterRightX
        : Math.min(x1, (sec.bankLeftX + sec.bankRightX) / 2 + (res.topWidth || 5) / 2);

      const rLeft = Math.max(0, Math.min(1, (wetMinX - x0) / spanX));
      const rRight = Math.max(0, Math.min(1, (wetMaxX - x0) / spanX));

      const lat0 = sec.cutLine[0][0];
      const lon0 = sec.cutLine[0][1];
      const lat1 = sec.cutLine[1][0];
      const lon1 = sec.cutLine[1][1];

      const wetLeftCoord: [number, number] = [
        lat0 + rLeft * (lat1 - lat0),
        lon0 + rLeft * (lon1 - lon0)
      ];

      const wetRightCoord: [number, number] = [
        lat0 + rRight * (lat1 - lat0),
        lon0 + rRight * (lon1 - lon0)
      ];

      sectionExtents.push({
        station: sec.station,
        cutLine: sec.cutLine,
        wetLeftCoord,
        wetRightCoord,
        wettedWidth: Math.max(0.5, wetMaxX - wetMinX),
        waterElevation: res.waterElevation,
        maxDepth: res.maxDepth,
        velocity: res.velocity,
        isOverbank: res.isOverbank,
        idx: i
      });
    }

    if (sectionExtents.length < 2) return null;

    interface ReachPolygon {
      id: number;
      coords: [number, number][];
      stationFrom: number;
      stationTo: number;
      avgDepth: number;
      avgWse: number;
      avgWidth: number;
      avgVelocity: number;
      areaM2: number;
      isOverbank: boolean;
      fillColor: string;
      strokeColor: string;
      depthLabel: string;
    }

    const reachPolygons: ReachPolygon[] = [];
    let totalWaterAreaM2 = 0;
    let totalOverbankAreaM2 = 0;

    for (let i = 0; i < sectionExtents.length - 1; i++) {
      const s1 = sectionExtents[i];
      const s2 = sectionExtents[i + 1];

      // Quadrilateral polygon: s1.left -> s2.left -> s2.right -> s1.right
      const coords: [number, number][] = [
        s1.wetLeftCoord,
        s2.wetLeftCoord,
        s2.wetRightCoord,
        s1.wetRightCoord
      ];

      const avgDepth = (s1.maxDepth + s2.maxDepth) / 2;
      const avgWse = (s1.waterElevation + s2.waterElevation) / 2;
      const avgWidth = (s1.wettedWidth + s2.wettedWidth) / 2;
      const avgVelocity = (s1.velocity + s2.velocity) / 2;
      const dx = Math.abs(s2.station - s1.station);
      const reachArea = avgWidth * dx;
      totalWaterAreaM2 += reachArea;

      const isReachOverbank = s1.isOverbank || s2.isOverbank;
      if (isReachOverbank) {
        totalOverbankAreaM2 += reachArea;
      }

      let fillColor = '#0ea5e9';
      let strokeColor = '#0284c7';
      let depthLabel = `0.0 - ${avgDepth.toFixed(1)} m (Kanal İçi Akış - Emniyetli)`;

      if (isReachOverbank) {
        if (avgDepth >= 3.0) {
          fillColor = '#1e3a8a';
          strokeColor = '#0f172a';
          depthLabel = '> 3.0 m (Kritik Taşkın)';
        } else if (avgDepth >= 1.5) {
          fillColor = '#0369a1';
          strokeColor = '#1e3a8a';
          depthLabel = '1.5 - 3.0 m (Derin Taşkın)';
        } else if (avgDepth >= 0.5) {
          fillColor = '#0284c7';
          strokeColor = '#0369a1';
          depthLabel = '0.5 - 1.5 m (Orta Taşkın)';
        } else {
          fillColor = '#38bdf8';
          strokeColor = '#0284c7';
          depthLabel = '0.0 - 0.5 m (Sığ Taşkın)';
        }
      }

      reachPolygons.push({
        id: i,
        coords,
        stationFrom: s1.station,
        stationTo: s2.station,
        avgDepth,
        avgWse,
        avgWidth,
        avgVelocity,
        areaM2: reachArea,
        isOverbank: isReachOverbank,
        fillColor,
        strokeColor,
        depthLabel
      });
    }

    const leftBankLine: [number, number][] = sectionExtents.map(s => s.wetLeftCoord);
    const rightBankLine: [number, number][] = sectionExtents.map(s => s.wetRightCoord);
    const fullFloodPolygon: [number, number][] = [
      ...leftBankLine,
      ...rightBankLine.slice().reverse()
    ];

    const totalLengthM = Math.abs(sectionExtents[sectionExtents.length - 1].station - sectionExtents[0].station);
    const totalWaterAreaHa = totalWaterAreaM2 / 10000;
    const totalOverbankAreaHa = totalOverbankAreaM2 / 10000;
    // If overbank flooding occurred, total flood area is the overbank inundated area; otherwise canal flow area
    const totalFloodAreaM2 = totalOverbankAreaM2 > 0 ? totalOverbankAreaM2 : totalWaterAreaM2;
    const totalFloodAreaHa = totalFloodAreaM2 / 10000;
    const avgWidthTotal = totalLengthM > 0 ? totalFloodAreaM2 / totalLengthM : 0;
    const maxWidthTotal = Math.max(...sectionExtents.map(s => s.wettedWidth));

    let minLat = Infinity, maxLat = -Infinity;
    let minLon = Infinity, maxLon = -Infinity;
    fullFloodPolygon.forEach(([lat, lon]) => {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    });

    const floodBounds: [[number, number], [number, number]] = (minLat !== Infinity)
      ? [[minLat - 0.0015, minLon - 0.0015], [maxLat + 0.0015, maxLon + 0.0015]]
      : [[39.9, 32.8], [40.0, 32.9]];

    return {
      sectionExtents,
      reachPolygons,
      fullFloodPolygon,
      leftBankLine,
      rightBankLine,
      totalFloodAreaM2,
      totalFloodAreaHa,
      totalWaterAreaM2,
      totalWaterAreaHa,
      totalOverbankAreaM2,
      totalOverbankAreaHa,
      avgWidthTotal,
      maxWidthTotal,
      totalLengthM,
      floodBounds
    };
  }, [sections, simResults]);

  // Exact intersection & overlap metrics inside uploaded Study Area (İnceleme Alanı)
  const studyAreaOverlap = useMemo(() => {
    if (!studyAreaKml || studyAreaKml.polygons.length === 0 || !floodMapData) return null;
    return computeStudyAreaFloodOverlap(floodMapData.reachPolygons, studyAreaKml.polygons);
  }, [studyAreaKml, floodMapData]);

  // Export Results to CSV
  const exportToCSV = () => {
    if (simResults.length === 0) return;
    const headers = "Kesit_No,Istasyon_m,Taban_Kotu_m,Su_Kotu_m,Su_Derinligi_m,Akis_Hizi_ms,Islak_Alan_m2,Ust_Genislik_m,Froude_Sayisi,Kanal_Tasma_Durumu,Sanat_Yapisi_Etkisi,Kabarma_DeltaH_m\n";
    const rows = simResults.map((r, i) => {
      const structInfo = r.structureEffect 
        ? `${r.structureEffect.structureName} (${r.structureEffect.flowState === 'overtopping' ? 'Yol Tasti' : r.structureEffect.flowState === 'pressure' ? 'Kiris Boguldu' : 'Serbest Akis'})` 
        : '-';
      const backwater = r.structureEffect ? r.structureEffect.backwaterRise.toFixed(2) : '0.00';
      return `${i + 1},${r.station},${r.bedElevation.toFixed(2)},${r.waterElevation.toFixed(2)},${r.maxDepth.toFixed(2)},${r.velocity.toFixed(2)},${r.area.toFixed(2)},${r.topWidth.toFixed(2)},${r.froudeNumber.toFixed(2)},${r.isOverbank ? 'Taşkın Yatağında' : 'Ana Kanalda'},"${structInfo}",${backwater}`;
    }).join("\n");

    const blob = new Blob(["\uFEFF" + headers + rows], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `Hidrodinamik_Taskin_Analizi_Sonuclari_Q${peakFlow}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Build GeoJSON FeatureCollection for Hydrodynamic Flood Map (RAS Mapper Primary + 5 Core Layers)
  const buildOneDGeoJsonObject = () => {
    const hasRasMapper = Boolean(demFloodOverlay?.floodPolygonParts && demFloodOverlay.floodPolygonParts.length > 0);
    if (!hasRasMapper && (!floodMapData || floodMapData.reachPolygons.length === 0) && sections.length === 0) {
      return null;
    }

    const features: any[] = [];

    // 1. RAS Mapper DEM Flood Polygon(s) (Primary inundation geometry)
    if (hasRasMapper && demFloodOverlay?.floodPolygonParts) {
      const rasParts = (clipFloodToStudyArea && studyAreaKml && studyAreaKml.polygons.length > 0)
        ? clipDEMFloodPolygonsToStudyArea(demFloodOverlay.floodPolygonParts, studyAreaKml.polygons)
        : demFloodOverlay.floodPolygonParts;

      const rasAreaM2 = Math.round(
        (clipFloodToStudyArea && demFloodOverlay.studyAreaPixelFloodM2 !== undefined)
          ? demFloodOverlay.studyAreaPixelFloodM2
          : demFloodOverlay.pixelFloodAreaM2
      );

      if (rasParts.length === 1) {
        const p = rasParts[0];
        features.push({
          type: "Feature",
          properties: {
            layerType: "ras_mapper_flood_polygon",
            name: `RAS Mapper Taşkın Sonucu (Q=${peakFlow} m³/s)`,
            totalAreaM2: rasAreaM2,
            totalAreaHa: Number((rasAreaM2 / 10000).toFixed(2)),
            maxPixelDepth: Number(demFloodOverlay.maxPixelDepth.toFixed(2)),
            reachLengthKm: floodMapData ? Number((floodMapData.totalLengthM / 1000).toFixed(3)) : null,
            peakFlow,
            clippedToStudyArea: Boolean(clipFloodToStudyArea && studyAreaKml)
          },
          geometry: {
            type: "Polygon",
            coordinates: [
              p.outer.map(([lat, lon]) => [lon, lat]),
              ...p.holes.map(hr => hr.map(([lat, lon]) => [lon, lat]))
            ]
          }
        });
      } else if (rasParts.length > 1) {
        features.push({
          type: "Feature",
          properties: {
            layerType: "ras_mapper_flood_polygon",
            name: `RAS Mapper Taşkın Sonucu (Q=${peakFlow} m³/s)`,
            totalAreaM2: rasAreaM2,
            totalAreaHa: Number((rasAreaM2 / 10000).toFixed(2)),
            maxPixelDepth: Number(demFloodOverlay.maxPixelDepth.toFixed(2)),
            reachLengthKm: floodMapData ? Number((floodMapData.totalLengthM / 1000).toFixed(3)) : null,
            peakFlow,
            clippedToStudyArea: Boolean(clipFloodToStudyArea && studyAreaKml)
          },
          geometry: {
            type: "MultiPolygon",
            coordinates: rasParts.map(p => [
              p.outer.map(([lat, lon]) => [lon, lat]),
              ...p.holes.map(hr => hr.map(([lat, lon]) => [lon, lat]))
            ])
          }
        });
      }
    } else if (floodMapData && floodMapData.fullFloodPolygon.length >= 3) {
      // Fallback only when DEM / RAS Mapper is unavailable
      features.push({
        type: "Feature",
        properties: {
          layerType: "cross_section_envelope_fallback",
          name: `Hidrodinamik Taşkın Zarfı (Q=${peakFlow} m³/s)`,
          totalAreaM2: Math.round(floodMapData.totalFloodAreaM2),
          totalAreaHa: Number(floodMapData.totalFloodAreaHa.toFixed(2)),
          maxDepth: Number(maxDepthVal.toFixed(2)),
          reachLengthKm: Number((floodMapData.totalLengthM / 1000).toFixed(3)),
          peakFlow
        },
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              ...floodMapData.fullFloodPolygon.map(([lat, lon]) => [lon, lat]),
              [floodMapData.fullFloodPolygon[0][1], floodMapData.fullFloodPolygon[0][0]]
            ]
          ]
        }
      });
    }

    // 2. Study Area Boundary Polygon(s) if loaded
    if (studyAreaKml && studyAreaKml.polygons.length > 0) {
      studyAreaKml.polygons.forEach((ring, idx) => {
        features.push({
          type: "Feature",
          properties: {
            layerType: "study_area",
            name: studyAreaKml.polygons.length > 1 ? `${studyAreaKml.name} (#${idx + 1})` : studyAreaKml.name,
            totalStudyAreaM2: Math.round(studyAreaKml.areaM2),
            totalStudyAreaHa: Number(studyAreaKml.areaHa.toFixed(2))
          },
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                ...ring.map(([lat, lon]) => [lon, lat]),
                [ring[0][1], ring[0][0]]
              ]
            ]
          }
        });
      });
    }

    // 3. Stream Centerline (Dere Ekseni)
    if (centerlineCoords.length >= 2) {
      features.push({
        type: "Feature",
        properties: {
          layerType: "stream_centerline",
          name: centerlineFile?.name || 'Dere Ekseni'
        },
        geometry: {
          type: "LineString",
          coordinates: centerlineCoords.map(([lat, lon]) => [lon, lat])
        }
      });
    }

    // 4. Flow Source Point (Debi Kaynak Noktası)
    const fallbackSrcCoord = centerlineCoords[0] || sections[0]?.centerCoord;
    const srcLat = hydrographSourcePoint?.lat ?? fallbackSrcCoord?.[0];
    const srcLon = hydrographSourcePoint?.lon ?? fallbackSrcCoord?.[1];
    if (srcLat !== undefined && srcLon !== undefined) {
      features.push({
        type: "Feature",
        properties: {
          layerType: "flow_source_point",
          name: hydrographSourcePoint?.label || 'Debi Kaynak Noktası',
          peakFlowM3s: peakFlow,
          bedElevationM: sections[0] ? getChannelBedElevation(sections[0]) : null,
          waterElevationM: simResults[0]?.waterElevation ?? null
        },
        geometry: {
          type: "Point",
          coordinates: [srcLon, srcLat]
        }
      });
    }

    // 5. Hydraulic Cross Sections (Hidrolik Kesitler)
    sections.forEach((sec, idx) => {
      if (!sec.cutLine) return;
      const res = simResults[idx];
      features.push({
        type: "Feature",
        properties: {
          layerType: "hydraulic_cross_section",
          name: `Enkesit Km ${(sec.station / 1000).toFixed(3)}`,
          stationM: sec.station,
          waterElevationM: res ? Number(res.waterElevation.toFixed(2)) : null,
          maxDepthM: res ? Number(res.maxDepth.toFixed(2)) : null,
          velocityMs: res ? Number(res.velocity.toFixed(2)) : null,
          froudeNumber: res ? Number(res.froudeNumber.toFixed(3)) : null,
          isOverbank: res ? res.isOverbank : false
        },
        geometry: {
          type: "LineString",
          coordinates: [
            [sec.cutLine[0][1], sec.cutLine[0][0]],
            [sec.cutLine[1][1], sec.cutLine[1][0]]
          ]
        }
      });
    });

    return {
      type: "FeatureCollection",
      features
    };
  };

  // Export Results to GeoJSON (CBS ve GIS yazılımları için)
  const exportToGeoJSON = () => {
    const geojson = buildOneDGeoJsonObject();
    if (!geojson) {
      alert("Dışa aktarılacak taşkın yayılım verisi bulunamadı.");
      return;
    }

    const blob = new Blob([JSON.stringify(geojson, null, 2)], { type: "application/geo+json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `Hidrodinamik_Taskin_Yayilim_Haritasi_Q${peakFlow}.geojson`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // Build KML Polygon / MultiGeometry XML markup for RAS Mapper depth-independent flood parts
  const buildRasMapperKMLGeometry = (parts: DEMFloodPolygonPart[]): string => {
    const renderPoly = (part: DEMFloodPolygonPart) => `
          <Polygon>
            <tessellate>1</tessellate>
            <outerBoundaryIs>
              <LinearRing>
                <coordinates>
                  ${part.outer.map(([lat, lon]) => `${lon.toFixed(7)},${lat.toFixed(7)},0`).join(' ')}
                </coordinates>
              </LinearRing>
            </outerBoundaryIs>${part.holes
              .map(
                (hole) => `
            <innerBoundaryIs>
              <LinearRing>
                <coordinates>
                  ${hole.map(([lat, lon]) => `${lon.toFixed(7)},${lat.toFixed(7)},0`).join(' ')}
                </coordinates>
              </LinearRing>
            </innerBoundaryIs>`
              )
              .join('')}
          </Polygon>`;

    if (parts.length === 1) {
      return renderPoly(parts[0]);
    }
    return `
        <MultiGeometry>${parts.map(renderPoly).join('')}
        </MultiGeometry>`;
  };

  const buildOneDRasMapperKmlString = (): string | null => {
    const rawParts = demFloodOverlay?.floodPolygonParts;
    if (!demFloodOverlay || !rawParts || rawParts.length === 0) return null;

    const activeParts = (clipFloodToStudyArea && studyAreaKml && studyAreaKml.polygons.length > 0)
      ? clipDEMFloodPolygonsToStudyArea(rawParts, studyAreaKml.polygons)
      : rawParts;

    if (activeParts.length === 0) return null;

    const areaM2 = (clipFloodToStudyArea && demFloodOverlay.studyAreaPixelFloodM2 !== undefined)
      ? demFloodOverlay.studyAreaPixelFloodM2
      : demFloodOverlay.pixelFloodAreaM2;
    const areaHa = areaM2 / 10000;

    return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>RAS Mapper Taşkın Sınırı (Tek Poligon - Q=${peakFlow} m³/s)</name>
    <Style id="rasMapperSinglePoly">
      <LineStyle><color>ffff8402</color><width>2.5</width></LineStyle>
      <PolyStyle><color>80e9a50e</color><fill>1</fill><outline>1</outline></PolyStyle>
    </Style>
    <Placemark>
      <name>RAS Mapper Taşkın Poligonu (Q=${peakFlow} m³/s)</name>
      <description><![CDATA[Derinlikten Bağımsız DEM Su Yayılım Sınırı | Alan: ${Math.round(areaM2).toLocaleString()} m² (${areaHa.toFixed(2)} ha) | Maks. Piksel Derinliği: ${demFloodOverlay.maxPixelDepth.toFixed(2)} m]]></description>
      <styleUrl>#rasMapperSinglePoly</styleUrl>${buildRasMapperKMLGeometry(activeParts)}
    </Placemark>
  </Document>
</kml>`;
  };

  // Export standalone depth-independent RAS Mapper Flood Polygon as KML
  const exportRASMapperKML = () => {
    const kmlContent = buildOneDRasMapperKmlString();
    if (!kmlContent) {
      alert("Dışa aktarılacak RAS Mapper DEM su yayılım poligonu bulunamadı.");
      return;
    }

    const blob = new Blob([kmlContent], { type: 'application/vnd.google-earth.kml+xml' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `RAS_Mapper_Taskin_Poligonu_Q${peakFlow}.kml`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // Build unified Hydrodynamic KML containing strictly the 5 requested layers:
  // 1) Çalışma Alanı, 2) Dere Ekseni, 3) Debi Kaynak Noktası, 4) Hidrolik Kesitler, 5) RAS Mapper Sonucu
  const buildOneDKmlString = (): string | null => {
    const hasRas = Boolean(demFloodOverlay?.floodPolygonParts && demFloodOverlay.floodPolygonParts.length > 0);
    const hasStudyArea = Boolean(studyAreaKml && studyAreaKml.polygons.length > 0);
    const hasSourcePt = Boolean(hydrographSourcePoint || centerlineCoords.length > 0 || sections[0]?.centerCoord);
    if (sections.length === 0 && centerlineCoords.length === 0 && !hasRas && !hasStudyArea && !hasSourcePt) {
      return null;
    }

    const escXml = (v: string) =>
      String(v ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');

    let kmlContent = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Hidrodinamik Taşkın Analizi Haritası (Q=${peakFlow} m³/s)</name>
    <Style id="studyAreaPoly">
      <LineStyle><color>ff81b910</color><width>3</width></LineStyle>
      <PolyStyle><color>3381b910</color><fill>1</fill><outline>1</outline></PolyStyle>
    </Style>
    <Style id="riverLine">
      <LineStyle><color>ffffaa00</color><width>4</width></LineStyle>
    </Style>
    <Style id="sourcePointStyle">
      <IconStyle><color>ff0000ff</color><scale>1.25</scale></IconStyle>
      <LabelStyle><scale>0.95</scale></LabelStyle>
    </Style>
    <Style id="transectNorm">
      <LineStyle><color>ff00ff00</color><width>2</width></LineStyle>
    </Style>
    <Style id="transectFlood">
      <LineStyle><color>ff0055ff</color><width>3</width></LineStyle>
    </Style>
    <Style id="rasMapperSinglePoly">
      <LineStyle><color>ffff8402</color><width>2.5</width></LineStyle>
      <PolyStyle><color>80e9a50e</color><fill>1</fill><outline>1</outline></PolyStyle>
    </Style>`;

    // 1. Çalışma Alanı
    if (studyAreaKml && studyAreaKml.polygons.length > 0) {
      kmlContent += `
    <Folder>
      <name>Çalışma Alanı (${escXml(studyAreaKml.name)})</name>`;
      studyAreaKml.polygons.forEach((ring, rIdx) => {
        kmlContent += `
      <Placemark>
        <name>Çalışma Alanı #${rIdx + 1} (${studyAreaKml.areaHa.toFixed(2)} ha)</name>
        <styleUrl>#studyAreaPoly</styleUrl>
        <Polygon>
          <tessellate>1</tessellate>
          <outerBoundaryIs>
            <LinearRing>
              <coordinates>
                ${ring.map(([lat, lon]) => `${lon},${lat},0`).join(' ')} ${ring[0][1]},${ring[0][0]},0
              </coordinates>
            </LinearRing>
          </outerBoundaryIs>
        </Polygon>
      </Placemark>`;
      });
      kmlContent += `
    </Folder>`;
    }

    // 2. Dere Ekseni
    if (centerlineCoords.length > 0) {
      kmlContent += `
    <Folder>
      <name>Dere Ekseni</name>
      <Placemark>
        <name>${escXml(centerlineFile?.name || 'Dere Merkez Ekseni')}</name>
        <styleUrl>#riverLine</styleUrl>
        <LineString>
          <tessellate>1</tessellate>
          <coordinates>
            ${centerlineCoords.map(([lat, lon]) => `${lon},${lat},0`).join(' ')}
          </coordinates>
        </LineString>
      </Placemark>
    </Folder>`;
    }

    // 3. Debi Kaynak Noktası
    const fallbackSrcCoord = centerlineCoords[0] || sections[0]?.centerCoord;
    const srcLat = hydrographSourcePoint?.lat ?? fallbackSrcCoord?.[0];
    const srcLon = hydrographSourcePoint?.lon ?? fallbackSrcCoord?.[1];
    if (srcLat !== undefined && srcLon !== undefined) {
      const srcBedZ = sections[0] ? getChannelBedElevation(sections[0]) : null;
      const srcWseZ = simResults[0]?.waterElevation ?? null;
      const srcLabel = hydrographSourcePoint?.label || 'Debi Kaynak Noktası (Menba)';
      const srcDesc = [
        `Pik Debi (Q): ${peakFlow} m³/s`,
        srcBedZ !== null ? `Taban Kotu: ${srcBedZ.toFixed(2)} m` : null,
        srcWseZ !== null ? `Su Yüzü Kotu: ${srcWseZ.toFixed(2)} m` : null,
        `Konum: ${srcLat.toFixed(6)}, ${srcLon.toFixed(6)}`
      ].filter(Boolean).join(' | ');
      kmlContent += `
    <Folder>
      <name>Debi Kaynak Noktası</name>
      <Placemark>
        <name>${escXml(srcLabel)}</name>
        <description><![CDATA[${srcDesc}]]></description>
        <styleUrl>#sourcePointStyle</styleUrl>
        <Point>
          <coordinates>${srcLon.toFixed(7)},${srcLat.toFixed(7)},${srcWseZ !== null ? srcWseZ.toFixed(2) : 0}</coordinates>
        </Point>
      </Placemark>
    </Folder>`;
    }

    // 4. Hidrolik Kesitler
    if (sections.length > 0) {
      kmlContent += `
    <Folder>
      <name>Hidrolik Kesitler</name>`;
      sections.forEach((sec, idx) => {
        if (!sec.cutLine) return;
        const res = simResults[idx];
        const isOver = res ? res.isOverbank : false;
        const desc = res
          ? `İstasyon: ${sec.station}m | Su Kotu: ${res.waterElevation.toFixed(2)}m | Derinlik: ${res.maxDepth.toFixed(2)}m | Hız: ${res.velocity.toFixed(2)}m/s | Froude: ${res.froudeNumber.toFixed(2)}`
          : `İstasyon: ${sec.station}m`;

        kmlContent += `
      <Placemark>
        <name>Enkesit Km ${(sec.station / 1000).toFixed(3)}</name>
        <description><![CDATA[${desc}]]></description>
        <styleUrl>${isOver ? '#transectFlood' : '#transectNorm'}</styleUrl>
        <LineString>
          <tessellate>1</tessellate>
          <coordinates>
            ${sec.cutLine[0][1]},${sec.cutLine[0][0]},0 ${sec.cutLine[1][1]},${sec.cutLine[1][0]},0
          </coordinates>
        </LineString>
      </Placemark>`;
      });
      kmlContent += `
    </Folder>`;
    }

    // 5. RAS Mapper Sonucu (Tek Poligon / Çoklu Adacıklı Poligon)
    if (demFloodOverlay?.floodPolygonParts && demFloodOverlay.floodPolygonParts.length > 0) {
      const rasParts = (clipFloodToStudyArea && studyAreaKml && studyAreaKml.polygons.length > 0)
        ? clipDEMFloodPolygonsToStudyArea(demFloodOverlay.floodPolygonParts, studyAreaKml.polygons)
        : demFloodOverlay.floodPolygonParts;

      if (rasParts.length > 0) {
        const rasAreaM2 = (clipFloodToStudyArea && demFloodOverlay.studyAreaPixelFloodM2 !== undefined)
          ? demFloodOverlay.studyAreaPixelFloodM2
          : demFloodOverlay.pixelFloodAreaM2;
        kmlContent += `
    <Folder>
      <name>RAS Mapper Taşkın Sonucu</name>
      <Placemark>
        <name>RAS Mapper Taşkın Sınırı (Q=${peakFlow} m³/s)</name>
        <description><![CDATA[DEM Tabanlı Su Yayılım Poligonu | Alan: ${Math.round(rasAreaM2).toLocaleString()} m² (${(rasAreaM2 / 10000).toFixed(2)} ha) | Maks. Piksel Derinliği: ${demFloodOverlay.maxPixelDepth.toFixed(2)} m]]></description>
        <styleUrl>#rasMapperSinglePoly</styleUrl>${buildRasMapperKMLGeometry(rasParts)}
      </Placemark>
    </Folder>`;
      }
    }

    kmlContent += `
  </Document>
</kml>`;

    return kmlContent;
  };

  // Export Results to KML (Google Earth 3B Poligonları ve Enkesitler)
  const exportToKML = () => {
    const kmlContent = buildOneDKmlString();
    if (!kmlContent) return;

    const blob = new Blob([kmlContent], { type: 'application/vnd.google-earth.kml+xml' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `Hidrodinamik_Taskin_Yayilim_Haritasi_Q${peakFlow}.kml`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleOpenOneDZipModal = () => {
    const firstCoord = centerlineCoords[0] || sections[0]?.centerCoord;
    const effectiveSource = hydrographSourcePoint
      ? {
          label: hydrographSourcePoint.label || 'Hidrograf / Kaynak Noktası',
          lat: hydrographSourcePoint.lat,
          lon: hydrographSourcePoint.lon,
          elevationM: sections[0] ? getChannelBedElevation(sections[0]) : null,
          waterSurfaceElevationM: simResults[0]?.waterElevation ?? null,
          flowRateM3s: peakFlow,
          stationM: sections[0]?.station ?? 0,
          sourceMethod: 'Hidrodinamik Akım / Hidrograf Kaynağı',
        }
      : firstCoord
        ? {
            label: 'Menba Başlangıç Noktası',
            lat: firstCoord[0],
            lon: firstCoord[1],
            elevationM: sections[0] ? getChannelBedElevation(sections[0]) : null,
            waterSurfaceElevationM: simResults[0]?.waterElevation ?? null,
            flowRateM3s: peakFlow,
            stationM: sections[0]?.station ?? 0,
            sourceMethod: 'Dere Ekseni Menba Noktası',
          }
        : null;

    const rawBaseName =
      centerlineFile?.name?.replace(/\.(kml|kmz)$/i, '') ||
      studyAreaKml?.name ||
      demFile?.name?.replace(/\.(tiff?|asc)$/i, '') ||
      `Hidrodinamik_Taskin_Analizi_Q${peakFlow}`;

    const snapshot: ExportProjectSnapshot = {
      moduleType: 'hydrodynamic',
      moduleTitle: 'Hidrodinamik Taşkın Analizi',
      defaultProjectName: rawBaseName,
      crsCode: selectedCRS.code,
      crsName: selectedCRS.name,
      exportedAtIso: new Date().toISOString(),
      centerlineCoords,
      centerlineName: centerlineFile?.name || 'Dere Merkez Aksı',
      thalwegCoords: useDetectedThalweg || detectedThalwegCoords.length > 0 ? detectedThalwegCoords : undefined,
      leftBankCoords,
      rightBankCoords,
      studyAreaPolygons: studyAreaKml?.polygons || [],
      studyAreaName: studyAreaKml?.name,
      studyAreaHa: studyAreaKml?.areaHa,
      sourcePoint: effectiveSource,
      dem: demFile
        ? {
            file: demFile,
            fileName: demFile.name,
          }
        : null,
      roughness: {
        mode: 'hydrodynamic-zoned',
        manningLOB,
        manningMain,
        manningROB,
        sectionRows: sections.map((sec, idx) => ({
          station: sec.station,
          nLOB: sec.nLOB ?? manningLOB,
          nMain: sec.nMain ?? manningMain,
          nROB: sec.nROB ?? manningROB,
          isOverbank: simResults[idx]?.isOverbank,
        })),
      },
      downstreamSlope: {
        slope: downstreamSlope,
        percent: slopeCalculationInfo?.percent ?? downstreamSlope * 100,
        method: slopeCalculationInfo?.method || 'Manuel / Varsayılan Mansap Eğimi',
        deltaZ: slopeCalculationInfo?.deltaZ ?? null,
        reachLengthM:
          slopeCalculationInfo?.reachLength ??
          (sections.length >= 2 ? Math.abs(sections[sections.length - 1].station - sections[0].station) : null),
        upstreamZ: slopeCalculationInfo?.upstreamZ ?? null,
        downstreamZ: slopeCalculationInfo?.downstreamZ ?? null,
      },
      hydrograph: {
        flowMode,
        peakFlowM3s: peakFlow,
        durationHours: simDuration,
        sourceLabel: hydrographFileName || hydrographSourcePoint?.label || null,
        inputSeries: hydrographData.map((p) => ({ timeHours: p.time, flowM3s: p.flow })),
        upstreamSeries: dynamicResults?.upstreamHydrograph?.map((p) => ({
          timeHours: p.time,
          flowM3s: p.flow,
        })),
        downstreamSeries: dynamicResults?.downstreamHydrograph?.map((p) => ({
          timeHours: p.time,
          flowM3s: p.flow,
        })),
        peakTimeHours: dynamicResults?.peakTimeHours ?? null,
      },
      hydrodynamic: {
        sections,
        simResults,
        dynamicResults,
        structures,
        structureResults,
        floodResultKml: buildOneDKmlString(),
        rasMapperKml: buildOneDRasMapperKmlString(),
        floodGeoJson: buildOneDGeoJsonObject(),
        totalFloodAreaM2: demFloodOverlay?.pixelFloodAreaM2 ?? floodMapData?.totalFloodAreaM2,
        totalFloodAreaHa: demFloodOverlay ? demFloodOverlay.pixelFloodAreaM2 / 10000 : floodMapData?.totalFloodAreaHa,
        totalReachLengthM: floodMapData?.totalLengthM,
        rasMapperAreaM2: demFloodOverlay?.pixelFloodAreaM2,
        maxPixelDepthM: demFloodOverlay?.maxPixelDepth,
        studyAreaOverlapAreaM2: demFloodOverlay?.studyAreaPixelFloodM2 ?? studyAreaOverlap?.insideFloodAreaM2,
        studyAreaOverlapPercent:
          studyAreaKml && studyAreaKml.areaM2 > 0 && (demFloodOverlay?.studyAreaPixelFloodM2 !== undefined || studyAreaOverlap)
            ? (((demFloodOverlay?.studyAreaPixelFloodM2 ?? studyAreaOverlap?.insideFloodAreaM2) || 0) / studyAreaKml.areaM2) * 100
            : undefined,
      },
    };

    setZipSnapshot(snapshot);
    setIsZipModalOpen(true);
  };

  // Statistical calculations for results
  const maxDepthVal = simResults.length > 0 ? Math.max(...simResults.map(r => r.maxDepth)) : 0;
  const maxVelocityVal = simResults.length > 0 ? Math.max(...simResults.map(r => r.velocity)) : 0;
  const avgFroudeVal = simResults.length > 0 ? simResults.reduce((acc, r) => acc + r.froudeNumber, 0) / simResults.length : 0;
  const overbankCount = simResults.filter(r => r.isOverbank).length;
  const overbankPercent = simResults.length > 0 ? (overbankCount / simResults.length) * 100 : 0;

  const currentActiveSection = sections[selectedSectionIdx] || sections[0];
  const currentActiveResult = simResults[selectedSectionIdx] || simResults[0];

  return (
    <div className="w-full h-full flex flex-col min-h-0 overflow-hidden">
      {/* ----------------- RESULT PAGE ----------------- */}
      {isResultPage ? (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="w-full h-full flex flex-col min-h-0 space-y-2 overflow-hidden"
        >
          {/* Top Bar Action */}
          <div className="flex items-center justify-between gap-3 bg-white p-2.5 sm:p-3 rounded-2xl border border-slate-300 shadow-sm shrink-0">
            <div className="flex items-center gap-2.5">
              <div className="p-1.5 bg-cyan-100 text-cyan-800 rounded-xl">
                <BarChart3 size={18} />
              </div>
              <div>
                <h2 className="text-xs sm:text-sm font-bold text-slate-900">Hidrodinamik Taşkın Analizi Sonuçları</h2>
                <p className="text-[10px] text-slate-600 hidden sm:block">
                  Manning ve Saint-Venant akış modeli ile hesaplanan boyuna su yüzeyi profili ve enkesit hidroliği
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={() => setIsResultPage(false)}
                className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs border border-slate-300 transition-all flex items-center gap-1.5 shadow-sm cursor-pointer"
              >
                <Sliders size={13} className="text-slate-700" />
                <span>Parametreleri Düzenle</span>
              </button>

              <button
                onClick={handleOpenOneDZipModal}
                className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs shadow-sm transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <FileArchive size={13} />
                <span>ZIP Paketi İndir</span>
              </button>

              <button
                onClick={exportToKML}
                className="px-3 py-1.5 rounded-xl bg-cyan-700 hover:bg-cyan-800 text-white font-bold text-xs shadow-sm transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Download size={13} />
                <span>KML İndir</span>
              </button>
            </div>
          </div>

          {/* Main Results Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 sm:gap-4 h-full min-h-0 flex-1">
            {/* LEFT / CENTER VISUALIZATION PANEL (col-span-8) */}
            <div className="lg:col-span-8 flex flex-col gap-2.5 h-full min-h-0">
              <div className="bg-white rounded-2xl p-3 border border-slate-300 shadow-sm flex-1 flex flex-col min-h-0 relative overflow-hidden">
                {/* Result Sub-tabs Header */}
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200 shrink-0">
                  <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200">
                    <button
                      onClick={() => setResultTab('profile')}
                      className={`px-3 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer flex items-center gap-1.5 ${
                        resultTab === 'profile'
                          ? 'bg-cyan-700 text-white shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Activity size={13} />
                      <span>Boyuna Profil (WSE / EGL)</span>
                    </button>
                    <button
                      onClick={() => setResultTab('section')}
                      className={`px-3 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer flex items-center gap-1.5 ${
                        resultTab === 'section'
                          ? 'bg-cyan-700 text-white shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <SplitSquareVertical size={13} />
                      <span>Enkesit İnceleyici (X-Z)</span>
                    </button>
                    <button
                      onClick={() => setResultTab('map')}
                      className={`px-3 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer flex items-center gap-1.5 ${
                        resultTab === 'map'
                          ? 'bg-cyan-700 text-white shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <MapIcon size={13} />
                      <span>Taşkın Haritası</span>
                    </button>
                    {dynamicResults && (
                      <button
                        onClick={() => setResultTab('hydrograph')}
                        className={`px-3 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer flex items-center gap-1.5 ${
                          resultTab === 'hydrograph'
                            ? 'bg-cyan-700 text-white shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <TrendingUp size={13} />
                        <span>Dinamik Hidrograf</span>
                      </button>
                    )}
                  </div>

                  {/* Station Scrubbing Selector */}
                  <div className="flex items-center gap-2 text-xs font-bold text-slate-700">
                    <span>İstasyon:</span>
                    <select
                      value={selectedSectionIdx}
                      onChange={(e) => setSelectedSectionIdx(Number(e.target.value))}
                      className="bg-white border border-slate-300 rounded-lg px-2 py-1 text-xs font-bold text-cyan-900 shadow-sm focus:outline-none focus:ring-1 focus:ring-cyan-600 cursor-pointer"
                    >
                      {sections.map((s, idx) => (
                        <option key={idx} value={idx}>
                          Km {(s.station / 1000).toFixed(3)} ({s.station}m)
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Dynamic Hydrodynamic Time Player Bar (Active when Dynamic Simulation is available) */}
                {dynamicResults && (
                  <div className="bg-gradient-to-r from-sky-50 via-cyan-50 to-blue-50 border border-cyan-200/90 rounded-xl p-2 sm:p-2.5 my-1 flex flex-wrap items-center justify-between gap-2.5 shadow-xs shrink-0">
                    {/* Play / Pause / Step Controls */}
                    <div className="flex items-center gap-2">
                      <div className="flex items-center gap-1 bg-white p-1 rounded-lg border border-cyan-200 shadow-2xs">
                        <button
                          type="button"
                          onClick={() => {
                            setIsPlaying(false);
                            setCurrentStepIdx(Math.max(0, currentStepIdx - 1));
                            setResultDisplayMode('dynamic');
                          }}
                          disabled={currentStepIdx === 0}
                          className="p-1 hover:bg-slate-100 rounded text-slate-700 disabled:opacity-40 cursor-pointer"
                          title="Önceki Zaman Adımı"
                        >
                          <SkipBack size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (isPlaying) {
                              setIsPlaying(false);
                            } else {
                              setResultDisplayMode('dynamic');
                              if (currentStepIdx >= dynamicResults.timeSteps.length - 1) {
                                setCurrentStepIdx(0);
                              }
                              setIsPlaying(true);
                            }
                          }}
                          className={`px-2.5 py-1 rounded text-xs font-bold flex items-center gap-1 transition-all cursor-pointer ${
                            isPlaying
                              ? 'bg-amber-600 text-white hover:bg-amber-700 shadow-xs'
                              : 'bg-cyan-700 text-white hover:bg-cyan-800 shadow-xs'
                          }`}
                          title={isPlaying ? 'Durdur' : 'Oynat'}
                        >
                          {isPlaying ? <Pause size={12} /> : <Play size={12} className="fill-white" />}
                          <span>{isPlaying ? 'Durdur' : 'Oynat'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setIsPlaying(false);
                            setCurrentStepIdx(Math.min(dynamicResults.timeSteps.length - 1, currentStepIdx + 1));
                            setResultDisplayMode('dynamic');
                          }}
                          disabled={currentStepIdx >= dynamicResults.timeSteps.length - 1}
                          className="p-1 hover:bg-slate-100 rounded text-slate-700 disabled:opacity-40 cursor-pointer"
                          title="Sonraki Zaman Adımı"
                        >
                          <SkipForward size={13} />
                        </button>
                      </div>

                      <div className="flex items-center gap-1.5 text-xs">
                        <span className="font-extrabold text-cyan-950 bg-white px-2 py-1 rounded-lg border border-cyan-200 shadow-2xs font-mono">
                          ⏱️ {dynamicResults.timeSteps[currentStepIdx]?.timeFormatted || `Saat ${currentStepIdx}:00`}
                        </span>
                        <span className="text-[10px] font-bold text-slate-600 hidden md:inline">
                          Giriş: <strong className="text-cyan-800">{dynamicResults.timeSteps[currentStepIdx]?.inflowQ} m³/s</strong>
                        </span>
                        <span className="text-[10px] font-bold text-slate-600 hidden md:inline">
                          Çıkış: <strong className="text-emerald-700">{dynamicResults.timeSteps[currentStepIdx]?.outflowQ} m³/s</strong>
                        </span>
                      </div>
                    </div>

                    {/* Time Scrubbing Slider & Mode Toggle */}
                    <div className="flex items-center gap-2.5 flex-1 min-w-[200px] max-w-md">
                      <input
                        type="range"
                        min="0"
                        max={Math.max(1, dynamicResults.timeSteps.length - 1)}
                        step="1"
                        value={currentStepIdx}
                        onChange={(e) => {
                          setIsPlaying(false);
                          setCurrentStepIdx(Number(e.target.value));
                          setResultDisplayMode('dynamic');
                        }}
                        className="flex-1 h-1.5 bg-cyan-200 rounded-full appearance-none cursor-pointer accent-cyan-700"
                      />
                      <div className="flex items-center bg-white p-0.5 rounded-lg border border-cyan-200 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setIsPlaying(false);
                            setResultDisplayMode('peak');
                          }}
                          className={`px-2 py-0.5 text-[10px] font-bold rounded cursor-pointer transition-all ${
                            resultDisplayMode === 'peak'
                              ? 'bg-amber-600 text-white shadow-2xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                          title="Tüm zaman adımlarının en yüksek taşkın zarfı"
                        >
                          ⭐ Pik Zarfı
                        </button>
                        <button
                          type="button"
                          onClick={() => setResultDisplayMode('dynamic')}
                          className={`px-2 py-0.5 text-[10px] font-bold rounded cursor-pointer transition-all ${
                            resultDisplayMode === 'dynamic'
                              ? 'bg-cyan-700 text-white shadow-2xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                          title="Anlık zaman adımı seviyesi"
                        >
                          Anlık Adım
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Result Tab 1: Longitudinal Profile */}
                {resultTab === 'profile' && simResults.length > 0 && (
                  <div className="flex-1 flex flex-col min-h-0 pt-2 relative overflow-hidden">
                    <div className="flex items-center justify-between text-[11px] font-bold text-slate-700 px-1 mb-1 flex-wrap gap-2">
                      <div className="flex items-center gap-3 flex-wrap">
                        <span className="flex items-center gap-1.5">
                          <span className="w-3 h-0.5 bg-blue-600 inline-block"></span>
                          <span className="text-blue-700">Su Yüzeyi (WSE)</span>
                        </span>
                        <span className="flex items-center gap-1.5">
                          <span className="w-3 h-0.5 border-t border-dashed border-amber-600 inline-block"></span>
                          <span className="text-amber-700">Enerji Çizgisi (EGL)</span>
                        </span>
                        <span className="flex items-center gap-1.5">
                          <span className="w-3 h-0.5 border-t border-dotted border-purple-600 inline-block"></span>
                          <span className="text-purple-700">Kritik Su Kotu (yc)</span>
                        </span>
                        <span className="flex items-center gap-1.5">
                          <span className="w-3 h-0.5 bg-slate-800 inline-block"></span>
                          <span className="text-slate-800">Nehir Taban Kotu (Thalweg)</span>
                        </span>
                      </div>
                      <span className="text-slate-500 font-medium font-mono tabular-nums">Toplam Uzunluk: {(sections[sections.length - 1]?.station / 1000).toFixed(2)} km</span>
                    </div>

                    <div className="flex-1 w-full bg-slate-50 border border-slate-200 rounded-xl p-2 relative overflow-hidden flex flex-col justify-center">
                      <svg width="100%" height="100%" viewBox="0 0 800 300" preserveAspectRatio="none" className="w-full h-full">
                        {/* Horizontal Grid */}
                        <line x1="40" y1="50" x2="780" y2="50" stroke="#e2e8f0" strokeWidth="1" strokeDasharray="3 3" />
                        <line x1="40" y1="120" x2="780" y2="120" stroke="#e2e8f0" strokeWidth="1" strokeDasharray="3 3" />
                        <line x1="40" y1="190" x2="780" y2="190" stroke="#e2e8f0" strokeWidth="1" strokeDasharray="3 3" />
                        <line x1="40" y1="260" x2="780" y2="260" stroke="#cbd5e1" strokeWidth="1.5" />

                        {(() => {
                          const minZ = Math.min(...simResults.map(r => r.bedElevation));
                          const maxZ = Math.max(...simResults.map(r => Math.max(r.energyElevation, r.criticalWSE ?? r.waterElevation))) + 2;
                          const totalDist = sections[sections.length - 1]?.station || 1;

                          const mapX = (station: number) => 40 + (station / totalDist) * 740;
                          const mapY = (elev: number) => 260 - ((elev - minZ) / (maxZ - minZ || 1)) * 210;

                          const bedPoints = simResults.map(r => `${mapX(r.station)},${mapY(r.bedElevation)}`).join(' ');
                          const wsePoints = simResults.map(r => `${mapX(r.station)},${mapY(r.waterElevation)}`).join(' ');
                          const eglPoints = simResults.map(r => `${mapX(r.station)},${mapY(r.energyElevation)}`).join(' ');
                          const critPoints = simResults
                            .filter(r => r.criticalWSE !== undefined && !isNaN(r.criticalWSE))
                            .map(r => `${mapX(r.station)},${mapY(r.criticalWSE!)}`)
                            .join(' ');

                          const waterPoly = `${mapX(simResults[0].station)},${mapY(simResults[0].bedElevation)} ` +
                            simResults.map(r => `${mapX(r.station)},${mapY(r.waterElevation)}`).join(' ') +
                            ` ${mapX(simResults[simResults.length - 1].station)},${mapY(simResults[simResults.length - 1].bedElevation)} ` +
                            simResults.slice().reverse().map(r => `${mapX(r.station)},${mapY(r.bedElevation)}`).join(' ');

                          const curX = mapX(currentActiveResult?.station || 0);

                          return (
                            <>
                              <polygon points={waterPoly} fill="#0284c7" fillOpacity="0.25" />
                              <polyline points={bedPoints} fill="none" stroke="#1e293b" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
                              <polyline points={wsePoints} fill="none" stroke="#0284c7" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                              <polyline points={eglPoints} fill="none" stroke="#d97706" strokeWidth="1.5" strokeDasharray="5 3" />
                              {critPoints && (
                                <polyline points={critPoints} fill="none" stroke="#9333ea" strokeWidth="1.5" strokeDasharray="3 3" />
                              )}
                              <line x1={curX} y1="30" x2={curX} y2="260" stroke="#0ea5e9" strokeWidth="2" strokeDasharray="3 3" />
                              <circle cx={curX} cy={mapY(currentActiveResult?.waterElevation || 0)} r="4" fill="#0284c7" stroke="#fff" strokeWidth="2" />

                              {/* Render Hydraulic Structures (Köprü & Menfez) */}
                              {structures.filter(s => s.isActive).map(struct => {
                                const sX = mapX(struct.station);
                                const yRoad = mapY(struct.roadElevation);
                                const yLow = mapY(struct.lowChordElevation);
                                const yBed = mapY(struct.invertElevation);
                                const deckHeight = Math.max(5, yLow - yRoad);
                                const sRes = structureResults.find(sr => sr.structure.id === struct.id);
                                const isOver = sRes?.isOvertopped || false;
                                const isPress = sRes?.flowState === 'pressure';

                                return (
                                  <g key={struct.id} className="cursor-pointer">
                                    {/* Piers / Yan Duvarlar */}
                                    <line x1={sX - 5} y1={yLow} x2={sX - 5} y2={yBed} stroke="#475569" strokeWidth="2.5" />
                                    <line x1={sX + 5} y1={yLow} x2={sX + 5} y2={yBed} stroke="#475569" strokeWidth="2.5" />
                                    {/* Deck / Tabliye Gövdesi */}
                                    <rect
                                      x={sX - 16}
                                      y={yRoad}
                                      width={32}
                                      height={deckHeight}
                                      fill={isOver ? '#fca5a5' : isPress ? '#fcd34d' : '#94a3b8'}
                                      stroke={isOver ? '#dc2626' : isPress ? '#d97706' : '#334155'}
                                      strokeWidth="1.5"
                                      rx="2"
                                    />
                                    {/* Yapı İsmi */}
                                    <text
                                      x={sX}
                                      y={Math.max(22, yRoad - 6)}
                                      fontSize="9"
                                      fontWeight="bold"
                                      textAnchor="middle"
                                      fill={isOver ? '#b91c1c' : '#1e293b'}
                                    >
                                      {struct.name}
                                    </text>
                                    {/* Taşkın / Uyarı İbaresi */}
                                    {isOver && (
                                      <text
                                        x={sX}
                                        y={Math.max(12, yRoad - 16)}
                                        fontSize="8"
                                        fontWeight="extrabold"
                                        textAnchor="middle"
                                        fill="#dc2626"
                                      >
                                        ⚠️ YOL TAŞTI
                                      </text>
                                    )}
                                  </g>
                                );
                              })}
                            </>
                          );
                        })()}
                      </svg>
                    </div>

                    <div className="pt-2 px-1 flex items-center gap-3">
                      <span className="text-[10px] font-bold text-slate-600 shrink-0">Kesit Kaydırıcı:</span>
                      <input
                        type="range"
                        min="0"
                        max={Math.max(0, sections.length - 1)}
                        value={selectedSectionIdx}
                        onChange={(e) => setSelectedSectionIdx(Number(e.target.value))}
                        className="flex-1 h-1.5 bg-slate-300 rounded-full appearance-none cursor-pointer accent-cyan-700"
                      />
                      <span className="text-xs font-mono font-extrabold text-cyan-800 shrink-0">
                        {currentActiveResult?.station} m
                      </span>
                    </div>
                  </div>
                )}

                {/* Result Tab 2: Cross Section Inspector */}
                {resultTab === 'section' && currentActiveSection && currentActiveResult && (() => {
                  const matchedStruct = structures.find(s => s.isActive && Math.abs(s.station - currentActiveSection.station) < 50);
                  const matchedStructRes = matchedStruct ? structureResults.find(sr => sr.structure.id === matchedStruct.id) : null;
                  const freeboard = matchedStruct ? matchedStruct.lowChordElevation - currentActiveResult.waterElevation : 0;

                  return (
                    <div className="flex-1 flex flex-col min-h-0 pt-2 relative overflow-hidden">
                      {/* Structure Alert Banner if section has a bridge or culvert */}
                      {matchedStruct && (
                        <div className={`px-3 py-1.5 rounded-xl mb-1 text-xs flex items-center justify-between border ${
                          freeboard < 0
                            ? 'bg-red-50 text-red-900 border-red-300'
                            : freeboard < 0.5
                            ? 'bg-amber-50 text-amber-900 border-amber-300'
                            : 'bg-emerald-50 text-emerald-900 border-emerald-300'
                        }`}>
                          <div className="flex items-center gap-2">
                            <span className="font-bold">
                              {matchedStruct.type === 'bridge' ? '🌉 Köprü Geçişi' : '🔲 Menfez Geçişi'}: {matchedStruct.name}
                            </span>
                            <span className="text-[10px] bg-white/80 px-2 py-0.5 rounded-md font-mono border">
                              Kiriş Altı: {matchedStruct.lowChordElevation.toFixed(2)}m | Tabliye: {matchedStruct.roadElevation.toFixed(2)}m
                            </span>
                          </div>
                          <div className="font-bold text-[11px] flex items-center gap-1.5">
                            {freeboard < 0 ? (
                              <>
                                <ShieldAlert size={14} className="text-red-700" />
                                <span>Kiriş Boğuldu / Hava Payı: {freeboard.toFixed(2)} m</span>
                              </>
                            ) : (
                              <>
                                <ShieldCheck size={14} className="text-emerald-700" />
                                <span>Kiriş Altı Emniyetli (Hava Payı: +{freeboard.toFixed(2)} m)</span>
                              </>
                            )}
                          </div>
                        </div>
                      )}

                      <div className="flex items-center justify-between text-xs font-bold text-slate-800 px-1 mb-1 flex-wrap gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-cyan-800 font-mono tabular-nums">Kesit: Km {(currentActiveSection.station / 1000).toFixed(3)}</span>
                          {currentActiveResult.isOverbank ? (
                            <span className="text-[10px] bg-red-100 text-red-800 px-2 py-0.5 rounded-full border border-red-300">
                              ▲ Taşkın Yatağına Taştı
                            </span>
                          ) : (
                            <span className="text-[10px] bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full border border-emerald-300">
                              ● Ana Kanalda Sınırlandı
                            </span>
                          )}
                          {currentActiveResult.flowRegime && (
                            <span className={`text-[10px] px-2 py-0.5 rounded-full border font-bold ${
                              currentActiveResult.flowRegime === 'jump'
                                ? 'bg-rose-100 text-rose-900 border-rose-300'
                                : currentActiveResult.flowRegime === 'supercritical'
                                  ? 'bg-amber-100 text-amber-900 border-amber-300'
                                  : currentActiveResult.flowRegime === 'critical'
                                    ? 'bg-purple-100 text-purple-900 border-purple-300'
                                    : 'bg-sky-100 text-sky-900 border-sky-300'
                            }`}>
                              {currentActiveResult.flowRegime === 'jump'
                                ? '▲ Hidrolik Sıçrama'
                                : currentActiveResult.flowRegime === 'supercritical'
                                  ? '▲ Süperkritik'
                                  : currentActiveResult.flowRegime === 'critical'
                                    ? '◆ Kritik'
                                    : '● Subkritik'}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2.5 text-[11px] text-slate-600 font-mono tabular-nums flex-wrap">
                          <span>Su Kotu: <strong>{currentActiveResult.waterElevation.toFixed(2)} m</strong></span>
                          {currentActiveResult.criticalWSE !== undefined && (
                            <span className="text-purple-800">yc: <strong>{currentActiveResult.criticalWSE.toFixed(2)} m</strong></span>
                          )}
                          <span>Derinlik: <strong>{currentActiveResult.maxDepth.toFixed(2)} m</strong></span>
                          <span>Hız: <strong>{currentActiveResult.velocity.toFixed(2)} m/s</strong></span>
                          {currentActiveResult.alpha !== undefined && (
                            <span className="text-amber-800" title="Coriolis Enerji Katsayısı">α: <strong>{currentActiveResult.alpha.toFixed(2)}</strong></span>
                          )}
                        </div>
                      </div>

                      <div className="flex-1 w-full bg-slate-50 border border-slate-200 rounded-xl p-3 relative overflow-hidden flex items-center justify-center">
                        <svg width="100%" height="100%" viewBox="0 0 700 280" preserveAspectRatio="none" className="w-full h-full">
                          {(() => {
                            const sec = currentActiveSection;
                            const wl = currentActiveResult.waterElevation;
                            const minX = Math.min(...sec.profile.map(p => p.x));
                            const maxX = Math.max(...sec.profile.map(p => p.x));
                            const minZ = sec.minElevation;
                            const maxZ = Math.max(sec.maxElevation, wl + 1, matchedStruct ? matchedStruct.roadElevation + 0.5 : 0);

                            const mapX = (x: number) => 35 + ((x - minX) / (maxX - minX || 1)) * 630;
                            const mapZ = (z: number) => 245 - ((z - minZ) / (maxZ - minZ || 1)) * 190;

                            const groundPath = `M 35 245 ` + sec.profile.map(p => `L ${mapX(p.x)} ${mapZ(p.z)}`).join(' ') + ` L 665 245 Z`;

                            // Interpolate elevation helper
                            const getElevAt = (xVal: number) => {
                              if (xVal <= sec.profile[0].x) return sec.profile[0].z;
                              if (xVal >= sec.profile[sec.profile.length - 1].x) return sec.profile[sec.profile.length - 1].z;
                              for (let k = 0; k < sec.profile.length - 1; k++) {
                                const p1 = sec.profile[k];
                                const p2 = sec.profile[k + 1];
                                if (xVal >= p1.x && xVal <= p2.x) {
                                  const frac = (xVal - p1.x) / Math.max(1e-6, p2.x - p1.x);
                                  return p1.z + frac * (p2.z - p1.z);
                                }
                              }
                              return minZ;
                            };

                            // 1. Identify User's Dere Ekseni (Centerline)
                            const centerlineX = (sec.centerlineX != null && !isNaN(sec.centerlineX))
                              ? sec.centerlineX
                              : (sec.bankLeftX != null && sec.bankRightX != null)
                                ? (sec.bankLeftX + sec.bankRightX) / 2
                                : (minX + maxX) / 2;

                            const centerlineZ = getElevAt(centerlineX);
                            const centerlineSvgX = mapX(centerlineX);
                            const centerlineSvgY = mapZ(centerlineZ);

                            // Local thalweg strictly inside channel
                            let talvegPt = sec.profile[0];
                            let minBedZ = Infinity;
                            for (const pt of sec.profile) {
                              if (pt.x >= sec.bankLeftX && pt.x <= sec.bankRightX) {
                                if (pt.z < minBedZ) {
                                  minBedZ = pt.z;
                                  talvegPt = pt;
                                }
                              }
                            }
                            if (minBedZ === Infinity) {
                              let closestD = Infinity;
                              for (const pt of sec.profile) {
                                const d = Math.abs(pt.x - centerlineX);
                                if (d < closestD) {
                                  closestD = d;
                                  talvegPt = pt;
                                }
                              }
                            }

                            const bLeftZ = getElevAt(sec.bankLeftX);
                            const bRightZ = getElevAt(sec.bankRightX);

                            const bLeftSvgX = mapX(sec.bankLeftX);
                            const bRightSvgX = mapX(sec.bankRightX);
                            const bLeftSvgY = mapZ(bLeftZ);
                            const bRightSvgY = mapZ(bRightZ);

                            // Distances relative to the user's Dere Ekseni
                            const distLFromCenterline = Math.abs(centerlineX - sec.bankLeftX);
                            const distRFromCenterline = Math.abs(sec.bankRightX - centerlineX);
                            const totalChannelWidth = Math.abs(sec.bankRightX - sec.bankLeftX);

                            const spillElevation = Math.min(bLeftZ, bRightZ);
                            let spillLeftX = sec.bankLeftX;
                            const talvegIdx = sec.profile.indexOf(talvegPt) >= 0 ? sec.profile.indexOf(talvegPt) : Math.floor(sec.profile.length / 2);
                            if (bLeftZ > spillElevation) {
                              for (let k = talvegIdx; k >= 1; k--) {
                                const p1 = sec.profile[k];
                                const p2 = sec.profile[k - 1];
                                if (p1.z <= spillElevation && p2.z >= spillElevation) {
                                  const frac = (spillElevation - p1.z) / Math.max(1e-6, p2.z - p1.z);
                                  spillLeftX = p1.x + frac * (p2.x - p1.x);
                                  break;
                                }
                              }
                            }
                            let spillRightX = sec.bankRightX;
                            if (bRightZ > spillElevation) {
                              for (let k = talvegIdx; k < sec.profile.length - 1; k++) {
                                const p1 = sec.profile[k];
                                const p2 = sec.profile[k + 1];
                                if (p1.z <= spillElevation && p2.z >= spillElevation) {
                                  const frac = (spillElevation - p1.z) / Math.max(1e-6, p2.z - p1.z);
                                  spillRightX = p1.x + frac * (p2.x - p1.x);
                                  break;
                                }
                              }
                            }
                            const bankfullWidth = Math.max(0.5, spillRightX - spillLeftX);
                            const spillSvgL = mapX(spillLeftX);
                            const spillSvgR = mapX(spillRightX);
                            const spillSvgY = mapZ(spillElevation);
                            const wLeftX = (currentActiveResult.waterLeftX !== undefined && !isNaN(currentActiveResult.waterLeftX))
                              ? currentActiveResult.waterLeftX
                              : minX;
                            const wRightX = (currentActiveResult.waterRightX !== undefined && !isNaN(currentActiveResult.waterRightX))
                              ? currentActiveResult.waterRightX
                              : maxX;

                            const wetProfile = sec.profile.filter(p => p.x >= wLeftX - 0.1 && p.x <= wRightX + 0.1 && p.z <= wl);
                            let waterSvg = null;
                            if (wRightX > wLeftX) {
                              const firstWetX = mapX(wLeftX);
                              const lastWetX = mapX(wRightX);
                              const waterTopY = mapZ(wl);

                              const waterPath = `M ${firstWetX} ${waterTopY} ` +
                                wetProfile.map(p => `L ${mapX(p.x)} ${mapZ(p.z)}`).join(' ') +
                                ` L ${lastWetX} ${waterTopY} Z`;

                              waterSvg = (
                                <g>
                                  <path d={waterPath} fill={currentActiveResult.isOverbank ? "#ef4444" : "#0284c7"} fillOpacity="0.4" />
                                  <line x1={firstWetX} y1={waterTopY} x2={lastWetX} y2={waterTopY} stroke={currentActiveResult.isOverbank ? "#dc2626" : "#0284c7"} strokeWidth="2.5" />
                                  {currentActiveResult.criticalWSE !== undefined && currentActiveResult.criticalWSE > minZ && (
                                    <>
                                      <line
                                        x1={firstWetX}
                                        y1={mapZ(currentActiveResult.criticalWSE)}
                                        x2={lastWetX}
                                        y2={mapZ(currentActiveResult.criticalWSE)}
                                        stroke="#9333ea"
                                        strokeWidth="1.5"
                                        strokeDasharray="4 3"
                                      />
                                      <text
                                        x={Math.max(45, firstWetX + 4)}
                                        y={mapZ(currentActiveResult.criticalWSE) - 3}
                                        fontSize="8"
                                        fill="#7e22ce"
                                        fontWeight="bold"
                                      >
                                        Kritik yc: {currentActiveResult.criticalWSE.toFixed(2)}m
                                      </text>
                                    </>
                                  )}
                                  <text x={Math.min(650, lastWetX - 5)} y={waterTopY - 5} fontSize="9" textAnchor="end" fill={currentActiveResult.isOverbank ? "#b91c1c" : "#0369a1"} fontWeight="bold">
                                    Su Yüzeyi: {wl.toFixed(2)}m (h={currentActiveResult.maxDepth.toFixed(2)}m)
                                  </text>
                                </g>
                              );
                            }

                            return (
                              <>
                                <defs>
                                  <linearGradient id="groundGradRes" x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="0%" stopColor="#f8fafc" stopOpacity="0.9" />
                                    <stop offset="100%" stopColor="#e2e8f0" stopOpacity="0.7" />
                                  </linearGradient>
                                  <marker id="resArrowLeft" markerWidth="6" markerHeight="6" refX="0" refY="3" orient="auto">
                                    <polygon points="6 0, 0 3, 6 6" fill="#0284c7" />
                                  </marker>
                                  <marker id="resArrowRight" markerWidth="6" markerHeight="6" refX="6" refY="3" orient="auto">
                                    <polygon points="0 0, 6 3, 0 6" fill="#0284c7" />
                                  </marker>
                                  <marker id="spillArrowLeft" markerWidth="6" markerHeight="6" refX="0" refY="3" orient="auto">
                                    <polygon points="6 0, 0 3, 6 6" fill="#ea580c" />
                                  </marker>
                                  <marker id="spillArrowRight" markerWidth="6" markerHeight="6" refX="6" refY="3" orient="auto">
                                    <polygon points="0 0, 6 3, 0 6" fill="#ea580c" />
                                  </marker>
                                </defs>

                                {/* Background Zone Shading */}
                                <rect x={35} y={25} width={Math.max(0, bLeftSvgX - 35)} height={220} fill="#f0fdf4" fillOpacity="0.35" />
                                <rect x={bLeftSvgX} y={25} width={Math.max(0, bRightSvgX - bLeftSvgX)} height={220} fill="#ecfeff" fillOpacity="0.5" />
                                <rect x={bRightSvgX} y={25} width={Math.max(0, 665 - bRightSvgX)} height={220} fill="#fffbeb" fillOpacity="0.35" />

                                {/* Zone Labels */}
                                <text x={(35 + bLeftSvgX) / 2} y={38} fontSize="9.5" textAnchor="middle" fill="#047857" fontWeight="bold">
                                  Sol Taşkın Yatağı (LOB)
                                </text>
                                <text x={(bLeftSvgX + bRightSvgX) / 2} y={38} fontSize="10" textAnchor="middle" fill="#0369a1" fontWeight="bold">
                                  Ana Yatak (Kanal)
                                </text>
                                <text x={(bRightSvgX + 665) / 2} y={38} fontSize="9.5" textAnchor="middle" fill="#b45309" fontWeight="bold">
                                  Sağ Taşkın Yatağı (ROB)
                                </text>

                                {/* 1. Total Channel Width Dimension Line (Toplam Yatak Genişliği) */}
                                {bRightSvgX - bLeftSvgX > 25 && (
                                  <g>
                                    <line
                                      x1={bLeftSvgX + 4}
                                      y1={50}
                                      x2={bRightSvgX - 4}
                                      y2={50}
                                      stroke="#0284c7"
                                      strokeWidth="1.5"
                                      markerStart="url(#resArrowLeft)"
                                      markerEnd="url(#resArrowRight)"
                                    />
                                    <rect
                                      x={(bLeftSvgX + bRightSvgX) / 2 - 55}
                                      y={42}
                                      width={110}
                                      height={15}
                                      rx={3}
                                      fill="#ffffff"
                                      stroke="#bae6fd"
                                      strokeWidth="1"
                                    />
                                    <text
                                      x={(bLeftSvgX + bRightSvgX) / 2}
                                      y={53}
                                      fontSize="8"
                                      textAnchor="middle"
                                      fill="#0369a1"
                                      fontWeight="bold"
                                    >
                                      Toplam Yatak: {totalChannelWidth.toFixed(1)} m
                                    </text>
                                  </g>
                                )}

                                {/* 2. Bankfull Spillway Width Dimension Line (Taşma Genişliği) */}
                                {spillSvgR - spillSvgL > 25 && (
                                  <g>
                                    <line
                                      x1={spillSvgL}
                                      y1={spillSvgY}
                                      x2={spillSvgR}
                                      y2={spillSvgY}
                                      stroke="#ea580c"
                                      strokeWidth="1.8"
                                      strokeDasharray="4 2"
                                    />
                                    <line
                                      x1={spillSvgL + 4}
                                      y1={66}
                                      x2={spillSvgR - 4}
                                      y2={66}
                                      stroke="#ea580c"
                                      strokeWidth="1.3"
                                      markerStart="url(#spillArrowLeft)"
                                      markerEnd="url(#spillArrowRight)"
                                    />
                                    <rect
                                      x={(spillSvgL + spillSvgR) / 2 - 58}
                                      y={58}
                                      width={116}
                                      height={15}
                                      rx={3}
                                      fill="#fff7ed"
                                      stroke="#fed7aa"
                                      strokeWidth="1"
                                    />
                                    <text
                                      x={(spillSvgL + spillSvgR) / 2}
                                      y={69}
                                      fontSize="8"
                                      textAnchor="middle"
                                      fill="#c2410c"
                                      fontWeight="bold"
                                    >
                                      Taşma Genişliği: {bankfullWidth.toFixed(1)} m (Kot: {spillElevation.toFixed(2)}m)
                                    </text>
                                  </g>
                                )}

                                {/* Ground Polyline */}
                                <path d={groundPath} fill="url(#groundGradRes)" stroke="#1e293b" strokeWidth="2.5" strokeLinejoin="round" />
                                {waterSvg}

                                {/* 1. Sol Şev Üstü (Left Bank Top) Line & Marker with Talveg Distance */}
                                <line x1={bLeftSvgX} y1="20" x2={bLeftSvgX} y2="245" stroke="#059669" strokeWidth="2" strokeDasharray="5 3" />
                                <circle cx={bLeftSvgX} cy={bLeftSvgY} r="4.5" fill="#10b981" stroke="#064e3b" strokeWidth="1.5" />
                                <g transform={`translate(${Math.max(45, bLeftSvgX)}, 20)`}>
                                  <rect x="-52" y="-12" width="104" height="15" rx="3" fill="#ecfdf5" stroke="#a7f3d0" strokeWidth="1" />
                                  <text x="0" y="-2" fontSize="8" textAnchor="middle" fill="#065f46" fontWeight="bold">
                                    🌿 Sol Şev (Eksene -{distLFromCenterline.toFixed(1)}m)
                                  </text>
                                </g>

                                {/* 2. Yüklenen Dere Ekseni (Ana Kanal Ekseni) Line & Marker */}
                                <line x1={centerlineSvgX} y1="25" x2={centerlineSvgX} y2="245" stroke="#0284c7" strokeWidth="2" strokeDasharray="6 3" />
                                <circle cx={centerlineSvgX} cy={centerlineSvgY} r="5" fill="#0284c7" stroke="#0c4a6e" strokeWidth="2" />
                                <g transform={`translate(${Math.max(65, Math.min(635, centerlineSvgX))}, 242)`}>
                                  <rect x="-56" y="-13" width="112" height="15" rx="3" fill="#e0f2fe" stroke="#7dd3fc" strokeWidth="1" />
                                  <text x="0" y="-2" fontSize="8" textAnchor="middle" fill="#0369a1" fontWeight="bold">
                                    🌊 Dere Ekseni ({centerlineX.toFixed(1)}m | {centerlineZ.toFixed(2)}m)
                                  </text>
                                </g>

                                {/* 3. Sağ Şev Üstü (Right Bank Top) Line & Marker with Talveg Distance */}
                                <line x1={bRightSvgX} y1="20" x2={bRightSvgX} y2="245" stroke="#d97706" strokeWidth="2" strokeDasharray="5 3" />
                                <circle cx={bRightSvgX} cy={bRightSvgY} r="4.5" fill="#f59e0b" stroke="#78350f" strokeWidth="1.5" />
                                <g transform={`translate(${Math.min(655, bRightSvgX)}, 20)`}>
                                  <rect x="-52" y="-12" width="104" height="15" rx="3" fill="#fffbeb" stroke="#fde68a" strokeWidth="1" />
                                  <text x="0" y="-2" fontSize="8" textAnchor="middle" fill="#92400e" fontWeight="bold">
                                    🌾 Sağ Şev (Eksene +{distRFromCenterline.toFixed(1)}m)
                                  </text>
                                </g>

                                {/* Render Bridge / Culvert Superstructure if present */}
                                {matchedStruct && (() => {
                                  const midBankX = (sec.bankLeftX + sec.bankRightX) / 2;
                                  const halfOpening = matchedStruct.openingWidth / 2;
                                  const sLeftX = mapX(midBankX - halfOpening);
                                  const sRightX = mapX(midBankX + halfOpening);
                                  const sRoadY = mapZ(matchedStruct.roadElevation);
                                  const sLowY = mapZ(matchedStruct.lowChordElevation);
                                  const sBedY = mapZ(matchedStruct.invertElevation);

                                  return (
                                    <g>
                                      {/* Bridge deck or culvert top slab */}
                                      <rect
                                        x={sLeftX - 10}
                                        y={sRoadY}
                                        width={Math.max(20, sRightX - sLeftX + 20)}
                                        height={Math.max(6, sLowY - sRoadY)}
                                        fill="#475569"
                                        fillOpacity="0.85"
                                        stroke="#1e293b"
                                        strokeWidth="2"
                                        rx="2"
                                      />
                                      {/* Low chord line */}
                                      <line x1={sLeftX} y1={sLowY} x2={sRightX} y2={sLowY} stroke="#f59e0b" strokeWidth="2" strokeDasharray="4 2" />
                                      {/* Abutments */}
                                      <line x1={sLeftX} y1={sLowY} x2={sLeftX} y2={sBedY} stroke="#334155" strokeWidth="4" />
                                      <line x1={sRightX} y1={sLowY} x2={sRightX} y2={sBedY} stroke="#334155" strokeWidth="4" />
                                      {matchedStruct.pierCount > 0 && (
                                        <line x1={mapX(midBankX)} y1={sLowY} x2={mapX(midBankX)} y2={sBedY} stroke="#334155" strokeWidth="3" />
                                      )}
                                      <text x={mapX(midBankX)} y={Math.max(25, sRoadY - 6)} fontSize="10" fontWeight="bold" textAnchor="middle" fill="#0f172a">
                                        {matchedStruct.name} (Tabliye: {matchedStruct.roadElevation.toFixed(2)}m)
                                      </text>
                                    </g>
                                  );
                                })()}
                              </>
                            );
                          })()}
                        </svg>
                      </div>

                      <div className="pt-2 px-1 flex items-center justify-between text-[11px] text-slate-600 font-mono tabular-nums">
                        <span>Sol Bank: <strong>{currentActiveSection.bankLeftX.toFixed(1)}m</strong></span>
                        <span>Kanal Tabanı: <strong>{(currentActiveSection.channelBedElevation ?? currentActiveSection.minElevation).toFixed(2)}m</strong></span>
                        <span>Sağ Bank: <strong>{currentActiveSection.bankRightX.toFixed(1)}m</strong></span>
                      </div>
                    </div>
                  );
                })()}

                {/* Result Tab 4: Dynamic Hydrograph Routing View */}
                {resultTab === 'hydrograph' && dynamicResults && (() => {
                  const maxT = Math.max(...dynamicResults.upstreamHydrograph.map(d => d.time), 1);
                  const maxQIn = Math.max(...dynamicResults.upstreamHydrograph.map(d => d.flow), 1);
                  const maxQOut = Math.max(...dynamicResults.downstreamHydrograph.map(d => d.flow), 1);
                  const maxQ = Math.max(maxQIn, maxQOut, 10);

                  const mapX = (t: number) => 55 + (t / maxT) * 620;
                  const mapY = (q: number) => 220 - (q / maxQ) * 180;

                  const inPoints = dynamicResults.upstreamHydrograph.map(d => `${mapX(d.time)},${mapY(d.flow)}`).join(' ');
                  const inPoly = `55,220 ` + inPoints + ` ${mapX(maxT)},220`;

                  const outPoints = dynamicResults.downstreamHydrograph.map(d => `${mapX(d.time)},${mapY(d.flow)}`).join(' ');
                  const outPoly = `55,220 ` + outPoints + ` ${mapX(maxT)},220`;

                  const currentStep = dynamicResults.timeSteps[currentStepIdx] || dynamicResults.timeSteps[0];
                  const curX = mapX(currentStep ? currentStep.timeHours : 0);

                  // Find Peak Inflow and Peak Outflow
                  const peakInItem = [...dynamicResults.upstreamHydrograph].sort((a, b) => b.flow - a.flow)[0];
                  const peakOutItem = [...dynamicResults.downstreamHydrograph].sort((a, b) => b.flow - a.flow)[0];
                  const lagHours = Math.max(0, (peakOutItem?.time || 0) - (peakInItem?.time || 0));
                  const attenuationM3 = Math.max(0, (peakInItem?.flow || 0) - (peakOutItem?.flow || 0));

                  return (
                    <div className="flex-1 flex flex-col min-h-0 pt-2 relative overflow-hidden">
                      <div className="flex items-center justify-between text-xs font-bold text-slate-800 px-1 mb-1">
                        <div className="flex items-center gap-3">
                          <span className="flex items-center gap-1.5">
                            <span className="w-3 h-1 bg-cyan-600 rounded-sm inline-block"></span>
                            <span className="text-cyan-800">Memba Giriş Hidrografı (Giriş)</span>
                          </span>
                          <span className="flex items-center gap-1.5">
                            <span className="w-3 h-1 bg-emerald-600 rounded-sm inline-block"></span>
                            <span className="text-emerald-800">Mansap Çıkış Hidrografı (Ötelenmiş & Sönümlenmiş)</span>
                          </span>
                          <span className="flex items-center gap-1.5">
                            <span className="w-3 h-0.5 border-t-2 border-dashed border-red-500 inline-block"></span>
                            <span className="text-red-700">Anlık Simülasyon İmleci</span>
                          </span>
                        </div>
                        <span className="text-slate-500 text-[11px]">
                          Toplam Hesap Süresi: <strong>{maxT} Saat</strong>
                        </span>
                      </div>

                      <div className="flex-1 w-full bg-slate-50 border border-slate-200 rounded-xl p-3 relative overflow-hidden flex flex-col justify-center">
                        <svg width="100%" height="100%" viewBox="0 0 720 260" preserveAspectRatio="none" className="w-full h-full">
                          {/* Grid Lines */}
                          <line x1="55" y1="40" x2="685" y2="40" stroke="#e2e8f0" strokeDasharray="3 3" />
                          <line x1="55" y1="100" x2="685" y2="100" stroke="#e2e8f0" strokeDasharray="3 3" />
                          <line x1="55" y1="160" x2="685" y2="160" stroke="#e2e8f0" strokeDasharray="3 3" />
                          <line x1="55" y1="220" x2="685" y2="220" stroke="#cbd5e1" strokeWidth="1.5" />

                          {/* Y-axis labels */}
                          <text x="48" y="44" fontSize="9" textAnchor="end" fill="#64748b" fontWeight="bold">{(maxQ).toFixed(0)} m³/s</text>
                          <text x="48" y="104" fontSize="9" textAnchor="end" fill="#64748b" fontWeight="bold">{(maxQ * 0.66).toFixed(0)}</text>
                          <text x="48" y="164" fontSize="9" textAnchor="end" fill="#64748b" fontWeight="bold">{(maxQ * 0.33).toFixed(0)}</text>
                          <text x="48" y="223" fontSize="9" textAnchor="end" fill="#64748b" fontWeight="bold">0</text>

                          {/* Inflow Area & Polyline */}
                          <polygon points={inPoly} fill="#0284c7" fillOpacity="0.18" />
                          <polyline points={inPoints} fill="none" stroke="#0284c7" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />

                          {/* Outflow Area & Polyline */}
                          <polygon points={outPoly} fill="#10b981" fillOpacity="0.15" />
                          <polyline points={outPoints} fill="none" stroke="#059669" strokeWidth="2.5" strokeDasharray="6 3" strokeLinecap="round" strokeLinejoin="round" />

                          {/* Current time playhead cursor */}
                          <line x1={curX} y1="30" x2={curX} y2="220" stroke="#ef4444" strokeWidth="2" strokeDasharray="4 2" />
                          <circle cx={curX} cy={mapY(currentStep ? currentStep.inflowQ : 0)} r="4" fill="#0284c7" stroke="#fff" strokeWidth="2" />
                          <circle cx={curX} cy={mapY(currentStep ? currentStep.outflowQ : 0)} r="4" fill="#059669" stroke="#fff" strokeWidth="2" />

                          {/* Peak Points Markers */}
                          {peakInItem && (
                            <g>
                              <circle cx={mapX(peakInItem.time)} cy={mapY(peakInItem.flow)} r="5" fill="#0369a1" stroke="#fff" strokeWidth="2" />
                              <text x={mapX(peakInItem.time)} y={mapY(peakInItem.flow) - 8} fontSize="9" fontWeight="bold" fill="#0369a1" textAnchor="middle">
                                Giriş Pik: {peakInItem.flow} m³/s ({peakInItem.time}. saat)
                              </text>
                            </g>
                          )}
                          {peakOutItem && (
                            <g>
                              <circle cx={mapX(peakOutItem.time)} cy={mapY(peakOutItem.flow)} r="5" fill="#047857" stroke="#fff" strokeWidth="2" />
                              <text x={mapX(peakOutItem.time)} y={mapY(peakOutItem.flow) - 8} fontSize="9" fontWeight="bold" fill="#047857" textAnchor="middle">
                                Çıkış Pik: {peakOutItem.flow} m³/s ({peakOutItem.time}. saat)
                              </text>
                            </g>
                          )}
                        </svg>
                      </div>

                      {/* Hydrodynamic Routing Summary Metrics Card */}
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2">
                        <div className="bg-cyan-50 border border-cyan-200 p-2 rounded-xl text-xs">
                          <span className="text-[10px] text-cyan-800 font-bold block">Giriş (Memba) Pik:</span>
                          <span className="font-extrabold text-cyan-950 text-sm">{peakInItem?.flow || 0} m³/s</span>
                          <span className="text-[9px] text-cyan-700 block">{peakInItem?.time || 0}. Saatte</span>
                        </div>
                        <div className="bg-emerald-50 border border-emerald-200 p-2 rounded-xl text-xs">
                          <span className="text-[10px] text-emerald-800 font-bold block">Çıkış (Mansap) Pik:</span>
                          <span className="font-extrabold text-emerald-950 text-sm">{peakOutItem?.flow || 0} m³/s</span>
                          <span className="text-[9px] text-emerald-700 block">{peakOutItem?.time || 0}. Saatte</span>
                        </div>
                        <div className="bg-amber-50 border border-amber-200 p-2 rounded-xl text-xs">
                          <span className="text-[10px] text-amber-800 font-bold block">Pik Öteleme (Lag):</span>
                          <span className="font-extrabold text-amber-950 text-sm">+{lagHours.toFixed(1)} Saat</span>
                          <span className="text-[9px] text-amber-700 block">Dalgacık Seyir Süresi</span>
                        </div>
                        <div className="bg-blue-50 border border-blue-200 p-2 rounded-xl text-xs">
                          <span className="text-[10px] text-blue-800 font-bold block">Kanal Sönümlemesi:</span>
                          <span className="font-extrabold text-blue-950 text-sm">-%{((attenuationM3 / Math.max(1, peakInItem?.flow || 1)) * 100).toFixed(1)}</span>
                          <span className="text-[9px] text-blue-700 block">(-{attenuationM3.toFixed(1)} m³/s pik kaybı)</span>
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {/* Result Tab 3: Interactive Flooded Map */}
                {resultTab === 'map' && (
                  <div className="flex-1 w-full min-h-0 rounded-xl overflow-hidden border border-slate-300 relative shadow-inner mt-2 flex flex-col">
                    {mapDimension === '3d' && demFile ? (
                      <Terrain3DView
                        title="Hidrodinamik Taşkın Analizi · 3B DEM"
                        mode="dynamic1d"
                        crsDef={selectedCRS.def}
                        demFile={demFile}
                        sections={sections}
                        selectedSectionIdx={selectedSectionIdx}
                        centerlineCoords={centerlineCoords}
                        leftBankCoords={leftBankCoords}
                        rightBankCoords={rightBankCoords}
                        structures={structures}
                        studyAreaPolygons={studyAreaKml?.polygons || []}
                        dynamicResults={dynamicResults}
                        static1DResults={simResults}
                        currentStepIdx={currentStepIdx}
                        onChangeStepIdx={(idx) => setCurrentStepIdx(idx)}
                        resultDisplayMode={resultDisplayMode}
                        onChangeResultDisplayMode={(m) => setResultDisplayMode(m)}
                        headerRightSlot={
                          <div className="flex items-center bg-slate-900 border border-slate-700 rounded-lg p-0.5">
                            <button
                              type="button"
                              onClick={() => setMapDimension('2d')}
                              className="px-2.5 py-1 rounded-md text-[11px] font-bold text-slate-300 hover:text-white hover:bg-slate-800 flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
                            >
                              <MapIcon size={12} />
                              <span>2B Harita</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setMapDimension('3d')}
                              className="px-2.5 py-1 rounded-md text-[11px] font-bold bg-cyan-700 text-white flex items-center gap-1 cursor-pointer whitespace-nowrap"
                            >
                              <Box size={12} />
                              <span>3B Arazi</span>
                            </button>
                          </div>
                        }
                      />
                    ) : (
                      <>
                        {/* Top Floating Layer & Basemap Quick Bar */}
                        <div className="absolute top-2.5 left-2.5 right-2.5 z-[1100] flex flex-wrap items-center justify-between gap-1.5 pointer-events-none">
                          {/* Layer Toggle Chips */}
                          <div className="flex flex-wrap items-center gap-1 bg-white/95 backdrop-blur-md p-1.5 rounded-xl border border-slate-300 shadow-md pointer-events-auto">
                        <button
                          onClick={() => setShowDemFloodDepthLayer(!showDemFloodDepthLayer)}
                          className={`px-2 py-1 rounded-lg text-[10px] font-bold transition-all flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 ${
                            showDemFloodDepthLayer
                              ? 'bg-sky-700 text-white shadow-xs'
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                          title="DEM hücre kotundan hesaplanan gerçek su derinliği (RAS Mapper: h = WSE - DEM > 0)"
                        >
                          <span>🗺️</span>
                          <span>{isComputingDemFlood ? 'RAS Mapper...' : 'RAS Mapper (DEM)'}</span>
                        </button>

                        <button
                          onClick={() => setShowFloodPolygons(!showFloodPolygons)}
                          className={`px-2 py-1 rounded-lg text-[10px] font-bold transition-all flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 ${
                            showFloodPolygons 
                              ? 'bg-cyan-700 text-white shadow-xs' 
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                          title="Opsiyonel 1B enkesit trapez poligonu (varsayılan gizli)"
                        >
                          <span>🌊</span>
                          <span>1B Poligon (Opsiyonel)</span>
                        </button>

                        <button
                          onClick={() => setShowFloodBoundary(!showFloodBoundary)}
                          className={`px-2 py-1 rounded-lg text-[10px] font-bold transition-all flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 ${
                            showFloodBoundary 
                              ? 'bg-red-600 text-white shadow-xs' 
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                          title="Opsiyonel 1B sol ve sağ kesit sınır hatları (varsayılan gizli)"
                        >
                          <span>🔴</span>
                          <span>1B Sınır Hattı</span>
                        </button>

                        <button
                          onClick={() => setShowWettedWidths(!showWettedWidths)}
                          className={`px-2 py-1 rounded-lg text-[10px] font-bold transition-all flex items-center gap-1 cursor-pointer ${
                            showWettedWidths 
                              ? 'bg-blue-700 text-white shadow-xs' 
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                          title="Enkesitlerdeki su yüzeyi yayılma genişlikleri"
                        >
                          <span>📏</span>
                          <span>Su Genişlikleri</span>
                        </button>

                        <button
                          onClick={() => setShowCenterlineLayer(!showCenterlineLayer)}
                          className={`px-2 py-1 rounded-lg text-[10px] font-bold transition-all flex items-center gap-1 cursor-pointer ${
                            showCenterlineLayer 
                              ? (useDetectedThalweg ? 'bg-cyan-700 text-white shadow-xs' : 'bg-indigo-700 text-white shadow-xs')
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                          title="Nehir talveg / merkez hattı (Orijinal KML veya DEM Thalweg)"
                        >
                          <span>{useDetectedThalweg ? '🌊' : '〰️'}</span>
                          <span>{useDetectedThalweg ? 'DEM Thalweg Aksı' : 'Nehir Aksı'}</span>
                        </button>

                        {(leftBankCoords.length > 0 || rightBankCoords.length > 0 || bankCoords.length > 0) && (
                          <button
                            onClick={() => setShowBankLinesLayer(!showBankLinesLayer)}
                            className={`px-2 py-1 rounded-lg text-[10px] font-bold transition-all flex items-center gap-1 cursor-pointer ${
                              showBankLinesLayer 
                                ? 'bg-emerald-700 text-white shadow-xs' 
                                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                            }`}
                            title="Doğal kıyı hatları (Sol ve Sağ Kıyı)"
                          >
                            <span>🌿</span>
                            <span>Kıyı Çizgileri</span>
                          </button>
                        )}

                        <button
                          onClick={() => setShowTransectLines(!showTransectLines)}
                          className={`px-2 py-1 rounded-lg text-[10px] font-bold transition-all flex items-center gap-1 cursor-pointer ${
                            showTransectLines 
                              ? 'bg-slate-800 text-white shadow-xs' 
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                          title="Enkesit kesme çizgileri (Mavi: Orijinal, Yeşil: Düzeltilmiş, Kırmızı: Silinen)"
                        >
                          <span>📐</span>
                          <span>Enkesitler</span>
                        </button>

                        {deletedSectionsList.length > 0 && showTransectLines && (
                          <button
                            onClick={() => setShowDeletedSections(!showDeletedSections)}
                            className={`px-2 py-1 rounded-lg text-[10px] font-bold transition-all flex items-center gap-1 cursor-pointer ${
                              showDeletedSections 
                                ? 'bg-red-600 text-white shadow-xs' 
                                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                            }`}
                            title="Silinen kesitleri kırmızı renkle haritada göster/gizle"
                          >
                            <span>🗑️</span>
                            <span>Silinenler ({deletedSectionsList.length})</span>
                          </button>
                        )}

                        {demOverlay && (
                          <button
                            onClick={() => setShowDemReliefLayer(!showDemReliefLayer)}
                            className={`px-2 py-1 rounded-lg text-[10px] font-bold transition-all flex items-center gap-1 cursor-pointer ${
                              showDemReliefLayer
                                ? 'bg-emerald-700 text-white shadow-xs'
                                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                            }`}
                            title="DEM verisini kabartma (hillshade) olarak haritada göster/gizle"
                          >
                            <span>🏔️</span>
                            <span>DEM Kabartma</span>
                          </button>
                        )}

                        {demOverlay && showDemReliefLayer && (
                          <button
                            onClick={() => setDemReliefStyle(prev => prev === 'color' ? 'relief' : 'color')}
                            className="px-2 py-1 rounded-lg text-[10px] font-bold transition-all flex items-center gap-1 cursor-pointer bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-200"
                            title="Renkli hipsometrik kabartma ile gri gölge kabartma arasında geçiş yap"
                          >
                            <span>{demReliefStyle === 'color' ? '🎨 Renkli' : '🪨 Gri Kabartma'}</span>
                          </button>
                        )}

                        {structures.length > 0 && (
                          <button
                            onClick={() => setShowStructuresLayer(!showStructuresLayer)}
                            className={`px-2 py-1 rounded-lg text-[10px] font-bold transition-all flex items-center gap-1 cursor-pointer ${
                              showStructuresLayer 
                                ? 'bg-amber-600 text-white shadow-xs' 
                                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                            }`}
                            title="Köprü ve menfez sanat yapıları"
                          >
                            <span>🌉</span>
                            <span>Sanat Yapıları ({structures.length})</span>
                          </button>
                        )}

                        {studyAreaKml && (
                          <>
                            <button
                              onClick={() => setShowStudyAreaLayer(!showStudyAreaLayer)}
                              className={`px-2 py-1 rounded-lg text-[10px] font-bold transition-all flex items-center gap-1 cursor-pointer ${
                                showStudyAreaLayer
                                  ? 'bg-emerald-600 text-white shadow-xs'
                                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                              }`}
                              title="Yüklenen inceleme alanı (KML) poligon sınırını haritada göster/gizle"
                            >
                              <MapPin size={11} />
                              <span>İnceleme Alanı</span>
                            </button>
                            <button
                              onClick={() => setClipFloodToStudyArea(!clipFloodToStudyArea)}
                              className={`px-2 py-1 rounded-lg text-[10px] font-bold transition-all flex items-center gap-1 cursor-pointer ${
                                clipFloodToStudyArea
                                  ? 'bg-teal-700 text-white shadow-xs'
                                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200 border border-slate-200'
                              }`}
                              title="Taşkın yayılım poligonlarını yalnızca inceleme alanı içine kırpar"
                            >
                              <Scissors size={11} />
                              <span>Alana Kırp</span>
                            </button>
                          </>
                        )}
                      </div>

                      {/* 2B/3B Switch + Basemap Selector */}
                      <div className="flex items-center gap-1.5 pointer-events-auto">
                        {demFile && (
                          <div className="flex items-center bg-slate-900/95 p-0.5 rounded-xl border border-slate-700 shadow-md">
                            <button
                              type="button"
                              onClick={() => setMapDimension('2d')}
                              className="px-2.5 py-1 rounded-lg text-[10px] font-bold bg-cyan-700 text-white flex items-center gap-1 cursor-pointer whitespace-nowrap"
                            >
                              <MapIcon size={12} />
                              <span>2B Harita</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setIsPlaying(false);
                                setShowBasemapMenu(false);
                                setMapDimension('3d');
                              }}
                              className="px-2.5 py-1 rounded-lg text-[10px] font-bold text-slate-300 hover:text-white hover:bg-slate-800 transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap"
                              title="Hidrodinamik taşkın dalgasını, dere aksını ve enkesitleri aynı ekranda 3 boyutlu incele"
                            >
                              <Box size={12} />
                              <span>3B Arazi</span>
                            </button>
                          </div>
                        )}
                        <div className="bg-white/95 backdrop-blur-md p-1 rounded-xl border border-slate-300 shadow-md flex items-center gap-1">
                          {BASEMAP_OPTIONS.map((b) => (
                            <button
                              key={b.id}
                              onClick={() => setActiveBasemap(b.id)}
                              className={`px-2 py-1 text-[10px] font-bold rounded-lg transition-all cursor-pointer whitespace-nowrap ${
                                activeBasemap === b.id 
                                  ? 'bg-cyan-700 text-white shadow-xs' 
                                  : 'text-slate-600 hover:bg-slate-100'
                              }`}
                            >
                              {b.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Leaflet Map (Isolated z-0 stacking context) */}
                    <div className="w-full h-full relative z-0 isolate">
                    <MapContainer
                      center={centerlineCoords[0] || (demOverlay ? [(demOverlay.wgs84Bounds[0][0] + demOverlay.wgs84Bounds[1][0]) / 2, (demOverlay.wgs84Bounds[0][1] + demOverlay.wgs84Bounds[1][1]) / 2] : [39.92, 32.85])}
                      zoom={14}
                      maxZoom={24}
                      className="w-full h-full"
                    >
                      <TileLayer key={currentBasemap.id} url={currentBasemap.url} attribution={currentBasemap.attribution} maxZoom={24} maxNativeZoom={20} />

                      {/* 0. DEM Kabartma (Shaded Relief) Katmanı */}
                      {showDemReliefLayer && demOverlay && (
                        <ImageOverlay
                          url={demReliefStyle === 'color' ? demOverlay.elevationImage : demOverlay.reliefImage}
                          bounds={demOverlay.wgs84Bounds}
                          opacity={demReliefStyle === 'color' ? 0.78 : 0.6}
                        />
                      )}

                      {/* 0b. RAS Mapper Tarzı DEM Su Derinliği Katmanı (h = WSE - DEM > 0) */}
                      {showDemFloodDepthLayer && demFloodOverlay && (
                        <ImageOverlay
                          url={demFloodOverlay.imageUrl}
                          bounds={demFloodOverlay.wgs84Bounds}
                          opacity={0.82}
                        />
                      )}

                      {/* 1. Flood Inundation Polygons (Derinlik bazlı renk gradyanı ile, opsiyonel İnceleme Alanına kırpılmış) */}
                      {showFloodPolygons && (
                        (clipFloodToStudyArea && studyAreaOverlap)
                          ? studyAreaOverlap.clippedReaches.map((clipped, cIdx) => {
                              const reach = clipped.source;
                              return (
                                <Polygon
                                  key={`clipped-reach-poly-${reach.id}-${cIdx}`}
                                  positions={clipped.coords}
                                  pathOptions={{
                                    fillColor: reach.fillColor,
                                    fillOpacity: 0.76,
                                    color: reach.strokeColor,
                                    weight: 1.2
                                  }}
                                >
                                  <Tooltip direction="top" opacity={0.95}>
                                    <div className="text-xs font-sans">
                                      <p className="font-bold text-slate-900">İnceleme Alanı Dilimi: Km {(reach.stationFrom / 1000).toFixed(3)} - {(reach.stationTo / 1000).toFixed(3)}</p>
                                      <p className="text-cyan-800 font-semibold">{reach.depthLabel}</p>
                                      <p className="text-slate-600 text-[11px]">Ort. Derinlik: {reach.avgDepth.toFixed(2)} m | Alan: {Math.round(clipped.areaM2).toLocaleString()} m²</p>
                                    </div>
                                  </Tooltip>
                                </Polygon>
                              );
                            })
                          : floodMapData?.reachPolygons.map((reach) => (
                              <Polygon
                                key={`reach-poly-${reach.id}`}
                                positions={reach.coords}
                                pathOptions={{
                                  fillColor: reach.fillColor,
                                  fillOpacity: 0.72,
                                  color: reach.strokeColor,
                                  weight: 1.2
                                }}
                              >
                                <Tooltip direction="top" opacity={0.95}>
                                  <div className="text-xs font-sans">
                                    <p className="font-bold text-slate-900">Taşkın Dilimi: Km {(reach.stationFrom / 1000).toFixed(3)} - {(reach.stationTo / 1000).toFixed(3)}</p>
                                    <p className="text-cyan-800 font-semibold">{reach.depthLabel}</p>
                                    <p className="text-slate-600 text-[11px]">Ort. Derinlik: {reach.avgDepth.toFixed(2)} m | Genişlik: {reach.avgWidth.toFixed(1)} m</p>
                                  </div>
                                </Tooltip>
                                <Popup>
                                  <div className="text-xs space-y-1.5 min-w-[220px]">
                                    <div className="font-bold text-slate-900 border-b pb-1 flex items-center justify-between">
                                      <span>🌊 Hidrodinamik Taşkın Yayılım Dilimi</span>
                                      <span className="text-[10px] bg-cyan-100 text-cyan-900 px-1.5 py-0.5 rounded font-bold">
                                        Km {(reach.stationFrom / 1000).toFixed(3)} - {(reach.stationTo / 1000).toFixed(3)}
                                      </span>
                                    </div>
                                    <div className="grid grid-cols-2 gap-1.5 text-[11px] pt-0.5">
                                      <div className="bg-slate-50 p-1.5 rounded border border-slate-200">
                                        <span className="text-slate-500 block text-[9px]">Ortalama Su Kotu:</span>
                                        <span className="font-bold text-slate-800">{reach.avgWse.toFixed(2)} m</span>
                                      </div>
                                      <div className="bg-slate-50 p-1.5 rounded border border-slate-200">
                                        <span className="text-slate-500 block text-[9px]">Ortalama Derinlik:</span>
                                        <span className="font-bold text-blue-700">{reach.avgDepth.toFixed(2)} m</span>
                                      </div>
                                      <div className="bg-slate-50 p-1.5 rounded border border-slate-200">
                                        <span className="text-slate-500 block text-[9px]">Taşkın Genişliği:</span>
                                        <span className="font-bold text-slate-800">{reach.avgWidth.toFixed(1)} m</span>
                                      </div>
                                      <div className="bg-slate-50 p-1.5 rounded border border-slate-200">
                                        <span className="text-slate-500 block text-[9px]">Akış Hızı:</span>
                                        <span className="font-bold text-slate-800">{reach.avgVelocity.toFixed(2)} m/s</span>
                                      </div>
                                    </div>
                                    <div className="bg-cyan-50 text-cyan-900 p-1.5 rounded text-[10px] font-semibold border border-cyan-200">
                                      Bu dilimdeki su alanı: {Math.round(reach.areaM2).toLocaleString()} m² ({(reach.areaM2 / 10000).toFixed(3)} ha)
                                    </div>
                                  </div>
                                </Popup>
                              </Polygon>
                            ))
                      )}

                      {/* 1b. Study Area Boundary Polygon (İnceleme Alanı) */}
                      {showStudyAreaLayer && studyAreaKml && studyAreaKml.polygons.map((ring, idx) => (
                        <Polygon
                          key={`res-study-area-${idx}`}
                          positions={ring}
                          interactive={false}
                          pathOptions={{
                            color: '#10b981',
                            fillColor: '#10b981',
                            fillOpacity: 0.08,
                            weight: 3,
                            dashArray: '6, 4'
                          }}
                        />
                      ))}

                      {/* 2. Flood Inundation Boundary Hazard Lines (Kırmızı kesikli tehlike hattı) */}
                      {showFloodBoundary && floodMapData && (
                        <>
                          <Polyline positions={floodMapData.leftBankLine} color="#ef4444" weight={2.5} dashArray="5, 5" opacity={0.95}>
                            <Tooltip sticky>Sol Sahil Taşkın Sınırı</Tooltip>
                          </Polyline>
                          <Polyline positions={floodMapData.rightBankLine} color="#ef4444" weight={2.5} dashArray="5, 5" opacity={0.95}>
                            <Tooltip sticky>Sağ Sahil Taşkın Sınırı</Tooltip>
                          </Polyline>
                        </>
                      )}

                      {/* 3. Wetted Surface Width Lines on Cross Sections */}
                      {showWettedWidths && floodMapData?.sectionExtents.map((se) => (
                        <React.Fragment key={`wet-line-${se.idx}`}>
                          <Polyline
                            positions={[se.wetLeftCoord, se.wetRightCoord]}
                            color={se.idx === selectedSectionIdx ? '#f59e0b' : '#06b6d4'}
                            weight={se.idx === selectedSectionIdx ? 4 : 2.5}
                            opacity={0.95}
                            eventHandlers={{
                              click: () => setSelectedSectionIdx(se.idx)
                            }}
                          >
                            <Tooltip direction="top" opacity={0.9}>
                              <span>Km {(se.station / 1000).toFixed(3)}: Genişlik {se.wettedWidth.toFixed(1)}m | Su Kotu: {se.waterElevation.toFixed(2)}m</span>
                            </Tooltip>
                          </Polyline>
                          <CircleMarker
                            center={se.wetLeftCoord}
                            radius={3}
                            pathOptions={{ color: '#0284c7', fillColor: '#38bdf8', fillOpacity: 1, weight: 1.5 }}
                          />
                          <CircleMarker
                            center={se.wetRightCoord}
                            radius={3}
                            pathOptions={{ color: '#0284c7', fillColor: '#38bdf8', fillOpacity: 1, weight: 1.5 }}
                          />
                        </React.Fragment>
                      ))}

                      {/* 4. Stream Centerline & Detected Thalweg */}
                      {showCenterlineLayer && (
                        <>
                          {/* If Thalweg was detected and user is using it, show original as dashed line for visual comparison */}
                          {thalwegResult && originalCenterlineCoords.length > 0 && useDetectedThalweg && (
                            <Polyline
                              positions={originalCenterlineCoords}
                              color="#64748b"
                              weight={2}
                              dashArray="4, 4"
                              opacity={0.65}
                            >
                              <Tooltip sticky>
                                <span className="text-slate-700 font-bold">Orijinal KML Aksı</span>
                              </Tooltip>
                            </Polyline>
                          )}

                          {/* Active River Centerline */}
                          {centerlineCoords.length > 0 && (
                            <Polyline
                              positions={centerlineCoords}
                              color={useDetectedThalweg ? '#0891b2' : '#2563eb'}
                              weight={useDetectedThalweg ? 4 : 3.5}
                              opacity={0.9}
                            >
                              <Tooltip sticky>
                                <div className="text-xs">
                                  <span className="font-bold block text-cyan-900">
                                    {useDetectedThalweg ? '🌊 DEM Yatak Tabanı (Thalweg) Aksı' : '〰️ Nehir Merkez Aksı'}
                                  </span>
                                  {useDetectedThalweg && thalwegResult && (
                                    <span className="text-[10px] text-slate-600">
                                      Ort. Kayma: {thalwegResult.totalShiftDistance} m | Taban Farkı: -{thalwegResult.elevationGain} m
                                    </span>
                                  )}
                                </div>
                              </Tooltip>
                            </Polyline>
                          )}
                        </>
                      )}

                      {/* 5. Natural Banks (Sol ve Sağ Kıyı Hatları) */}
                      {showBankLinesLayer && (
                        <>
                          {leftBankCoords.length > 0 && (
                            <Polyline positions={leftBankCoords} color="#10b981" weight={2.5} dashArray="4, 4" opacity={0.9}>
                              <Tooltip sticky>
                                <span className="font-bold text-emerald-800">🌿 {bankLinesInfo?.leftName || 'Sol Kıyı (LOB)'}</span>
                              </Tooltip>
                            </Polyline>
                          )}
                          {rightBankCoords.length > 0 && (
                            <Polyline positions={rightBankCoords} color="#f59e0b" weight={2.5} dashArray="4, 4" opacity={0.9}>
                              <Tooltip sticky>
                                <span className="font-bold text-amber-800">🌾 {bankLinesInfo?.rightName || 'Sağ Kıyı (ROB)'}</span>
                              </Tooltip>
                            </Polyline>
                          )}
                          {leftBankCoords.length === 0 && rightBankCoords.length === 0 && bankCoords.length > 0 && (
                            <Polyline positions={bankCoords} color="#10b981" weight={2} dashArray="3, 3" opacity={0.8}>
                              <Tooltip sticky>Doğal Kıyı Hattı</Tooltip>
                            </Polyline>
                          )}
                        </>
                      )}

                      {/* 6. Transect Cut Lines (Blue: Original, Green: Angle Adjusted, Red: Deleted) */}
                      {showTransectLines && sections.map((sec, idx) => {
                        if (!sec.cutLine) return null;
                        const isSelected = idx === selectedSectionIdx;
                        const secResult = simResults.find(r => r.station === sec.station);
                        const hasAngleAdjustment = !!sec.angleAdjustment && Math.abs(sec.angleAdjustment) > 0.01;

                        let strokeColor = '#2563eb'; // MAVİ: Orijinal
                        if (isSelected) {
                          strokeColor = '#06b6d4'; // CYAN: Seçili
                        } else if (hasAngleAdjustment) {
                          strokeColor = '#10b981'; // YEŞİL: Açısı düzeltilmiş
                        }

                        return (
                          <Polyline
                            key={`cutline-${sec.station}-${idx}`}
                            positions={sec.cutLine}
                            color={strokeColor}
                            weight={isSelected ? 3.5 : 2}
                            dashArray={hasAngleAdjustment ? undefined : '3, 3'}
                            opacity={0.85}
                            eventHandlers={{
                              click: () => setSelectedSectionIdx(idx)
                            }}
                          >
                            <Tooltip sticky>
                              <div className="text-[10px] font-bold">
                                Kesit Km {(sec.station / 1000).toFixed(3)}
                                {hasAngleAdjustment ? ` [Açı Düzeltildi: ${sec.angleAdjustment! > 0 ? '+' : ''}${sec.angleAdjustment}° (Yeşil)]` : ' [Orijinal (Mavi)]'}
                              </div>
                            </Tooltip>
                            <Popup>
                              <div className="p-1 space-y-1.5 min-w-[170px]">
                                <div className="flex items-center justify-between border-b border-slate-200 pb-1">
                                  <span className="font-bold text-xs text-slate-800">
                                    Kesit Km {(sec.station / 1000).toFixed(3)}
                                  </span>
                                  <span className="text-[10px] text-slate-500 font-mono">
                                    {sec.station.toFixed(0)}m
                                  </span>
                                </div>
                                <div className="text-[10px] text-slate-600">
                                  Durum: <strong className={hasAngleAdjustment ? "text-emerald-700" : "text-blue-700"}>{hasAngleAdjustment ? 'Açısı Düzeltilmiş (Yeşil)' : 'Orijinal Açılı (Mavi)'}</strong>
                                </div>
                                {secResult && (
                                  <div className="text-[10px] text-slate-600 space-y-0.5 bg-slate-50 p-1 rounded">
                                    <div>Su Kotu: <strong>{secResult.waterElevation.toFixed(2)} m</strong></div>
                                    <div>Maks Derinlik: <strong>{secResult.maxDepth.toFixed(2)} m</strong></div>
                                    <div>Akım Hızı: <strong>{secResult.velocity.toFixed(2)} m/s</strong></div>
                                  </div>
                                )}
                                <div className="flex items-center gap-1 pt-1 border-t border-slate-100">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedSectionIdx(idx);
                                      setResultTab('section');
                                    }}
                                    className="flex-1 px-1.5 py-1 bg-cyan-700 hover:bg-cyan-800 text-white rounded text-[10px] font-bold cursor-pointer transition-colors"
                                  >
                                    Enkesiti Gör
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteSection(idx)}
                                    className="px-1.5 py-1 bg-red-600 hover:bg-red-700 text-white rounded text-[10px] font-bold flex items-center gap-0.5 cursor-pointer transition-colors"
                                    title="Bu enkesiti sil"
                                  >
                                    <Trash2 size={10} />
                                    <span>Sil</span>
                                  </button>
                                </div>
                              </div>
                            </Popup>
                          </Polyline>
                        );
                      })}

                      {/* 6b. Transect Cut Lines for Deleted Sections (Red) */}
                      {showTransectLines && showDeletedSections && deletedSectionsList.map((sec, dIdx) => {
                        if (!sec.cutLine) return null;
                        return (
                          <Polyline
                            key={`cutline-deleted-${sec.station}-${dIdx}`}
                            positions={sec.cutLine}
                            color="#ef4444" // KIRMIZI: Silinen
                            weight={2}
                            dashArray="4, 4"
                            opacity={0.8}
                          >
                            <Tooltip sticky>
                              <div className="text-[10px] font-bold text-red-700">
                                🗑️ Silinen Kesit: Km {(sec.station / 1000).toFixed(3)} ({sec.station.toFixed(0)}m) - Analiz Dışı
                              </div>
                            </Tooltip>
                            <Popup>
                              <div className="p-1 space-y-1.5 min-w-[170px]">
                                <div className="flex items-center justify-between border-b border-red-200 pb-1">
                                  <span className="font-bold text-xs text-red-700">
                                    🗑️ Silinen Kesit Km {(sec.station / 1000).toFixed(3)}
                                  </span>
                                  <span className="text-[9px] bg-red-100 text-red-800 px-1.5 py-0.5 rounded font-bold">
                                    Silindi
                                  </span>
                                </div>
                                <div className="text-[10px] text-slate-600">
                                  Durum: <strong className="text-red-600">Analiz Dışı (Kırmızı)</strong>
                                </div>
                                <div className="pt-1 border-t border-slate-100">
                                  <button
                                    type="button"
                                    onClick={() => handleRestoreSection(sec.station)}
                                    className="w-full px-2 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded text-[10px] font-bold flex items-center justify-center gap-1 cursor-pointer transition-colors shadow-2xs"
                                    title="Bu enkesiti modele geri al"
                                  >
                                    <RotateCcw size={11} />
                                    <span>Modele Geri Al</span>
                                  </button>
                                </div>
                              </div>
                            </Popup>
                          </Polyline>
                        );
                      })}

                      {/* 7. Hydraulic Structures Markers */}
                      {showStructuresLayer && structures.filter(s => s.isActive).map((struct) => {
                        const coord = struct.coordinates || sections.find(sec => Math.abs(sec.station - struct.station) < 60)?.centerCoord;
                        if (!coord) return null;
                        const sRes = structureResults.find(sr => sr.structure.id === struct.id);
                        const markerColor = sRes?.isOvertopped ? '#ef4444' : sRes?.flowState === 'pressure' ? '#f59e0b' : '#0284c7';

                        return (
                          <CircleMarker
                            key={struct.id}
                            center={coord}
                            radius={8}
                            pathOptions={{
                              color: '#ffffff',
                              fillColor: markerColor,
                              fillOpacity: 0.95,
                              weight: 2.5
                            }}
                          >
                            <Tooltip direction="top" offset={[0, -8]} opacity={0.95}>
                              <div className="text-xs font-bold">
                                {struct.type === 'bridge' ? '🌉' : '🔲'} {struct.name} (Km {(struct.station / 1000).toFixed(3)})
                              </div>
                            </Tooltip>
                            <Popup>
                              <div className="text-xs space-y-1.5 min-w-[200px]">
                                <div className="font-bold text-slate-900 border-b pb-1 flex items-center justify-between">
                                  <span>{struct.type === 'bridge' ? '🌉 Köprü' : '🔲 Menfez'}: {struct.name}</span>
                                  <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${
                                    sRes?.isOvertopped ? 'bg-red-100 text-red-800' : sRes?.flowState === 'pressure' ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'
                                  }`}>
                                    {sRes?.isOvertopped ? 'Yol Taştı' : sRes?.flowState === 'pressure' ? 'Basınçlı' : 'Serbest'}
                                  </span>
                                </div>
                                <div className="text-[11px] text-slate-600 space-y-0.5">
                                  <div>Konum: <strong>Km {(struct.station / 1000).toFixed(3)}</strong> ({struct.station} m)</div>
                                  <div>Tabliye Üst Kotu: <strong>{struct.roadElevation.toFixed(2)} m</strong></div>
                                  <div>Kiriş Altı Kotu: <strong>{struct.lowChordElevation.toFixed(2)} m</strong></div>
                                  <div>Net Açıklık: <strong>{struct.openingWidth} m</strong></div>
                                  {sRes && (
                                    <div className="pt-1 mt-1 border-t border-slate-200">
                                      <div>Menba Su Kotu: <strong>{sRes.upstreamWSE.toFixed(2)} m</strong></div>
                                      <div>Kabarma Artışı ($\Delta h$): <strong className="text-red-700 font-bold">+{sRes.backwaterRise.toFixed(2)} m</strong></div>
                                      <div>Kiriş Hava Payı: <strong className={sRes.freeboard < 0 ? 'text-red-600' : 'text-emerald-700'}>{sRes.freeboard.toFixed(2)} m</strong></div>
                                    </div>
                                  )}
                                </div>
                              </div>
                            </Popup>
                          </CircleMarker>
                        );
                      })}

                      {/* Map Auto Center */}
                      {floodMapData?.floodBounds ? (
                        <MapAutoCenter bounds={floodMapData.floodBounds} />
                      ) : (
                        mapBounds && <MapAutoCenter bounds={mapBounds} />
                      )}
                      </MapContainer>
                    </div>

                    {/* Floating Inundation Depth Legend in Bottom-Left */}
                    <div className="absolute bottom-3 left-3 z-[1100] bg-white/95 backdrop-blur-md px-3 py-2 rounded-xl text-[11px] text-slate-800 border border-slate-300 shadow-xl space-y-1.5">
                      <div className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">
                        RAS Mapper Su Derinliği Lejandı
                      </div>
                      <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[10px]">
                        <div className="flex items-center gap-1.5">
                          <span className="w-3 h-3 rounded-xs bg-[#38bdf8] border border-[#0284c7] inline-block"></span>
                          <span>&lt; 0.5 m (Sığ)</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span className="w-3 h-3 rounded-xs bg-[#0284c7] border border-[#0369a1] inline-block"></span>
                          <span>0.5 - 1.5 m (Orta)</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span className="w-3 h-3 rounded-xs bg-[#0369a1] border border-[#1e3a8a] inline-block"></span>
                          <span>1.5 - 3.0 m (Derin)</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span className="w-3 h-3 rounded-xs bg-[#1e3a8a] border border-[#0f172a] inline-block"></span>
                          <span>&gt; 3.0 m (Kritik)</span>
                        </div>
                        {showFloodBoundary && (
                          <div className="flex items-center gap-1.5">
                            <span className="w-3.5 h-0.5 border-t-2 border-dashed border-red-500 inline-block"></span>
                            <span className="text-red-700 font-semibold">1B Kesit Sınırı</span>
                          </div>
                        )}
                        <div className="flex items-center gap-1.5">
                          <span className="w-3.5 h-0.5 bg-cyan-500 inline-block"></span>
                          <span>Su Genişliği</span>
                        </div>
                        {studyAreaKml && (
                          <div className="flex items-center gap-1.5 col-span-2">
                            <span className="w-3.5 h-2.5 border-2 border-dashed border-emerald-500 bg-emerald-500/20 inline-block rounded-xs"></span>
                            <span className="text-emerald-700 font-semibold">Çalışma Alanı ({studyAreaKml.areaHa.toFixed(2)} ha)</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Floating Area & Distance Metrics Tag in Bottom-Right */}
                    {(demFloodOverlay || floodMapData) && (() => {
                      const usePixelArea = Boolean(demFloodOverlay);
                      const areaM2 = usePixelArea && demFloodOverlay
                        ? (clipFloodToStudyArea && demFloodOverlay.studyAreaPixelFloodM2 !== undefined
                            ? demFloodOverlay.studyAreaPixelFloodM2
                            : demFloodOverlay.pixelFloodAreaM2)
                        : (clipFloodToStudyArea && studyAreaOverlap
                            ? studyAreaOverlap.insideFloodAreaM2
                            : (floodMapData?.totalFloodAreaM2 || 0));
                      const title = usePixelArea
                        ? (clipFloodToStudyArea && studyAreaKml
                            ? 'Çalışma Alanı RAS Mapper Taşkın Alanı'
                            : 'RAS Mapper Taşkın Yayılım Alanı')
                        : (clipFloodToStudyArea && studyAreaOverlap
                            ? 'Çalışma Alanı İçi Taşkın'
                            : 'Kesit Zarfı Taşkın Alanı');

                      return (
                        <div className="absolute bottom-3 right-3 z-[1100] bg-slate-900/90 backdrop-blur-md px-3 py-2 rounded-xl text-slate-200 border border-slate-700 shadow-xl text-right">
                          <div className="text-[10px] text-cyan-300 font-bold uppercase tracking-wider">
                            {title}
                          </div>
                          <div className="text-sm font-display font-bold text-white font-mono tabular-nums">
                            {Math.round(areaM2).toLocaleString()} m²
                            <span className="text-[11px] text-slate-300 font-normal ml-1">
                              ({(areaM2 / 10000).toFixed(2)} ha)
                            </span>
                          </div>
                          <div className="text-[10px] text-slate-400 mt-0.5 font-mono tabular-nums">
                            {floodMapData ? `Nehir Mesafesi: ${(floodMapData.totalLengthM / 1000).toFixed(2)} km | ` : ''}
                            Q: {peakFlow} m³/s
                            {usePixelArea && demFloodOverlay ? ` | Maks h: ${demFloodOverlay.maxPixelDepth.toFixed(2)} m` : ''}
                          </div>
                        </div>
                      );
                    })()}
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* RIGHT SIDEBAR PANEL: RESULTS SUMMARY & EXPORT (col-span-4) */}
            <div className="lg:col-span-4 space-y-3 overflow-y-auto h-full min-h-0 custom-scrollbar flex flex-col">
              <div className="bg-white rounded-2xl p-4 border border-slate-300 shadow-sm space-y-4">
                <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider flex items-center gap-2">
                  <Info size={15} className="text-cyan-700" />
                  Hidrodinamik Taşkın Analiz Özeti
                </h3>

                {/* Primary Metrics Grid */}
                <div className="grid grid-cols-2 gap-2.5">
                  {(() => {
                    const primaryAreaM2 = demFloodOverlay
                      ? demFloodOverlay.pixelFloodAreaM2
                      : (floodMapData?.totalFloodAreaM2 ?? 0);
                    const primaryAreaHa = primaryAreaM2 / 10000;
                    const hasOverbank = Boolean(floodMapData && floodMapData.totalOverbankAreaM2 > 0);
                    return (
                      <div className="bg-cyan-50/80 border border-cyan-200 p-3 rounded-xl col-span-2">
                        <p className="text-[10px] font-bold text-cyan-800 uppercase flex items-center justify-between">
                          <span>
                            {demFloodOverlay
                              ? 'Taşkın Yayılım Alanı (RAS Mapper)'
                              : hasOverbank
                                ? 'Taşkın Yayılım Alanı (Yatak Dışı İhlal)'
                                : 'Toplam Su Yüzeyi Alanı (Kanal İçi)'}
                          </span>
                          <span className={`text-[9px] px-1.5 py-0.5 rounded-full font-bold ${
                            hasOverbank ? 'bg-red-100 text-red-800' : 'bg-emerald-100 text-emerald-800'
                          }`}>
                            {hasOverbank ? '▲ Taşkın Var' : '● Yatak İçi Emniyetli'}
                          </span>
                        </p>
                        <div className="flex items-baseline gap-2 mt-1 font-mono tabular-nums">
                          <p className="text-lg font-display font-bold text-slate-900">
                            {Math.round(primaryAreaM2).toLocaleString()} m²
                          </p>
                          <p className="text-xs font-bold text-cyan-700">
                            ({primaryAreaHa.toFixed(2)} ha)
                          </p>
                        </div>
                        {demFloodOverlay ? (
                          <p className="text-[10px] text-sky-900 mt-1 border-t border-cyan-200/60 pt-1 flex justify-between font-mono tabular-nums">
                            <span>Maks. Piksel Su Derinliği (DEM):</span>
                            <strong>{demFloodOverlay.maxPixelDepth.toFixed(2)} m</strong>
                          </p>
                        ) : (
                          floodMapData && floodMapData.totalOverbankAreaM2 > 0 && (
                            <p className="text-[10px] text-slate-600 mt-1 border-t border-cyan-200/60 pt-1 flex justify-between font-mono tabular-nums">
                              <span>Toplam Islak Yüzey (Kanal dahil):</span>
                              <strong className="text-slate-800">{Math.round(floodMapData.totalWaterAreaM2).toLocaleString()} m² ({floodMapData.totalWaterAreaHa.toFixed(2)} ha)</strong>
                            </p>
                          )
                        )}
                      </div>
                    );
                  })()}

                  {/* Study Area (Çalışma Alanı) Overlap Card */}
                  {studyAreaKml && (demFloodOverlay?.studyAreaPixelFloodM2 !== undefined || studyAreaOverlap) && (() => {
                    const insideAreaM2 = demFloodOverlay?.studyAreaPixelFloodM2 ?? studyAreaOverlap?.insideFloodAreaM2 ?? 0;
                    const affectedPct = studyAreaKml.areaM2 > 0
                      ? Math.min(100, (insideAreaM2 / studyAreaKml.areaM2) * 100)
                      : 0;
                    return (
                      <div className="bg-emerald-50/85 border border-emerald-300 p-3 rounded-xl col-span-2 space-y-1.5">
                        <div className="flex items-center justify-between">
                          <p className="text-[10px] font-bold text-emerald-900 uppercase flex items-center gap-1">
                            <MapPin size={12} className="text-emerald-700" />
                            <span>Çalışma Alanı Taşkın Analizi</span>
                          </p>
                          <span className="text-[9px] px-1.5 py-0.5 rounded-full font-bold bg-emerald-200/80 text-emerald-950 font-mono tabular-nums">
                            %{affectedPct.toFixed(1)} Etkilenen
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-2 text-[11px]">
                          <div className="bg-white/90 px-2 py-1.5 rounded-lg border border-emerald-200">
                            <span className="text-[9px] text-slate-500 block">Çalışma Alanı Toplamı:</span>
                            <span className="font-bold text-slate-900 font-mono tabular-nums">
                              {studyAreaKml.areaHa.toFixed(2)} ha
                            </span>
                            <span className="text-[9px] text-slate-500 block font-mono tabular-nums">
                              ({Math.round(studyAreaKml.areaM2).toLocaleString()} m²)
                            </span>
                          </div>
                          <div className="bg-white/90 px-2 py-1.5 rounded-lg border border-emerald-200">
                            <span className="text-[9px] text-slate-500 block">
                              {demFloodOverlay?.studyAreaPixelFloodM2 !== undefined ? 'Alan İçi RAS Mapper Su Alanı:' : 'Alan İçi Su Yüzeyi:'}
                            </span>
                            <span className="font-bold text-emerald-800 font-mono tabular-nums">
                              {Math.round(insideAreaM2).toLocaleString()} m²
                            </span>
                            <span className="text-[9px] text-emerald-700 block font-mono tabular-nums">
                              ({(insideAreaM2 / 10000).toFixed(2)} ha)
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })()}

                  <div className="bg-slate-50 border border-slate-200 p-3 rounded-xl">
                    <p className="text-[10px] font-bold text-blue-800 uppercase">Maks. Su Derinliği</p>
                    <p className="text-base font-display font-bold text-slate-900 mt-1 font-mono tabular-nums">
                      {maxDepthVal.toFixed(2)} m
                    </p>
                  </div>

                  <div className="bg-slate-50 border border-slate-200 p-3 rounded-xl">
                    <p className="text-[10px] font-bold text-blue-800 uppercase">Maks. Akış Hızı</p>
                    <p className="text-base font-display font-bold text-slate-900 mt-1 font-mono tabular-nums">
                      {maxVelocityVal.toFixed(2)} m/s
                    </p>
                  </div>

                  <div className="bg-slate-50 border border-slate-200 p-3 rounded-xl">
                    <p className="text-[10px] font-bold text-slate-700 uppercase">Ort. Taşkın Genişliği</p>
                    <p className="text-base font-display font-bold text-slate-900 mt-1 font-mono tabular-nums">
                      {floodMapData ? floodMapData.avgWidthTotal.toFixed(1) : '0.0'} m
                    </p>
                  </div>

                  <div className="bg-slate-50 border border-slate-200 p-3 rounded-xl">
                    <p className="text-[10px] font-bold text-red-800 uppercase">Taşkın Durumu</p>
                    <p className="text-base font-display font-bold text-red-900 mt-1 font-mono tabular-nums">
                      %{overbankPercent.toFixed(0)} ({overbankCount}/{simResults.length})
                    </p>
                  </div>

                  <div className="bg-slate-50 border border-slate-200 p-3 rounded-xl col-span-2">
                    <div className="flex items-center justify-between text-[10px] font-bold text-slate-700">
                      <span>Ortalama Froude Sayısı:</span>
                      <span className="font-mono tabular-nums text-slate-900 text-xs">
                        {avgFroudeVal.toFixed(2)} ({avgFroudeVal < 1 ? 'Nehir Rejimi' : 'Sel Rejimi'})
                      </span>
                    </div>
                  </div>
                </div>

                {/* Selected Section Metrics Badge */}
                {currentActiveResult && (
                  <div className="bg-cyan-50 border border-cyan-200 p-3 rounded-xl space-y-1.5 text-xs">
                    <p className="font-bold text-cyan-900 flex items-center justify-between gap-1.5">
                      <span className="flex items-center gap-1.5">
                        <CheckCircle2 size={14} className="text-cyan-700" />
                        <span className="font-mono tabular-nums">Seçili İstasyon: Km {(currentActiveResult.station / 1000).toFixed(3)}</span>
                      </span>
                      {currentActiveResult.flowRegime && (
                        <span className="text-[10px] font-bold text-cyan-900">
                          {currentActiveResult.flowRegime === 'jump'
                            ? '▲ Sıçrama'
                            : currentActiveResult.flowRegime === 'supercritical'
                              ? '▲ Süperkritik'
                              : currentActiveResult.flowRegime === 'critical'
                                ? '◆ Kritik'
                                : '● Subkritik'}
                        </span>
                      )}
                    </p>
                    <div className="grid grid-cols-2 gap-2 text-[11px] pt-1 font-mono tabular-nums">
                      <div className="bg-white p-2 rounded-lg border border-cyan-200">
                        <span className="text-slate-500 block text-[9px] font-sans">Islak Kesit Alanı:</span>
                        <span className="font-bold text-slate-800">{currentActiveResult.area.toFixed(1)} m²</span>
                      </div>
                      <div className="bg-white p-2 rounded-lg border border-cyan-200">
                        <span className="text-slate-500 block text-[9px] font-sans">Su Yüzeyi Genişliği:</span>
                        <span className="font-bold text-slate-800">{currentActiveResult.topWidth.toFixed(1)} m</span>
                      </div>
                      {currentActiveResult.criticalWSE !== undefined && (
                        <div className="bg-white p-2 rounded-lg border border-cyan-200">
                          <span className="text-slate-500 block text-[9px] font-sans">Kritik Su Kotu (yc):</span>
                          <span className="font-bold text-purple-800">{currentActiveResult.criticalWSE.toFixed(2)} m</span>
                        </div>
                      )}
                      {currentActiveResult.alpha !== undefined && (
                        <div className="bg-white p-2 rounded-lg border border-cyan-200">
                          <span className="text-slate-500 block text-[9px] font-sans">Coriolis (α):</span>
                          <span className="font-bold text-amber-800">{currentActiveResult.alpha.toFixed(2)}</span>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Hydraulic Structures Evaluation Card */}
                {structureResults.length > 0 && (
                  <div className="bg-amber-50/80 border border-amber-200 p-3 rounded-xl space-y-2 text-xs">
                    <p className="font-bold text-amber-900 flex items-center justify-between">
                      <span className="flex items-center gap-1.5">
                        <LayersIcon size={14} className="text-amber-700" />
                        Sanat Yapıları Değerlendirmesi
                      </span>
                      <span className="text-[10px] bg-amber-200/80 text-amber-900 px-2 py-0.5 rounded-full font-bold">
                        {structureResults.length} Yapı
                      </span>
                    </p>
                    <div className="space-y-1.5 max-h-60 overflow-y-auto custom-scrollbar pr-1">
                      {structureResults.map((sr) => (
                        <div key={sr.structure.id} className="bg-white p-2.5 rounded-lg border border-amber-200 space-y-1 shadow-2xs">
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-slate-900 text-[11px]">
                              {sr.structure.type === 'bridge' ? '🌉' : '🔲'} {sr.structure.name}
                            </span>
                            <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full ${
                              sr.isOvertopped 
                                ? 'bg-red-100 text-red-800 border border-red-300' 
                                : sr.flowState === 'pressure'
                                ? 'bg-amber-100 text-amber-800 border border-amber-300'
                                : 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                            }`}>
                              {sr.isOvertopped ? 'Yol Üstü Taştı' : sr.flowState === 'pressure' ? 'Kiriş Boğuldu' : 'Serbest Emniyetli'}
                            </span>
                          </div>
                          <div className="grid grid-cols-2 gap-1 text-[10px] text-slate-600 pt-0.5">
                            <div>Konum: <strong>Km {(sr.station / 1000).toFixed(3)}</strong></div>
                            <div>Kabarma ($\Delta h$): <strong className="text-red-700 font-bold">+{sr.backwaterRise.toFixed(2)} m</strong></div>
                            <div>Menba Su Kotu: <strong>{sr.upstreamWSE.toFixed(2)} m</strong></div>
                            <div>Hava Payı: <strong className={sr.freeboard < 0 ? 'text-red-600 font-bold' : 'text-emerald-700'}>{sr.freeboard.toFixed(2)} m</strong></div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Action & Export Buttons */}
                <div className="pt-1 space-y-2">
                  <button
                    onClick={handleOpenOneDZipModal}
                    className="w-full py-2.5 px-3 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-2 shadow-sm cursor-pointer"
                  >
                    <FileArchive size={15} />
                    Proje Çıktı Paketi (ZIP Şablonu)
                  </button>

                  <button
                    onClick={exportToKML}
                    className="w-full py-2.5 px-3 bg-blue-700 hover:bg-blue-800 text-white rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-2 shadow-sm cursor-pointer"
                    title="Çalışma alanı, dere ekseni, debi kaynak noktası, hidrolik kesitler ve RAS Mapper sonucunu tek KML dosyasında indir"
                  >
                    <MapIcon size={15} />
                    Taşkın Yayılım Haritasını KML İndir
                  </button>

                  {demFloodOverlay?.floodPolygonParts && demFloodOverlay.floodPolygonParts.length > 0 && (
                    <button
                      onClick={exportRASMapperKML}
                      className="w-full py-2 px-3 bg-sky-700 hover:bg-sky-800 text-white rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-2 shadow-sm cursor-pointer"
                      title="Derinlikten bağımsız tek DEM taşkın sınırı poligonu"
                    >
                      <LayersIcon size={14} />
                      RAS Mapper Taşkın Poligonunu KML İndir (Tek Poligon)
                    </button>
                  )}

                  <button
                    onClick={exportToGeoJSON}
                    className="w-full py-2 px-3 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-2 shadow-sm cursor-pointer"
                  >
                    <Globe size={14} />
                    Taşkın Sınırlarını GeoJSON İndir (CBS)
                  </button>

                  <button
                    onClick={exportToCSV}
                    className="w-full py-2 px-3 bg-slate-800 hover:bg-slate-900 text-white rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-2 shadow-sm cursor-pointer"
                  >
                    <Download size={14} />
                    Profil ve Enkesit Verilerini CSV İndir
                  </button>

                  <button
                    onClick={() => setIsResultPage(false)}
                    className="w-full py-2 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-2 border border-slate-300 shadow-sm cursor-pointer"
                  >
                    <Sliders size={14} />
                    Giriş Parametrelerine Dön
                  </button>
                </div>
              </div>
            </div>
          </div>
        </motion.div>
      ) : (
        /* ----------------- TWO-COLUMN SETUP PAGE ----------------- */
        <div className="w-full h-full flex flex-col min-h-0 space-y-2 overflow-hidden">
          {/* Mobile Tab Navigation */}
          <div className="flex lg:hidden bg-white border border-slate-300 rounded-xl p-1 shrink-0 shadow-sm">
            <button
              onClick={() => setMobileTab('controls')}
              className={`flex-1 py-1.5 text-xs font-bold rounded-lg flex items-center justify-center gap-1.5 transition-all relative ${
                mobileTab === 'controls' ? 'bg-cyan-700 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Sliders size={13} />
              <span>Girdi & Parametre Paneli</span>
              {demFile && (
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse absolute top-1 right-2" />
              )}
            </button>
            <button
              onClick={() => setMobileTab('preview')}
              className={`flex-1 py-1.5 text-xs font-bold rounded-lg flex items-center justify-center gap-1.5 transition-all ${
                mobileTab === 'preview' ? 'bg-cyan-700 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Eye size={13} />
              <span>Harita & Kesit Önizleme</span>
            </button>
          </div>

          {/* Main 2-Column Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 sm:gap-4 h-full min-h-0 flex-1">
            {/* LEFT COLUMN: FILE INPUTS & SIMULATION PARAMETERS (col-span-4) */}
            <div
              className={`lg:col-span-4 flex flex-col gap-2.5 h-full min-h-0 overflow-y-auto custom-scrollbar ${
                mobileTab === 'controls' ? 'flex' : 'hidden lg:flex'
              }`}
            >
              {/* 1. KML VEKTÖR VERİLERİ (İnceleme Alanı, Dere Ekseni, Kaynak Nokta) */}
              <section className="bg-white rounded-2xl p-3 border border-slate-300 shadow-sm space-y-2.5 shrink-0">
                <div className="pb-1.5 border-b border-slate-200 flex items-center justify-between gap-2">
                  <h2 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                    <MapPin size={14} className="text-cyan-700" />
                    <span>1. KML Vektör Verileri</span>
                  </h2>
                  <span className="text-[10px] font-mono tabular-nums text-slate-500">
                    {[studyAreaKml, centerlineFile || centerlineCoords.length > 0, hydrographSourcePoint].filter(Boolean).length}/3 yüklü
                  </span>
                </div>

                {/* 1A. İnceleme Alanı (Poligon) */}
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
                        title="Harita üzerinde poligon çizerek inceleme alanını belirle"
                      >
                        <PenTool size={10} />
                        <span>{vectorDrawMode === 'area' ? 'Çizim Aktif' : 'Haritadan Çiz'}</span>
                      </button>
                      {studyAreaKml && (
                        <button
                          type="button"
                          onClick={handleClearStudyArea}
                          className="text-[10px] text-rose-600 hover:text-rose-800 font-semibold flex items-center gap-0.5 cursor-pointer"
                          title="İnceleme alanını kaldır"
                        >
                          <Trash2 size={11} />
                        </button>
                      )}
                    </div>
                  </div>
                  <label className={`flex items-center justify-between gap-2 p-2 border rounded-xl cursor-pointer transition-colors ${
                    studyAreaKml
                      ? 'bg-emerald-50/70 border-emerald-300'
                      : 'bg-slate-50 border-dashed border-slate-300 hover:bg-slate-100'
                  }`}>
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText size={14} className={studyAreaKml ? 'text-emerald-700 shrink-0' : 'text-slate-500 shrink-0'} />
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900 truncate">
                          {studyAreaKml ? studyAreaKml.name : 'İnceleme Alanı KML Yükle'}
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono tabular-nums truncate">
                          {studyAreaKml
                            ? `${studyAreaKml.polygons.length} Poligon · ${studyAreaKml.areaHa.toFixed(2)} ha`
                            : 'KML yükleyin veya haritadan çizin'}
                        </div>
                      </div>
                    </div>
                    <span className={`px-2 py-0.5 rounded-lg text-[10px] font-bold shrink-0 ${
                      studyAreaKml ? 'bg-white border border-slate-300 text-slate-800' : 'bg-cyan-700 text-white'
                    }`}>
                      {studyAreaKml ? 'Değiştir' : 'Gözat'}
                    </span>
                    <input type="file" accept=".kml" onChange={handleStudyAreaUpload} className="hidden" />
                  </label>
                  {studyAreaError && (
                    <div className="text-[10px] text-red-700 bg-red-50 border border-red-200 rounded-lg px-2 py-1 flex items-center gap-1">
                      <AlertCircle size={11} className="shrink-0" />
                      <span>{studyAreaError}</span>
                    </div>
                  )}
                </div>

                {/* 1B. Dere Ekseni (Çizgi) */}
                <div className="space-y-1.5 pt-1 border-t border-slate-100">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-bold text-slate-700">Dere Ekseni (Çizgi)</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleToggleDrawMode('river')}
                        className={`text-[10px] font-bold flex items-center gap-1 px-2 py-0.5 rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                          vectorDrawMode === 'river'
                            ? 'bg-blue-600 text-white border-blue-600'
                            : 'bg-white hover:bg-slate-100 text-blue-800 border-slate-300'
                        }`}
                        title="Harita üzerinde çizgi çizerek dere eksenini belirle"
                      >
                        <PenTool size={10} />
                        <span>{vectorDrawMode === 'river' ? 'Çizim Aktif' : 'Haritadan Çiz'}</span>
                      </button>
                      {centerlineFile && (
                        <button
                          type="button"
                          onClick={handleClearCenterline}
                          className="text-[10px] text-rose-600 hover:text-rose-800 font-semibold flex items-center gap-0.5 cursor-pointer"
                          title="Dere eksenini kaldır"
                        >
                          <Trash2 size={11} />
                        </button>
                      )}
                    </div>
                  </div>

                  {centerlineFile ? (
                    <div className="bg-blue-50/70 border border-blue-300 p-2 rounded-xl space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <Waves size={14} className="text-blue-700 shrink-0" />
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-slate-900 truncate">
                              {centerlineFile.name === 'cizilen_dere_ekseni.kml' ? 'Haritadan Çizilen Dere Ekseni' : centerlineFile.name}
                            </div>
                            <div className="text-[10px] text-blue-800 font-mono tabular-nums truncate">
                              {centerlineCoords.length} nokta · {formatDistanceMeters(computePolylineLengthM(centerlineCoords))}{useDetectedThalweg ? ' · DEM Thalweg' : ''}
                            </div>
                          </div>
                        </div>
                        <label className="px-2 py-0.5 bg-white hover:bg-slate-100 text-slate-800 rounded-lg text-[10px] font-bold cursor-pointer border border-slate-300 shrink-0">
                          Değiştir
                          <input type="file" accept=".kml" onChange={handleCenterlineUpload} className="hidden" />
                        </label>
                      </div>

                      {thalwegResult && (
                        <div className="bg-white/95 border border-cyan-200 rounded-lg p-2 text-[10px] space-y-1.5 shadow-2xs">
                          <div className="flex items-center justify-between gap-1 border-b border-cyan-100 pb-1">
                            <span className="font-bold text-cyan-900 flex items-center gap-1">
                              <Sparkles size={11} className="text-cyan-600" />
                              DEM Yatak Tabanı (Thalweg)
                            </span>
                            <div className="flex items-center gap-1">
                              {demFile && (
                                <button
                                  type="button"
                                  onClick={() => handleDetectThalwegCenterline(40)}
                                  disabled={isDetectingThalweg}
                                  className="px-1.5 py-0.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded font-bold cursor-pointer transition-colors text-[9px]"
                                  title="DEM yatak tabanını yeniden tara"
                                >
                                  {isDetectingThalweg ? '...' : 'Yenile'}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={handleDownloadThalwegKML}
                                className="px-1.5 py-0.5 bg-cyan-100 hover:bg-cyan-200 text-cyan-900 rounded font-bold cursor-pointer transition-colors text-[9px]"
                                title="Tespit edilen gerçek ekseni KML olarak indir"
                              >
                                KML İndir
                              </button>
                            </div>
                          </div>

                          <p className="text-[9px] text-cyan-800 bg-cyan-50/70 px-1.5 py-1 rounded border border-cyan-100 leading-tight">
                            {thalwegResult.method}
                          </p>

                          <div className="grid grid-cols-3 gap-1 text-center py-0.5 font-mono tabular-nums">
                            <div className="bg-slate-50 p-1 rounded border border-slate-200/60">
                              <span className="text-slate-500 block text-[9px] font-sans">Ort. Kayma</span>
                              <span className="font-bold text-slate-800 text-[11px]">
                                {thalwegResult.totalShiftDistance} m
                              </span>
                            </div>
                            <div className="bg-slate-50 p-1 rounded border border-slate-200/60">
                              <span className="text-slate-500 block text-[9px] font-sans">Maks. Fark</span>
                              <span className="font-bold text-slate-800 text-[11px]">
                                {thalwegResult.maxShiftDistance} m
                              </span>
                            </div>
                            <div className="bg-cyan-50/70 p-1 rounded border border-cyan-200/60">
                              <span className="text-cyan-700 block text-[9px] font-sans">Derinleşme</span>
                              <span className="font-bold text-cyan-900 text-[11px]">
                                {thalwegResult.elevationGain > 0 ? `-${thalwegResult.elevationGain} m` : '0 m'}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center justify-between pt-1 border-t border-slate-100">
                            <span className="text-slate-600 text-[9px]">Kullanılan Eksen:</span>
                            <div className="inline-flex rounded-md shadow-2xs border border-slate-200 overflow-hidden text-[9px] font-bold">
                              <button
                                type="button"
                                onClick={() => handleToggleCenterlineSource(false)}
                                className={`px-2 py-0.5 cursor-pointer transition-colors ${
                                  !useDetectedThalweg
                                    ? 'bg-blue-600 text-white'
                                    : 'bg-white text-slate-700 hover:bg-slate-50'
                                }`}
                              >
                                Orijinal KML
                              </button>
                              <button
                                type="button"
                                onClick={() => handleToggleCenterlineSource(true)}
                                className={`px-2 py-0.5 cursor-pointer transition-colors ${
                                  useDetectedThalweg
                                    ? 'bg-cyan-700 text-white'
                                    : 'bg-white text-slate-700 hover:bg-slate-50'
                                }`}
                              >
                                DEM Thalweg
                              </button>
                            </div>
                          </div>
                        </div>
                      )}

                      {!thalwegResult && demFile && (
                        <div className="pt-1 border-t border-blue-200/70 flex items-center justify-between gap-2">
                          <span className="text-[9px] text-blue-700 leading-tight">
                            DEM üzerindeki en derin yatak tabanı (thalweg) taransın mı?
                          </span>
                          <button
                            type="button"
                            onClick={() => handleDetectThalwegCenterline(40)}
                            disabled={isDetectingThalweg}
                            className="px-2 py-0.5 bg-cyan-700 hover:bg-cyan-800 text-white rounded font-bold text-[9px] cursor-pointer shadow-xs transition-colors shrink-0"
                          >
                            {isDetectingThalweg ? 'Taranıyor...' : 'Ekseni Düzelt'}
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <label className="flex items-center justify-between gap-2 p-2 border border-dashed border-slate-300 rounded-xl hover:bg-slate-100 transition-colors cursor-pointer bg-slate-50">
                      <div className="flex items-center gap-2 min-w-0">
                        <Waves size={14} className="text-slate-500 shrink-0" />
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-slate-900 truncate">Dere Ekseni KML Yükle</div>
                          <div className="text-[10px] text-slate-500 truncate">KML yükleyin veya haritadan çizin</div>
                        </div>
                      </div>
                      <span className="px-2 py-0.5 bg-cyan-700 text-white rounded-lg text-[10px] font-bold shrink-0">
                        Gözat
                      </span>
                      <input type="file" accept=".kml" onChange={handleCenterlineUpload} className="hidden" />
                    </label>
                  )}
                </div>

                {/* 1C. Kaynak Nokta (Nokta KML / Haritadan Seç) */}
                <div className="space-y-1.5 pt-1 border-t border-slate-100">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-bold text-slate-700">Kaynak Nokta (Nokta)</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const next = !isSelectingHydrographLocationOnMap;
                          setVectorDrawMode('none');
                          setDraftDrawCoords([]);
                          setReturnToHydrographModalOnPick(false);
                          setIsSelectingLocationOnMap(false);
                          setIsSelectingHydrographLocationOnMap(next);
                          if (next) {
                            setRightPanelTab('map');
                            setMapDimension('2d');
                            setMobileTab('preview');
                            setIsFileOpened(true);
                          }
                        }}
                        className={`text-[10px] font-bold flex items-center gap-1 px-2 py-0.5 rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                          isSelectingHydrographLocationOnMap && !returnToHydrographModalOnPick
                            ? 'bg-cyan-700 text-white border-cyan-700'
                            : 'bg-white hover:bg-slate-100 text-cyan-800 border-slate-300'
                        }`}
                        title="Harita üzerinde tıklayarak kaynak noktasını (GloFAS hedefi) belirle"
                      >
                        <Crosshair size={10} />
                        <span>{isSelectingHydrographLocationOnMap && !returnToHydrographModalOnPick ? 'Seçim Aktif' : 'Haritadan Seç'}</span>
                      </button>
                      {hydrographSourcePoint && (
                        <button
                          type="button"
                          onClick={() => {
                            setHydrographSourcePoint(null);
                            setHydrographSourceError(null);
                          }}
                          className="text-[10px] text-rose-600 hover:text-rose-800 font-semibold flex items-center gap-0.5 cursor-pointer"
                          title="Kaynak noktasını kaldır"
                        >
                          <Trash2 size={11} />
                        </button>
                      )}
                    </div>
                  </div>
                  <label className={`flex items-center justify-between gap-2 p-2 border rounded-xl cursor-pointer transition-colors ${
                    hydrographSourcePoint
                      ? 'bg-cyan-50/70 border-cyan-300'
                      : 'bg-slate-50 border-dashed border-slate-300 hover:bg-slate-100'
                  }`}>
                    <div className="flex items-center gap-2 min-w-0">
                      <MapPin size={14} className={hydrographSourcePoint ? 'text-cyan-700 shrink-0' : 'text-slate-500 shrink-0'} />
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900 truncate">
                          {hydrographSourcePoint
                            ? (hydrographSourcePoint.label || 'Kaynak Nokta')
                            : 'Kaynak Nokta KML Yükle'}
                        </div>
                        <div className="text-[10px] text-slate-600 font-mono tabular-nums truncate">
                          {hydrographSourcePoint
                            ? `${hydrographSourcePoint.lat.toFixed(5)}°, ${hydrographSourcePoint.lon.toFixed(5)}° · GloFAS hazır`
                            : 'Nokta KML yükleyin veya haritadan seçin'}
                        </div>
                      </div>
                    </div>
                    <span className={`px-2 py-0.5 rounded-lg text-[10px] font-bold shrink-0 ${
                      hydrographSourcePoint ? 'bg-white border border-slate-300 text-slate-800' : 'bg-cyan-700 text-white'
                    }`}>
                      {hydrographSourcePoint ? 'Değiştir' : 'Gözat'}
                    </span>
                    <input type="file" accept=".kml" onChange={handleStep1SourceKmlUpload} className="hidden" />
                  </label>
                  {hydrographSourceError && (
                    <div className="text-[10px] text-red-700 bg-red-50 border border-red-200 rounded-lg px-2 py-1 flex items-center gap-1">
                      <AlertCircle size={11} className="shrink-0" />
                      <span>{hydrographSourceError}</span>
                    </div>
                  )}
                </div>
              </section>

              {/* 2. SAYISAL YÜKSEKLİK MODELİ (DEM Verisi, Koordinat Sistemi) — KML yüklenmeden kilitli */}
              <section className={`rounded-2xl p-3 border shadow-sm space-y-2.5 shrink-0 transition-colors ${
                hasAnyKml
                  ? 'bg-white border-slate-300'
                  : 'bg-slate-50 border-slate-200'
              }`}>
                <div className="pb-1.5 border-b border-slate-200 flex items-center justify-between gap-2">
                  <h2 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                    {hasAnyKml ? (
                      <Mountain size={14} className="text-cyan-700" />
                    ) : (
                      <Lock size={14} className="text-slate-400" />
                    )}
                    <span>2. Sayısal Yükseklik Modeli</span>
                  </h2>
                  <span className={`text-[10px] font-semibold flex items-center gap-1 ${
                    !hasAnyKml ? 'text-amber-700' : demFile ? 'text-emerald-700' : 'text-slate-500'
                  }`}>
                    {!hasAnyKml ? (
                      <>
                        <Lock size={10} />
                        <span>Kilitli</span>
                      </>
                    ) : demFile ? (
                      <>
                        <CheckCircle2 size={11} />
                        <span>DEM Yüklendi</span>
                      </>
                    ) : (
                      <span>Hazır</span>
                    )}
                  </span>
                </div>

                {!hasAnyKml && (
                  <div className="bg-amber-50/90 border border-amber-200 rounded-xl px-2.5 py-2 text-[11px] text-amber-900 flex items-start gap-2">
                    <Lock size={13} className="text-amber-700 shrink-0 mt-0.5" />
                    <span>
                      DEM verisi ve koordinat sistemini seçmek için önce <strong>1. KML Vektör Verileri</strong> adımından en az bir KML verisi yükleyiniz.
                    </span>
                  </div>
                )}

                <div className={!hasAnyKml ? 'opacity-50 pointer-events-none select-none space-y-2.5' : 'space-y-2.5'}>
                  {/* DEM File Input */}
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <label className="text-[10px] font-bold text-slate-700">DEM Verisi (.tif, .tiff, .asc):</label>
                      <button
                        type="button"
                        disabled={!hasAnyKml}
                        onClick={() => setIsDemSourceModalOpen(true)}
                        className="text-[10px] font-bold flex items-center gap-1 px-2 py-0.5 rounded-md border bg-white hover:bg-cyan-50 text-cyan-800 border-slate-300 hover:border-cyan-500 transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
                        title="FABDEM 30m veya AWS Terrain kaynaklarından otomatik DEM çek"
                      >
                        <Globe size={10} />
                        <span>İnternetten DEM Al</span>
                      </button>
                    </div>
                    {demFile ? (
                      <div className="bg-emerald-50 border border-emerald-200 p-2 rounded-xl flex items-center justify-between gap-2">
                        <div className="space-y-0.5 overflow-hidden">
                          <div className="flex items-center gap-1.5">
                            <CheckCircle2 size={13} className="text-emerald-600 shrink-0" />
                            <span className="font-bold text-slate-900 text-xs truncate">{demFile.name}</span>
                          </div>
                          <p className="text-[10px] text-slate-600 font-mono tabular-nums truncate">
                            {(demFile.size / (1024 * 1024)).toFixed(2)} MB · GeoTIFF Raster
                          </p>
                        </div>
                        <label className="px-2 py-1 bg-white hover:bg-slate-100 text-slate-800 rounded-lg text-[10px] font-bold cursor-pointer border border-slate-300 shrink-0 transition-all shadow-sm">
                          Değiştir
                          <input
                            type="file"
                            accept=".tif,.tiff,.asc"
                            disabled={!hasAnyKml}
                            onChange={(e) => {
                              if (e.target.files?.[0]) {
                                setDemFile(e.target.files[0]);
                                setIsFileOpened(true);
                              }
                              e.target.value = '';
                            }}
                            className="hidden"
                          />
                        </label>
                      </div>
                    ) : (
                      <label className="flex items-center justify-between gap-2 p-2 border border-dashed border-slate-300 rounded-xl hover:bg-slate-100 transition-all cursor-pointer bg-slate-50 group">
                        <div className="flex items-center gap-2 overflow-hidden">
                          <div className="p-1 bg-cyan-100 text-cyan-800 rounded-lg group-hover:scale-105 transition-transform shrink-0">
                            <Download size={14} />
                          </div>
                          <span className="font-bold text-xs text-slate-800 truncate">DEM Dosyası Seçin (.tif)</span>
                        </div>
                        <span className="px-2 py-0.5 bg-cyan-700 text-white rounded-lg text-[10px] font-bold shrink-0 shadow-sm">
                          Gözat
                        </span>
                        <input
                          type="file"
                          accept=".tif,.tiff,.asc"
                          disabled={!hasAnyKml}
                          onChange={(e) => {
                            if (e.target.files?.[0]) {
                              setDemFile(e.target.files[0]);
                              setIsFileOpened(true);
                            }
                            e.target.value = '';
                          }}
                          className="hidden"
                        />
                      </label>
                    )}
                  </div>

                  {/* Coordinate System (CRS) */}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[10px] font-bold text-slate-700">Koordinat Sistemi (CRS):</label>
                      <span className="text-[10px] font-mono tabular-nums text-slate-500">
                        {selectedCRS.code}
                      </span>
                    </div>
                    <div className="relative">
                      <select
                        value={selectedCRS.code}
                        disabled={!hasAnyKml}
                        onChange={(e) => {
                          const found = CRS_LIST.find(c => c.code === e.target.value);
                          if (found) setSelectedCRS(found);
                        }}
                        className="w-full bg-white border border-slate-300 rounded-xl px-2.5 py-1.5 text-xs font-bold text-slate-900 focus:outline-none focus:ring-1 focus:ring-cyan-600 appearance-none cursor-pointer transition-all pr-7 shadow-sm disabled:bg-slate-100 disabled:cursor-not-allowed"
                      >
                        {![
                          'EPSG:5253','EPSG:5254','EPSG:5255','EPSG:5256','EPSG:5257','EPSG:5258','EPSG:5259',
                          'EPSG:5220','EPSG:5221','EPSG:5222','EPSG:5223','EPSG:5224','EPSG:5225','EPSG:5226',
                          'EPSG:32635','EPSG:32636','EPSG:32637','EPSG:32638',
                          'EPSG:23035','EPSG:23036','EPSG:23037','EPSG:23038',
                          'EPSG:4326','EPSG:3857'
                        ].includes(selectedCRS.code) && (
                          <optgroup label="Otomatik / Seçili Bölge Projeksiyonu">
                            <option value={selectedCRS.code} className="bg-white text-slate-900 py-1">
                              {selectedCRS.code} - {selectedCRS.name}
                            </option>
                          </optgroup>
                        )}
                        <optgroup label="TUREF / TM (3° - Türkiye)">
                          {CRS_LIST.filter(c => c.code.startsWith('EPSG:525')).map(crs => (
                            <option key={crs.code} value={crs.code} className="bg-white text-slate-900 py-1">
                              {crs.code} - {crs.name}
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="ED50 / TM (3° - Türkiye)">
                          {CRS_LIST.filter(c => c.code.startsWith('EPSG:522')).map(crs => (
                            <option key={crs.code} value={crs.code} className="bg-white text-slate-900 py-1">
                              {crs.code} - {crs.name}
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="WGS 84 / UTM (6° - Türkiye & Bölgesel)">
                          {CRS_LIST.filter(c => ['EPSG:32635', 'EPSG:32636', 'EPSG:32637', 'EPSG:32638'].includes(c.code)).map(crs => (
                            <option key={crs.code} value={crs.code} className="bg-white text-slate-900 py-1">
                              {crs.code} - {crs.name}
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="ED50 / UTM (6° - Türkiye & Bölgesel)">
                          {CRS_LIST.filter(c => ['EPSG:23035', 'EPSG:23036', 'EPSG:23037', 'EPSG:23038'].includes(c.code)).map(crs => (
                            <option key={crs.code} value={crs.code} className="bg-white text-slate-900 py-1">
                              {crs.code} - {crs.name}
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="Global & Standartlar">
                          {CRS_LIST.filter(c => ['EPSG:4326', 'EPSG:3857'].includes(c.code)).map(crs => (
                            <option key={crs.code} value={crs.code} className="bg-white text-slate-900 py-1">
                              {crs.code} - {crs.name}
                            </option>
                          ))}
                        </optgroup>
                      </select>
                      <div className="absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none text-slate-600">
                        <ChevronDown size={13} />
                      </div>
                    </div>
                  </div>
                </div>
              </section>

              {/* 3. ŞEV ÜSTÜ SEÇİMİ VE PROFİL DÜZENLEME */}
              <section className="bg-white rounded-2xl p-3 border border-slate-300 shadow-sm space-y-2.5 shrink-0">
                <div className="pb-1.5 border-b border-slate-200 flex items-center justify-between">
                  <h2 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                    <Activity size={14} className="text-cyan-700" />
                    <span>3. Şev Üstü Seçimi & Profil Düzenleme</span>
                  </h2>
                  {demFile && (centerlineFile || centerlineCoords.length > 0) && (
                    <span className="text-[9px] text-cyan-800 font-bold bg-cyan-100 px-1.5 py-0.2 rounded">
                      DEM Otomatik Tespiti Destekleniyor
                    </span>
                  )}
                </div>

                {/* 1. DEM ile Otomatik Tespit Sonucu Kartı */}
                {bankTopsResult ? (() => {
                  const activeHalfM = bankTopsResult.halfCorridorM ?? Math.round(bankTopsCorridorWidth / 2);
                  const selectedHalfM = Math.max(5, Math.min(300, Math.round(bankTopsCorridorWidth / 2)));
                  const hasWidthChanged = selectedHalfM !== activeHalfM;
                  const presetValues = [20, 30, 40, 50, 60, 80, 100, 120, 160, 200, 300];
                  const isPreset = presetValues.includes(bankTopsCorridorWidth);

                  return (
                    <div className="bg-emerald-50/80 border border-emerald-300/80 p-2.5 rounded-xl space-y-2 shadow-2xs">
                      <div className="flex items-center justify-between gap-2 border-b border-emerald-200/60 pb-1.5">
                        <div className="flex items-center gap-1.5 overflow-hidden">
                          <div className="p-1 bg-emerald-600 text-white rounded-md shrink-0">
                            <Sparkles size={11} />
                          </div>
                          <div className="overflow-hidden">
                            <span className="font-bold text-slate-900 text-xs truncate block">
                              DEM Otomatik Şev Üstü Tespiti
                            </span>
                            <span className="text-[9px] text-emerald-800 font-medium truncate block font-mono tabular-nums">
                              {bankTopsResult.pointsSampled} kesit · ±{activeHalfM}m tarama koridoru
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={handleDownloadBankTopsKML}
                            className="px-2 py-0.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-md text-[9px] font-bold cursor-pointer transition-colors shadow-2xs flex items-center gap-1"
                            title="Tespit edilen şev üstü çizgilerini KML olarak indir"
                          >
                            <Download size={10} />
                            <span>KML İndir</span>
                          </button>
                        </div>
                      </div>

                      {/* İstatistik Göstergeleri */}
                      <div className="grid grid-cols-2 gap-1.5 text-center py-0.5">
                        <div className="bg-white p-1.5 rounded-lg border border-blue-200">
                          <span className="text-slate-500 block text-[9px] font-medium">Ort. Toplam Kanal Genişliği</span>
                          <span className="font-bold text-blue-900 text-xs font-mono tabular-nums">
                            {bankTopsResult.avgChannelWidth} m
                          </span>
                          <span className="text-[8px] text-slate-400 block font-mono tabular-nums">
                            (Min: {bankTopsResult.minChannelWidth}m - Maks: {bankTopsResult.maxChannelWidth}m)
                          </span>
                        </div>

                        <div className="bg-white p-1.5 rounded-lg border border-orange-200">
                          <span className="text-orange-700 block text-[9px] font-medium">Ort. Taşma Genişliği</span>
                          <span className="font-bold text-orange-900 text-xs font-mono tabular-nums">
                            {bankTopsResult.avgBankfullWidth ?? bankTopsResult.avgChannelWidth} m
                          </span>
                          <span className="text-[8px] text-orange-600/80 block font-medium">
                            (Alt Şev Kotu Bazlı)
                          </span>
                        </div>
                      </div>

                      {/* Sol ve Sağ Sahil Nokta Bilgisi */}
                      <div className="grid grid-cols-2 gap-1.5 text-[10px]">
                        <div className="flex items-center justify-between bg-white px-2 py-1 rounded-lg border border-emerald-200">
                          <span className="font-bold text-emerald-800">🌿 Sol Şev Üstü</span>
                          <span className="font-bold text-emerald-700 font-mono tabular-nums">{leftBankCoords.length} nokta</span>
                        </div>
                        <div className="flex items-center justify-between bg-white px-2 py-1 rounded-lg border border-amber-200">
                          <span className="font-bold text-amber-800">🌾 Sağ Şev Üstü</span>
                          <span className="font-bold text-amber-700 font-mono tabular-nums">{rightBankCoords.length} nokta</span>
                        </div>
                      </div>

                      {/* Tarama Genişliği Güncelleme Çubuğu (Örn: 15m -> 40m anında değiştir & tara) */}
                      <div className="bg-white/90 border border-emerald-200 rounded-lg p-2 space-y-1.5">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-[10px] font-bold text-slate-700 whitespace-nowrap">
                            Tarama Koridoru:
                          </span>
                          <div className="flex items-center gap-1 flex-1 min-w-0 justify-end">
                            <select
                              value={isPreset ? bankTopsCorridorWidth : 'custom'}
                              onChange={(e) => {
                                if (e.target.value === 'custom') return;
                                const nextCorridor = Number(e.target.value);
                                setBankTopsCorridorWidth(nextCorridor);
                                handleDetectBankTops(nextCorridor);
                              }}
                              disabled={isDetectingBankTops}
                              className="bg-white border border-slate-300 rounded px-1.5 py-0.5 text-[10px] font-bold text-slate-800 min-w-0 max-w-[140px] cursor-pointer"
                              title="Hazır tarama yarı genişliği seçildiğinde şev tespiti otomatik güncellenir"
                            >
                              <option value={20}>±10m (Çok Dar)</option>
                              <option value={30}>±15m (Dar Yatak)</option>
                              <option value={40}>±20m (Küçük Yatak)</option>
                              <option value={50}>±25m (Dar Vadi)</option>
                              <option value={60}>±30m (Orta Yatak)</option>
                              <option value={80}>±40m (Standart)</option>
                              <option value={100}>±50m (Geniş Yatak)</option>
                              <option value={120}>±60m (Geniş Vadi)</option>
                              <option value={160}>±80m (Taşkın Ovası)</option>
                              <option value={200}>±100m (Geniş Ova)</option>
                              <option value={300}>±150m (Çok Geniş)</option>
                              {!isPreset && <option value="custom">±{selectedHalfM}m (Özel)</option>}
                            </select>

                            <div className="flex items-center bg-slate-50 border border-slate-300 rounded px-1 py-0.5 shrink-0" title="Özel yarı genişlik değeri (± metre)">
                              <span className="text-[9px] text-slate-500 font-bold mr-0.5">±</span>
                              <input
                                type="number"
                                min={5}
                                max={300}
                                step={5}
                                value={selectedHalfM}
                                onChange={(e) => {
                                  const half = Math.max(5, Math.min(300, Number(e.target.value) || 5));
                                  setBankTopsCorridorWidth(half * 2);
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    handleDetectBankTops(bankTopsCorridorWidth);
                                  }
                                }}
                                className="w-10 bg-transparent text-[10px] font-bold text-slate-900 font-mono tabular-nums text-center focus:outline-none"
                              />
                              <span className="text-[9px] text-slate-500 font-bold ml-0.5">m</span>
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-slate-200/70">
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={handleSwapBankLines}
                              className="text-[10px] text-slate-700 hover:text-slate-900 font-bold bg-slate-50 hover:bg-slate-100 px-2 py-1 rounded-lg border border-slate-200 flex items-center gap-1 cursor-pointer transition-all whitespace-nowrap"
                              title="Sol ve sağ kıyı atamalarını yer değiştir"
                            >
                              <ArrowUpDown size={10} />
                              <span>Sol ⇄ Sağ</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setBankTopsResult(null);
                                setLeftBankCoords([]);
                                setRightBankCoords([]);
                                setBankCoords([]);
                                setBanksFile(null);
                                setBankLinesInfo(null);
                              }}
                              className="text-[10px] text-slate-600 hover:text-red-700 font-bold bg-slate-50 hover:bg-red-50 px-2 py-1 rounded-lg border border-slate-200 hover:border-red-200 flex items-center gap-1 cursor-pointer transition-all whitespace-nowrap"
                              title="Otomatik şev tespitini temizle ve başa dön"
                            >
                              <Trash2 size={10} />
                              <span>Temizle</span>
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleDetectBankTops(bankTopsCorridorWidth)}
                            disabled={isDetectingBankTops}
                            className={`text-[10px] font-bold px-2.5 py-1 rounded-lg border flex items-center gap-1 cursor-pointer transition-all whitespace-nowrap shrink-0 ${
                              hasWidthChanged
                                ? 'bg-emerald-700 hover:bg-emerald-800 text-white border-emerald-800 shadow-xs'
                                : 'bg-emerald-100 hover:bg-emerald-200 text-emerald-950 border-emerald-300'
                            }`}
                          >
                            <RefreshCw size={10} className={isDetectingBankTops ? 'animate-spin' : ''} />
                            <span>
                              {isDetectingBankTops
                                ? 'Taranıyor...'
                                : hasWidthChanged
                                  ? `±${selectedHalfM}m Güncelle`
                                  : 'Yeniden Tara'}
                            </span>
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })() : (
                  <div className="space-y-1.5">
                    {demFile && (centerlineFile || centerlineCoords.length > 0) ? (() => {
                      const selectedHalfM = Math.max(5, Math.min(300, Math.round(bankTopsCorridorWidth / 2)));
                      const presetValues = [20, 30, 40, 50, 60, 80, 100, 120, 160, 200, 300];
                      const isPreset = presetValues.includes(bankTopsCorridorWidth);
                      return (
                        <div className="bg-gradient-to-br from-emerald-50 to-cyan-50 border border-emerald-200/90 rounded-xl p-2.5 space-y-2 shadow-2xs">
                          <div className="flex items-start justify-between gap-2">
                            <div className="space-y-0.5">
                              <span className="font-bold text-xs text-slate-900 flex items-center gap-1.5">
                                <Sparkles size={13} className="text-emerald-600" />
                                Otomatik Dere Şev Üstü Tespiti
                              </span>
                              <p className="text-[10px] text-slate-600 leading-tight">
                                DEM eğrilik ve yatak profili analiziyle dere sol ve sağ şev üstü kırıklarını (bank tops) otomatik tespit eder.
                              </p>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1 border-t border-emerald-200/50">
                            <div className="flex items-center gap-1 text-[10px] text-slate-600">
                              <span className="text-[9px] font-bold">Tarama:</span>
                              <select
                                value={isPreset ? bankTopsCorridorWidth : 'custom'}
                                onChange={(e) => {
                                  if (e.target.value !== 'custom') {
                                    setBankTopsCorridorWidth(Number(e.target.value));
                                  }
                                }}
                                className="bg-white border border-slate-300 rounded px-1.5 py-0.5 text-[10px] font-bold text-slate-800 max-w-[130px]"
                              >
                                <option value={20}>±10m (Çok Dar)</option>
                                <option value={30}>±15m (Dar Yatak)</option>
                                <option value={40}>±20m (Küçük Yatak)</option>
                                <option value={50}>±25m (Dar Vadi)</option>
                                <option value={60}>±30m (Orta Yatak)</option>
                                <option value={80}>±40m (Standart)</option>
                                <option value={100}>±50m (Geniş Yatak)</option>
                                <option value={120}>±60m (Geniş Vadi)</option>
                                <option value={160}>±80m (Taşkın Ovası)</option>
                                <option value={200}>±100m (Geniş Ova)</option>
                                <option value={300}>±150m (Çok Geniş)</option>
                                {!isPreset && <option value="custom">±{selectedHalfM}m (Özel)</option>}
                              </select>

                              <div className="flex items-center bg-white border border-slate-300 rounded px-1 py-0.5">
                                <span className="text-[9px] text-slate-500 font-bold mr-0.5">±</span>
                                <input
                                  type="number"
                                  min={5}
                                  max={300}
                                  step={5}
                                  value={selectedHalfM}
                                  onChange={(e) => {
                                    const half = Math.max(5, Math.min(300, Number(e.target.value) || 5));
                                    setBankTopsCorridorWidth(half * 2);
                                  }}
                                  className="w-9 bg-transparent text-[10px] font-bold text-slate-900 font-mono tabular-nums text-center focus:outline-none"
                                />
                                <span className="text-[9px] text-slate-500 font-bold ml-0.5">m</span>
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={() => handleDetectBankTops(bankTopsCorridorWidth)}
                              disabled={isDetectingBankTops}
                              className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg font-bold text-[10px] cursor-pointer shadow-sm transition-all flex items-center gap-1.5 shrink-0 whitespace-nowrap"
                            >
                              <Wand2 size={12} className={isDetectingBankTops ? 'animate-spin' : ''} />
                              <span>{isDetectingBankTops ? 'Şev Üstü Taranıyor...' : 'Şev Üstlerini Tespit Et'}</span>
                            </button>
                          </div>
                        </div>
                      );
                    })() : null}

                    <label className="flex items-center justify-between gap-2 p-2 border border-dashed border-slate-300 rounded-xl hover:bg-slate-100 transition-all cursor-pointer bg-slate-50 group">
                      <div className="flex items-center gap-2 overflow-hidden">
                        <div className="p-1 bg-amber-100 text-amber-800 rounded-lg group-hover:scale-105 transition-transform shrink-0">
                          <Activity size={14} />
                        </div>
                        <span className="font-bold text-xs text-slate-800 truncate">Kıyı Çizgileri KML Yükle (Opsiyonel)</span>
                      </div>
                      <span className="px-2 py-0.5 bg-amber-700 text-white rounded-lg text-[10px] font-bold shrink-0 shadow-sm">
                        Gözat
                      </span>
                      <input type="file" accept=".kml" onChange={handleBanksUpload} className="hidden" />
                    </label>
                  </div>
                )}
              </section>

              {/* 4. ENKESİT ÜRETİMİ & GEOMETRİSİ */}
              <section className="bg-white rounded-2xl p-3 border border-slate-300 shadow-sm space-y-2.5 shrink-0">
                <div className="pb-1.5 border-b border-slate-200 flex items-center justify-between">
                  <h2 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                    <Ruler size={14} className="text-cyan-700" />
                    <span>4. Enkesit Üretimi & Geometrisi</span>
                  </h2>
                  {sections.length > 0 && (
                    <span className="text-[9px] font-bold bg-emerald-100 text-emerald-800 px-1.5 py-0.5 rounded-full border border-emerald-300">
                      {sections.length} Kesit Hazır
                    </span>
                  )}
                </div>

                {/* Mode Switcher: Otomatik Üretim vs Manuel KML */}
                <div className="flex gap-1.5 bg-slate-100 p-1 rounded-xl border border-slate-200">
                  <button
                    onClick={() => setCrossSectionMode('auto')}
                    className={`flex-1 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer text-center ${
                      crossSectionMode === 'auto'
                        ? 'bg-cyan-700 text-white shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Otomatik Üretim (dx)
                  </button>
                  <button
                    onClick={() => setCrossSectionMode('manual')}
                    className={`flex-1 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer text-center ${
                      crossSectionMode === 'manual'
                        ? 'bg-cyan-700 text-white shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Manuel Enkesit KML
                  </button>
                </div>

                {crossSectionMode === 'auto' ? (
                  <div className="space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[10px] font-bold text-slate-700 block mb-1">
                          Aralık (dx) [m]:
                        </label>
                        <input
                          type="number"
                          min="10"
                          max="500"
                          step="10"
                          value={crossSectionInterval}
                          onChange={(e) => setCrossSectionInterval(Number(e.target.value))}
                          className="w-full bg-white border border-slate-300 rounded-xl px-2.5 py-1.5 text-xs font-bold text-slate-900 shadow-sm"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-bold text-slate-700 block mb-1">
                          Genişlik (B) [m]:
                        </label>
                        <input
                          type="number"
                          min="50"
                          max="1000"
                          step="25"
                          value={sectionWidth}
                          onChange={(e) => setSectionWidth(Number(e.target.value))}
                          className="w-full bg-white border border-slate-300 rounded-xl px-2.5 py-1.5 text-xs font-bold text-slate-900 shadow-sm"
                        />
                      </div>
                    </div>

                    {/* Kesişme Önleme & Düzeltme Kontrolü (±10° Açı & Boy Kısaltma) */}
                    <div className="bg-slate-50 border border-slate-200/90 rounded-xl p-2.5 space-y-2">
                      <div className="flex items-center justify-between">
                        <label className="flex items-center gap-2 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={autoDeconflictSections}
                            onChange={(e) => setAutoDeconflictSections(e.target.checked)}
                            className="w-3.5 h-3.5 rounded text-cyan-700 focus:ring-cyan-600 border-slate-300 cursor-pointer"
                          />
                          <span className="text-[11px] font-bold text-slate-800 flex items-center gap-1">
                            <span>Kesişme Önleme & Düzeltme</span>
                            <span className="text-[9px] bg-cyan-100 text-cyan-800 px-1.5 py-0.2 rounded font-mono font-bold border border-cyan-200">
                              ±{maxAngleAdjustment}°
                            </span>
                          </span>
                        </label>
                        <span className="text-[9px] text-slate-500 font-medium">80° - 100° Aralığı</span>
                      </div>

                      {autoDeconflictSections && (
                        <div className="space-y-1.5 pt-1.5 border-t border-slate-200/60 text-[10px] text-slate-600">
                          <div className="flex items-center justify-between gap-1 flex-wrap">
                            <span className="text-slate-600 font-medium">Maks. Açı Sapması:</span>
                            <div className="flex items-center gap-1 flex-wrap">
                              {[5, 10, 15, 20, 30].map((ang) => (
                                <button
                                  key={ang}
                                  type="button"
                                  onClick={() => setMaxAngleAdjustment(ang)}
                                  className={`px-1.5 py-0.5 rounded-lg text-[9px] font-bold cursor-pointer transition-all ${
                                    maxAngleAdjustment === ang
                                      ? 'bg-cyan-700 text-white shadow-2xs'
                                      : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                                  }`}
                                  title={
                                    ang === 15
                                      ? 'Önerilen Bilimsel Standart (Alan sapması <%3.4)'
                                      : ang === 30
                                      ? 'HEC-RAS 1B Modeli Maksimum Bilimsel Üst Sınırı'
                                      : `±${ang}° rotasyon toleransı`
                                  }
                                >
                                  ±{ang}°{ang === 15 ? ' ★' : ang === 30 ? ' (Maks)' : ''}
                                </button>
                              ))}
                            </div>
                          </div>
                          <div className="bg-slate-50 p-1.5 rounded-lg border border-slate-200 space-y-0.5">
                            <p className="text-[9px] text-slate-700 leading-tight">
                              Virajlarda kesişen enkesitler <strong>boyları kısaltılmadan</strong> yalnızca ±{maxAngleAdjustment}° eksen döndürmesi ile dekonflikte edilir.
                            </p>
                            <p className="text-[8.5px] text-slate-500 leading-tight">
                              💡 <strong>Bilimsel Sınır:</strong> HEC-RAS/USACE hidrolik standardına göre önerilen güvenli açı sapması <strong>±15°</strong>, 1B modeller için tolere edilen maksimum üst sınır <strong>±30°</strong>'dir.
                            </p>
                          </div>
                        </div>
                      )}
                    </div>

                    <button
                      onClick={handleGenerateSections}
                      disabled={isExtracting || !demFile || !centerlineFile}
                      className={`w-full py-2 px-3 rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-1.5 shadow-sm cursor-pointer ${
                        isExtracting
                          ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
                          : 'bg-emerald-700 hover:bg-emerald-800 text-white'
                      }`}
                    >
                      {isExtracting ? (
                        <>
                          <RefreshCw size={13} className="animate-spin" />
                          <span>DEM'den Kotlar Ayrıştırılıyor...</span>
                        </>
                      ) : (
                        <>
                          <Ruler size={13} />
                          <span>{sections.length > 0 ? 'Enkesitleri Yeniden Üret' : 'Enkesitleri DEM\'den Çıkar'}</span>
                        </>
                      )}
                    </button>
                  </div>
                ) : (
                  /* Manuel Enkesit KML Modu */
                  <div className="space-y-2">
                    <label className="text-[10px] font-bold text-slate-700 block">
                      Ölçülmüş / Haritalanmış Enkesit Çizgileri KML Dosyası:
                    </label>
                    {manualKmlFile ? (
                      <div className="bg-emerald-50 border border-emerald-200 p-2 rounded-xl flex items-center justify-between gap-2">
                        <div className="space-y-0.5 overflow-hidden">
                          <div className="flex items-center gap-1.5">
                            <CheckCircle2 size={13} className="text-emerald-600 shrink-0" />
                            <span className="font-bold text-slate-900 text-xs truncate">{manualKmlFile.name}</span>
                          </div>
                          <p className="text-[10px] text-emerald-700 truncate">
                            {sections.length > 0 ? `${sections.length} Enkesit Ayrıştırıldı` : 'KML Yüklendi'}
                          </p>
                        </div>
                        <label className="px-2 py-1 bg-white hover:bg-slate-100 text-slate-800 rounded-lg text-[10px] font-bold cursor-pointer border border-slate-300 shrink-0 transition-all shadow-sm">
                          Değiştir
                          <input type="file" accept=".kml" onChange={handleManualCrossSectionsUpload} className="hidden" />
                        </label>
                      </div>
                    ) : (
                      <label className="flex items-center justify-between gap-2 p-2 border border-dashed border-slate-300 rounded-xl hover:bg-slate-100 transition-all cursor-pointer bg-slate-50 group">
                        <div className="flex items-center gap-2 overflow-hidden">
                          <div className="p-1 bg-emerald-100 text-emerald-800 rounded-lg group-hover:scale-105 transition-transform shrink-0">
                            <SplitSquareVertical size={14} />
                          </div>
                          <span className="font-bold text-xs text-slate-800 truncate">Manuel Enkesitler KML Yükle</span>
                        </div>
                        <span className="px-2 py-0.5 bg-emerald-700 text-white rounded-lg text-[10px] font-bold shrink-0 shadow-sm">
                          Gözat
                        </span>
                        <input type="file" accept=".kml" onChange={handleManualCrossSectionsUpload} className="hidden" />
                      </label>
                    )}

                    <button
                      onClick={handleGenerateSections}
                      disabled={isExtracting || !demFile || !manualKmlFile}
                      className={`w-full py-2 px-3 rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-1.5 shadow-sm cursor-pointer ${
                        isExtracting
                          ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
                          : 'bg-emerald-700 hover:bg-emerald-800 text-white'
                      }`}
                    >
                      {isExtracting ? (
                        <>
                          <RefreshCw size={13} className="animate-spin" />
                          <span>Kotlar DEM'den Çıkarılıyor...</span>
                        </>
                      ) : (
                        <>
                          <Ruler size={13} />
                          <span>Manuel Kesit Kotlarını DEM'den Hesapla</span>
                        </>
                      )}
                    </button>
                  </div>
                )}

                {/* Section Management Quick Toolbar */}
                {sections.length > 0 && (
                  <div className="pt-2 border-t border-slate-200/80 space-y-1.5">
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="font-bold text-slate-700 flex items-center gap-1">
                        <Layers size={11} className="text-cyan-700" />
                        <span>Model Enkesitleri:</span>
                      </span>
                      <div className="flex items-center gap-1">
                        <span className="font-bold text-cyan-900 bg-cyan-100/80 px-1.5 py-0.2 rounded text-[9px]">
                          {sections.length} Aktif
                        </span>
                        {deletedSectionsList.length > 0 && (
                          <span className="font-bold text-red-700 bg-red-100/80 px-1.5 py-0.2 rounded text-[9px]">
                            {deletedSectionsList.length} Silindi
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setIsSectionManagerModalOpen(true)}
                        className="flex-1 py-1.5 px-2 bg-slate-900 hover:bg-slate-800 text-cyan-300 rounded-xl text-[11px] font-bold transition-all shadow-xs flex items-center justify-center gap-1.5 cursor-pointer"
                        title="Enkesit listesini aç, filtrele, tek tek veya toplu olarak sil"
                      >
                        <ListFilter size={13} className="text-cyan-400" />
                        <span>Kesitleri Yönet & Sil ({sections.length})</span>
                      </button>

                      {deletedSectionsList.length > 0 && (
                        <button
                          type="button"
                          onClick={handleRestoreAllDeletedSections}
                          className="py-1.5 px-2 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 rounded-xl text-[10px] font-bold transition-all flex items-center gap-1 cursor-pointer"
                          title={`${deletedSectionsList.length} adet silinen kesiti modele geri yükle`}
                        >
                          <RotateCcw size={11} />
                          <span>Geri Al</span>
                        </button>
                      )}
                    </div>

                    {/* Intersection Status & Resolution Alert */}
                    {intersectionCheck.hasIntersections ? (
                      <div className="bg-amber-50 border border-amber-300 rounded-xl p-2 space-y-1.5 shadow-2xs">
                        <div className="flex items-start justify-between gap-1.5">
                          <div className="flex items-center gap-1.5 text-amber-900 font-bold text-[11px]">
                            <AlertCircle size={13} className="text-amber-600 shrink-0" />
                            <span>{intersectionCheck.totalIntersections} Kesişme Noktası ({intersectionCheck.intersectingIndices.length} Kesit)</span>
                          </div>
                          <span className="text-[9px] bg-amber-200 text-amber-900 font-bold px-1.5 py-0.2 rounded">
                            Çakışma Var
                          </span>
                        </div>
                        <p className="text-[9px] text-amber-700 leading-tight">
                          Virajdaki komşu enkesitler birbirini kesiyor. Hidrolik model doğruluğu için kesitlerin çakışması önlenmelidir.
                        </p>
                        <button
                          type="button"
                          onClick={handleResolveIntersections}
                          disabled={isDeconflicting || !demFile}
                          className="w-full py-1.5 px-2 bg-amber-600 hover:bg-amber-700 disabled:bg-slate-300 text-white rounded-lg text-[10px] font-bold transition-all shadow-xs flex items-center justify-center gap-1.5 cursor-pointer"
                          title={`Virajlardaki kesişen enkesitleri boylarını kısaltmadan ±${maxAngleAdjustment}° açı düzeltmesi ile dekonflikte et`}
                        >
                          <RefreshCw size={11} className={isDeconflicting ? 'animate-spin' : ''} />
                          <span>{isDeconflicting ? 'Açı Düzeltmesi Uygulanıyor...' : `Kesişmeleri Düzelt (±${maxAngleAdjustment}° Açı Düzeltmesi)`}</span>
                        </button>
                      </div>
                    ) : deconflictReport ? (
                      <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-2 space-y-1 shadow-2xs">
                        <div className="flex items-center gap-1.5 text-emerald-900 font-bold text-[10px]">
                          <CheckCircle2 size={12} className="text-emerald-600 shrink-0" />
                          <span>Kesişmeler Başarıyla Giderildi</span>
                        </div>
                        <p className="text-[9px] text-emerald-700 leading-tight">
                          {deconflictReport.summary}
                        </p>
                      </div>
                    ) : (
                      <div className="bg-emerald-50/70 border border-emerald-200/60 rounded-xl px-2 py-1.5 flex items-center justify-between">
                        <span className="text-[10px] text-emerald-800 font-bold flex items-center gap-1">
                          <CheckCircle2 size={11} className="text-emerald-600" />
                          <span>Kesişen kesit yok</span>
                        </span>
                        <span className="text-[9px] text-emerald-700 font-medium">Hidrolik geometri uygun</span>
                      </div>
                    )}
                  </div>
                )}

                {/* JSON Enkesit Yedekleme & İçe Aktarma Araçları */}
                <div className="pt-2 border-t border-slate-200/80 space-y-1.5">
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={handleExportCrossSectionsJSON}
                      disabled={sections.length === 0}
                      className="py-1.5 px-2 bg-slate-100 hover:bg-slate-200 disabled:bg-slate-50 disabled:text-slate-400 text-slate-800 border border-slate-300 disabled:border-slate-200 rounded-xl text-[10px] font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
                      title="Mevcut tüm enkesitleri ve kalibrasyonları .json olarak yedekle"
                    >
                      <Download size={12} className={sections.length > 0 ? 'text-emerald-700' : 'text-slate-400'} />
                      <span>.json Yedek Al</span>
                    </button>

                    <label
                      className="py-1.5 px-2 bg-cyan-50 hover:bg-cyan-100 text-cyan-900 border border-cyan-300 rounded-xl text-[10px] font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                      title="Önceden kaydedilmiş .json enkesit yedeğini modele aktar"
                    >
                      <Upload size={12} className="text-cyan-700" />
                      <span>.json İçe Aktar</span>
                      <input
                        type="file"
                        accept=".json,application/json"
                        onChange={handleImportCrossSectionsJSON}
                        className="hidden"
                      />
                    </label>
                  </div>
                  {jsonStatusMessage && (
                    <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-medium px-2 py-1 rounded-lg text-center">
                      {jsonStatusMessage}
                    </div>
                  )}
                </div>
              </section>

              {/* 5. PÜRÜZLÜLÜK SEÇİMİ (MANNING n) */}
              <section className="bg-white rounded-2xl p-3 border border-slate-300 shadow-sm space-y-2.5 shrink-0">
                <div className="pb-1.5 border-b border-slate-200 flex items-center justify-between">
                  <h2 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                    <Droplets size={14} className="text-cyan-700" />
                    <span>5. Pürüzlülük Seçimi (Manning n)</span>
                  </h2>
                  <button
                    type="button"
                    onClick={() => setIsManningModalOpen(true)}
                    className="px-2 py-0.5 bg-cyan-50 hover:bg-cyan-100 text-cyan-800 rounded-lg text-[10px] font-bold border border-cyan-300 transition-all flex items-center gap-1 cursor-pointer shadow-2xs"
                    title="Chow ve HEC-RAS standartlarında pürüzlülük kütüphanesini aç"
                  >
                    <Sparkles size={11} className="text-cyan-700" />
                    <span>Kütüphaneden Seç</span>
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div className="bg-slate-50 border border-slate-200 p-2 rounded-xl text-center">
                    <span className="text-[9px] font-bold text-slate-600 block mb-0.5">Sol Taşkın (LOB)</span>
                    <input
                      type="number"
                      step="0.005"
                      min="0.01"
                      max="0.2"
                      value={manningLOB}
                      onChange={(e) => setManningLOB(Number(e.target.value))}
                      className="w-full text-center bg-white border border-slate-300 rounded-lg p-1 text-xs font-bold text-slate-800"
                    />
                  </div>
                  <div className="bg-cyan-50 border border-cyan-200 p-2 rounded-xl text-center">
                    <span className="text-[9px] font-bold text-cyan-800 block mb-0.5">Ana Kanal</span>
                    <input
                      type="number"
                      step="0.005"
                      min="0.01"
                      max="0.2"
                      value={manningMain}
                      onChange={(e) => setManningMain(Number(e.target.value))}
                      className="w-full text-center bg-white border border-cyan-300 rounded-lg p-1 text-xs font-bold text-cyan-900"
                    />
                  </div>
                  <div className="bg-slate-50 border border-slate-200 p-2 rounded-xl text-center">
                    <span className="text-[9px] font-bold text-slate-600 block mb-0.5">Sağ Taşkın (ROB)</span>
                    <input
                      type="number"
                      step="0.005"
                      min="0.01"
                      max="0.2"
                      value={manningROB}
                      onChange={(e) => setManningROB(Number(e.target.value))}
                      className="w-full text-center bg-white border border-slate-300 rounded-lg p-1 text-xs font-bold text-slate-800"
                    />
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setIsManningModalOpen(true)}
                  className="w-full py-1.5 px-2 bg-gradient-to-r from-cyan-700 to-blue-800 hover:from-cyan-800 hover:to-blue-900 text-white rounded-xl text-xs font-bold transition-all shadow-xs flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <BookOpen size={13} />
                  <span>Pürüzlülük Kütüphanesini Aç (DSİ / Chow / HEC-RAS)</span>
                </button>
              </section>

              {/* 6. HİDROLOJİK SINIR ŞARTLARI SEÇİMİ */}
              <section className="bg-white rounded-2xl p-3 border border-slate-300 shadow-sm space-y-2.5 shrink-0">
                <div className="pb-1.5 border-b border-slate-200 flex items-center justify-between">
                  <h2 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                    <Activity size={14} className="text-cyan-700" />
                    <span>6. Hidrolojik Sınır Şartları Seçimi</span>
                  </h2>
                  {flowMode === 'hydrograph' && hydrographData.length > 0 && (
                    <span className="text-[9px] font-bold bg-blue-100 text-blue-800 px-1.5 py-0.5 rounded-full border border-blue-300">
                      {hydrographData.length} Zaman Adımı
                    </span>
                  )}
                </div>

                {/* Flow Mode Switcher: Sabit Debi vs Dinamik Hidrograf */}
                <div className="flex gap-1.5 bg-slate-100 p-1 rounded-xl border border-slate-200">
                  <button
                    onClick={() => setFlowMode('steady')}
                    className={`flex-1 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer text-center ${
                      flowMode === 'steady'
                        ? 'bg-cyan-700 text-white shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Sabit / Pik Debi
                  </button>
                  <button
                    onClick={() => {
                      setFlowMode('hydrograph');
                      if (hydrographData.length === 0) {
                        const synth = generateSyntheticHydrograph(peakFlow, simDuration);
                        setHydrographData(synth);
                        setHydrographFileName('Sentetik Taşkın Hidrografı');
                      }
                    }}
                    className={`flex-1 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer text-center flex items-center justify-center gap-1 ${
                      flowMode === 'hydrograph'
                        ? 'bg-cyan-700 text-white shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <FileSpreadsheet size={12} />
                    <span>Akım Hidrografı (Dinamik)</span>
                  </button>
                </div>

                {flowMode === 'steady' ? (
                  <div className="space-y-2">
                    <div className="flex justify-between items-center gap-2">
                      <label htmlFor="steady-peak-flow-input" className="text-[10px] font-bold text-slate-700 shrink-0">
                        Sabit / Pik Debi (Q):
                      </label>
                      <div className="flex items-center gap-1">
                        <input
                          id="steady-peak-flow-input"
                          type="number"
                          step="0.5"
                          min="0.1"
                          max="50000"
                          value={peakFlow}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            if (!Number.isNaN(val) && val >= 0) {
                              setPeakFlow(val);
                            }
                          }}
                          className="w-24 bg-white border border-cyan-400 rounded-lg px-2 py-1 text-xs font-mono tabular-nums font-extrabold text-cyan-900 text-right focus:outline-none focus:ring-1 focus:ring-cyan-600 shadow-2xs"
                        />
                        <span className="text-[11px] font-bold text-slate-600">m³/s</span>
                      </div>
                    </div>
                    <input
                      type="range"
                      min="1"
                      max={Math.max(1500, Math.ceil(peakFlow / 100) * 100)}
                      step="1"
                      value={Math.min(Math.max(1, peakFlow), Math.max(1500, Math.ceil(peakFlow / 100) * 100))}
                      onChange={(e) => setPeakFlow(Number(e.target.value))}
                      className="w-full h-1.5 bg-slate-300 rounded-full appearance-none cursor-pointer accent-cyan-700"
                    />
                    <div className="grid grid-cols-6 gap-1 pt-0.5 font-mono tabular-nums">
                      {[25, 50, 100, 250, 500, 1000].map((val) => (
                        <button
                          key={val}
                          type="button"
                          onClick={() => setPeakFlow(val)}
                          className={`py-0.5 rounded text-[9px] font-bold border transition-all text-center cursor-pointer ${
                            peakFlow === val
                              ? 'bg-cyan-100 border-cyan-500 text-cyan-900 shadow-sm'
                              : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          {val}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  /* Akım Hidrografı (Manuel Tablo + Yapıştır + Sentetik + Excel/CSV) */
                  <div className="space-y-2">
                    {/* Quick Synthetic Generator Row using exact Peak Q & Duration */}
                    <div className="bg-slate-50 border border-slate-200 rounded-xl p-2 space-y-1.5">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-[10px] font-bold text-slate-700">Sentetik Şablon Üretici:</span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              const synth = generateSyntheticHydrograph(Math.max(1, peakFlow), Math.max(1, simDuration));
                              setHydrographData(synth);
                              setHydrographFileName('Sentetik Taşkın Hidrografı');
                            }}
                            className="px-2 py-0.5 bg-cyan-700 hover:bg-cyan-800 text-white rounded-md text-[10px] font-bold cursor-pointer shadow-2xs"
                            title="Girilen Pik Debi ve Hesap Süresine göre sentetik hidrograf oluştur"
                          >
                            Sentetik Üret
                          </button>
                          <button
                            type="button"
                            onClick={handleResetManualHydrograph}
                            className="px-2 py-0.5 bg-white hover:bg-slate-100 text-slate-700 rounded-md text-[10px] font-bold border border-slate-300 cursor-pointer"
                            title="5 noktalı sade manuel hidrograf başlat"
                          >
                            5 Nokta
                          </button>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5 text-[10px]">
                        <div className="flex items-center justify-between bg-white border border-slate-300 rounded-lg px-2 py-1">
                          <span className="text-slate-600 font-semibold">Pik Q:</span>
                          <div className="flex items-center gap-1">
                            <input
                              type="number"
                              step="1"
                              min="1"
                              max="50000"
                              value={peakFlow}
                              onChange={(e) => {
                                const v = Number(e.target.value);
                                if (!Number.isNaN(v) && v >= 0) setPeakFlow(v);
                              }}
                              className="w-16 text-right font-mono tabular-nums font-bold text-cyan-900 focus:outline-none"
                            />
                            <span className="text-slate-500">m³/s</span>
                          </div>
                        </div>
                        <div className="flex items-center justify-between bg-white border border-slate-300 rounded-lg px-2 py-1">
                          <span className="text-slate-600 font-semibold">Süre:</span>
                          <div className="flex items-center gap-1">
                            <input
                              type="number"
                              step="1"
                              min="1"
                              max="4368"
                              value={simDuration}
                              onChange={(e) => {
                                const v = Number(e.target.value);
                                if (!Number.isNaN(v) && v >= 1) setSimDuration(v);
                              }}
                              className="w-14 text-right font-mono tabular-nums font-bold text-slate-900 focus:outline-none"
                            />
                            <span className="text-slate-500">sa</span>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Action Toolbar: Auto API, Add Row, Paste, Sort, Open Full Editor */}
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <div className="flex items-center gap-1 flex-wrap">
                        <button
                          type="button"
                          onClick={() => setIsHydrographSourceModalOpen(true)}
                          className="px-2 py-1 bg-cyan-700 hover:bg-cyan-800 text-white rounded-lg text-[10px] font-bold flex items-center gap-1 cursor-pointer shadow-2xs"
                          title="Copernicus GloFAS v4 üzerinden otomatik akım hidrografı çek"
                        >
                          <Globe size={11} />
                          <span>Otomatik Veri Çek (API)</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleAddHydrographRow}
                          className="px-2 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[10px] font-bold flex items-center gap-1 cursor-pointer shadow-2xs"
                        >
                          <Plus size={11} />
                          <span>Satır Ekle</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setHydroPasteOpen(!hydroPasteOpen);
                            setHydroPasteError(null);
                          }}
                          className={`px-2 py-1 rounded-lg text-[10px] font-bold border cursor-pointer transition-colors ${
                            hydroPasteOpen
                              ? 'bg-cyan-700 text-white border-cyan-700'
                              : 'bg-white hover:bg-slate-100 text-slate-800 border-slate-300'
                          }`}
                          title="Excel veya metinden Saat-Debi sütunlarını yapıştır"
                        >
                          Excel/Metin Yapıştır
                        </button>
                        <button
                          type="button"
                          onClick={handleSortHydrograph}
                          disabled={hydrographData.length < 2}
                          className="px-2 py-1 bg-white hover:bg-slate-100 disabled:opacity-40 text-slate-700 border border-slate-300 rounded-lg text-[10px] font-bold cursor-pointer"
                          title="Satırları zamana göre küçükten büyüğe sırala"
                        >
                          Sırala
                        </button>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setRightPanelTab('hydrograph');
                            setMobileTab('preview');
                          }}
                          className="px-2 py-1 bg-blue-50 hover:bg-blue-100 text-blue-800 border border-blue-200 rounded-lg text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                          title="Sağ panelde büyük grafik ve tam tablo görünümünü aç"
                        >
                          <TrendingUp size={11} />
                          <span>Büyük Editör</span>
                        </button>
                      </div>
                    </div>

                    {/* Collapsible Bulk Paste Drawer */}
                    {hydroPasteOpen && (
                      <div className="bg-cyan-50/80 border border-cyan-300 rounded-xl p-2 space-y-1.5">
                        <div className="flex items-center justify-between text-[10px] font-bold text-cyan-950">
                          <span>Saat ve Debi Verisini Yapıştır (Excel / CSV):</span>
                          <button
                            type="button"
                            onClick={() => setHydroPasteOpen(false)}
                            className="text-slate-500 hover:text-slate-800 cursor-pointer"
                          >
                            <X size={12} />
                          </button>
                        </div>
                        <textarea
                          rows={4}
                          value={hydroPasteText}
                          onChange={(e) => setHydroPasteText(e.target.value)}
                          placeholder={"0\t15\n2\t65\n4\t180\n6\t95\n10\t20"}
                          className="w-full bg-white border border-cyan-300 rounded-lg p-1.5 text-[11px] font-mono tabular-nums text-slate-800 focus:outline-none focus:border-cyan-600"
                        />
                        {hydroPasteError && (
                          <p className="text-[10px] text-red-700 font-semibold">{hydroPasteError}</p>
                        )}
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setHydroPasteOpen(false)}
                            className="px-2 py-0.5 bg-white border border-slate-300 rounded text-[10px] font-bold text-slate-700 cursor-pointer"
                          >
                            İptal
                          </button>
                          <button
                            type="button"
                            onClick={handleApplyHydrographPaste}
                            className="px-2.5 py-0.5 bg-cyan-700 hover:bg-cyan-800 text-white rounded text-[10px] font-bold cursor-pointer"
                          >
                            Tabloya Aktar
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Inline Manual Editable Table + Mini Chart */}
                    <div className="bg-blue-50/70 border border-blue-200 p-2 rounded-xl space-y-2">
                      {/* Inline Editable Time-Flow Rows */}
                      <div className="bg-white border border-blue-200 rounded-lg overflow-hidden">
                        <div className="max-h-40 overflow-y-auto custom-scrollbar">
                          <table className="w-full text-[11px] border-collapse">
                            <thead className="bg-slate-100 text-slate-700 font-bold sticky top-0 z-10 border-b border-slate-200">
                              <tr>
                                <th className="py-1 px-2 text-center w-7">#</th>
                                <th className="py-1 px-2 text-left">Saat (sa)</th>
                                <th className="py-1 px-2 text-left">Debi (m³/s)</th>
                                <th className="py-1 px-1.5 text-right w-8">Sil</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                              {hydrographData.map((pt, idx) => (
                                <tr key={idx} className="hover:bg-slate-50">
                                  <td className="py-1 px-2 text-center text-[10px] text-slate-400">{idx + 1}</td>
                                  <td className="py-1 px-1.5">
                                    <input
                                      type="number"
                                      step="0.5"
                                      min="0"
                                      value={pt.time}
                                      onChange={(e) => handleUpdateHydrographPoint(idx, 'time', e.target.value)}
                                      className="w-full bg-slate-50 border border-slate-300 rounded px-1.5 py-0.5 text-[11px] font-bold text-slate-900 focus:outline-none focus:border-cyan-600"
                                    />
                                  </td>
                                  <td className="py-1 px-1.5">
                                    <input
                                      type="number"
                                      step="0.5"
                                      min="0"
                                      value={pt.flow}
                                      onChange={(e) => handleUpdateHydrographPoint(idx, 'flow', e.target.value)}
                                      className="w-full bg-slate-50 border border-slate-300 rounded px-1.5 py-0.5 text-[11px] font-bold text-cyan-900 focus:outline-none focus:border-cyan-600"
                                    />
                                  </td>
                                  <td className="py-1 px-1.5 text-right">
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteHydrographRow(idx)}
                                      className="p-1 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                                      title="Satırı sil"
                                    >
                                      <Trash2 size={11} />
                                    </button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>

                      {hydrographData.length < 2 && (
                        <p className="text-[10px] text-amber-800 font-semibold">
                          Dinamik analiz için en az 2 zaman-debi noktası ekleyiniz.
                        </p>
                      )}

                      {/* Mini Hydrograph Plot */}
                      {hydrographData.length >= 2 && (
                        <div className="w-full h-16 bg-white border border-blue-200 rounded-lg p-1">
                          <svg width="100%" height="100%" viewBox="0 0 300 70" preserveAspectRatio="none" className="w-full h-full">
                            {(() => {
                              const sorted = [...hydrographData].sort((a, b) => a.time - b.time);
                              const maxT = Math.max(...sorted.map(d => d.time), 1);
                              const maxQ = Math.max(...sorted.map(d => d.flow), 1);
                              const mapX = (t: number) => 10 + (t / maxT) * 280;
                              const mapY = (q: number) => 65 - (q / maxQ) * 55;

                              const polyPoints = `10,65 ` + sorted.map(d => `${mapX(d.time)},${mapY(d.flow)}`).join(' ') + ` ${mapX(maxT)},65`;
                              const linePoints = sorted.map(d => `${mapX(d.time)},${mapY(d.flow)}`).join(' ');

                              return (
                                <>
                                  <polygon points={polyPoints} fill="#38bdf8" fillOpacity="0.3" />
                                  <polyline points={linePoints} fill="none" stroke="#0284c7" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                                  {sorted.map((d, idx) => (
                                    <circle key={idx} cx={mapX(d.time)} cy={mapY(d.flow)} r="2" fill="#0369a1" />
                                  ))}
                                </>
                              );
                            })()}
                          </svg>
                        </div>
                      )}

                      {/* Footer: File import/template + live stats */}
                      <div className="flex items-center justify-between text-[10px] text-slate-700 pt-0.5 flex-wrap gap-1.5">
                        <span className="font-mono tabular-nums">
                          Pik: <strong className="text-cyan-900">{peakFlow} m³/s</strong> · <strong className="text-slate-900">{simDuration} sa</strong>
                        </span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={downloadHydrographTemplate}
                            className="px-1.5 py-0.5 bg-white hover:bg-slate-100 text-slate-700 rounded text-[9px] font-bold border border-slate-300 cursor-pointer flex items-center gap-0.5"
                            title="Örnek Excel şablonunu indir"
                          >
                            <Download size={10} />
                            <span>Şablon</span>
                          </button>
                          <label className="px-1.5 py-0.5 bg-blue-700 hover:bg-blue-800 text-white rounded text-[9px] font-bold cursor-pointer flex items-center gap-0.5">
                            <Upload size={10} />
                            <span>Excel/CSV</span>
                            <input type="file" accept=".xlsx,.xls,.csv" onChange={handleHydrographUpload} className="hidden" />
                          </label>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2 pt-1">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[10px] font-bold text-slate-700 block">Mansap Eğim (S₀):</label>
                      <button
                        type="button"
                        onClick={handleCalculateSlopeFromDEM}
                        disabled={sections.length < 2}
                        className="text-[9px] text-cyan-700 hover:text-cyan-900 font-bold flex items-center gap-0.5 cursor-pointer disabled:opacity-40"
                        title="DEM enkesit taban kotlarından mansap eğimini otomatik hesapla"
                      >
                        <RefreshCw size={8} />
                        <span>DEM Otomatik</span>
                      </button>
                    </div>
                    <input
                      type="number"
                      step="0.0001"
                      min="0.00001"
                      value={downstreamSlope}
                      onChange={(e) => setDownstreamSlope(Number(e.target.value))}
                      className="w-full bg-white border border-slate-300 rounded-xl px-2.5 py-1 text-xs font-bold text-slate-800"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-slate-700 block mb-1">Hesap Süresi (Saat):</label>
                    <input
                      type="number"
                      min="1"
                      max="4368"
                      value={simDuration}
                      onChange={(e) => setSimDuration(Number(e.target.value))}
                      className="w-full bg-white border border-slate-300 rounded-xl px-2.5 py-1 text-xs font-bold text-slate-800"
                    />
                  </div>
                </div>

                {/* DEM Taban Eğimi Otomatik Bilgi Kartı */}
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-2 space-y-1 mt-1 text-[10px]">
                  <div className="flex items-center justify-between font-bold text-slate-800">
                    <span className="flex items-center gap-1">
                      <TrendingUp size={12} className="text-cyan-700" />
                      <span>DEM Yatak Eğimi Analizi</span>
                    </span>
                    {slopeCalculationInfo ? (
                      <span className="text-cyan-800 font-black">
                        %{slopeCalculationInfo.percent.toFixed(2)} ({slopeCalculationInfo.slope.toFixed(4)} m/m)
                      </span>
                    ) : detectedBedSlope !== null ? (
                      <span className="text-cyan-800 font-black">
                        %{(detectedBedSlope * 100).toFixed(2)} ({detectedBedSlope.toFixed(4)} m/m)
                      </span>
                    ) : (
                      <span className="text-slate-400 font-normal">Bekleniyor</span>
                    )}
                  </div>
                  {slopeCalculationInfo ? (
                    <p className="text-[9px] text-slate-600 leading-tight">
                      {slopeCalculationInfo.method}
                    </p>
                  ) : (
                    <p className="text-[9px] text-slate-500 leading-tight">
                      Enkesitler DEM'den çıkarıldığında mansap eğimi otomatik olarak hesaplanır.
                    </p>
                  )}
                </div>
              </section>

              {/* 8. SANAT YAPILARI SEÇİMİ (KÖPRÜ VE MENFEZ GEÇİŞLERİ) */}
              <section className="bg-white rounded-2xl p-3 border border-slate-300 shadow-sm space-y-3 shrink-0">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <div className="p-1.5 bg-cyan-100 text-cyan-800 rounded-xl">
                      <LayersIcon size={14} />
                    </div>
                    <div>
                      <h3 className="text-xs font-bold text-slate-900">8. Sanat Yapıları Seçimi (Köprü & Menfez)</h3>
                      <p className="text-[10px] text-slate-500">Kiriş altı kotu, açıklık ve kabarma (backwater) analizi</p>
                    </div>
                  </div>
                  <span className="text-[10px] bg-slate-100 text-slate-700 font-bold px-2 py-0.5 rounded-full border border-slate-200">
                    {structures.length} Yapı
                  </span>
                </div>

                {/* Upload KML and Actions Bar */}
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 border border-dashed border-cyan-400 bg-cyan-50/60 hover:bg-cyan-100/60 text-cyan-900 rounded-xl font-bold text-[11px] transition-all cursor-pointer shadow-2xs">
                    <Upload size={13} className="text-cyan-700 shrink-0" />
                    <span>Nokta KML Yükle</span>
                    <input type="file" accept=".kml" onChange={handleStructuresKmlUpload} className="hidden" />
                  </label>

                  <button
                    onClick={downloadSampleStructuresKML}
                    className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 rounded-xl font-bold text-[11px] transition-all cursor-pointer shadow-2xs"
                  >
                    <Download size={13} className="text-slate-600 shrink-0" />
                    <span>Örnek KML İndir</span>
                  </button>
                </div>

                <div className="flex items-center justify-between pt-0.5">
                  <span className="text-[10px] font-bold text-slate-600">Tanımlı Yapı Listesi:</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => handleAddStructure('bridge')}
                      className="px-2 py-0.5 bg-cyan-700 hover:bg-cyan-800 text-white rounded-lg text-[10px] font-bold flex items-center gap-1 transition-all shadow-2xs cursor-pointer"
                    >
                      <Plus size={11} />
                      <span>Köprü</span>
                    </button>
                    <button
                      onClick={() => handleAddStructure('box_culvert')}
                      className="px-2 py-0.5 bg-slate-700 hover:bg-slate-800 text-white rounded-lg text-[10px] font-bold flex items-center gap-1 transition-all shadow-2xs cursor-pointer"
                    >
                      <Plus size={11} />
                      <span>Menfez</span>
                    </button>
                  </div>
                </div>

                {/* Structure List */}
                {structures.length === 0 ? (
                  <div className="p-3 bg-slate-50 rounded-xl border border-dashed border-slate-300 text-center space-y-1">
                    <p className="text-[11px] font-bold text-slate-700">Henüz sanat yapısı eklenmedi</p>
                    <p className="text-[10px] text-slate-500">
                      Nokta (Point) KML yükleyerek veya butonlarla manuel köprü/menfez ekleyebilirsiniz.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-48 overflow-y-auto custom-scrollbar pr-1">
                    {structures.map((s) => (
                      <div
                        key={s.id}
                        className={`p-2 rounded-xl border transition-all text-xs flex flex-col gap-1 ${
                          s.isActive
                            ? 'bg-slate-50 border-slate-300'
                            : 'bg-slate-100/60 border-slate-200 opacity-60'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-1.5">
                            <input
                              type="checkbox"
                              checked={s.isActive}
                              onChange={() => handleToggleStructure(s.id)}
                              className="w-3.5 h-3.5 rounded text-cyan-600 focus:ring-0 cursor-pointer"
                            />
                            <span className="font-bold text-slate-900 text-[11px]">
                              {s.type === 'bridge' ? '🌉' : '🔲'} {s.name}
                            </span>
                            <span className="text-[9px] bg-slate-200 text-slate-700 font-mono px-1.5 py-0.2 rounded">
                              Km {(s.station / 1000).toFixed(3)}
                            </span>
                          </div>

                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => {
                                setEditingStructure({ ...s });
                                setIsStructureModalOpen(true);
                              }}
                              className="p-1 text-slate-500 hover:text-cyan-700 hover:bg-white rounded transition-colors cursor-pointer"
                              title="Düzenle"
                            >
                              <Edit3 size={13} />
                            </button>
                            <button
                              onClick={() => handleDeleteStructure(s.id)}
                              className="p-1 text-slate-400 hover:text-red-600 hover:bg-white rounded transition-colors cursor-pointer"
                              title="Sil"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-3 gap-1 text-[10px] text-slate-600 bg-white/70 p-1.5 rounded-lg border border-slate-200/80">
                          <div>Tabliye: <strong className="text-slate-800">{s.roadElevation.toFixed(2)}m</strong></div>
                          <div>Kiriş Altı: <strong className="text-slate-800">{s.lowChordElevation.toFixed(2)}m</strong></div>
                          <div>Açıklık: <strong className="text-slate-800">{s.openingWidth}m</strong></div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* 6. START SIMULATION BUTTON */}
              <div className="pt-1 mt-auto shrink-0">
                <button
                  onClick={handleStartAnalysis}
                  disabled={isSimulating}
                  className="w-full py-2.5 px-3 bg-cyan-700 hover:bg-cyan-800 text-white rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-2 shadow-sm cursor-pointer"
                >
                  {isSimulating ? (
                    <>
                      <RefreshCw size={15} className="animate-spin" />
                      <span>Saint-Venant Denklemleri Çözülüyor...</span>
                    </>
                  ) : (
                    <>
                      <Play size={15} className="fill-white" />
                      <span>Analizi Başlat (Hidrodinamik Taşkın Analizi)</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* RIGHT COLUMN: INTERACTIVE MAP & SECTION PREVIEW (col-span-8) */}
            <div
              className={`lg:col-span-8 flex flex-col gap-2.5 h-full min-h-0 ${
                mobileTab === 'preview' ? 'flex' : 'hidden lg:flex'
              }`}
            >
              <div className="bg-white rounded-2xl p-2.5 sm:p-3 border border-slate-300 shadow-sm relative overflow-hidden flex-1 flex flex-col gap-2 min-h-0">
                {/* Header with Sub-tabs and Basemap Switcher */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-1 shrink-0">
                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200">
                      <button
                        onClick={() => setRightPanelTab('map')}
                        className={`px-3 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer flex items-center gap-1.5 ${
                          rightPanelTab === 'map'
                            ? 'bg-cyan-700 text-white shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <MapIcon size={13} />
                        <span>Harita Görünümü</span>
                      </button>
                      <button
                        onClick={() => setRightPanelTab('section')}
                        className={`px-3 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer flex items-center gap-1.5 ${
                          rightPanelTab === 'section'
                            ? 'bg-cyan-700 text-white shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <SplitSquareVertical size={13} />
                        <span>Enkesit Profili (X-Z)</span>
                      </button>
                      {(flowMode === 'hydrograph' || hydrographData.length > 0) && (
                        <button
                          onClick={() => setRightPanelTab('hydrograph')}
                          className={`px-3 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer flex items-center gap-1.5 ${
                            rightPanelTab === 'hydrograph'
                              ? 'bg-cyan-700 text-white shadow-sm'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          <TrendingUp size={13} />
                          <span>Akım Hidrografı</span>
                        </button>
                      )}
                    </div>

                    {rightPanelTab === 'map' && (sections.length > 0 || deletedSectionsList.length > 0) && (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {deletedSectionsList.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setShowDeletedSections(!showDeletedSections)}
                            className={`px-2.5 py-1 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all shadow-2xs cursor-pointer border ${
                              showDeletedSections
                                ? 'bg-red-50 text-red-700 border-red-300 hover:bg-red-100'
                                : 'bg-slate-100 text-slate-500 border-slate-300 hover:bg-slate-200'
                            }`}
                            title="Haritada silinen enkesitlerin kırmızı renkte gösterimini aç / kapat"
                          >
                            <span className="w-2.5 h-2.5 rounded-full bg-red-500 inline-block"></span>
                            <span>Silinen Kesitler ({deletedSectionsList.length}) {showDeletedSections ? 'Açık' : 'Kapalı'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setIsSectionManagerModalOpen(true)}
                          className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 rounded-lg text-xs font-bold flex items-center gap-1 transition-all shadow-2xs cursor-pointer"
                          title="Tüm kesitleri yönet, silinenleri incele ve geri yükle"
                        >
                          <ListFilter size={12} />
                          <span>Kesit Tablosu ({sections.length} Aktif{deletedSectionsList.length > 0 ? ` / ${deletedSectionsList.length} Silinen` : ''})</span>
                        </button>
                      </div>
                    )}

                    {sections.length > 0 && rightPanelTab === 'section' && (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg border border-slate-200">
                          <button
                            type="button"
                            onClick={() => setSelectedSectionIdx(Math.max(0, selectedSectionIdx - 1))}
                            disabled={selectedSectionIdx <= 0}
                            className="px-2 py-1 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-md text-xs font-bold disabled:opacity-40 cursor-pointer transition-colors"
                            title="Önceki enkesite geç"
                          >
                            ‹ Önceki
                          </button>
                          <select
                            value={selectedSectionIdx}
                            onChange={(e) => setSelectedSectionIdx(Number(e.target.value))}
                            className="bg-white border border-slate-200 rounded-md px-2 py-1 text-xs font-bold font-mono tabular-nums text-slate-800"
                          >
                            {sections.map((s, idx) => (
                              <option key={idx} value={idx}>
                                #{idx + 1} · Km {(s.station / 1000).toFixed(3)} ({s.station.toFixed(0)}m)
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => setSelectedSectionIdx(Math.min(sections.length - 1, selectedSectionIdx + 1))}
                            disabled={selectedSectionIdx >= sections.length - 1}
                            className="px-2 py-1 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-md text-xs font-bold disabled:opacity-40 cursor-pointer transition-colors"
                            title="Sonraki enkesite geç"
                          >
                            Sonraki ›
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteSection(selectedSectionIdx)}
                          className="px-2 py-1 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded-lg text-xs font-bold flex items-center gap-1 transition-all shadow-2xs cursor-pointer"
                          title="Seçili bu enkesiti modelden sil"
                        >
                          <Trash2 size={12} />
                          <span>Kesiti Sil</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setIsSectionManagerModalOpen(true)}
                          className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 rounded-lg text-xs font-bold flex items-center gap-1 transition-all shadow-2xs cursor-pointer"
                          title="Tüm kesitleri yönet, ara ve toplu sil"
                        >
                          <ListFilter size={12} />
                          <span>Yönet ({sections.length})</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {/* 2B/3B Switch & Basemap Switcher */}
                  <div className="flex items-center gap-2">
                    {demFile && rightPanelTab === 'map' && (
                      <div className="flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-300">
                        <button
                          type="button"
                          onClick={() => setMapDimension('2d')}
                          className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                            mapDimension === '2d'
                              ? 'bg-cyan-700 text-white shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          <MapIcon size={12} />
                          <span>2B Harita</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setShowBasemapMenu(false);
                            setMapDimension('3d');
                          }}
                          className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                            mapDimension === '3d'
                              ? 'bg-cyan-700 text-white shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                          title="DEM arazisini, dere aksını ve enkesitleri aynı ekranda 3 boyutlu incele"
                        >
                          <Box size={12} />
                          <span>3B Arazi</span>
                        </button>
                      </div>
                    )}

                    {(demFile || centerlineCoords.length > 0 || studyAreaKml || sections.length > 0) && (
                      <button
                        type="button"
                        onClick={handleOpenOneDZipModal}
                        className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 shadow-sm transition-all cursor-pointer whitespace-nowrap shrink-0"
                        title="Proje çıktılarını ZIP paketi olarak dışarı aktar"
                      >
                        <FileArchive size={13} className="text-cyan-700" />
                        <span>ZIP Paketi</span>
                      </button>
                    )}

                    {(rightPanelTab !== 'map' || mapDimension === '2d') && (
                      <div className="relative">
                        <button
                          onClick={() => setShowBasemapMenu(!showBasemapMenu)}
                          className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold bg-slate-900 hover:bg-slate-800 text-cyan-300 border border-slate-700 shadow-sm transition-all cursor-pointer whitespace-nowrap"
                        >
                          <Layers size={13} />
                          <span>{currentBasemap.label}</span>
                        </button>

                        {showBasemapMenu && (
                          <div className="absolute right-0 mt-2 w-52 bg-slate-900 border border-slate-700 rounded-xl p-1.5 shadow-2xl z-[1200] space-y-1">
                            <div className="px-2 py-1 text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                              Harita Katmanı
                            </div>
                            {BASEMAP_OPTIONS.map((bm) => (
                              <button
                                key={bm.id}
                                onClick={() => {
                                  setActiveBasemap(bm.id);
                                  setShowBasemapMenu(false);
                                }}
                                className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center justify-between transition-all cursor-pointer ${
                                  activeBasemap === bm.id
                                    ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 font-bold'
                                    : 'text-slate-300 hover:bg-white/10'
                                }`}
                              >
                                <span>{bm.label}</span>
                                {activeBasemap === bm.id && <Check size={13} className="text-cyan-400" />}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Content View: Map or Cross Section Profile or Hydrograph */}
                <div className="flex-1 w-full min-h-0 rounded-xl overflow-hidden border border-slate-300 relative shadow-inner">
                  {rightPanelTab === 'map' ? (
                    mapDimension === '3d' && demFile ? (
                      <Terrain3DView
                        title="Hidrodinamik Taşkın Analizi · 3B DEM Önizleme"
                        mode="dynamic1d"
                        crsDef={selectedCRS.def}
                        demFile={demFile}
                        sections={sections}
                        selectedSectionIdx={selectedSectionIdx}
                        centerlineCoords={centerlineCoords}
                        leftBankCoords={leftBankCoords}
                        rightBankCoords={rightBankCoords}
                        structures={structures}
                        studyAreaPolygons={studyAreaKml?.polygons || []}
                        dynamicResults={dynamicResults}
                        static1DResults={simResults}
                        currentStepIdx={currentStepIdx}
                        onChangeStepIdx={(idx) => setCurrentStepIdx(idx)}
                        resultDisplayMode={resultDisplayMode}
                        onChangeResultDisplayMode={(m) => setResultDisplayMode(m)}
                      />
                    ) : !isFileOpened && centerlineCoords.length === 0 && sections.length === 0 && !studyAreaKml && !isSelectingHydrographLocationOnMap && !hydrographSourcePoint && vectorDrawMode === 'none' ? (
                      /* Empty Blueprint State matching Analysis.tsx */
                      <div className="w-full h-full flex flex-col items-center justify-center text-slate-600 gap-3.5 p-6 text-center bg-slate-100 relative select-none">
                        <div
                          className="absolute inset-0 opacity-[0.04] pointer-events-none"
                          style={{
                            backgroundImage: `linear-gradient(#000 1px, transparent 1px), linear-gradient(90deg, #000 1px, transparent 1px)`,
                            backgroundSize: `24px 24px`
                          }}
                        />
                        <div className="w-14 h-14 rounded-2xl bg-white border border-slate-300 flex items-center justify-center text-slate-500 shadow-sm z-10">
                          <FileCode size={28} className="text-cyan-700" />
                        </div>
                        <div className="space-y-1.5 max-w-md z-10">
                          <h3 className="text-sm font-bold text-slate-900">Hidrodinamik Taşkın Analizi Modeli Hazır</h3>
                          <p className="text-xs text-slate-600 leading-relaxed">
                            Sol panelin <strong className="text-slate-900 font-bold">1. KML Vektör Verileri</strong> bölümünden KML yükleyebilir veya harita üzerinden doğrudan poligon, çizgi ya da nokta çizebilirsiniz.
                          </p>
                        </div>
                        <div className="z-10 flex flex-wrap items-center justify-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleToggleDrawMode('area')}
                            className="py-2 px-3.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-1.5 shadow-sm cursor-pointer whitespace-nowrap"
                          >
                            <PenTool size={13} />
                            <span>İnceleme Alanı Çiz</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleDrawMode('river')}
                            className="py-2 px-3.5 bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-1.5 shadow-sm cursor-pointer whitespace-nowrap"
                          >
                            <PenTool size={13} className="text-blue-700" />
                            <span>Dere Ekseni Çiz</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setVectorDrawMode('none');
                              setDraftDrawCoords([]);
                              setReturnToHydrographModalOnPick(false);
                              setIsSelectingHydrographLocationOnMap(true);
                              setIsFileOpened(true);
                            }}
                            className="py-2 px-3.5 bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-1.5 shadow-sm cursor-pointer whitespace-nowrap"
                          >
                            <Crosshair size={13} className="text-cyan-700" />
                            <span>Kaynak Nokta Seç</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {(demOverlay || studyAreaKml) && (
                          <div className="absolute top-2.5 right-2.5 z-[1100] flex items-center gap-1.5 bg-white/95 backdrop-blur-md p-1 rounded-xl border border-slate-300 shadow-md">
                            {studyAreaKml && (
                              <button
                                type="button"
                                onClick={() => setShowStudyAreaLayer(!showStudyAreaLayer)}
                                className={`px-2 py-1 rounded-lg text-[10px] font-bold transition-all flex items-center gap-1 cursor-pointer ${
                                  showStudyAreaLayer
                                    ? 'bg-emerald-600 text-white shadow-xs'
                                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                                }`}
                                title="İnceleme alanı sınır poligonunu haritada göster/gizle"
                              >
                                <MapPin size={11} />
                                <span>İnceleme Alanı</span>
                              </button>
                            )}
                            {demOverlay && (
                              <button
                                type="button"
                                onClick={() => setShowDemReliefLayer(!showDemReliefLayer)}
                                className={`px-2 py-1 rounded-lg text-[10px] font-bold transition-all flex items-center gap-1 cursor-pointer ${
                                  showDemReliefLayer
                                    ? 'bg-emerald-700 text-white shadow-xs'
                                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                                }`}
                                title="DEM verisini kabartma (hillshade) olarak haritada göster/gizle"
                              >
                                <span>🏔️</span>
                                <span>DEM Kabartma</span>
                              </button>
                            )}
                            {demOverlay && showDemReliefLayer && (
                              <button
                                type="button"
                                onClick={() => setDemReliefStyle(prev => prev === 'color' ? 'relief' : 'color')}
                                className="px-2 py-1 rounded-lg text-[10px] font-bold transition-all cursor-pointer bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-200"
                                title="Renkli hipsometrik kabartma ile gri gölge kabartma arasında geçiş yap"
                              >
                                {demReliefStyle === 'color' ? '🎨 Renkli' : '🪨 Gri'}
                              </button>
                            )}
                          </div>
                        )}
                        <div className="w-full h-full relative z-0 isolate">
                        <MapContainer
                          center={
                            hydrographSourcePoint
                              ? [hydrographSourcePoint.lat, hydrographSourcePoint.lon]
                              : centerlineCoords[0] ||
                                sections[0]?.centerCoord ||
                                studyAreaKml?.polygons[0]?.[0] ||
                                (demOverlay
                                  ? [
                                      (demOverlay.wgs84Bounds[0][0] + demOverlay.wgs84Bounds[1][0]) / 2,
                                      (demOverlay.wgs84Bounds[0][1] + demOverlay.wgs84Bounds[1][1]) / 2
                                    ]
                                  : [39.0, 35.0])
                          }
                          zoom={hydrographSourcePoint || centerlineCoords.length > 0 || demOverlay ? 13 : 6}
                          maxZoom={24}
                          style={isSelectingHydrographLocationOnMap || isSelectingLocationOnMap || vectorDrawMode !== 'none' ? { cursor: 'crosshair' } : undefined}
                          className="w-full h-full"
                        >
                          <TileLayer key={currentBasemap.id} url={currentBasemap.url} attribution={currentBasemap.attribution} maxZoom={24} maxNativeZoom={20} />
                          {showDemReliefLayer && demOverlay && (
                            <ImageOverlay
                              url={demReliefStyle === 'color' ? demOverlay.elevationImage : demOverlay.reliefImage}
                              bounds={demOverlay.wgs84Bounds}
                              opacity={demReliefStyle === 'color' ? 0.85 : 0.6}
                            />
                          )}
                          {showStudyAreaLayer && studyAreaKml && studyAreaKml.polygons.map((ring, idx) => (
                            <Polygon
                              key={`editor-study-area-${idx}`}
                              positions={ring}
                              pathOptions={{
                                color: '#10b981',
                                fillColor: '#10b981',
                                fillOpacity: 0.14,
                                weight: 2.5,
                                dashArray: '6, 4'
                              }}
                            >
                              <Tooltip sticky>
                                <div className="text-[10px] font-bold text-emerald-800">
                                  📍 İnceleme Alanı: {studyAreaKml.name} ({studyAreaKml.areaHa.toFixed(2)} ha)
                                </div>
                              </Tooltip>
                            </Polygon>
                          ))}
                          {centerlineCoords.length > 0 && (
                            <Polyline positions={centerlineCoords} color="#0284c7" weight={4} opacity={0.9}>
                              <Tooltip sticky>Nehir Merkez Ekseni (Thalweg)</Tooltip>
                            </Polyline>
                          )}
                          {leftBankCoords.length > 0 && (
                            <Polyline positions={leftBankCoords} color="#059669" weight={2.5} dashArray="5, 4" opacity={0.85}>
                              <Tooltip sticky>🌿 Sol Şev Üstü / Kıyı Çizgisi</Tooltip>
                            </Polyline>
                          )}
                          {rightBankCoords.length > 0 && (
                            <Polyline positions={rightBankCoords} color="#d97706" weight={2.5} dashArray="5, 4" opacity={0.85}>
                              <Tooltip sticky>🌾 Sağ Şev Üstü / Kıyı Çizgisi</Tooltip>
                            </Polyline>
                          )}
                          {leftBankCoords.length === 0 && rightBankCoords.length === 0 && bankCoords.length > 0 && (
                            <Polyline positions={bankCoords} color="#ef4444" weight={2} dashArray="4, 4" opacity={0.8}>
                              <Tooltip sticky>Şev Üstü / Kıyı Çizgisi</Tooltip>
                            </Polyline>
                          )}
                          {/* Render Active Cross Sections: Blue (Original) & Green (Angle Adjusted) */}
                          {sections.map((sec, idx) => {
                            if (!sec.cutLine) return null;
                            const isSelected = idx === selectedSectionIdx;
                            const isIntersecting = !!sec.isIntersecting || intersectionCheck.intersectingIndices.includes(idx);
                            const hasAngleAdjustment = !!sec.angleAdjustment && Math.abs(sec.angleAdjustment) > 0.01;

                            // User Rule: Original = Blue (#2563eb), Angle-Adjusted = Green (#10b981), Intersecting warning = Orange/Red
                            let strokeColor = '#2563eb'; // Orijinal enkesitler: MAVİ
                            if (isSelected) {
                              strokeColor = '#06b6d4'; // Seçili kesit: CYAN
                            } else if (isIntersecting) {
                              strokeColor = '#f59e0b'; // Çakışma uyarısı: TURUNCU
                            } else if (hasAngleAdjustment) {
                              strokeColor = '#10b981'; // Açısı düzeltilmiş: YEŞİL
                            }

                            return (
                              <Polyline
                                key={`active-sec-${sec.station}-${idx}`}
                                positions={sec.cutLine}
                                color={strokeColor}
                                weight={isSelected ? 4 : isIntersecting ? 3.5 : 2.5}
                                dashArray={isIntersecting ? '4, 4' : undefined}
                                opacity={0.9}
                                eventHandlers={{
                                  click: () => setSelectedSectionIdx(idx)
                                }}
                              >
                                <Tooltip sticky>
                                  <div className="text-[10px] font-bold">
                                    {isIntersecting && '⚠️ '}Kesit Km {(sec.station / 1000).toFixed(3)}
                                    {hasAngleAdjustment ? ` [Açı Düzeltildi: ${sec.angleAdjustment! > 0 ? '+' : ''}${sec.angleAdjustment}° (Yeşil)]` : ' [Orijinal (Mavi)]'}
                                  </div>
                                </Tooltip>
                                <Popup>
                                  <div className="p-1 space-y-1.5 min-w-[175px]">
                                    <div className="flex items-center justify-between border-b border-slate-200 pb-1">
                                      <span className="font-bold text-xs text-slate-800">
                                        Kesit Km {(sec.station / 1000).toFixed(3)}
                                      </span>
                                      <span className="text-[10px] text-slate-500 font-mono">
                                        {sec.station.toFixed(0)}m
                                      </span>
                                    </div>
                                    <div className="text-[10px] text-slate-600 space-y-0.5">
                                      <div>Durum: <strong className={hasAngleAdjustment ? "text-emerald-700 font-bold" : "text-blue-700 font-bold"}>{hasAngleAdjustment ? 'Açısı Düzeltilmiş (Yeşil)' : 'Orijinal Açılı (Mavi)'}</strong></div>
                                      <div>Min Kot: <strong>{sec.minElevation.toFixed(2)} m</strong></div>
                                      <div>Maks Kot: <strong>{sec.maxElevation.toFixed(2)} m</strong></div>
                                      <div>Nokta Sayısı: <strong>{sec.profile.length}</strong></div>
                                    </div>

                                    {/* Deconfliction status badges */}
                                    {isIntersecting && (
                                      <div className="text-[9px] text-red-700 bg-red-50 px-1.5 py-0.5 rounded border border-red-200 font-bold flex items-center gap-1">
                                        <AlertCircle size={10} className="shrink-0" />
                                        <span>Komşu kesitle çakışma/kesişim var!</span>
                                      </div>
                                    )}
                                    {hasAngleAdjustment && (
                                      <div className="text-[9px] text-emerald-800 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200 font-bold">
                                        📐 Açı Düzeltmesi: <strong>{sec.angleAdjustment! > 0 ? '+' : ''}{sec.angleAdjustment}°</strong>
                                      </div>
                                    )}

                                    <div className="flex items-center gap-1 pt-1 border-t border-slate-100">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setSelectedSectionIdx(idx);
                                          setRightPanelTab('section');
                                        }}
                                        className="flex-1 px-1.5 py-1 bg-cyan-700 hover:bg-cyan-800 text-white rounded text-[10px] font-bold cursor-pointer transition-colors"
                                      >
                                        Profili Gör
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleDeleteSection(idx)}
                                        className="px-1.5 py-1 bg-red-600 hover:bg-red-700 text-white rounded text-[10px] font-bold flex items-center gap-0.5 cursor-pointer transition-colors"
                                        title="Bu enkesiti modelden sil (kırmızı renkle silinenlere geçer)"
                                      >
                                        <Trash2 size={10} />
                                        <span>Sil</span>
                                      </button>
                                    </div>
                                  </div>
                                </Popup>
                              </Polyline>
                            );
                          })}

                          {/* Render Deleted Cross Sections (Red, Dashed, Toggleable) */}
                          {showDeletedSections && deletedSectionsList.map((sec, dIdx) => {
                            if (!sec.cutLine) return null;
                            return (
                              <Polyline
                                key={`deleted-sec-${sec.station}-${dIdx}`}
                                positions={sec.cutLine}
                                color="#ef4444" // Silinen enkesitler: KIRMIZI
                                weight={2.5}
                                dashArray="5, 5"
                                opacity={0.85}
                              >
                                <Tooltip sticky>
                                  <div className="text-[10px] font-bold text-red-700">
                                    🗑️ Silinen Kesit: Km {(sec.station / 1000).toFixed(3)} ({sec.station.toFixed(0)}m) - Analiz Dışı
                                  </div>
                                </Tooltip>
                                <Popup>
                                  <div className="p-1 space-y-1.5 min-w-[175px]">
                                    <div className="flex items-center justify-between border-b border-red-200 pb-1">
                                      <span className="font-bold text-xs text-red-700 flex items-center gap-1">
                                        <span>🗑️</span> Kesit Km {(sec.station / 1000).toFixed(3)}
                                      </span>
                                      <span className="text-[9px] bg-red-100 text-red-800 px-1.5 py-0.5 rounded font-bold">
                                        Silindi
                                      </span>
                                    </div>
                                    <div className="text-[10px] text-slate-600 space-y-0.5">
                                      <div>Durum: <strong className="text-red-600">Modelden Çıkarıldı (Kırmızı)</strong></div>
                                      <div>Min Kot: <strong>{sec.minElevation.toFixed(2)} m</strong></div>
                                      <div>Maks Kot: <strong>{sec.maxElevation.toFixed(2)} m</strong></div>
                                    </div>
                                    <div className="pt-1 border-t border-slate-100">
                                      <button
                                        type="button"
                                        onClick={() => handleRestoreSection(sec.station)}
                                        className="w-full px-2 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded text-[10px] font-bold flex items-center justify-center gap-1 cursor-pointer transition-colors shadow-2xs"
                                        title="Bu enkesiti modele geri al"
                                      >
                                        <RotateCcw size={11} />
                                        <span>Modele Geri Al</span>
                                      </button>
                                    </div>
                                  </div>
                                </Popup>
                              </Polyline>
                            );
                          })}

                          {/* Render Hydraulic Structure Markers on Preview Map */}
                          {structures.filter(s => s.isActive).map((struct) => {
                            const coord = struct.coordinates || sections.find(sec => Math.abs(sec.station - struct.station) < 60)?.centerCoord;
                            if (!coord) return null;

                            return (
                              <CircleMarker
                                key={struct.id}
                                center={coord}
                                radius={7}
                                pathOptions={{
                                  color: '#ffffff',
                                  fillColor: struct.type === 'bridge' ? '#0284c7' : '#d97706',
                                  fillOpacity: 0.9,
                                  weight: 2
                                }}
                              >
                                <Tooltip direction="top" offset={[0, -7]} opacity={0.95}>
                                  <div className="text-xs font-bold">
                                    {struct.type === 'bridge' ? '🌉' : '🔲'} {struct.name} (Km {(struct.station / 1000).toFixed(3)})
                                  </div>
                                </Tooltip>
                                <Popup>
                                  <div className="text-xs space-y-1.5 min-w-[180px]">
                                    <div className="font-bold text-slate-900 border-b pb-1 flex items-center justify-between">
                                      <span>{struct.type === 'bridge' ? '🌉 Köprü' : '🔲 Menfez'}: {struct.name}</span>
                                      <button
                                        onClick={() => {
                                          setEditingStructure({ ...struct });
                                          setIsStructureModalOpen(true);
                                        }}
                                        className="text-[10px] text-cyan-700 hover:text-cyan-900 font-bold underline cursor-pointer"
                                      >
                                        Düzenle
                                      </button>
                                    </div>
                                    <div className="text-[11px] text-slate-600">
                                      <div>Konum: <strong>Km {(struct.station / 1000).toFixed(3)}</strong> ({struct.station}m)</div>
                                      <div>Tabliye: <strong>{struct.roadElevation.toFixed(2)} m</strong></div>
                                      <div>Kiriş Altı: <strong>{struct.lowChordElevation.toFixed(2)} m</strong></div>
                                      <div>Açıklık: <strong>{struct.openingWidth} m</strong></div>
                                    </div>
                                  </div>
                                </Popup>
                              </CircleMarker>
                            );
                          })}

                          {hydrographSourcePoint && (
                            <CircleMarker
                              center={[hydrographSourcePoint.lat, hydrographSourcePoint.lon]}
                              radius={8}
                              pathOptions={{
                                color: '#ffffff',
                                fillColor: '#0284c7',
                                fillOpacity: 0.95,
                                weight: 2.5,
                              }}
                            >
                              <Tooltip direction="top" offset={[0, -8]} opacity={0.95}>
                                <div className="text-xs font-semibold font-mono tabular-nums">
                                  {hydrographSourcePoint.label || 'Hidrograf Noktası'} ({hydrographSourcePoint.lat.toFixed(4)}°, {hydrographSourcePoint.lon.toFixed(4)}°)
                                </div>
                              </Tooltip>
                            </CircleMarker>
                          )}

                          {/* Map Click Listener for Structure or Hydrograph Location Picking */}
                          <MapLocationPicker
                            onMapClick={isSelectingHydrographLocationOnMap ? handleMapHydrographLocationSelected : handleMapLocationSelected}
                            active={vectorDrawMode === 'none' && (isSelectingLocationOnMap || isSelectingHydrographLocationOnMap)}
                          />

                          <VectorDrawLayer
                            mode={vectorDrawMode}
                            draftCoords={draftDrawCoords}
                            onAddPoint={(pt) => setDraftDrawCoords((prev) => [...prev, pt])}
                            onCompletePolygon={handleCompleteVectorDraw}
                          />

                          {mapBounds && <MapAutoCenter bounds={mapBounds} />}
                        </MapContainer>
                        </div>

                        {/* Interactive Drawing Toolbar or Location Selection Banner */}
                        {vectorDrawMode !== 'none' ? (
                          <VectorDrawToolbar
                            mode={vectorDrawMode}
                            pointCount={draftDrawCoords.length}
                            metricText={drawMetricText}
                            canComplete={vectorDrawMode === 'area' ? draftDrawCoords.length >= 3 : draftDrawCoords.length >= 2}
                            onUndo={() => setDraftDrawCoords((prev) => prev.slice(0, -1))}
                            onClear={() => setDraftDrawCoords([])}
                            onComplete={handleCompleteVectorDraw}
                            onCancel={() => {
                              setVectorDrawMode('none');
                              setDraftDrawCoords([]);
                            }}
                          />
                        ) : isSelectingHydrographLocationOnMap ? (
                          <div className="absolute top-2.5 left-2.5 right-2.5 z-[1150] bg-cyan-900/95 backdrop-blur-md text-white px-3.5 py-2 rounded-xl text-xs flex items-center justify-between shadow-2xl border border-cyan-400/60">
                            <div className="flex items-center gap-2">
                              <Compass size={15} className="text-cyan-300" />
                              <span>
                                <strong>Kaynak Nokta Seçimi Aktif:</strong> Harita üzerinde kaynak noktasını (GloFAS hedefi) belirlemek için bir konuma tıklayınız.
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setIsSelectingHydrographLocationOnMap(false);
                                if (returnToHydrographModalOnPick) {
                                  setReturnToHydrographModalOnPick(false);
                                  setIsHydrographSourceModalOpen(true);
                                }
                              }}
                              className="px-2.5 py-1 bg-white/20 hover:bg-white/30 text-white rounded-lg text-[11px] font-bold transition-all cursor-pointer"
                            >
                              İptal
                            </button>
                          </div>
                        ) : isSelectingLocationOnMap ? (
                          <div className="absolute top-2.5 left-2.5 right-2.5 z-[1150] bg-cyan-900/95 backdrop-blur-md text-white px-3.5 py-2 rounded-xl text-xs flex items-center justify-between shadow-2xl border border-cyan-400/60 animate-pulse">
                            <div className="flex items-center gap-2">
                              <Compass size={15} className="text-cyan-300 animate-spin" />
                              <span>
                                <strong>Konum Seçimi Aktif:</strong> Harita üzerinde köprü/menfezin bulunacağı noktaya tıklayınız.
                              </span>
                            </div>
                            <button
                              onClick={() => {
                                setIsSelectingLocationOnMap(false);
                                setIsStructureModalOpen(true);
                              }}
                              className="px-2.5 py-1 bg-white/20 hover:bg-white/30 text-white rounded-lg text-[11px] font-bold transition-all cursor-pointer"
                            >
                              İptal
                            </button>
                          </div>
                        ) : (
                          /* Top Notification Banner & Color Legend inside Map */
                          <div className="absolute top-2.5 left-2.5 z-[1100] bg-slate-900/90 backdrop-blur-md px-2.5 py-1 rounded-lg text-[10px] text-slate-100 border border-slate-700 flex items-center gap-2 shadow-md flex-wrap">
                            <span className="flex items-center gap-1 font-semibold text-blue-400">
                              <span className="w-2.5 h-1 bg-blue-500 inline-block rounded-xs"></span>
                              <span>Orijinal (Mavi)</span>
                            </span>
                            <span className="text-slate-600">|</span>
                            <span className="flex items-center gap-1 font-semibold text-emerald-400">
                              <span className="w-2.5 h-1 bg-emerald-500 inline-block rounded-xs"></span>
                              <span>Açı Düzeltilmiş (Yeşil)</span>
                            </span>
                            {deletedSectionsList.length > 0 && (
                              <>
                                <span className="text-slate-600">|</span>
                                <span className="flex items-center gap-1 font-semibold text-red-400">
                                  <span className="w-2.5 h-1 bg-red-500 inline-block rounded-xs"></span>
                                  <span>Silinen (Kırmızı)</span>
                                </span>
                              </>
                            )}
                            {studyAreaKml && (
                              <>
                                <span className="text-slate-600">|</span>
                                <span className="flex items-center gap-1 font-semibold text-emerald-300">
                                  <span className="w-2.5 h-2 border border-dashed border-emerald-400 bg-emerald-400/20 inline-block rounded-xs"></span>
                                  <span>İnceleme Alanı</span>
                                </span>
                              </>
                            )}
                          </div>
                        )}

                        {/* Bottom Status Bar inside Map */}
                        <div className="absolute bottom-2.5 left-2.5 right-2.5 z-[1100] flex flex-wrap items-center justify-between gap-1.5 bg-slate-900/90 backdrop-blur-md px-3 py-1.5 rounded-xl text-[11px] text-slate-200 border border-slate-700 shadow-xl">
                          <div className="flex items-center gap-3 text-[10px]">
                            <span>
                              <strong className="text-cyan-400">CRS:</strong> {selectedCRS.code}
                            </span>
                            {centerlineCoords.length > 0 && (
                              <span>
                                <strong className="text-blue-400">Merkez Aks:</strong> {centerlineCoords.length} Nokta
                              </span>
                            )}
                            {sections.length > 0 && (
                              <span>
                                <strong className="text-emerald-400">Aktif Enkesitler:</strong> {sections.length} Adet
                              </span>
                            )}
                            {deletedSectionsList.length > 0 && (
                              <span>
                                <strong className="text-red-400">Silinen:</strong> {deletedSectionsList.length} Adet
                              </span>
                            )}
                            {studyAreaKml && (
                              <span className="font-mono tabular-nums">
                                <strong className="text-emerald-400">İnceleme Alanı:</strong> {studyAreaKml.areaHa.toFixed(2)} ha
                              </span>
                            )}
                          </div>
                          {currentActiveSection && (
                            <span className="bg-cyan-500/20 text-cyan-300 px-2 py-0.5 rounded-full text-[9px] font-bold border border-cyan-500/30">
                              Seçili: Km {(currentActiveSection.station / 1000).toFixed(3)}
                            </span>
                          )}
                        </div>
                      </>
                    )
                  ) : rightPanelTab === 'section' ? (
                    /* Cross Section Profile SVG */
                    currentActiveSection ? (
                      <div className="w-full h-full bg-slate-50 p-4 flex flex-col justify-between">
                        <div className="flex items-center justify-between text-xs font-bold text-slate-800 pb-2 border-b border-slate-200 flex-wrap gap-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span>Doğal Zemin Enkesiti: Km {(currentActiveSection.station / 1000).toFixed(3)} ({currentActiveSection.station.toFixed(0)}m)</span>
                            {(() => {
                              const matchingStruct = structures.find(s => s.isActive && Math.abs(s.station - currentActiveSection.station) < 50);
                              if (!matchingStruct) {
                                return (
                                  <div className="flex items-center gap-1.5 ml-1">
                                    <button
                                      onClick={() => handleAddStructure('bridge', currentActiveSection.station)}
                                      className="px-2 py-0.5 bg-cyan-700 hover:bg-cyan-800 text-white rounded-md text-[10px] font-bold flex items-center gap-1 transition-all shadow-2xs cursor-pointer"
                                      title="Bu enkesite doğrudan köprü tanımla"
                                    >
                                      <Plus size={11} />
                                      <span>Köprü Ekle</span>
                                    </button>
                                    <button
                                      onClick={() => handleAddStructure('box_culvert', currentActiveSection.station)}
                                      className="px-2 py-0.5 bg-amber-700 hover:bg-amber-800 text-white rounded-md text-[10px] font-bold flex items-center gap-1 transition-all shadow-2xs cursor-pointer"
                                      title="Bu enkesite doğrudan menfez tanımla"
                                    >
                                      <Plus size={11} />
                                      <span>Menfez Ekle</span>
                                    </button>
                                  </div>
                                );
                              }
                              return (
                                <div className="flex items-center gap-1.5">
                                  <span className="bg-amber-100 text-amber-900 border border-amber-300 text-[10px] px-2 py-0.5 rounded-full font-bold flex items-center gap-1">
                                    {matchingStruct.type === 'bridge' ? '🌉 Köprü:' : '🔲 Menfez:'} {matchingStruct.name}
                                  </span>
                                  <button
                                    onClick={() => {
                                      setEditingStructure({ ...matchingStruct });
                                      setIsStructureModalOpen(true);
                                    }}
                                    className="text-[10px] text-cyan-700 hover:text-cyan-900 underline font-bold cursor-pointer"
                                  >
                                    Düzenle
                                  </button>
                                </div>
                              );
                            })()}
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-slate-500 text-[11px] font-mono tabular-nums">
                              Kanal Tabanı: <strong className="text-slate-800">{getChannelBedElevation(currentActiveSection).toFixed(2)}m</strong> | Tepe: {currentActiveSection.maxElevation.toFixed(2)}m
                            </span>
                            <button
                              type="button"
                              onClick={() => handleDeleteSection(selectedSectionIdx)}
                              className="px-2 py-0.5 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded-md text-[10px] font-bold flex items-center gap-1 cursor-pointer transition-colors"
                              title="Bu kesiti modelden sil"
                            >
                              <Trash2 size={11} />
                              <span>Sil</span>
                            </button>
                          </div>
                        </div>

                        <div className="flex-1 w-full my-2 flex flex-col bg-white border border-slate-200 rounded-xl p-2 relative overflow-hidden shadow-inner gap-2">
                          <div className="flex items-center justify-between px-1.5 text-[10px] text-slate-600 border-b border-slate-100 pb-1">
                            <span className="flex items-center gap-1.5 font-medium">
                              <Edit3 size={11} className="text-cyan-700 shrink-0" />
                              <span>Grafikteki dikey tutamaçları sürükleyerek veya alttaki adımlı butonlarla <strong>Sol Şev Üstü</strong>, <strong>Dere Talveg / Ekseni</strong> ve <strong>Sağ Şev Üstü</strong> konumlarını kaydırabilirsiniz.</span>
                            </span>
                            {draggingProfileMarker && (
                              <span className="font-mono tabular-nums font-bold text-cyan-800 shrink-0 ml-2">
                                {draggingProfileMarker === 'bankLeft'
                                  ? 'Sol Şev Sürükleniyor'
                                  : draggingProfileMarker === 'centerline'
                                    ? 'Dere Talveg Sürükleniyor'
                                    : 'Sağ Şev Sürükleniyor'}
                              </span>
                            )}
                          </div>
                          <div className="flex-1 w-full min-h-[220px] relative">
                            {(() => {
                              const sec = currentActiveSection;
                              const matchingStruct = structures.find(s => s.isActive && Math.abs(s.station - sec.station) < 50);

                              const minX = Math.min(...sec.profile.map(p => p.x));
                              const maxX = Math.max(...sec.profile.map(p => p.x));
                              const structTopZ = matchingStruct ? Math.max(matchingStruct.roadElevation, sec.maxElevation) : sec.maxElevation;
                              const minZ = sec.minElevation;
                              const maxZ = structTopZ + 2;

                              const mapX = (x: number) => 45 + ((x - minX) / (maxX - minX || 1)) * 615;
                              const mapZ = (z: number) => 205 - ((z - minZ) / (maxZ - minZ || 1)) * 165;

                              const clientXToDataX = (clientX: number) => {
                                const svgEl = profileSvgRef.current;
                                if (!svgEl) return null;
                                const rect = svgEl.getBoundingClientRect();
                                if (rect.width <= 0) return null;
                                const svgX = ((clientX - rect.left) / rect.width) * 700;
                                return minX + ((svgX - 45) / 615) * (maxX - minX || 1);
                              };

                              const handleSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
                                if (!draggingProfileMarker) return;
                                const rawX = clientXToDataX(e.clientX);
                                if (rawX === null) return;
                                const snappedX = Math.round(rawX * 10) / 10;
                                if (draggingProfileMarker === 'bankLeft') {
                                  handleUpdateSectionGeometry(sec.station, { bankLeftX: snappedX });
                                } else if (draggingProfileMarker === 'centerline') {
                                  handleUpdateSectionGeometry(sec.station, { centerlineX: snappedX });
                                } else if (draggingProfileMarker === 'bankRight') {
                                  handleUpdateSectionGeometry(sec.station, { bankRightX: snappedX });
                                }
                              };

                              const endSvgDrag = (e: React.PointerEvent<SVGSVGElement>) => {
                                if (!draggingProfileMarker) return;
                                try {
                                  if (profileSvgRef.current?.hasPointerCapture(e.pointerId)) {
                                    profileSvgRef.current.releasePointerCapture(e.pointerId);
                                  }
                                } catch {
                                  // ignore release errors
                                }
                                setDraggingProfileMarker(null);
                              };

                              const startMarkerDrag = (
                                marker: 'bankLeft' | 'centerline' | 'bankRight',
                                e: React.PointerEvent<SVGGElement>
                              ) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setDraggingProfileMarker(marker);
                                try {
                                  profileSvgRef.current?.setPointerCapture(e.pointerId);
                                } catch {
                                  // ignore capture errors
                                }
                              };

                              const groundPath = `M 45 205 ` + sec.profile.map(p => `L ${mapX(p.x)} ${mapZ(p.z)}`).join(' ') + ` L 660 205 Z`;

                              const getElevAt = (xVal: number) => {
                                if (xVal <= sec.profile[0].x) return sec.profile[0].z;
                                if (xVal >= sec.profile[sec.profile.length - 1].x) return sec.profile[sec.profile.length - 1].z;
                                for (let k = 0; k < sec.profile.length - 1; k++) {
                                  const p1 = sec.profile[k];
                                  const p2 = sec.profile[k + 1];
                                  if (xVal >= p1.x && xVal <= p2.x) {
                                    const frac = (xVal - p1.x) / Math.max(1e-6, p2.x - p1.x);
                                    return p1.z + frac * (p2.z - p1.z);
                                  }
                                }
                                return minZ;
                              };

                              const centerlineX = (sec.centerlineX != null && !isNaN(sec.centerlineX))
                                ? sec.centerlineX
                                : (sec.bankLeftX != null && sec.bankRightX != null)
                                  ? (sec.bankLeftX + sec.bankRightX) / 2
                                  : (minX + maxX) / 2;

                              const centerlineZ = getElevAt(centerlineX);
                              const centerlineSvgX = mapX(centerlineX);
                              const centerlineSvgY = mapZ(centerlineZ);

                              // Local thalweg strictly inside channel for spillway intersection
                              let talvegPt = sec.profile[0];
                              let minBedZ = Infinity;
                              for (const pt of sec.profile) {
                                if (pt.x >= sec.bankLeftX && pt.x <= sec.bankRightX) {
                                  if (pt.z < minBedZ) {
                                    minBedZ = pt.z;
                                    talvegPt = pt;
                                  }
                                }
                              }
                              if (minBedZ === Infinity) {
                                let closestD = Infinity;
                                for (const pt of sec.profile) {
                                  const d = Math.abs(pt.x - centerlineX);
                                  if (d < closestD) {
                                    closestD = d;
                                    talvegPt = pt;
                                  }
                                }
                              }

                              const bLeftZ = getElevAt(sec.bankLeftX);
                              const bRightZ = getElevAt(sec.bankRightX);

                              const bLeftSvgX = mapX(sec.bankLeftX);
                              const bRightSvgX = mapX(sec.bankRightX);
                              const bLeftSvgY = mapZ(bLeftZ);
                              const bRightSvgY = mapZ(bRightZ);

                              const spillElevation = Math.min(bLeftZ, bRightZ);
                              let spillLeftX = sec.bankLeftX;
                              const talvegIdx = sec.profile.indexOf(talvegPt) >= 0 ? sec.profile.indexOf(talvegPt) : Math.floor(sec.profile.length / 2);
                              if (bLeftZ > spillElevation) {
                                for (let k = talvegIdx; k >= 1; k--) {
                                  const p1 = sec.profile[k];
                                  const p2 = sec.profile[k - 1];
                                  if (p1.z <= spillElevation && p2.z >= spillElevation) {
                                    const frac = (spillElevation - p1.z) / Math.max(1e-6, p2.z - p1.z);
                                    spillLeftX = p1.x + frac * (p2.x - p1.x);
                                    break;
                                  }
                                }
                              }
                              let spillRightX = sec.bankRightX;
                              if (bRightZ > spillElevation) {
                                for (let k = talvegIdx; k < sec.profile.length - 1; k++) {
                                  const p1 = sec.profile[k];
                                  const p2 = sec.profile[k + 1];
                                  if (p1.z <= spillElevation && p2.z >= spillElevation) {
                                    const frac = (spillElevation - p1.z) / Math.max(1e-6, p2.z - p1.z);
                                    spillRightX = p1.x + frac * (p2.x - p1.x);
                                    break;
                                  }
                                }
                              }
                              const spillSvgL = mapX(spillLeftX);
                              const spillSvgR = mapX(spillRightX);
                              const spillSvgY = mapZ(spillElevation);

                              const zRange = Math.max(1, maxZ - minZ);
                              const yTicks = [0, 0.33, 0.66, 1].map(ratio => {
                                const zVal = minZ + ratio * zRange;
                                return { zVal, yPos: mapZ(zVal) };
                              });

                              const xRange = Math.max(1, maxX - minX);
                              const xTicks = [0, 0.25, 0.5, 0.75, 1].map(ratio => {
                                const xVal = minX + ratio * xRange;
                                return { xVal, xPos: mapX(xVal) };
                              });

                              return (
                                <svg
                                  ref={profileSvgRef}
                                  width="100%"
                                  height="100%"
                                  viewBox="0 0 700 240"
                                  preserveAspectRatio="none"
                                  className={`w-full h-full select-none touch-none ${draggingProfileMarker ? 'cursor-ew-resize' : ''}`}
                                  onPointerMove={handleSvgPointerMove}
                                  onPointerUp={endSvgDrag}
                                  onPointerCancel={endSvgDrag}
                                >
                                  <defs>
                                    <linearGradient id="groundGradPanel" x1="0" y1="0" x2="0" y2="1">
                                      <stop offset="0%" stopColor="#f8fafc" stopOpacity="0.9" />
                                      <stop offset="100%" stopColor="#e2e8f0" stopOpacity="0.7" />
                                    </linearGradient>
                                  </defs>

                                  {/* Shaded Flow Zones */}
                                  <rect x={45} y={20} width={Math.max(0, bLeftSvgX - 45)} height={185} fill="#f0fdf4" fillOpacity="0.35" />
                                  <rect x={bLeftSvgX} y={20} width={Math.max(0, bRightSvgX - bLeftSvgX)} height={185} fill="#ecfeff" fillOpacity="0.5" />
                                  <rect x={bRightSvgX} y={20} width={Math.max(0, 660 - bRightSvgX)} height={185} fill="#fffbeb" fillOpacity="0.35" />

                                  {/* Background Grid Lines & Y-Axis Scale */}
                                  {yTicks.map((t, i) => (
                                    <g key={`y-grid-${i}`}>
                                      <line x1={40} y1={t.yPos} x2={660} y2={t.yPos} stroke="#e2e8f0" strokeWidth="1" strokeDasharray="2 2" />
                                      <text x={38} y={t.yPos + 3} fontSize="8" textAnchor="end" fill="#64748b" fontFamily="monospace">
                                        {t.zVal.toFixed(1)}m
                                      </text>
                                    </g>
                                  ))}

                                  {/* X-Axis Grid Lines & Scale */}
                                  <line x1={45} y1={205} x2={660} y2={205} stroke="#94a3b8" strokeWidth="1.2" />
                                  <line x1={45} y1={20} x2={45} y2={205} stroke="#94a3b8" strokeWidth="1.2" />

                                  {xTicks.map((t, i) => (
                                    <g key={`x-grid-${i}`}>
                                      <line x1={t.xPos} y1={205} x2={t.xPos} y2={210} stroke="#64748b" strokeWidth="1" />
                                      <text x={t.xPos} y={222} fontSize="8" textAnchor="middle" fill="#64748b" fontFamily="monospace">
                                        {t.xVal.toFixed(0)}m
                                      </text>
                                    </g>
                                  ))}

                                  {/* Zone Header Titles */}
                                  <text x={(45 + bLeftSvgX) / 2} y={13} fontSize="9" textAnchor="middle" fill="#047857" fontWeight="bold">
                                    LOB (Sol Taşkın)
                                  </text>
                                  <text x={(bLeftSvgX + bRightSvgX) / 2} y={13} fontSize="9.5" textAnchor="middle" fill="#0369a1" fontWeight="bold">
                                    ANA KANAL
                                  </text>
                                  <text x={(bRightSvgX + 660) / 2} y={13} fontSize="9" textAnchor="middle" fill="#b45309" fontWeight="bold">
                                    ROB (Sağ Taşkın)
                                  </text>

                                  {/* Ground Profile Line */}
                                  <path d={groundPath} fill="url(#groundGradPanel)" stroke="#0f172a" strokeWidth="2.5" strokeLinejoin="round" />

                                  {/* Bankfull Spillway Line */}
                                  {spillSvgR - spillSvgL > 15 && (
                                    <line x1={spillSvgL} y1={spillSvgY} x2={spillSvgR} y2={spillSvgY} stroke="#ea580c" strokeWidth="1.2" strokeDasharray="4 2" />
                                  )}

                                  {/* Structure Overlay if present */}
                                  {matchingStruct && (
                                    <g>
                                      <rect
                                        x={mapX(sec.bankLeftX)}
                                        y={Math.min(mapZ(matchingStruct.roadElevation), mapZ(matchingStruct.lowChordElevation))}
                                        width={Math.max(10, mapX(sec.bankRightX) - mapX(sec.bankLeftX))}
                                        height={Math.max(6, Math.abs(mapZ(matchingStruct.roadElevation) - mapZ(matchingStruct.lowChordElevation)))}
                                        fill="#475569"
                                        stroke="#1e293b"
                                        strokeWidth="1.5"
                                        rx="2"
                                        opacity="0.9"
                                      />
                                      <text
                                        x={(mapX(sec.bankLeftX) + mapX(sec.bankRightX)) / 2}
                                        y={mapZ(matchingStruct.roadElevation) - 4}
                                        fontSize="9"
                                        fill="#0f172a"
                                        fontWeight="bold"
                                        textAnchor="middle"
                                      >
                                        {matchingStruct.type === 'bridge' ? 'Köprü' : 'Menfez'} (Tabliye: {matchingStruct.roadElevation.toFixed(2)}m)
                                      </text>
                                    </g>
                                  )}

                                  {/* 1. Interactive Sol Şev Üstü Drag Handle */}
                                  <g
                                    onPointerDown={(e) => startMarkerDrag('bankLeft', e)}
                                    style={{ cursor: 'ew-resize' }}
                                  >
                                    <rect x={bLeftSvgX - 10} y="16" width="20" height="190" fill="transparent" />
                                    <line
                                      x1={bLeftSvgX}
                                      y1="20"
                                      x2={bLeftSvgX}
                                      y2="205"
                                      stroke="#059669"
                                      strokeWidth={draggingProfileMarker === 'bankLeft' ? 2.6 : 1.8}
                                      strokeDasharray="4 3"
                                    />
                                    <polygon
                                      points={`${bLeftSvgX - 6},20 ${bLeftSvgX + 6},20 ${bLeftSvgX},29`}
                                      fill="#059669"
                                      stroke="#ffffff"
                                      strokeWidth="1"
                                    />
                                    <circle
                                      cx={bLeftSvgX}
                                      cy={bLeftSvgY}
                                      r={draggingProfileMarker === 'bankLeft' ? 6.5 : 5}
                                      fill="#10b981"
                                      stroke="#064e3b"
                                      strokeWidth="2"
                                    />
                                    {draggingProfileMarker === 'bankLeft' && (
                                      <g>
                                        <rect x={Math.min(585, Math.max(48, bLeftSvgX - 42))} y={32} width="84" height="18" rx="3" fill="#064e3b" />
                                        <text x={Math.min(627, Math.max(90, bLeftSvgX))} y={44} fontSize="8.5" fill="#ffffff" fontFamily="monospace" fontWeight="bold" textAnchor="middle">
                                          Sol: {sec.bankLeftX.toFixed(1)}m
                                        </text>
                                      </g>
                                    )}
                                  </g>

                                  {/* 2. Interactive Dere Talveg / Ekseni Drag Handle */}
                                  <g
                                    onPointerDown={(e) => startMarkerDrag('centerline', e)}
                                    style={{ cursor: 'ew-resize' }}
                                  >
                                    <rect x={centerlineSvgX - 10} y="16" width="20" height="190" fill="transparent" />
                                    <line
                                      x1={centerlineSvgX}
                                      y1="20"
                                      x2={centerlineSvgX}
                                      y2="205"
                                      stroke="#0284c7"
                                      strokeWidth={draggingProfileMarker === 'centerline' ? 2.8 : 2}
                                      strokeDasharray="5 3"
                                    />
                                    <polygon
                                      points={`${centerlineSvgX - 7},20 ${centerlineSvgX + 7},20 ${centerlineSvgX},30`}
                                      fill="#0284c7"
                                      stroke="#ffffff"
                                      strokeWidth="1"
                                    />
                                    <circle
                                      cx={centerlineSvgX}
                                      cy={centerlineSvgY}
                                      r={draggingProfileMarker === 'centerline' ? 7 : 5.5}
                                      fill="#0284c7"
                                      stroke="#0c4a6e"
                                      strokeWidth="2"
                                    />
                                    {draggingProfileMarker === 'centerline' && (
                                      <g>
                                        <rect x={Math.min(575, Math.max(48, centerlineSvgX - 48))} y={32} width="96" height="18" rx="3" fill="#0c4a6e" />
                                        <text x={Math.min(623, Math.max(96, centerlineSvgX))} y={44} fontSize="8.5" fill="#ffffff" fontFamily="monospace" fontWeight="bold" textAnchor="middle">
                                          Talveg: {centerlineX.toFixed(1)}m
                                        </text>
                                      </g>
                                    )}
                                  </g>

                                  {/* 3. Interactive Sağ Şev Üstü Drag Handle */}
                                  <g
                                    onPointerDown={(e) => startMarkerDrag('bankRight', e)}
                                    style={{ cursor: 'ew-resize' }}
                                  >
                                    <rect x={bRightSvgX - 10} y="16" width="20" height="190" fill="transparent" />
                                    <line
                                      x1={bRightSvgX}
                                      y1="20"
                                      x2={bRightSvgX}
                                      y2="205"
                                      stroke="#d97706"
                                      strokeWidth={draggingProfileMarker === 'bankRight' ? 2.6 : 1.8}
                                      strokeDasharray="4 3"
                                    />
                                    <polygon
                                      points={`${bRightSvgX - 6},20 ${bRightSvgX + 6},20 ${bRightSvgX},29`}
                                      fill="#d97706"
                                      stroke="#ffffff"
                                      strokeWidth="1"
                                    />
                                    <circle
                                      cx={bRightSvgX}
                                      cy={bRightSvgY}
                                      r={draggingProfileMarker === 'bankRight' ? 6.5 : 5}
                                      fill="#f59e0b"
                                      stroke="#78350f"
                                      strokeWidth="2"
                                    />
                                    {draggingProfileMarker === 'bankRight' && (
                                      <g>
                                        <rect x={Math.min(585, Math.max(48, bRightSvgX - 42))} y={32} width="84" height="18" rx="3" fill="#78350f" />
                                        <text x={Math.min(627, Math.max(90, bRightSvgX))} y={44} fontSize="8.5" fill="#ffffff" fontFamily="monospace" fontWeight="bold" textAnchor="middle">
                                          Sağ: {sec.bankRightX.toFixed(1)}m
                                        </text>
                                      </g>
                                    )}
                                  </g>
                                </svg>
                              );
                            })()}
                          </div>

                          {/* Dedicated Cross-Section Elevation & Distance Information Panel (OUTSIDE THE PLOT) */}
                          {(() => {
                            const sec = currentActiveSection;
                            const matchingStruct = structures.find(s => s.isActive && Math.abs(s.station - sec.station) < 50);

                            const getElevAt = (xVal: number) => {
                              if (xVal <= sec.profile[0].x) return sec.profile[0].z;
                              if (xVal >= sec.profile[sec.profile.length - 1].x) return sec.profile[sec.profile.length - 1].z;
                              for (let k = 0; k < sec.profile.length - 1; k++) {
                                const p1 = sec.profile[k];
                                const p2 = sec.profile[k + 1];
                                if (xVal >= p1.x && xVal <= p2.x) {
                                  const frac = (xVal - p1.x) / Math.max(1e-6, p2.x - p1.x);
                                  return p1.z + frac * (p2.z - p1.z);
                                }
                              }
                              return sec.minElevation;
                            };

                            const cX = (sec.centerlineX != null && !isNaN(sec.centerlineX))
                              ? sec.centerlineX
                              : (sec.bankLeftX != null && sec.bankRightX != null)
                                ? (sec.bankLeftX + sec.bankRightX) / 2
                                : (sec.profile[0].x + sec.profile[sec.profile.length - 1].x) / 2;
                            const cZ = getElevAt(cX);

                            // Local thalweg strictly inside channel
                            let talvegPt = sec.profile[0];
                            let minBedElev = Infinity;
                            for (const pt of sec.profile) {
                              if (pt.x >= sec.bankLeftX && pt.x <= sec.bankRightX) {
                                if (pt.z < minBedElev) {
                                  minBedElev = pt.z;
                                  talvegPt = pt;
                                }
                              }
                            }
                            if (minBedElev === Infinity) {
                              let closestD = Infinity;
                              for (const pt of sec.profile) {
                                const d = Math.abs(pt.x - cX);
                                if (d < closestD) {
                                  closestD = d;
                                  talvegPt = pt;
                                }
                              }
                            }

                            const bLeftZ = getElevAt(sec.bankLeftX);
                            const bRightZ = getElevAt(sec.bankRightX);
                            const distLFromCenterline = Math.abs(cX - sec.bankLeftX);
                            const distRFromCenterline = Math.abs(sec.bankRightX - cX);
                            const totalChannelWidth = Math.abs(sec.bankRightX - sec.bankLeftX);

                            const spillElevation = Math.min(bLeftZ, bRightZ);
                            let spillLeftX = sec.bankLeftX;
                            const talvegIdx = sec.profile.indexOf(talvegPt) >= 0 ? sec.profile.indexOf(talvegPt) : Math.floor(sec.profile.length / 2);
                            if (bLeftZ > spillElevation) {
                              for (let k = talvegIdx; k >= 1; k--) {
                                const p1 = sec.profile[k];
                                const p2 = sec.profile[k - 1];
                                if (p1.z <= spillElevation && p2.z >= spillElevation) {
                                  const frac = (spillElevation - p1.z) / Math.max(1e-6, p2.z - p1.z);
                                  spillLeftX = p1.x + frac * (p2.x - p1.x);
                                  break;
                                }
                              }
                            }
                            let spillRightX = sec.bankRightX;
                            if (bRightZ > spillElevation) {
                              for (let k = talvegIdx; k < sec.profile.length - 1; k++) {
                                const p1 = sec.profile[k];
                                const p2 = sec.profile[k + 1];
                                if (p1.z <= spillElevation && p2.z >= spillElevation) {
                                  const frac = (spillElevation - p1.z) / Math.max(1e-6, p2.z - p1.z);
                                  spillRightX = p1.x + frac * (p2.x - p1.x);
                                  break;
                                }
                              }
                            }
                            const bankfullWidth = Math.max(0.5, spillRightX - spillLeftX);

                            return (
                              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2 bg-slate-50 p-2 rounded-xl border border-slate-200 text-xs">
                                {/* 1. Sol Şev Üstü (Düzenlenebilir) */}
                                <div className="bg-emerald-50/70 border border-emerald-200 p-2 rounded-lg flex flex-col justify-between gap-1.5">
                                  <div>
                                    <div className="flex items-center justify-between font-bold text-emerald-900 text-[11px]">
                                      <span>Sol Şev Üstü</span>
                                      <span className="font-mono tabular-nums text-emerald-700">{bLeftZ.toFixed(2)} m</span>
                                    </div>
                                    <div className="text-[10px] text-emerald-800 flex justify-between pt-0.5 mt-0.5 border-t border-emerald-200/70">
                                      <span>Eksene Mesafe:</span>
                                      <strong className="font-mono tabular-nums">-{distLFromCenterline.toFixed(1)} m</strong>
                                    </div>
                                  </div>
                                  <div className="space-y-1 pt-0.5 border-t border-emerald-200/60">
                                    <div className="flex items-center gap-1">
                                      <span className="text-[10px] font-bold text-emerald-900 shrink-0">X:</span>
                                      <input
                                        type="number"
                                        step="0.5"
                                        value={Number(sec.bankLeftX.toFixed(2))}
                                        onChange={(e) => {
                                          const val = Number(e.target.value);
                                          if (!Number.isNaN(val)) {
                                            handleUpdateSectionGeometry(sec.station, { bankLeftX: val });
                                          }
                                        }}
                                        className="w-full bg-white border border-emerald-300 rounded px-1.5 py-0.5 text-[11px] font-mono tabular-nums font-bold text-emerald-950 text-center focus:outline-none focus:border-emerald-600"
                                      />
                                      <span className="text-[10px] font-mono text-emerald-700">m</span>
                                    </div>
                                    <div className="grid grid-cols-4 gap-1 text-[10px] font-mono tabular-nums">
                                      {[-1, -0.5, 0.5, 1].map(step => (
                                        <button
                                          key={`bl-${step}`}
                                          type="button"
                                          onClick={() => handleUpdateSectionGeometry(sec.station, { bankLeftX: sec.bankLeftX + step })}
                                          className="py-0.5 bg-white hover:bg-emerald-100 text-emerald-900 border border-emerald-200 rounded font-bold cursor-pointer transition-colors"
                                        >
                                          {step > 0 ? `+${step}` : step}m
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                </div>

                                {/* 2. Dere Talveg / Ekseni (Düzenlenebilir + Harita Eksen Senkronlu) */}
                                <div className="bg-sky-50/70 border border-sky-200 p-2 rounded-lg flex flex-col justify-between gap-1.5">
                                  <div>
                                    <div className="flex items-center justify-between font-bold text-sky-900 text-[11px]">
                                      <span>Dere Talveg / Ekseni</span>
                                      <span className="font-mono tabular-nums text-sky-700">{cZ.toFixed(2)} m</span>
                                    </div>
                                    <div className="text-[10px] text-sky-800 flex justify-between pt-0.5 mt-0.5 border-t border-sky-200/70">
                                      <span>Kanal Genişliği:</span>
                                      <strong className="font-mono tabular-nums">{totalChannelWidth.toFixed(1)} m</strong>
                                    </div>
                                  </div>
                                  <div className="space-y-1 pt-0.5 border-t border-sky-200/60">
                                    <div className="flex items-center gap-1">
                                      <span className="text-[10px] font-bold text-sky-900 shrink-0">X:</span>
                                      <input
                                        type="number"
                                        step="0.5"
                                        value={Number(cX.toFixed(2))}
                                        onChange={(e) => {
                                          const val = Number(e.target.value);
                                          if (!Number.isNaN(val)) {
                                            handleUpdateSectionGeometry(sec.station, { centerlineX: val });
                                          }
                                        }}
                                        className="w-full bg-white border border-sky-300 rounded px-1.5 py-0.5 text-[11px] font-mono tabular-nums font-bold text-sky-950 text-center focus:outline-none focus:border-sky-600"
                                      />
                                      <span className="text-[10px] font-mono text-sky-700">m</span>
                                    </div>
                                    <div className="grid grid-cols-4 gap-1 text-[10px] font-mono tabular-nums">
                                      {[-1, -0.5, 0.5, 1].map(step => (
                                        <button
                                          key={`cl-${step}`}
                                          type="button"
                                          onClick={() => handleUpdateSectionGeometry(sec.station, { centerlineX: cX + step })}
                                          className="py-0.5 bg-white hover:bg-sky-100 text-sky-900 border border-sky-200 rounded font-bold cursor-pointer transition-colors"
                                        >
                                          {step > 0 ? `+${step}` : step}m
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                </div>

                                {/* 3. Sağ Şev Üstü (Düzenlenebilir) */}
                                <div className="bg-amber-50/70 border border-amber-200 p-2 rounded-lg flex flex-col justify-between gap-1.5">
                                  <div>
                                    <div className="flex items-center justify-between font-bold text-amber-900 text-[11px]">
                                      <span>Sağ Şev Üstü</span>
                                      <span className="font-mono tabular-nums text-amber-700">{bRightZ.toFixed(2)} m</span>
                                    </div>
                                    <div className="text-[10px] text-amber-800 flex justify-between pt-0.5 mt-0.5 border-t border-amber-200/70">
                                      <span>Eksene Mesafe:</span>
                                      <strong className="font-mono tabular-nums">+{distRFromCenterline.toFixed(1)} m</strong>
                                    </div>
                                  </div>
                                  <div className="space-y-1 pt-0.5 border-t border-amber-200/60">
                                    <div className="flex items-center gap-1">
                                      <span className="text-[10px] font-bold text-amber-900 shrink-0">X:</span>
                                      <input
                                        type="number"
                                        step="0.5"
                                        value={Number(sec.bankRightX.toFixed(2))}
                                        onChange={(e) => {
                                          const val = Number(e.target.value);
                                          if (!Number.isNaN(val)) {
                                            handleUpdateSectionGeometry(sec.station, { bankRightX: val });
                                          }
                                        }}
                                        className="w-full bg-white border border-amber-300 rounded px-1.5 py-0.5 text-[11px] font-mono tabular-nums font-bold text-amber-950 text-center focus:outline-none focus:border-amber-600"
                                      />
                                      <span className="text-[10px] font-mono text-amber-700">m</span>
                                    </div>
                                    <div className="grid grid-cols-4 gap-1 text-[10px] font-mono tabular-nums">
                                      {[-1, -0.5, 0.5, 1].map(step => (
                                        <button
                                          key={`br-${step}`}
                                          type="button"
                                          onClick={() => handleUpdateSectionGeometry(sec.station, { bankRightX: sec.bankRightX + step })}
                                          className="py-0.5 bg-white hover:bg-amber-100 text-amber-900 border border-amber-200 rounded font-bold cursor-pointer transition-colors"
                                        >
                                          {step > 0 ? `+${step}` : step}m
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                </div>

                                {/* 4. Taşma & Sanat Yapısı (Canlı Özet) */}
                                <div className="bg-white border border-slate-200 p-2 rounded-lg flex flex-col justify-between gap-1">
                                  <div className="flex items-center justify-between font-bold text-slate-800 text-[11px]">
                                    <span>Taşma Kapasitesi</span>
                                    <span className="font-mono tabular-nums text-slate-700">{bankfullWidth.toFixed(1)} m</span>
                                  </div>
                                  <div className="text-[10px] text-slate-600 flex justify-between pt-0.5 border-t border-slate-100">
                                    <span>Taşma Eşik Kotu:</span>
                                    <strong className="font-mono tabular-nums text-slate-900">{spillElevation.toFixed(2)} m</strong>
                                  </div>
                                  <div className="text-[10px] text-slate-600 flex justify-between">
                                    <span>Sanat Yapısı:</span>
                                    <strong className="font-medium text-cyan-800">
                                      {matchingStruct ? `${matchingStruct.type === 'bridge' ? 'Köprü' : 'Menfez'}` : 'Yok'}
                                    </strong>
                                  </div>
                                  <div className="text-[9px] text-slate-500 pt-0.5 border-t border-slate-100">
                                    Talveg kaydırıldığında haritadaki eksen anlık güncellenir.
                                  </div>
                                </div>

                                {/* 5. Kesite Özgü Manning Pürüzlülüğü (n) */}
                                <div className="sm:col-span-2 xl:col-span-4 bg-white border border-slate-200 p-2 rounded-lg flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex items-center gap-2">
                                    <span className="text-[11px] font-bold text-slate-800">
                                      Kesit Manning Pürüzlülüğü (n):
                                    </span>
                                    {(sec.nLOB !== undefined || sec.nMain !== undefined || sec.nROB !== undefined) && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleUpdateSectionManning(sec.station, {
                                            nLOB: undefined,
                                            nMain: undefined,
                                            nROB: undefined
                                          })
                                        }
                                        className="text-[10px] font-bold text-cyan-700 hover:text-cyan-900 underline cursor-pointer"
                                      >
                                        Genel Değere Sıfırla
                                      </button>
                                    )}
                                  </div>
                                  <div className="grid grid-cols-3 gap-2 flex-1 min-w-[240px] max-w-md">
                                    <div className="flex items-center gap-1">
                                      <span className="text-[10px] font-semibold text-emerald-800 shrink-0">Sol n:</span>
                                      <input
                                        type="number"
                                        step="0.001"
                                        min="0.008"
                                        max="0.5"
                                        placeholder={manningLOB.toFixed(3)}
                                        value={sec.nLOB ?? ''}
                                        onChange={(e) => {
                                          const raw = e.target.value;
                                          if (raw === '') {
                                            handleUpdateSectionManning(sec.station, { nLOB: undefined });
                                          } else {
                                            const v = Number(raw);
                                            if (!Number.isNaN(v) && v > 0) {
                                              handleUpdateSectionManning(sec.station, { nLOB: v });
                                            }
                                          }
                                        }}
                                        className="w-full bg-slate-50 border border-slate-300 rounded px-1.5 py-0.5 text-[11px] font-mono tabular-nums font-bold text-slate-900 text-center focus:outline-none focus:border-cyan-600"
                                      />
                                    </div>
                                    <div className="flex items-center gap-1">
                                      <span className="text-[10px] font-semibold text-sky-800 shrink-0">Kanal n:</span>
                                      <input
                                        type="number"
                                        step="0.001"
                                        min="0.008"
                                        max="0.5"
                                        placeholder={manningMain.toFixed(3)}
                                        value={sec.nMain ?? ''}
                                        onChange={(e) => {
                                          const raw = e.target.value;
                                          if (raw === '') {
                                            handleUpdateSectionManning(sec.station, { nMain: undefined });
                                          } else {
                                            const v = Number(raw);
                                            if (!Number.isNaN(v) && v > 0) {
                                              handleUpdateSectionManning(sec.station, { nMain: v });
                                            }
                                          }
                                        }}
                                        className="w-full bg-slate-50 border border-slate-300 rounded px-1.5 py-0.5 text-[11px] font-mono tabular-nums font-bold text-slate-900 text-center focus:outline-none focus:border-cyan-600"
                                      />
                                    </div>
                                    <div className="flex items-center gap-1">
                                      <span className="text-[10px] font-semibold text-amber-800 shrink-0">Sağ n:</span>
                                      <input
                                        type="number"
                                        step="0.001"
                                        min="0.008"
                                        max="0.5"
                                        placeholder={manningROB.toFixed(3)}
                                        value={sec.nROB ?? ''}
                                        onChange={(e) => {
                                          const raw = e.target.value;
                                          if (raw === '') {
                                            handleUpdateSectionManning(sec.station, { nROB: undefined });
                                          } else {
                                            const v = Number(raw);
                                            if (!Number.isNaN(v) && v > 0) {
                                              handleUpdateSectionManning(sec.station, { nROB: v });
                                            }
                                          }
                                        }}
                                        className="w-full bg-slate-50 border border-slate-300 rounded px-1.5 py-0.5 text-[11px] font-mono tabular-nums font-bold text-slate-900 text-center focus:outline-none focus:border-cyan-600"
                                      />
                                    </div>
                                  </div>
                                </div>
                              </div>
                            );
                          })()}
                        </div>
                      </div>
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-slate-500 text-xs">
                        Önizleme için önce enkesitleri çıkarın veya manuel KML dosyasını yükleyin.
                      </div>
                    )
                  ) : (
                    /* Hydrograph Interactive Chart + Manual Table Editor */
                    <div className="w-full h-full bg-slate-50 p-3.5 flex flex-col gap-2.5 overflow-hidden">
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 shrink-0">
                        <div className="flex items-center gap-2">
                          <TrendingUp size={15} className="text-cyan-800" />
                          <span className="text-xs font-bold text-slate-900">
                            Dinamik Akım Hidrografı (Manuel Düzenleme & Grafik)
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setIsHydrographSourceModalOpen(true)}
                            className="px-2.5 py-1 bg-cyan-700 hover:bg-cyan-800 text-white rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer shadow-2xs"
                          >
                            <Globe size={12} />
                            <span>Otomatik Veri Çek (API)</span>
                          </button>
                          <button
                            type="button"
                            onClick={handleAddHydrographRow}
                            className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer shadow-2xs"
                          >
                            <Plus size={12} />
                            <span>Satır Ekle</span>
                          </button>
                          <button
                            type="button"
                            onClick={handleSortHydrograph}
                            disabled={hydrographData.length < 2}
                            className="px-2.5 py-1 bg-white hover:bg-slate-100 disabled:opacity-40 text-slate-800 border border-slate-300 rounded-lg text-[11px] font-bold cursor-pointer"
                          >
                            Zamana Göre Sırala
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const synth = generateSyntheticHydrograph(Math.max(1, peakFlow), Math.max(1, simDuration));
                              setHydrographData(synth);
                              setHydrographFileName('Sentetik Taşkın Hidrografı');
                            }}
                            className="px-2.5 py-1 bg-slate-800 hover:bg-slate-900 text-white rounded-lg text-[11px] font-bold cursor-pointer"
                          >
                            Sentetik Üret
                          </button>
                          <label className="px-2.5 py-1 bg-blue-700 hover:bg-blue-800 text-white rounded-lg text-[11px] font-bold cursor-pointer flex items-center gap-1">
                            <Upload size={12} />
                            <span>Excel / CSV Yükle</span>
                            <input type="file" accept=".xlsx,.xls,.csv" onChange={handleHydrographUpload} className="hidden" />
                          </label>
                        </div>
                      </div>

                      {/* Live SVG Hydrograph Plot */}
                      <div className="h-[46%] min-h-[160px] w-full bg-white border border-slate-200 rounded-xl p-2 flex items-center justify-center relative shrink-0">
                        {hydrographData.length >= 2 ? (
                          <svg width="100%" height="100%" viewBox="0 0 700 220" preserveAspectRatio="none" className="w-full h-full">
                            {(() => {
                              const sorted = [...hydrographData].sort((a, b) => a.time - b.time);
                              const maxT = Math.max(...sorted.map(d => d.time), 1);
                              const maxQ = Math.max(...sorted.map(d => d.flow), 1);

                              const mapX = (t: number) => 55 + (t / maxT) * 620;
                              const mapY = (q: number) => 190 - (q / maxQ) * 160;

                              const polyPoints = `55,190 ` + sorted.map(d => `${mapX(d.time)},${mapY(d.flow)}`).join(' ') + ` ${mapX(maxT)},190`;
                              const linePoints = sorted.map(d => `${mapX(d.time)},${mapY(d.flow)}`).join(' ');

                              const yTicks = [0, 0.33, 0.66, 1].map(r => ({
                                val: maxQ * r,
                                y: mapY(maxQ * r)
                              }));
                              const xTicks = [0, 0.25, 0.5, 0.75, 1].map(r => ({
                                val: maxT * r,
                                x: mapX(maxT * r)
                              }));

                              return (
                                <>
                                  {yTicks.map((tk, i) => (
                                    <g key={`hy-${i}`}>
                                      <line x1="55" y1={tk.y} x2="675" y2={tk.y} stroke="#e2e8f0" strokeDasharray="3 3" />
                                      <text x="50" y={tk.y + 3} fontSize="9" textAnchor="end" fill="#64748b" fontFamily="monospace">
                                        {tk.val.toFixed(0)}
                                      </text>
                                    </g>
                                  ))}
                                  <line x1="55" y1="190" x2="675" y2="190" stroke="#94a3b8" strokeWidth="1.2" />
                                  <line x1="55" y1="30" x2="55" y2="190" stroke="#94a3b8" strokeWidth="1.2" />
                                  {xTicks.map((tk, i) => (
                                    <text key={`hx-${i}`} x={tk.x} y="206" fontSize="9" textAnchor="middle" fill="#64748b" fontFamily="monospace">
                                      {tk.val.toFixed(1)}s
                                    </text>
                                  ))}

                                  <polygon points={polyPoints} fill="#0284c7" fillOpacity="0.22" />
                                  <polyline points={linePoints} fill="none" stroke="#0284c7" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />

                                  {sorted.map((d, idx) => (
                                    <circle key={idx} cx={mapX(d.time)} cy={mapY(d.flow)} r="4" fill="#0284c7" stroke="#fff" strokeWidth="2">
                                      <title>{`Zaman: ${d.time} saat | Debi: ${d.flow} m³/s`}</title>
                                    </circle>
                                  ))}
                                </>
                              );
                            })()}
                          </svg>
                        ) : (
                          <div className="text-center text-xs text-slate-500 space-y-2">
                            <p>Grafik oluşturmak için aşağıdan en az 2 zaman-debi noktası ekleyin veya Excel'den yapıştırın.</p>
                            <button
                              type="button"
                              onClick={handleResetManualHydrograph}
                              className="px-3 py-1 bg-cyan-700 text-white rounded-lg text-xs font-bold cursor-pointer"
                            >
                              Örnek 5 Nokta Oluştur
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Lower Half: Full Interactive Editable Table + Excel Paste Box */}
                      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-2.5 min-h-0 overflow-hidden">
                        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl flex flex-col min-h-0 overflow-hidden">
                          <div className="px-3 py-1.5 bg-slate-100 border-b border-slate-200 flex items-center justify-between text-[11px] font-bold text-slate-800 shrink-0">
                            <span>Zaman – Debi Veri Tablosu ({hydrographData.length} Nokta)</span>
                            <span className="font-mono tabular-nums text-cyan-900">
                              Pik: {peakFlow} m³/s | Süre: {simDuration} sa
                            </span>
                          </div>
                          <div className="flex-1 overflow-y-auto custom-scrollbar">
                            <table className="w-full text-xs border-collapse">
                              <thead className="bg-slate-50 text-slate-600 font-bold sticky top-0 z-10 border-b border-slate-200">
                                <tr>
                                  <th className="py-1.5 px-2.5 text-center w-10">#</th>
                                  <th className="py-1.5 px-2.5 text-left">Zaman (Saat)</th>
                                  <th className="py-1.5 px-2.5 text-left">Debi (m³/s)</th>
                                  <th className="py-1.5 px-2.5 text-right w-14">İşlem</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                                {hydrographData.map((pt, idx) => (
                                  <tr key={idx} className="hover:bg-slate-50">
                                    <td className="py-1.5 px-2.5 text-center text-slate-400 text-[11px]">{idx + 1}</td>
                                    <td className="py-1 px-2">
                                      <input
                                        type="number"
                                        step="0.5"
                                        min="0"
                                        value={pt.time}
                                        onChange={(e) => handleUpdateHydrographPoint(idx, 'time', e.target.value)}
                                        className="w-full bg-slate-50 border border-slate-300 rounded-md px-2 py-1 text-xs font-bold text-slate-900 focus:outline-none focus:border-cyan-600"
                                      />
                                    </td>
                                    <td className="py-1 px-2">
                                      <input
                                        type="number"
                                        step="0.5"
                                        min="0"
                                        value={pt.flow}
                                        onChange={(e) => handleUpdateHydrographPoint(idx, 'flow', e.target.value)}
                                        className="w-full bg-slate-50 border border-slate-300 rounded-md px-2 py-1 text-xs font-bold text-cyan-900 focus:outline-none focus:border-cyan-600"
                                      />
                                    </td>
                                    <td className="py-1 px-2.5 text-right">
                                      <button
                                        type="button"
                                        onClick={() => handleDeleteHydrographRow(idx)}
                                        className="p-1 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                                        title="Bu noktayı sil"
                                      >
                                        <Trash2 size={13} />
                                      </button>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>

                        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-2.5 flex flex-col justify-between gap-2 min-h-0">
                          <div className="space-y-1 flex-1 flex flex-col min-h-0">
                            <span className="text-[11px] font-bold text-slate-800 block">
                              Excel / Metinden Toplu Yapıştır
                            </span>
                            <p className="text-[10px] text-slate-500 leading-tight">
                              Excel'den iki sütun (Saat ve Debi) kopyalayıp doğrudan aşağıya yapıştırabilirsiniz.
                            </p>
                            <textarea
                              value={hydroPasteText}
                              onChange={(e) => setHydroPasteText(e.target.value)}
                              placeholder={"0\t15\n2\t65\n4\t180\n8\t90\n12\t20"}
                              className="flex-1 w-full bg-slate-50 border border-slate-300 rounded-lg p-2 text-xs font-mono tabular-nums text-slate-800 focus:outline-none focus:border-cyan-600 resize-none"
                            />
                            {hydroPasteError && (
                              <p className="text-[10px] text-red-700 font-semibold">{hydroPasteError}</p>
                            )}
                          </div>
                          <div className="flex items-center justify-between gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={downloadHydrographTemplate}
                              className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                            >
                              <Download size={12} />
                              <span>Şablon (.xlsx)</span>
                            </button>
                            <button
                              type="button"
                              onClick={handleApplyHydrographPaste}
                              disabled={!hydroPasteText.trim()}
                              className="px-3 py-1.5 bg-cyan-700 hover:bg-cyan-800 disabled:bg-slate-300 text-white rounded-lg text-[11px] font-bold cursor-pointer"
                            >
                              Verileri Tabloya Aktar
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Structure Edit Modal */}
      {isStructureModalOpen && editingStructure && (
        <div className="fixed inset-0 z-[1300] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-300 shadow-2xl w-full max-w-lg overflow-hidden flex flex-col max-h-[90vh]">
            <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="p-1.5 bg-cyan-100 text-cyan-800 rounded-lg">
                  <LayersIcon size={16} />
                </div>
                <h4 className="text-sm font-bold text-slate-900">
                  Sanat Yapısı Parametreleri ({editingStructure.type === 'bridge' ? 'Köprü' : 'Menfez'})
                </h4>
              </div>
              <button
                onClick={() => {
                  setIsStructureModalOpen(false);
                  setEditingStructure(null);
                }}
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <div className="p-4 space-y-3.5 overflow-y-auto custom-scrollbar flex-1 text-xs">
              {/* Form fields: Name, Type */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-slate-700 block mb-1">Yapı Adı / Kodu:</label>
                  <input
                    type="text"
                    value={editingStructure.name}
                    onChange={(e) => setEditingStructure({ ...editingStructure, name: e.target.value })}
                    className="w-full bg-white border border-slate-300 rounded-xl px-2.5 py-1.5 font-bold text-slate-800"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-700 block mb-1">Yapı Tipi:</label>
                  <select
                    value={editingStructure.type}
                    onChange={(e) => setEditingStructure({ ...editingStructure, type: e.target.value as StructureType })}
                    className="w-full bg-white border border-slate-300 rounded-xl px-2.5 py-1.5 font-bold text-slate-800 cursor-pointer"
                  >
                    <option value="bridge">Köprü (Açık Tabliyeli)</option>
                    <option value="box_culvert">Kutu Menfez (Box Culvert)</option>
                    <option value="pipe_culvert">Boru Menfez (Pipe)</option>
                  </select>
                </div>
              </div>

              {/* Konum & İstasyon Belirleme Paneli */}
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-bold text-slate-900 flex items-center gap-1.5">
                    <Compass size={14} className="text-cyan-700" />
                    Konum ve Enkesit Hizalama
                  </label>
                  {editingStructure.coordinates && (
                    <span className="text-[10px] text-slate-500 font-mono bg-white px-2 py-0.5 rounded-md border border-slate-200">
                      [{editingStructure.coordinates[0].toFixed(5)}, {editingStructure.coordinates[1].toFixed(5)}]
                    </span>
                  )}
                </div>

                {/* Option A: Select from Existing Sections Dropdown */}
                {sections.length > 0 && (
                  <div>
                    <label className="text-[10px] font-bold text-slate-600 block mb-1">
                      Mevcut Enkesitlerden Seç (Otomatik Kot ve Koordinat):
                    </label>
                    <select
                      value={
                        sections.reduce((prev, curr) => 
                          Math.abs(curr.station - editingStructure.station) < Math.abs(prev.station - editingStructure.station) ? curr : prev
                        , sections[0])?.station
                      }
                      onChange={(e) => {
                        const selectedSt = Number(e.target.value);
                        const foundSec = sections.find(s => Math.abs(s.station - selectedSt) < 1);
                        if (foundSec) {
                          const bed = Number(getChannelBedElevation(foundSec).toFixed(2));
                          const diff = editingStructure.lowChordElevation - editingStructure.invertElevation;
                          const newLow = Number((bed + (diff > 0.5 ? diff : (editingStructure.type === 'bridge' ? 3.0 : 2.0))).toFixed(2));
                          const roadDiff = editingStructure.roadElevation - editingStructure.lowChordElevation;
                          const newRoad = Number((newLow + (roadDiff > 0.3 ? roadDiff : 1.0)).toFixed(2));

                          setEditingStructure({
                            ...editingStructure,
                            station: Math.round(foundSec.station),
                            coordinates: foundSec.centerCoord || editingStructure.coordinates,
                            invertElevation: bed,
                            lowChordElevation: newLow,
                            roadElevation: newRoad
                          });
                        }
                      }}
                      className="w-full bg-white border border-slate-300 rounded-xl px-2.5 py-1.5 font-bold text-slate-800 cursor-pointer shadow-2xs text-[11px]"
                    >
                      {sections.map((sec, idx) => (
                        <option key={idx} value={sec.station}>
                          Kesit #{idx + 1} — Km {(sec.station / 1000).toFixed(3)} ({sec.station.toFixed(0)} m) | Kanal Tabanı: {getChannelBedElevation(sec).toFixed(2)} m
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Option B: Manual Station Meter & Option C: Interactive Map Picker */}
                <div className="grid grid-cols-2 gap-2.5 pt-0.5">
                  <div>
                    <label className="text-[10px] font-bold text-slate-600 block mb-1">
                      İstasyon Metrajı (Metre):
                    </label>
                    <div className="relative">
                      <input
                        type="number"
                        value={editingStructure.station}
                        onChange={(e) => {
                          const st = Number(e.target.value);
                          const nearestSec = sections.find(s => Math.abs(s.station - st) < 60);
                          setEditingStructure({
                            ...editingStructure,
                            station: st,
                            coordinates: nearestSec?.centerCoord || editingStructure.coordinates
                          });
                        }}
                        className="w-full bg-white border border-slate-300 rounded-xl px-2.5 py-1.5 font-bold text-slate-800 text-[11px]"
                        placeholder="Örn: 250"
                      />
                      <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] text-slate-400 font-bold">m</span>
                    </div>
                  </div>

                  <div>
                    <label className="text-[10px] font-bold text-slate-600 block mb-1">
                      Harita Üzerinden Seçim:
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setVectorDrawMode('none');
                        setDraftDrawCoords([]);
                        setRightPanelTab('map');
                        setMapDimension('2d');
                        setIsSelectingLocationOnMap(true);
                        setIsStructureModalOpen(false);
                      }}
                      className="w-full py-1.5 px-2 bg-cyan-700 hover:bg-cyan-800 text-white rounded-xl font-bold text-[11px] flex items-center justify-center gap-1.5 transition-all shadow-2xs cursor-pointer h-[32px]"
                      title="Harita üzerinden tıklayarak konum seç"
                    >
                      <Compass size={13} />
                      <span>Haritada Tıkla ve Seç</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Invert, Low Chord, Road Elevations */}
              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="text-[10px] font-bold text-slate-700 block mb-1">Taban Kotu (m):</label>
                  <input
                    type="number"
                    step="0.1"
                    value={editingStructure.invertElevation}
                    onChange={(e) => setEditingStructure({ ...editingStructure, invertElevation: Number(e.target.value) })}
                    className="w-full bg-white border border-slate-300 rounded-xl px-2 py-1 font-bold text-slate-800"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-bold text-slate-700 block mb-1">Kiriş Alt / Tavan (m):</label>
                  <input
                    type="number"
                    step="0.1"
                    value={editingStructure.lowChordElevation}
                    onChange={(e) => setEditingStructure({ ...editingStructure, lowChordElevation: Number(e.target.value) })}
                    className="w-full bg-white border border-slate-300 rounded-xl px-2 py-1 font-bold text-slate-800"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-bold text-slate-700 block mb-1">Tabliye / Yol (m):</label>
                  <input
                    type="number"
                    step="0.1"
                    value={editingStructure.roadElevation}
                    onChange={(e) => setEditingStructure({ ...editingStructure, roadElevation: Number(e.target.value) })}
                    className="w-full bg-white border border-slate-300 rounded-xl px-2 py-1 font-bold text-slate-800"
                  />
                </div>
              </div>

              {/* Opening Width & Pier Count */}
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-[10px] font-bold text-slate-700 block mb-1">Net Açıklık (m):</label>
                  <input
                    type="number"
                    step="0.5"
                    min="1"
                    value={editingStructure.openingWidth}
                    onChange={(e) => setEditingStructure({ ...editingStructure, openingWidth: Number(e.target.value) })}
                    className="w-full bg-white border border-slate-300 rounded-xl px-2 py-1 font-bold text-slate-800"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-bold text-slate-700 block mb-1">Ayak Sayısı (Piers):</label>
                  <input
                    type="number"
                    min="0"
                    max="10"
                    value={editingStructure.pierCount}
                    onChange={(e) => setEditingStructure({ ...editingStructure, pierCount: Number(e.target.value) })}
                    className="w-full bg-white border border-slate-300 rounded-xl px-2 py-1 font-bold text-slate-800"
                  />
                </div>
              </div>

              {/* Coefficients */}
              <div className="grid grid-cols-2 gap-2.5 pt-1 border-t border-slate-200">
                <div>
                  <label className="text-[10px] font-bold text-slate-600 block mb-1">Orifis / Basınç Katsayısı (Cd):</label>
                  <input
                    type="number"
                    step="0.05"
                    value={editingStructure.orificeCoefficient}
                    onChange={(e) => setEditingStructure({ ...editingStructure, orificeCoefficient: Number(e.target.value) })}
                    className="w-full bg-white border border-slate-300 rounded-xl px-2 py-1 font-bold text-slate-700"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-bold text-slate-600 block mb-1">Savak / Aşma Katsayısı (Cw):</label>
                  <input
                    type="number"
                    step="0.1"
                    value={editingStructure.weirCoefficient}
                    onChange={(e) => setEditingStructure({ ...editingStructure, weirCoefficient: Number(e.target.value) })}
                    className="w-full bg-white border border-slate-300 rounded-xl px-2 py-1 font-bold text-slate-700"
                  />
                </div>
              </div>
            </div>

            <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                onClick={() => {
                  setIsStructureModalOpen(false);
                  setEditingStructure(null);
                }}
                className="px-3 py-1.5 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-100 font-bold text-xs cursor-pointer"
              >
                İptal
              </button>
              <button
                onClick={() => handleSaveStructure(editingStructure)}
                className="px-4 py-1.5 rounded-xl bg-cyan-700 hover:bg-cyan-800 text-white font-bold text-xs shadow-sm flex items-center gap-1.5 cursor-pointer"
              >
                <Check size={14} />
                Değişiklikleri Kaydet
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Manning Pürüzlülük Kütüphanesi Modalı */}
      <ManningLibraryModal
        isOpen={isManningModalOpen}
        onClose={() => setIsManningModalOpen(false)}
        onApply={(nLob, nMain, nRob) => {
          setManningLOB(nLob);
          setManningMain(nMain);
          setManningROB(nRob);
        }}
        currentLOB={manningLOB}
        currentMain={manningMain}
        currentROB={manningROB}
      />

      {/* Enkesit Yönetim & Silme Modalı */}
      <CrossSectionManagerModal
        isOpen={isSectionManagerModalOpen}
        onClose={() => setIsSectionManagerModalOpen(false)}
        sections={sections}
        deletedSections={deletedSectionsList}
        selectedSectionIdx={selectedSectionIdx}
        onSelectSection={(idx) => setSelectedSectionIdx(idx)}
        onDeleteSection={(station) => handleDeleteSection(station)}
        onBulkDeleteSections={(stations) => handleBulkDeleteSections(stations)}
        onRestoreSection={(station) => handleRestoreSection(station)}
        onRestoreAll={handleRestoreAllDeletedSections}
        onUpdateBankTops={handleUpdateSectionBankTops}
        globalManning={{ nLOB: manningLOB, nMain: manningMain, nROB: manningROB }}
        onUpdateSectionManning={handleUpdateSectionManning}
        onExportJson={handleExportCrossSectionsJSON}
        onImportJson={handleImportCrossSectionsJSON}
      />

      {/* Otomatik Akım Hidrografı (Copernicus GloFAS v4) Modalı */}
      <HydrographSourceModal
        isOpen={isHydrographSourceModalOpen}
        onClose={() => setIsHydrographSourceModalOpen(false)}
        sourceCoord={hydrographSourcePoint}
        onChangeSourceCoord={(next) => setHydrographSourcePoint(next)}
        onStartMapPick={() => {
          setVectorDrawMode('none');
          setDraftDrawCoords([]);
          setIsHydrographSourceModalOpen(false);
          setRightPanelTab('map');
          setMapDimension('2d');
          setMobileTab('preview');
          setReturnToHydrographModalOnPick(true);
          setIsSelectingHydrographLocationOnMap(true);
          setIsFileOpened(true);
        }}
        centerlineCoords={centerlineCoords}
        onApplyHydrograph={(points, label) => {
          setFlowMode('hydrograph');
          applyHydrographPoints(points, label);
          setRightPanelTab('hydrograph');
          setMobileTab('preview');
        }}
      />

      {/* İnternetten Açık Erişimli DEM Aktarım Modalı */}
      <DemSourceModal
        isOpen={isDemSourceModalOpen}
        onClose={() => setIsDemSourceModalOpen(false)}
        moduleTitle="Hidrodinamik Taşkın Analizi"
        currentCrs={selectedCRS}
        vectors={{
          areaRings: studyAreaKml?.polygons,
          riverCoords: centerlineCoords,
          sourceCoord: hydrographSourcePoint
            ? [hydrographSourcePoint.lat, hydrographSourcePoint.lon]
            : null,
        }}
        onApplyDem={(file, crs) => {
          setSelectedCRS(crs);
          setDemFile(file);
          setIsFileOpened(true);
        }}
      />

      {/* Dinamik ZIP Dışarı Aktarma Şablonu Modalı */}
      <ExportTemplateModal
        isOpen={isZipModalOpen}
        onClose={() => setIsZipModalOpen(false)}
        snapshot={zipSnapshot}
      />

    </div>
  );
};

export default OneDAnalysis;

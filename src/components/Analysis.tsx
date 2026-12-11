import React, { useState } from 'react';
import { motion } from 'motion/react';
import { 
  BarChart3, 
  Droplets, 
  FileText, 
  Globe, 
  MapPin, 
  Map as MapIcon, 
  Download, 
  RefreshCw, 
  Info,
  Play,
  Layers as LayersIcon,
  ArrowLeft,
  CheckCircle2,
  Sliders,
  Check,
  Compass,
  Layers,
  ChevronDown,
  Eye,
  FileCode,
  Mountain,
  Box,
  Lock,
  Crosshair,
  Trash2,
  Waves,
  PenTool,
  FileArchive
} from 'lucide-react';
import { MapContainer, TileLayer, ImageOverlay, Polyline, CircleMarker, Polygon, Tooltip, Popup } from 'react-leaflet';
import proj4 from 'proj4';
import { MapAutoCenter, MapClickHandler } from './MapHelpers';
import { VectorDrawLayer, VectorDrawMode, VectorDrawToolbar } from './VectorDrawLayer';
import { computePolygonAreaM2, computePolylineLengthM, formatDistanceMeters } from '../utils/kmlDrawing';
import Terrain3DView from './Terrain3DView';
import DemSourceModal from './DemSourceModal';
import { ED50_TM3_CODES } from '../utils/crsList';

interface AnalysisProps {
  currentStep: number;
  setCurrentStep: (step: number) => void;
  dem: any;
  setDem: (dem: any) => void;
  params: any;
  setParams: (params: any) => void;
  coords: any;
  setCoords: (coords: any) => void;
  selectedCRS: any;
  setSelectedCRS: (crs: any) => void;
  isSimulating: boolean;
  setIsSimulating: (isSimulating: boolean) => void;
  progress: number;
  setProgress: (progress: number) => void;
  waterDepth: any;
  setWaterDepth: (waterDepth: any) => void;
  connectedFloodMask?: Uint8Array | null;
  outflowType: string;
  setOutflowType: (type: 'free' | 'normal') => void;
  showStats: boolean;
  setShowStats: (show: boolean) => void;
  simMethod: 'hydraulic' | 'bathtub' | null;
  setSimMethod: (method: 'hydraulic' | 'bathtub' | null) => void;
  bathtubLevel: number;
  setBathtubLevel: (level: number) => void;
  waterLevelMode?: 'increase' | 'targetElev';
  setWaterLevelMode?: (mode: 'increase' | 'targetElev') => void;
  targetWaterElevation?: number | null;
  setTargetWaterElevation?: (elev: number | null) => void;
  flowThreshold: number;
  setFlowThreshold: (threshold: number) => void;
  floodImage: string | null;
  setFloodImage: (image: string | null) => void;
  elevationImage: string | null;
  setElevationImage: (image: string | null) => void;
  reliefImage: string | null;
  streamImage: string | null;
  setStreamImage: (image: string | null) => void;
  viewMode: 'height' | 'slope' | 'flow';
  setViewMode: (mode: 'height' | 'slope' | 'flow') => void;
  flowAcc: any;
  setFlowAcc: (flowAcc: any) => void;
  riverKml: any;
  setRiverKml: (riverKml: any) => void;
  sourceKmlName: string | null;
  setSourceKmlName: (name: string | null) => void;
  sourceWgs: [number, number] | null;
  setSourceWgs: (wgs: [number, number] | null) => void;
  sourceElevation?: number | null;
  areaKml: any;
  setAreaKml: (areaKml: any) => void;
  areaMask: any;
  setAreaMask: (areaMask: any) => void;
  stats: any;
  wgs84Bounds: any;
  demBoundaryWgs?: number[][][];
  startSimulation: () => void;
  handleKmlUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  handleSourceKmlUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  handleAreaKmlUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  handleMapClick: (lat: number, lon: number) => void;
  exportToKml: () => void;
  handleDemUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  loadDemFile?: (file: File) => Promise<void>;
  demFileName?: string | null;
  CRS_LIST: any[];
  MANNING_PRESETS: any[];
  workerRef: React.MutableRefObject<Worker | null>;
  isDemLoading?: boolean;
  demUploadProgress?: number;
  demLoadingStatus?: string;
  onOpenZipExport?: () => void;
}

const BASEMAP_OPTIONS = [
  { id: 'hybrid', label: 'Uydu Hibrit (Google)', url: 'https://mt1.google.com/vt/lyrs=y&hl=tr&gl=TR&x={x}&y={y}&z={z}', attribution: '&copy; Google Maps' },
  { id: 'satellite', label: 'Uydu Saf (Google)', url: 'https://mt1.google.com/vt/lyrs=s&hl=tr&gl=TR&x={x}&y={y}&z={z}', attribution: '&copy; Google Maps' },
  { id: 'esri', label: 'Esri World Imagery', url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', attribution: '&copy; Esri' },
  { id: 'topo', label: 'Topografik (OpenTopo)', url: 'https://{s}.tile.opentopomap.org/{z}/{y}/{x}.png', attribution: '&copy; OpenTopoMap' },
  { id: 'street', label: 'Standart Sokak (OSM)', url: 'https://{s}.tile.openstreetmap.org/{z}/{y}/{x}.png', attribution: '&copy; OpenStreetMap' }
];

const Analysis: React.FC<AnalysisProps> = (props) => {
  const {
    currentStep, setCurrentStep, dem, params, coords, selectedCRS, setSelectedCRS,
    isSimulating, progress, bathtubLevel, setBathtubLevel, floodImage,
    waterLevelMode: propWaterLevelMode, setWaterLevelMode: propSetWaterLevelMode,
    targetWaterElevation: propTargetWaterElevation, setTargetWaterElevation: propSetTargetWaterElevation,
    elevationImage, reliefImage, riverKml, setRiverKml, sourceKmlName, setSourceKmlName,
    sourceWgs, setSourceWgs, sourceElevation: propElevation, areaKml, setAreaKml, setAreaMask, stats, wgs84Bounds, demBoundaryWgs, startSimulation, handleKmlUpload, handleSourceKmlUpload,
    handleAreaKmlUpload, handleMapClick, exportToKml, handleDemUpload, loadDemFile, demFileName, CRS_LIST,
    setShowStats, isDemLoading = false, demUploadProgress = 0, demLoadingStatus = '',
    onOpenZipExport
  } = props;

  const [localWaterLevelMode, setLocalWaterLevelMode] = useState<'increase' | 'targetElev'>('increase');
  const waterLevelMode = propWaterLevelMode ?? localWaterLevelMode;
  const setWaterLevelMode = propSetWaterLevelMode ?? setLocalWaterLevelMode;

  const [localTargetWaterElevation, setLocalTargetWaterElevation] = useState<number | null>(null);
  const targetWaterElevation = propTargetWaterElevation !== undefined ? propTargetWaterElevation : localTargetWaterElevation;
  const setTargetWaterElevation = propSetTargetWaterElevation ?? setLocalTargetWaterElevation;

  const [activeBasemap, setActiveBasemap] = useState<string>('hybrid');
  const [showBasemapMenu, setShowBasemapMenu] = useState<boolean>(false);
  const [mobileTab, setMobileTab] = useState<'controls' | 'map'>('controls');
  const [isFileOpened, setIsFileOpened] = useState<boolean>(false);
  const [mapDimension, setMapDimension] = useState<'2d' | '3d'>('2d');
  const [isPickingSourceOnMap, setIsPickingSourceOnMap] = useState<boolean>(false);
  const [vectorDrawMode, setVectorDrawMode] = useState<VectorDrawMode>('none');
  const [draftDrawCoords, setDraftDrawCoords] = useState<[number, number][]>([]);
  const [isDemSourceModalOpen, setIsDemSourceModalOpen] = useState<boolean>(false);

  const hasAnyKml = Boolean(areaKml || riverKml || sourceWgs);

  const handleToggleDrawMode = (target: 'area' | 'river') => {
    if (vectorDrawMode === target) {
      setVectorDrawMode('none');
      setDraftDrawCoords([]);
      return;
    }
    setIsPickingSourceOnMap(false);
    setVectorDrawMode(target);
    setDraftDrawCoords([]);
    setMapDimension('2d');
    setIsFileOpened(true);
    setMobileTab('map');
  };

  const handleCompleteVectorDraw = () => {
    if (vectorDrawMode === 'area' && draftDrawCoords.length >= 3) {
      setAreaKml({ name: 'Haritadan Çizilen İnceleme Alanı', coords: draftDrawCoords });
      setVectorDrawMode('none');
      setDraftDrawCoords([]);
    } else if (vectorDrawMode === 'river' && draftDrawCoords.length >= 2) {
      setRiverKml({ name: 'Haritadan Çizilen Dere Ekseni', coords: draftDrawCoords });
      setVectorDrawMode('none');
      setDraftDrawCoords([]);
    }
  };

  const drawMetricText = React.useMemo(() => {
    if (vectorDrawMode === 'area' && draftDrawCoords.length >= 3) {
      const ha = computePolygonAreaM2(draftDrawCoords) / 10000;
      return `${ha.toFixed(2)} ha`;
    }
    if (vectorDrawMode === 'river' && draftDrawCoords.length >= 2) {
      return formatDistanceMeters(computePolylineLengthM(draftDrawCoords));
    }
    return '';
  }, [vectorDrawMode, draftDrawCoords]);

  const kmlBounds = React.useMemo<[[number, number], [number, number]] | null>(() => {
    const pts: [number, number][] = [];
    if (areaKml?.coords?.length) pts.push(...areaKml.coords);
    if (riverKml?.coords?.length) pts.push(...riverKml.coords);
    if (pts.length === 0 && sourceWgs) pts.push(sourceWgs);
    if (pts.length === 0) return null;

    let minLat = Infinity, maxLat = -Infinity;
    let minLon = Infinity, maxLon = -Infinity;
    for (const [lat, lon] of pts) {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    }
    const padLat = Math.max(0.002, (maxLat - minLat) * 0.12);
    const padLon = Math.max(0.002, (maxLon - minLon) * 0.12);
    return [
      [minLat - padLat, minLon - padLon],
      [maxLat + padLat, maxLon + padLon],
    ];
  }, [areaKml, riverKml, sourceWgs]);

  const effectiveMapBounds = wgs84Bounds || kmlBounds;
  const showInteractiveMap = isFileOpened || hasAnyKml || isPickingSourceOnMap || vectorDrawMode !== 'none';

  // Directly use provided elevation or dynamically sample from DEM
  const sourceElevation = React.useMemo<number | null>(() => {
    if (propElevation !== undefined && propElevation !== null) {
      return propElevation;
    }
    if (!dem || !dem.data || !sourceWgs) return null;
    try {
      const [lat, lon] = sourceWgs;
      const crsDef = selectedCRS?.def || '+proj=longlat +datum=WGS84 +no_defs';
      const projected = proj4('EPSG:4326', crsDef, [lon, lat]);
      const x = Math.floor((projected[0] - dem.xll) / dem.cellSize);
      const y = Math.floor(dem.height - (projected[1] - dem.yll) / dem.cellSize);
      if (x >= 0 && x < dem.width && y >= 0 && y < dem.height) {
        const val = dem.data[y * dem.width + x];
        if (!isNaN(val) && val > -9000 && val < 90000) {
          return Number(val.toFixed(2));
        }
      }
    } catch (e) {
      console.error("Analysis source elevation sample error:", e);
    }
    return null;
  }, [propElevation, dem, sourceWgs, selectedCRS]);

  // Currently active target elevation / water surface elevation
  const activeTargetElev = targetWaterElevation !== null 
    ? targetWaterElevation 
    : (sourceElevation !== null ? Number((sourceElevation + bathtubLevel).toFixed(2)) : null);

  const currentWse = waterLevelMode === 'targetElev' && activeTargetElev !== null
    ? activeTargetElev
    : (sourceElevation !== null ? Number((sourceElevation + bathtubLevel).toFixed(2)) : null);

  const effectiveDeltaH = sourceElevation !== null && currentWse !== null
    ? Math.max(0, Number((currentWse - sourceElevation).toFixed(2)))
    : bathtubLevel;

  const currentBasemap = BASEMAP_OPTIONS.find(b => b.id === activeBasemap) || BASEMAP_OPTIONS[0];

  const handleStartAnalysis = () => {
    if (!dem) {
      alert("Lütfen önce bir DEM (Topografya) dosyası yükleyin.");
      return;
    }
    startSimulation();
    setCurrentStep(5);
    setMobileTab('map');
  };

  const isResultPage = currentStep === 5;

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
                <h2 className="text-xs sm:text-sm font-bold text-slate-900">Taşkın Simülasyonu Sonuçları</h2>
                <p className="text-[10px] text-slate-600 hidden sm:block">Hidrolojik yükseklik modeli ve vektör sınırları üzerinde elde edilen veriler</p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {onOpenZipExport && (
                <button
                  type="button"
                  onClick={onOpenZipExport}
                  className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs shadow-sm transition-all flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <FileArchive size={14} />
                  <span>ZIP Arşivi İndir</span>
                </button>
              )}

              <button
                type="button"
                onClick={exportToKml}
                title="Çalışma alanı, dere ekseni, kaynak noktası, riskli alan ve taşkın sınırlarını tek birleştirilmiş KML dosyasında indir"
                className="px-3 py-1.5 rounded-xl bg-cyan-700 hover:bg-cyan-800 text-white font-bold text-xs shadow-sm transition-all flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download size={14} />
                <span>Birleştirilmiş KML İndir</span>
              </button>

              <button 
                onClick={() => {
                  setCurrentStep(1);
                  setMobileTab('controls');
                }} 
                className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs border border-slate-300 transition-all flex items-center gap-1.5 shadow-sm shrink-0 cursor-pointer"
              >
                <ArrowLeft size={14} />
                <span>Düzenle</span>
              </button>
            </div>
          </div>

          {/* Mobile Tab Navigation for Results (< lg screen width) */}
          <div className="flex lg:hidden bg-white border border-slate-300 rounded-xl p-1 shrink-0 shadow-sm">
            <button
              onClick={() => setMobileTab('controls')}
              className={`flex-1 py-1.5 text-xs font-bold rounded-lg flex items-center justify-center gap-1.5 transition-all ${
                mobileTab === 'controls' ? 'bg-cyan-700 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <BarChart3 size={13} />
              <span>Analiz Özeti & İndir</span>
            </button>
            <button
              onClick={() => setMobileTab('map')}
              className={`flex-1 py-1.5 text-xs font-bold rounded-lg flex items-center justify-center gap-1.5 transition-all ${
                mobileTab === 'map' ? 'bg-cyan-700 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <MapIcon size={13} />
              <span>Taşkın Haritası</span>
            </button>
          </div>

          {/* Results Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 sm:gap-4 h-full min-h-0 flex-1">
            
            {/* Map Viewer */}
            <div className={`lg:col-span-9 bg-white rounded-2xl p-2 sm:p-2.5 border border-slate-300 shadow-sm relative overflow-hidden flex flex-col h-full min-h-0 ${
              mobileTab === 'map' ? 'flex' : 'hidden lg:flex'
            }`}>
              {isSimulating && (
                <div className="absolute inset-0 z-[1300] bg-slate-950/85 backdrop-blur-md flex flex-col items-center justify-center p-6 text-center space-y-4">
                  <div className="p-4 bg-cyan-500/20 text-cyan-400 rounded-full">
                    <RefreshCw size={36} className="animate-spin" />
                  </div>
                  <div>
                    <h3 className="text-lg font-bold text-white">Simülasyon Hesaplanıyor...</h3>
                    <p className="text-slate-400 text-xs mt-1">Hidrolojik matris üzerinde taşkın çözümleniyor</p>
                  </div>
                  <div className="w-64 bg-slate-800 rounded-full h-2.5 overflow-hidden border border-white/10">
                    <div 
                      className="bg-gradient-to-r from-cyan-500 via-blue-500 to-emerald-400 h-full transition-all duration-200"
                      style={{ width: `${progress}%` }}
                    />
                  </div>
                  <span className="text-xs font-mono font-bold text-cyan-300">%{Math.round(progress)}</span>
                </div>
              )}

              {mapDimension === '3d' && dem ? (
                <div className="flex-1 w-full h-full min-h-0 rounded-xl overflow-hidden relative">
                  <Terrain3DView
                    title="Statik Taşkın Analizi · 3B DEM"
                    mode="static"
                    crsDef={selectedCRS?.def || '+proj=longlat +datum=WGS84 +no_defs'}
                    staticDem={dem}
                    waterDepth={props.waterDepth}
                    connectedFloodMask={props.connectedFloodMask}
                    sourceWgs={sourceWgs}
                    sourceElevation={sourceElevation}
                    staticWse={currentWse}
                    staticRiverCoords={riverKml?.coords}
                    staticAreaCoords={areaKml?.coords}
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
                </div>
              ) : (
                <>
                  {/* 2B/3B Switch & Basemap Picker Overlay */}
                  <div className="absolute top-4 right-4 z-[1100] flex items-center gap-2">
                    {dem && (
                      <div className="flex items-center bg-slate-900/95 border border-slate-700 rounded-xl p-0.5 shadow-xl">
                        <button
                          type="button"
                          onClick={() => setMapDimension('2d')}
                          className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold bg-cyan-700 text-white cursor-pointer whitespace-nowrap"
                        >
                          <MapIcon size={13} />
                          <span>2B Harita</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setShowBasemapMenu(false);
                            setMapDimension('3d');
                          }}
                          className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold text-slate-300 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
                          title="DEM ve statik taşkın kütlesini aynı ekranda 3 boyutlu incele"
                        >
                          <Box size={13} />
                          <span>3B Arazi</span>
                        </button>
                      </div>
                    )}

                    <div className="relative">
                      <button
                        onClick={() => setShowBasemapMenu(!showBasemapMenu)}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-900/95 hover:bg-slate-900 text-white border border-slate-700 shadow-xl backdrop-blur-md transition-all cursor-pointer whitespace-nowrap"
                      >
                        <Layers size={14} className="text-cyan-400" />
                        <span>{currentBasemap.label}</span>
                      </button>

                      {showBasemapMenu && (
                        <div className="absolute right-0 mt-2 w-56 bg-slate-900/95 border border-slate-700 rounded-2xl p-2 shadow-2xl backdrop-blur-xl z-[1200] space-y-1">
                          <div className="px-2 py-1 text-[10px] font-bold text-slate-400 uppercase tracking-wider">Altlık Harita Katmanı</div>
                          {BASEMAP_OPTIONS.map((bm) => (
                            <button
                              key={bm.id}
                              onClick={() => {
                                setActiveBasemap(bm.id);
                                setShowBasemapMenu(false);
                              }}
                              className={`w-full text-left px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center justify-between transition-all cursor-pointer ${
                                activeBasemap === bm.id
                                  ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 font-bold'
                                  : 'text-slate-300 hover:bg-white/10'
                              }`}
                            >
                              <span>{bm.label}</span>
                              {activeBasemap === bm.id && <Check size={14} className="text-cyan-400" />}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex-1 w-full h-full min-h-0 rounded-xl overflow-hidden relative z-0 isolate">
                    <MapContainer 
                      center={[coords.lat, coords.lon]} 
                      zoom={13} 
                      maxZoom={24}
                      className="w-full h-full"
                    >
                  <TileLayer
                    key={currentBasemap.id}
                    url={currentBasemap.url}
                    attribution={currentBasemap.attribution}
                    maxZoom={24}
                    maxNativeZoom={20}
                  />
                  {reliefImage && wgs84Bounds && (
                    <ImageOverlay
                      url={reliefImage}
                      bounds={wgs84Bounds}
                      opacity={0.6}
                    />
                  )}
                  {floodImage && wgs84Bounds && (
                    <ImageOverlay
                      url={floodImage}
                      bounds={wgs84Bounds}
                      opacity={0.85}
                    />
                  )}
                  {riverKml && <Polyline positions={riverKml.coords} color="#3b82f6" weight={4} opacity={0.8} />}
                  {areaKml ? (
                    <Polygon positions={areaKml.coords} color="#10b981" weight={2.5} fillOpacity={0.25} />
                  ) : demBoundaryWgs && demBoundaryWgs.length > 0 ? (
                    demBoundaryWgs.map((loop, idx) => (
                      <Polygon key={idx} positions={loop.map(([lon, lat]) => [lat, lon])} color="#10b981" weight={2.5} fillOpacity={0.2} />
                    ))
                  ) : null}
                  {sourceWgs && (
                    <CircleMarker 
                      center={sourceWgs} 
                      radius={9} 
                      fillColor="#06b6d4" 
                      color="#ffffff" 
                      weight={2.5} 
                      fillOpacity={0.95} 
                    >
                      <Tooltip 
                        permanent 
                        direction="top" 
                        offset={[0, -12]}
                        className="!bg-slate-900/95 !text-white !border !border-cyan-500/50 !rounded-lg !px-2.5 !py-1 !shadow-xl !text-xs !font-sans pointer-events-none"
                      >
                        <div className="flex flex-col items-center gap-0.5 whitespace-nowrap">
                          <span className="font-bold text-cyan-300 flex items-center gap-1 text-[11px]">
                            <MapPin size={11} className="text-cyan-400" />
                            Kaynak Nokta
                          </span>
                          <span className="font-mono text-[11px] text-amber-300 font-semibold bg-amber-950/70 px-1.5 py-0.5 rounded border border-amber-500/40">
                            Kot: {sourceElevation !== null ? `${sourceElevation.toFixed(2)} m` : 'Hesaplanıyor...'}
                          </span>
                        </div>
                      </Tooltip>
                      <Popup>
                        <div className="p-2 space-y-1.5 min-w-[190px] text-xs">
                          <div className="font-bold text-slate-900 flex items-center gap-1 border-b border-slate-200 pb-1">
                            <MapPin size={13} className="text-cyan-600" />
                            Kaynak Noktası
                          </div>
                          <div className="text-slate-600 space-y-0.5 text-[11px]">
                            <div><strong>Enlem:</strong> {sourceWgs[0].toFixed(6)}°</div>
                            <div><strong>Boylam:</strong> {sourceWgs[1].toFixed(6)}°</div>
                            <div className="text-cyan-800 font-bold mt-1 pt-1 border-t border-slate-100 flex items-center gap-1">
                              <Mountain size={12} className="text-cyan-600" />
                              <span>Zemin Kotu: {sourceElevation !== null ? `${sourceElevation.toFixed(2)} m` : '-'}</span>
                            </div>
                            <div className="text-blue-700 font-bold text-[11px]">
                              Statik Su Kotu (WSE): {currentWse !== null ? `${currentWse.toFixed(2)} m` : '-'}
                              {waterLevelMode === 'targetElev' && (
                                <span className="ml-1 text-[10px] text-cyan-700">(Hedef Kota Kadar)</span>
                              )}
                            </div>
                          </div>
                        </div>
                      </Popup>
                    </CircleMarker>
                  )}
                  {wgs84Bounds && <MapAutoCenter bounds={wgs84Bounds} />}
                </MapContainer>
              </div>

              {/* Map Legend Overlay */}
              <div className="absolute bottom-4 left-4 right-4 z-[1100] bg-slate-900/90 backdrop-blur-md px-3.5 py-2 rounded-xl text-[11px] text-slate-200 border border-slate-700 shadow-xl flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-blue-500 border border-blue-300 inline-block"></span>
                    <span className="text-slate-200 font-medium">Taşkın Alanı</span>
                  </div>
                  {areaKml && (
                    <div className="flex items-center gap-1.5 border-l border-slate-700 pl-2.5">
                      <span className="w-2.5 h-2.5 rounded-full bg-red-500 border border-red-300 inline-block animate-pulse"></span>
                      <span className="text-red-300 font-bold">Riskli Alan</span>
                    </div>
                  )}
                  {areaKml && (
                    <div className="flex items-center gap-1.5 border-l border-slate-700 pl-2.5">
                      <span className="w-2.5 h-2.5 rounded-sm border-2 border-emerald-400 bg-emerald-500/30 inline-block"></span>
                      <span className="text-emerald-300 font-medium">İnceleme Sınırı</span>
                    </div>
                  )}
                </div>

                {sourceWgs && (
                  <div className="flex flex-wrap items-center gap-2 text-[10px]">
                    <span className="text-slate-300 font-mono">
                      <strong className="text-emerald-400 font-sans">Kaynak:</strong> {sourceWgs[0].toFixed(5)}°, {sourceWgs[1].toFixed(5)}°
                    </span>
                    <span className="text-slate-600">|</span>
                    <span className="flex items-center gap-1 bg-cyan-950/80 text-cyan-300 px-2 py-0.5 rounded-lg border border-cyan-500/40 font-mono">
                      <Mountain size={11} className="text-cyan-400" />
                      <strong>Z₀:</strong> <span className="text-white font-bold">{sourceElevation !== null ? `${sourceElevation.toFixed(2)} m` : '-'}</span>
                    </span>
                    <span className="text-slate-600">|</span>
                    <span className="flex items-center gap-1 bg-blue-950/80 text-blue-300 px-2 py-0.5 rounded-lg border border-blue-500/40 font-mono">
                      <Droplets size={11} className="text-blue-400" />
                      <strong>WSE:</strong> <span className="text-white font-bold">{currentWse !== null ? `${currentWse.toFixed(2)} m` : '-'}</span>
                    </span>
                  </div>
                )}
              </div>
                </>
              )}
            </div>

            {/* Summary & Export */}
            <div className={`lg:col-span-3 space-y-3 overflow-y-auto h-full min-h-0 custom-scrollbar ${
              mobileTab === 'controls' ? 'flex flex-col' : 'hidden lg:flex lg:flex-col'
            }`}>
              <div className="bg-white rounded-2xl p-4 border border-slate-300 shadow-sm space-y-4">
                <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider flex items-center gap-2">
                  <Info size={15} className="text-cyan-700" />
                  Analiz Özeti
                </h3>

                <div className="grid grid-cols-2 gap-2.5">
                  <div className="bg-slate-50 border border-slate-200 p-3 rounded-xl">
                    <p className="text-[10px] font-bold text-cyan-800 uppercase">Toplam Taşkın Alanı</p>
                    <p className="text-base font-display font-bold text-slate-900 mt-1">
                      {stats?.totalArea ? stats.totalArea.toLocaleString() : '0'} m²
                    </p>
                  </div>

                  <div className="bg-slate-50 border border-slate-200 p-3 rounded-xl">
                    <p className="text-[10px] font-bold text-blue-800 uppercase">
                      {waterLevelMode === 'targetElev' ? 'Doldurulan Hedef Kot' : 'Su Seviyesi Artışı'}
                    </p>
                    <p className="text-base font-display font-bold text-slate-900 mt-1">
                      {waterLevelMode === 'targetElev' 
                        ? (currentWse !== null ? `${currentWse.toFixed(2)} m` : `+${bathtubLevel.toFixed(1)} m`)
                        : `+${bathtubLevel.toFixed(1)} m`}
                    </p>
                  </div>

                  {sourceElevation !== null && (
                    <div className="col-span-2 bg-gradient-to-r from-cyan-50 to-blue-50 border border-cyan-200/80 p-2.5 rounded-xl flex items-center justify-between text-xs">
                      <div>
                        <div className="text-[10px] font-bold text-cyan-900 flex items-center gap-1 uppercase">
                          <Mountain size={12} className="text-cyan-600" />
                          Kaynak Zemin Kotu (Z₀)
                        </div>
                        <div className="text-sm font-display font-bold text-slate-900 mt-0.5">
                          {sourceElevation.toFixed(2)} m
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-[10px] font-bold text-blue-900 flex items-center justify-end gap-1 uppercase">
                          <Droplets size={12} className="text-blue-600" />
                          Statik Su Kotu (WSE)
                        </div>
                        <div className="text-sm font-display font-bold text-blue-700 mt-0.5">
                          {currentWse !== null ? `${currentWse.toFixed(2)} m` : '-'}
                          <span className="block text-[9px] text-slate-500 font-normal">
                            (Derinlik: +{effectiveDeltaH.toFixed(2)} m)
                          </span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {stats && stats.floodedCells === 0 && (
                  <div className="bg-amber-50 border border-amber-200 p-2.5 rounded-xl text-[11px] text-amber-900 leading-relaxed">
                    <strong>Bağlantılı taşkın alanı oluşmadı:</strong> Hedef su kotu kaynak noktası zemin kotundan en az <span className="font-mono font-bold">0.01 m</span> yüksek olmalıdır.
                  </div>
                )}

                {areaKml && (
                  <div className="bg-emerald-50 border border-emerald-200 p-3 rounded-xl space-y-2">
                    <p className="text-xs font-bold text-emerald-800 flex items-center gap-1.5">
                      <CheckCircle2 size={15} className="text-emerald-600" />
                      İnceleme Alanı ({areaKml.name})
                    </p>
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div className="bg-white p-2 rounded-lg border border-emerald-200">
                        <span className="text-slate-600 block text-[10px] font-medium">Riskli Alan:</span>
                        <span className="font-bold text-emerald-800 text-xs">{stats?.areaFloodedM2?.toLocaleString() || 0} m²</span>
                      </div>
                      <div className="bg-white p-2 rounded-lg border border-emerald-200">
                        <span className="text-slate-600 block text-[10px] font-medium">Risk Oranı:</span>
                        <span className="font-bold text-emerald-800 text-xs">%{stats?.areaRiskPercent?.toFixed(1) || 0}</span>
                      </div>
                    </div>
                  </div>
                )}

                <div className="pt-1 space-y-2">
                  {onOpenZipExport && (
                    <button
                      type="button"
                      onClick={onOpenZipExport}
                      className="w-full py-2.5 px-3 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-2 shadow-sm cursor-pointer"
                    >
                      <FileArchive size={16} />
                      ZIP Arşivi İndir (Proje Paketi)
                    </button>
                  )}

                  <button 
                    onClick={exportToKml}
                    title="Çalışma alanı, dere ekseni, kaynak noktası, riskli alan ve taşkın sınırlarını tek birleştirilmiş KML dosyasında indir"
                    className="w-full py-2.5 px-3 bg-blue-700 hover:bg-blue-800 text-white rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-2 shadow-sm cursor-pointer"
                  >
                    <MapIcon size={16} />
                    Birleştirilmiş KML İndir (Tüm Katmanlar)
                  </button>

                  <button 
                    onClick={() => setShowStats(true)}
                    className="w-full py-2 px-3 bg-slate-800 hover:bg-slate-900 text-white rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-2 shadow-sm cursor-pointer"
                  >
                    <Info size={15} />
                    Tüm Detaylı İstatistikler
                  </button>
                </div>
              </div>
            </div>

          </div>
        </motion.div>
      ) : (
        /* ----------------- SINGLE PAGE SETUP ----------------- */
        <div className="w-full h-full flex flex-col min-h-0 space-y-2 overflow-hidden">
          
          {/* Mobile Tab Navigation (< lg screen width) */}
          <div className="flex lg:hidden bg-white border border-slate-300 rounded-xl p-1 shrink-0 shadow-sm">
            <button
              onClick={() => setMobileTab('controls')}
              className={`flex-1 py-1.5 text-xs font-bold rounded-lg flex items-center justify-center gap-1.5 transition-all relative ${
                mobileTab === 'controls' ? 'bg-cyan-700 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Sliders size={13} />
              <span>Dosya & Parametre Paneli</span>
              {dem && (
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse absolute top-1 right-2" />
              )}
            </button>
            <button
              onClick={() => setMobileTab('map')}
              className={`flex-1 py-1.5 text-xs font-bold rounded-lg flex items-center justify-center gap-1.5 transition-all ${
                mobileTab === 'map' ? 'bg-cyan-700 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Eye size={13} />
              <span>Harita & Simülasyon</span>
            </button>
          </div>

          {/* Main Grid Container */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 sm:gap-4 h-full min-h-0 flex-1">
            
            {/* LEFT PANEL: OPTIONS (Visible on Desktop OR when MobileTab === 'controls') */}
            <div className={`lg:col-span-3 flex flex-col gap-2.5 h-full min-h-0 overflow-y-auto custom-scrollbar ${
              mobileTab === 'controls' ? 'flex' : 'hidden lg:flex'
            }`}>
              
              {/* 1. KML VEKTÖR VERİLERİ (İnceleme Alanı, Dere Ekseni, Kaynak Nokta) */}
              <section className="bg-white rounded-2xl p-3 border border-slate-300 shadow-sm space-y-2.5 shrink-0">
                <div className="pb-1.5 border-b border-slate-200 flex items-center justify-between gap-2">
                  <h2 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                    <MapPin size={14} className="text-cyan-700" />
                    <span>1. KML Vektör Verileri</span>
                  </h2>
                  <span className="text-[10px] font-mono tabular-nums text-slate-500">
                    {[areaKml, riverKml, sourceWgs].filter(Boolean).length}/3 yüklü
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
                      {areaKml && (
                        <button
                          type="button"
                          onClick={() => {
                            setAreaKml(null);
                            setAreaMask(null);
                          }}
                          className="text-[10px] text-rose-600 hover:text-rose-800 font-semibold flex items-center gap-0.5 cursor-pointer"
                          title="İnceleme alanını kaldır"
                        >
                          <Trash2 size={11} />
                        </button>
                      )}
                    </div>
                  </div>
                  <label className={`flex items-center justify-between gap-2 p-2 border rounded-xl cursor-pointer transition-colors ${
                    areaKml
                      ? 'bg-emerald-50/70 border-emerald-300'
                      : 'bg-slate-50 border-dashed border-slate-300 hover:bg-slate-100'
                  }`}>
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText size={14} className={areaKml ? 'text-emerald-700 shrink-0' : 'text-slate-500 shrink-0'} />
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900 truncate">
                          {areaKml ? areaKml.name : 'İnceleme Alanı KML Yükle'}
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono tabular-nums truncate">
                          {areaKml
                            ? `Poligon · ${areaKml.coords.length} köşe · ${(computePolygonAreaM2(areaKml.coords) / 10000).toFixed(2)} ha`
                            : 'KML yükleyin veya haritadan çizin'}
                        </div>
                      </div>
                    </div>
                    <span className={`px-2 py-0.5 rounded-lg text-[10px] font-bold shrink-0 ${
                      areaKml ? 'bg-white border border-slate-300 text-slate-800' : 'bg-cyan-700 text-white'
                    }`}>
                      {areaKml ? 'Değiştir' : 'Gözat'}
                    </span>
                    <input type="file" accept=".kml" onChange={handleAreaKmlUpload} className="hidden" />
                  </label>
                </div>

                {/* 1B. Dere Ekseni (Çizgi) */}
                <div className="space-y-1 pt-1 border-t border-slate-100">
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
                      {riverKml && (
                        <button
                          type="button"
                          onClick={() => setRiverKml(null)}
                          className="text-[10px] text-rose-600 hover:text-rose-800 font-semibold flex items-center gap-0.5 cursor-pointer"
                          title="Dere eksenini kaldır"
                        >
                          <Trash2 size={11} />
                        </button>
                      )}
                    </div>
                  </div>
                  <label className={`flex items-center justify-between gap-2 p-2 border rounded-xl cursor-pointer transition-colors ${
                    riverKml
                      ? 'bg-blue-50/70 border-blue-300'
                      : 'bg-slate-50 border-dashed border-slate-300 hover:bg-slate-100'
                  }`}>
                    <div className="flex items-center gap-2 min-w-0">
                      <Waves size={14} className={riverKml ? 'text-blue-700 shrink-0' : 'text-slate-500 shrink-0'} />
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900 truncate">
                          {riverKml ? riverKml.name : 'Dere Ekseni KML Yükle'}
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono tabular-nums truncate">
                          {riverKml
                            ? `Çizgi · ${riverKml.coords.length} nokta · ${formatDistanceMeters(computePolylineLengthM(riverKml.coords))}`
                            : 'KML yükleyin veya haritadan çizin'}
                        </div>
                      </div>
                    </div>
                    <span className={`px-2 py-0.5 rounded-lg text-[10px] font-bold shrink-0 ${
                      riverKml ? 'bg-white border border-slate-300 text-slate-800' : 'bg-cyan-700 text-white'
                    }`}>
                      {riverKml ? 'Değiştir' : 'Gözat'}
                    </span>
                    <input type="file" accept=".kml" onChange={handleKmlUpload} className="hidden" />
                  </label>
                </div>

                {/* 1C. Kaynak Nokta (Nokta KML / Haritadan Seç) */}
                <div className="space-y-1.5 pt-1 border-t border-slate-100">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-bold text-slate-700">Kaynak Nokta (Nokta)</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const next = !isPickingSourceOnMap;
                          setVectorDrawMode('none');
                          setDraftDrawCoords([]);
                          setIsPickingSourceOnMap(next);
                          if (next) {
                            setMapDimension('2d');
                            setIsFileOpened(true);
                            setMobileTab('map');
                          }
                        }}
                        className={`text-[10px] font-bold flex items-center gap-1 px-2 py-0.5 rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                          isPickingSourceOnMap
                            ? 'bg-cyan-700 text-white border-cyan-700'
                            : 'bg-white hover:bg-slate-100 text-cyan-800 border-slate-300'
                        }`}
                        title="Harita üzerinde tıklayarak kaynak noktasını belirle"
                      >
                        <Crosshair size={10} />
                        <span>{isPickingSourceOnMap ? 'Seçim Aktif' : 'Haritadan Seç'}</span>
                      </button>
                      {sourceWgs && (
                        <button
                          type="button"
                          onClick={() => {
                            setSourceWgs(null);
                            setSourceKmlName(null);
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
                    sourceWgs
                      ? 'bg-cyan-50/70 border-cyan-300'
                      : 'bg-slate-50 border-dashed border-slate-300 hover:bg-slate-100'
                  }`}>
                    <div className="flex items-center gap-2 min-w-0">
                      <MapPin size={14} className={sourceWgs ? 'text-cyan-700 shrink-0' : 'text-slate-500 shrink-0'} />
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900 truncate">
                          {sourceKmlName ? sourceKmlName : (sourceWgs ? 'Haritadan Seçilen Nokta' : 'Kaynak Nokta KML Yükle')}
                        </div>
                        <div className="text-[10px] text-slate-600 font-mono tabular-nums truncate">
                          {sourceWgs
                            ? `${sourceWgs[0].toFixed(5)}°, ${sourceWgs[1].toFixed(5)}° · ${
                                sourceElevation !== null ? `Kot: ${sourceElevation.toFixed(2)} m` : (dem ? 'DEM dışı' : 'DEM bekleniyor')
                              }`
                            : 'Nokta KML yükleyin veya haritadan seçin'}
                        </div>
                      </div>
                    </div>
                    <span className={`px-2 py-0.5 rounded-lg text-[10px] font-bold shrink-0 ${
                      sourceWgs ? 'bg-white border border-slate-300 text-slate-800' : 'bg-cyan-700 text-white'
                    }`}>
                      {sourceWgs ? 'Değiştir' : 'Gözat'}
                    </span>
                    <input type="file" accept=".kml" onChange={handleSourceKmlUpload} className="hidden" />
                  </label>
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
                    !hasAnyKml ? 'text-amber-700' : dem ? 'text-emerald-700' : 'text-slate-500'
                  }`}>
                    {!hasAnyKml ? (
                      <>
                        <Lock size={10} />
                        <span>Kilitli</span>
                      </>
                    ) : dem ? (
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
                  {/* DEM File Selector */}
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
                    {isDemLoading ? (
                      <div className="bg-cyan-50 border border-cyan-300 p-2.5 rounded-xl space-y-1.5 shadow-sm">
                        <div className="flex items-center justify-between text-xs font-bold text-slate-900">
                          <div className="flex items-center gap-1.5 overflow-hidden">
                            <RefreshCw size={13} className="animate-spin text-cyan-700 shrink-0" />
                            <span className="text-[11px] text-slate-800 truncate">{demLoadingStatus || "Ayrıştırılıyor..."}</span>
                          </div>
                          <span className="font-mono text-[11px] text-cyan-800 font-extrabold shrink-0 pl-1.5">%{Math.round(demUploadProgress)}</span>
                        </div>
                        <div className="w-full bg-slate-200 rounded-full h-2 overflow-hidden border border-slate-300">
                          <div 
                            className="bg-gradient-to-r from-cyan-600 to-emerald-500 h-full transition-all duration-150 rounded-full"
                            style={{ width: `${Math.min(100, Math.max(0, demUploadProgress))}%` }}
                          />
                        </div>
                      </div>
                    ) : dem ? (
                      <div className="bg-emerald-50 border border-emerald-200 p-2 rounded-xl flex items-center justify-between gap-2">
                        <div className="space-y-0.5 overflow-hidden">
                          <div className="flex items-center gap-1.5">
                            <CheckCircle2 size={13} className="text-emerald-600 shrink-0" />
                            <span className="font-bold text-slate-900 text-xs truncate">{demFileName || 'DEM Yüklendi'}</span>
                          </div>
                          <p className="text-[10px] text-slate-600 font-mono tabular-nums truncate">
                            {dem.width}x{dem.height} px · {dem.cellSize.toFixed(2)} m
                          </p>
                        </div>

                        <label className="px-2 py-1 bg-white hover:bg-slate-100 text-slate-800 rounded-lg text-[10px] font-bold cursor-pointer border border-slate-300 shrink-0 transition-all shadow-sm">
                          Değiştir
                          <input
                            type="file"
                            accept=".tif,.tiff,.asc"
                            disabled={!hasAnyKml}
                            onChange={(e) => { handleDemUpload(e); setIsFileOpened(true); }}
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
                          <span className="font-bold text-xs text-slate-800 truncate">DEM Dosyası Seçin</span>
                        </div>
                        <span className="px-2 py-0.5 bg-cyan-700 text-white rounded-lg text-[10px] font-bold shrink-0 shadow-sm">
                          Gözat
                        </span>
                        <input
                          type="file"
                          accept=".tif,.tiff,.asc"
                          disabled={!hasAnyKml}
                          onChange={(e) => { handleDemUpload(e); setIsFileOpened(true); }}
                          className="hidden"
                        />
                      </label>
                    )}
                  </div>

                  {/* CRS Selection */}
                  <div>
                    <label className="text-[10px] font-bold text-slate-700 block mb-1">Koordinat Sistemi (CRS):</label>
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
                          ...ED50_TM3_CODES,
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
                          {CRS_LIST.filter(c => (ED50_TM3_CODES as readonly string[]).includes(c.code)).map(crs => (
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

              {/* 3. WATER LEVEL PARAMETER (Artış veya Hedef Kot Seçimi) */}
              <section className="bg-white rounded-2xl p-3 border border-slate-300 shadow-sm space-y-2.5 shrink-0">
                <div className="pb-1 border-b border-slate-200 flex items-center justify-between">
                  <h2 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                    <Droplets size={14} className="text-cyan-700" />
                    <span>3. Su Seviyesi Ayarı</span>
                  </h2>
                  <span className="text-xs font-display font-bold text-cyan-800 bg-cyan-50 px-2 py-0.5 rounded-lg border border-cyan-200">
                    {waterLevelMode === 'targetElev'
                      ? `Hedef: ${activeTargetElev !== null ? `${activeTargetElev.toFixed(2)} m` : 'Belirlenmedi'}`
                      : `+${bathtubLevel.toFixed(1)} m Artış`}
                  </span>
                </div>

                {/* Mod Seçici: Bağıl Artış (+Δh) vs Şu Kota Kadar Doldur */}
                <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-xl border border-slate-200 text-[10px] font-semibold">
                  <button
                    type="button"
                    onClick={() => setWaterLevelMode('increase')}
                    className={`py-1 px-1.5 rounded-lg text-center transition-all cursor-pointer ${
                      waterLevelMode === 'increase'
                        ? 'bg-white text-cyan-800 font-bold shadow-xs border border-slate-200'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Kot Artışı (+Δh)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setWaterLevelMode('targetElev');
                      if (targetWaterElevation === null) {
                        const defaultKot = sourceElevation !== null 
                          ? Number((sourceElevation + bathtubLevel).toFixed(2)) 
                          : (dem?.min ? Number((dem.min + 2).toFixed(2)) : 6.0);
                        setTargetWaterElevation(defaultKot);
                      }
                    }}
                    className={`py-1 px-1.5 rounded-lg text-center transition-all cursor-pointer ${
                      waterLevelMode === 'targetElev'
                        ? 'bg-white text-cyan-800 font-bold shadow-xs border border-slate-200'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Şu Kota Kadar Doldur
                  </button>
                </div>

                {waterLevelMode === 'increase' ? (
                  /* 1. Mod: Bağıl Artış (+X metre su artışı) */
                  <div className="space-y-2 bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                    <div className="flex items-center justify-between text-[10px] text-slate-600">
                      <span>Artış Miktarı (+Δh)</span>
                      <span className="font-bold text-cyan-800 font-mono">+{bathtubLevel.toFixed(1)} metre</span>
                    </div>
                    <input 
                      type="range" 
                      min="0.1" 
                      max="20" 
                      step="0.1"
                      value={bathtubLevel} 
                      onChange={(e) => {
                        const val = parseFloat(e.target.value);
                        setBathtubLevel(val);
                        if (sourceElevation !== null) {
                          setTargetWaterElevation(Number((sourceElevation + val).toFixed(2)));
                        }
                      }}
                      className="w-full h-1.5 bg-slate-300 rounded-full appearance-none cursor-pointer accent-cyan-700"
                    />
                    <div className="grid grid-cols-6 gap-1 pt-0.5">
                      {[1.0, 2.0, 3.0, 4.0, 6.0, 10.0].map((val) => (
                        <button
                          key={val}
                          type="button"
                          onClick={() => {
                            setBathtubLevel(val);
                            if (sourceElevation !== null) {
                              setTargetWaterElevation(Number((sourceElevation + val).toFixed(2)));
                            }
                          }}
                          className={`py-1 rounded-lg text-[10px] font-bold border transition-all text-center cursor-pointer ${
                            bathtubLevel === val 
                              ? 'bg-cyan-100 border-cyan-500 text-cyan-900 shadow-sm' 
                              : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          +{val}m
                        </button>
                      ))}
                    </div>
                    {sourceElevation !== null && (
                      <div className="text-[10px] text-cyan-800 bg-cyan-50/80 p-1.5 rounded-lg border border-cyan-200/60 flex items-center justify-between font-mono">
                        <span className="text-slate-600">Oluşacak Su Kotu:</span>
                        <span className="font-bold">{(sourceElevation + bathtubLevel).toFixed(2)} m</span>
                      </div>
                    )}
                  </div>
                ) : (
                  /* 2. Mod: Şu Yüksekliğe / Kota Kadar Doldur (Örn. 6m veya 106m kotuna kadar) */
                  <div className="space-y-2 bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                    <div className="flex items-center justify-between text-[10px] text-slate-600">
                      <span className="font-medium">Doldurulacak Hedef Kot (WSE):</span>
                      {sourceElevation !== null && (
                        <span className="text-slate-500 text-[9px] font-mono">Kaynak Z₀: {sourceElevation.toFixed(2)}m</span>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <input
                          type="number"
                          step="0.1"
                          value={activeTargetElev !== null ? activeTargetElev : ''}
                          onChange={(e) => {
                            const val = parseFloat(e.target.value);
                            if (!isNaN(val)) {
                              setTargetWaterElevation(val);
                              if (sourceElevation !== null) {
                                setBathtubLevel(Math.max(0.01, Number((val - sourceElevation).toFixed(2))));
                              }
                            }
                          }}
                          placeholder={sourceElevation !== null ? (sourceElevation + 2).toFixed(2) : 'Örn: 6.00'}
                          className="w-full pl-3 pr-8 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-mono font-bold text-slate-900 focus:outline-none focus:ring-1 focus:ring-cyan-500"
                        />
                        <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] text-slate-500 font-bold">m</span>
                      </div>

                      {sourceElevation !== null && (
                        <div className="text-[10px] text-cyan-900 bg-cyan-100/70 border border-cyan-300 px-2 py-1.5 rounded-lg whitespace-nowrap font-mono">
                          Δh: +{effectiveDeltaH.toFixed(2)}m
                        </div>
                      )}
                    </div>

                    {/* Hızlı Seçenek Butonları */}
                    <div className="space-y-1">
                      <div className="text-[9px] text-slate-500 font-medium">Hızlı Kot Seçenekleri:</div>
                      <div className="grid grid-cols-4 gap-1">
                        {sourceElevation !== null ? (
                          [2.0, 4.0, 6.0, 10.0].map((delta) => {
                            const targetKot = Number((sourceElevation + delta).toFixed(2));
                            const isSelected = activeTargetElev === targetKot;
                            return (
                              <button
                                key={delta}
                                type="button"
                                onClick={() => {
                                  setTargetWaterElevation(targetKot);
                                  setBathtubLevel(delta);
                                }}
                                className={`py-1 px-1 rounded-lg text-[10px] font-bold border transition-all text-center cursor-pointer ${
                                  isSelected 
                                    ? 'bg-cyan-100 border-cyan-500 text-cyan-900 shadow-sm' 
                                    : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
                                }`}
                                title={`Kaynak Kotu (${sourceElevation.toFixed(2)}m) + ${delta}m = ${targetKot}m`}
                              >
                                {targetKot}m
                              </button>
                            );
                          })
                        ) : (
                          [2.0, 4.0, 6.0, 10.0].map((kot) => (
                            <button
                              key={kot}
                              type="button"
                              onClick={() => {
                                setTargetWaterElevation(kot);
                                setBathtubLevel(kot);
                              }}
                              className={`py-1 px-1 rounded-lg text-[10px] font-bold border transition-all text-center cursor-pointer ${
                                activeTargetElev === kot 
                                  ? 'bg-cyan-100 border-cyan-500 text-cyan-900 shadow-sm' 
                                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
                              }`}
                            >
                              {kot}.0m
                            </button>
                          ))
                        )}
                      </div>
                    </div>

                    <div className="text-[9px] text-slate-600 bg-cyan-50/70 border border-cyan-200/70 p-2 rounded-lg">
                      {sourceElevation !== null ? (
                        <span>
                          Su, <strong>{sourceElevation.toFixed(2)} m</strong> kotundan başlayarak <strong>{(activeTargetElev ?? (sourceElevation + bathtubLevel)).toFixed(2)} m</strong> kotuna kadar doldurulacaktır.
                        </span>
                      ) : (
                        <span>
                          Hedef <strong>{(activeTargetElev ?? 6).toFixed(2)} m</strong> kotuna kadar topoğrafya doldurulacaktır.
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </section>

              {/* 4. START ANALYSIS BUTTON (MOVED TO LEFT PANEL) */}
              <div className="pt-1 mt-auto shrink-0">
                <button
                  onClick={handleStartAnalysis}
                  className="w-full py-2.5 px-3 bg-cyan-700 hover:bg-cyan-800 text-white rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-2 shadow-sm cursor-pointer"
                >
                  <Play size={15} className="fill-white" />
                  <span>Analizi Başlat (Taşkın Simülasyonu)</span>
                </button>
              </div>

            </div>

            {/* RIGHT PANEL: FULL-SIZE INTERACTIVE MAP (Visible on Desktop OR when MobileTab === 'map') */}
            <div className={`lg:col-span-9 flex flex-col gap-2.5 h-full min-h-0 ${
              mobileTab === 'map' ? 'flex' : 'hidden lg:flex'
            }`}>
              
              {/* Interactive Map Header Card */}
              <div className="bg-white rounded-2xl p-2.5 sm:p-3 border border-slate-300 shadow-sm relative overflow-hidden flex-1 flex flex-col gap-2 min-h-0">
                <div className="flex flex-wrap items-center justify-between gap-2 px-1 shrink-0">
                  <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                    <Compass className="text-cyan-700" size={15} />
                    <span>Harita Üzerinden Kaynak Noktası Seçimi ve Önizleme</span>
                  </div>
                  
                  <div className="flex items-center gap-2">
                    {/* Quick Mobile Panel Open Button */}
                    <button
                      onClick={() => setMobileTab('controls')}
                      className="lg:hidden px-2.5 py-1 bg-cyan-50 text-cyan-800 border border-cyan-300 rounded-lg text-xs font-bold flex items-center gap-1 transition-colors"
                    >
                      <Sliders size={12} />
                      <span>Paneli Aç</span>
                    </button>

                    {/* 2B / 3B Map Mode Switch */}
                    {dem && (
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
                          title="Yüklenen DEM verisini aynı ekranda 3 boyutlu incele"
                        >
                          <Box size={12} />
                          <span>3B Arazi</span>
                        </button>
                      </div>
                    )}

                    {/* Basemap Switcher Dropdown */}
                    {mapDimension === '2d' && (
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
                            <div className="px-2 py-1 text-[10px] font-bold text-slate-400 uppercase tracking-wider">Harita Katmanı</div>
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

                {/* Map View */}
                <div className="flex-1 w-full min-h-0 rounded-xl overflow-hidden border border-slate-300 relative shadow-inner">
                  {mapDimension === '3d' && dem ? (
                    <Terrain3DView
                      title="Statik Taşkın Analizi · 3B DEM Önizleme"
                      mode="static"
                      crsDef={selectedCRS?.def || '+proj=longlat +datum=WGS84 +no_defs'}
                      staticDem={dem}
                      waterDepth={props.waterDepth}
                      connectedFloodMask={props.connectedFloodMask}
                      sourceWgs={sourceWgs}
                      sourceElevation={sourceElevation}
                      staticWse={currentWse}
                      staticRiverCoords={riverKml?.coords}
                      staticAreaCoords={areaKml?.coords}
                    />
                  ) : !showInteractiveMap ? (
                    <div className="w-full h-full flex flex-col items-center justify-center text-slate-600 gap-3.5 p-6 text-center bg-slate-100 relative select-none">
                      {/* Grid / Blueprint Background Effect */}
                      <div 
                        className="absolute inset-0 opacity-[0.04] pointer-events-none" 
                        style={{ 
                          backgroundImage: `linear-gradient(#000 1px, transparent 1px), linear-gradient(90deg, #000 1px, transparent 1px)`,
                          backgroundSize: `24px 24px`
                        }} 
                      />
                      
                      {isDemLoading ? (
                        <div className="bg-white/95 backdrop-blur-md p-6 rounded-2xl border border-slate-300 shadow-2xl max-w-sm space-y-3.5 z-10 w-full animate-in fade-in zoom-in-95 duration-200">
                          <div className="w-12 h-12 rounded-xl bg-cyan-100 text-cyan-800 flex items-center justify-center mx-auto shadow-inner">
                            <RefreshCw size={24} className="animate-spin text-cyan-700" />
                          </div>
                          <div className="space-y-1">
                            <h4 className="font-bold text-slate-900 text-sm">Topografya Dosyası Okunuyor</h4>
                            <p className="text-slate-600 text-xs font-medium">{demLoadingStatus || 'Lütfen bekleyiniz...'}</p>
                          </div>
                          <div className="space-y-1">
                            <div className="w-full bg-slate-200 rounded-full h-2.5 overflow-hidden border border-slate-300">
                              <div 
                                className="bg-gradient-to-r from-cyan-600 to-emerald-500 h-full transition-all duration-200 rounded-full"
                                style={{ width: `${Math.min(100, Math.max(0, demUploadProgress))}%` }}
                              />
                            </div>
                            <div className="text-right font-mono text-xs font-extrabold text-cyan-800">%{Math.round(demUploadProgress)}</div>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="w-14 h-14 rounded-2xl bg-white border border-slate-300 flex items-center justify-center text-slate-500 shadow-sm z-10">
                            <FileCode size={28} className="text-cyan-700" />
                          </div>
                          <div className="space-y-1.5 max-w-md z-10">
                            <h3 className="text-sm font-bold text-slate-900">2B CAD / CBS Harita Hazır</h3>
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
                                setIsPickingSourceOnMap(true);
                                setIsFileOpened(true);
                              }}
                              className="py-2 px-3.5 bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-1.5 shadow-sm cursor-pointer whitespace-nowrap"
                            >
                              <Crosshair size={13} className="text-cyan-700" />
                              <span>Kaynak Nokta Seç</span>
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  ) : (
                    <>
                      <div className="w-full h-full relative z-0 isolate">
                        <MapContainer 
                          center={[sourceWgs ? sourceWgs[0] : coords.lat, sourceWgs ? sourceWgs[1] : coords.lon]} 
                          zoom={effectiveMapBounds ? 13 : 6} 
                          maxZoom={24}
                          style={(isPickingSourceOnMap || vectorDrawMode !== 'none') ? { cursor: 'crosshair' } : undefined}
                          className="w-full h-full"
                        >
                        <TileLayer
                          key={currentBasemap.id}
                          url={currentBasemap.url}
                          attribution={currentBasemap.attribution}
                          maxZoom={24}
                          maxNativeZoom={20}
                        />
                        {elevationImage && wgs84Bounds && (
                          <ImageOverlay url={elevationImage} bounds={wgs84Bounds} opacity={0.85} />
                        )}
                        <MapClickHandler onMapClick={(lat, lon) => {
                          if (vectorDrawMode !== 'none') return;
                          handleMapClick(lat, lon);
                          setIsPickingSourceOnMap(false);
                        }} />
                        <VectorDrawLayer
                          mode={vectorDrawMode}
                          draftCoords={draftDrawCoords}
                          onAddPoint={(pt) => setDraftDrawCoords((prev) => [...prev, pt])}
                          onCompletePolygon={handleCompleteVectorDraw}
                        />
                        {riverKml && <Polyline positions={riverKml.coords} color="#3b82f6" weight={3.5} opacity={0.9} />}
                        {areaKml ? (
                          <Polygon positions={areaKml.coords} color="#10b981" weight={2.5} fillOpacity={0.25} />
                        ) : (demBoundaryWgs && demBoundaryWgs.length > 0) ? (
                          demBoundaryWgs.map((loop, idx) => (
                            <Polygon key={idx} positions={loop.map(([lon, lat]) => [lat, lon])} color="#10b981" weight={2.5} fillOpacity={0.2} />
                          ))
                        ) : null}
                        {sourceWgs && (
                          <CircleMarker 
                            center={sourceWgs} 
                            radius={9} 
                            fillColor="#06b6d4" 
                            color="#ffffff" 
                            weight={2.5} 
                            fillOpacity={0.95} 
                          >
                            <Tooltip 
                              permanent 
                              direction="top" 
                              offset={[0, -12]}
                              className="!bg-slate-900/95 !text-white !border !border-cyan-500/50 !rounded-lg !px-2.5 !py-1 !shadow-xl !text-xs !font-sans pointer-events-none"
                            >
                              <div className="flex flex-col items-center gap-0.5 whitespace-nowrap">
                                <span className="font-bold text-cyan-300 flex items-center gap-1 text-[11px]">
                                  <MapPin size={11} className="text-cyan-400" />
                                  Kaynak Nokta
                                </span>
                                <span className="font-mono text-[11px] text-amber-300 font-semibold bg-amber-950/70 px-1.5 py-0.5 rounded border border-amber-500/40">
                                  Kot: {sourceElevation !== null ? `${sourceElevation.toFixed(2)} m` : (dem ? 'DEM dışı' : 'DEM bekleniyor')}
                                </span>
                              </div>
                            </Tooltip>
                            <Popup>
                              <div className="p-2 space-y-1.5 min-w-[200px] text-xs">
                                <div className="font-bold text-slate-900 flex items-center gap-1 border-b border-slate-200 pb-1">
                                  <MapPin size={14} className="text-cyan-600" />
                                  Kaynak / Başlangıç Noktası
                                </div>
                                <div className="text-slate-600 space-y-0.5 text-[11px]">
                                  <div><strong>Enlem:</strong> {sourceWgs[0].toFixed(6)}°</div>
                                  <div><strong>Boylam:</strong> {sourceWgs[1].toFixed(6)}°</div>
                                  <div className="text-cyan-800 font-bold mt-1 pt-1 border-t border-slate-100 flex items-center gap-1">
                                    <Mountain size={13} className="text-cyan-600" />
                                    <span>DEM Kotu: {sourceElevation !== null ? `${sourceElevation.toFixed(2)} m` : (dem ? 'DEM dışı' : 'DEM bekleniyor')}</span>
                                  </div>
                                  <div className="text-blue-700 font-semibold text-[10px]">
                                    Statik Su Kotu (WSE): {currentWse !== null ? `${currentWse.toFixed(2)} m` : '-'}
                                    {waterLevelMode === 'targetElev' && (
                                      <span className="ml-1 text-[9px] text-cyan-700 font-bold">(Hedefe Kadar)</span>
                                    )}
                                  </div>
                                </div>
                              </div>
                            </Popup>
                          </CircleMarker>
                        )}
                        {effectiveMapBounds && <MapAutoCenter bounds={effectiveMapBounds} />}
                        </MapContainer>
                      </div>

                      {/* Top Notification / Drawing Toolbar inside Map */}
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
                      ) : (
                        <div className={`absolute top-2.5 left-2.5 z-[1100] backdrop-blur-md px-2.5 py-1 rounded-lg text-[10px] border flex items-center gap-1.5 shadow-md ${
                          isPickingSourceOnMap
                            ? 'bg-cyan-900/95 text-white border-cyan-400/70'
                            : 'bg-slate-900/90 text-slate-100 border-slate-700'
                        }`}>
                          <MapPin className="text-cyan-400 shrink-0" size={13} />
                          <span>
                            {isPickingSourceOnMap
                              ? 'Kaynak noktasını yerleştirmek için haritaya tıklayınız'
                              : 'Haritaya tıklayarak kaynak noktasını veya sol panelden çizim araçlarını kullanabilirsiniz'}
                          </span>
                        </div>
                      )}

                      {/* Bottom Status Bar inside Map */}
                      <div className="absolute bottom-2.5 left-2.5 right-2.5 z-[1100] flex flex-wrap items-center justify-between gap-2 bg-slate-900/90 backdrop-blur-md px-3 py-1.5 rounded-xl text-[11px] text-slate-200 border border-slate-700 shadow-xl">
                        <div className="flex flex-wrap items-center gap-2.5 text-[10px]">
                          {sourceWgs && (
                            <>
                              <span className="flex items-center gap-1 font-mono text-slate-300">
                                <strong className="text-emerald-400 font-sans">Coğrafi Koordinat:</strong>
                                <span>{sourceWgs[0].toFixed(5)}°, {sourceWgs[1].toFixed(5)}°</span>
                              </span>
                              <span className="text-slate-600 font-light">|</span>
                              <span className="flex items-center gap-1.5 bg-cyan-950/80 text-cyan-300 px-2.5 py-0.5 rounded-lg border border-cyan-500/40 font-mono shadow-xs">
                                <Mountain size={12} className="text-cyan-400 shrink-0" />
                                <strong className="text-cyan-300 font-sans">Yükseklik (Kot):</strong>
                                <span className="font-extrabold text-white text-[11px]">
                                  {sourceElevation !== null ? `${sourceElevation.toFixed(2)} m` : (dem ? 'DEM dışı' : 'DEM bekleniyor')}
                                </span>
                              </span>
                              {currentWse !== null && (
                                <span className="hidden sm:flex items-center gap-1 bg-blue-950/80 text-blue-300 px-2 py-0.5 rounded-lg border border-blue-500/30 text-[10px]">
                                  <Droplets size={10} className="text-blue-400 shrink-0" />
                                  <span>Su Seviyesi Kotu: <strong className="text-blue-100 font-mono">{currentWse.toFixed(2)} m</strong></span>
                                </span>
                              )}
                            </>
                          )}
                        </div>
                        {areaKml && (
                          <span className="bg-emerald-500/20 text-emerald-300 px-2 py-0.5 rounded-full text-[9px] font-bold border border-emerald-500/30">
                            İnceleme Alanı Aktif ({areaKml.name})
                          </span>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </div>

            </div>

          </div>
        </div>
      )}

      <DemSourceModal
        isOpen={isDemSourceModalOpen}
        onClose={() => setIsDemSourceModalOpen(false)}
        moduleTitle="Statik Taşkın Analizi"
        currentCrs={selectedCRS}
        vectors={{
          areaRings: areaKml?.coords ? [areaKml.coords] : undefined,
          riverCoords: riverKml?.coords,
          sourceCoord: sourceWgs,
        }}
        onApplyDem={async (file, crs) => {
          setSelectedCRS(crs);
          setIsFileOpened(true);
          if (loadDemFile) {
            await loadDemFile(file);
          } else {
            handleDemUpload({ target: { files: [file] } } as any);
          }
        }}
      />
    </div>
  );
};

export default Analysis;

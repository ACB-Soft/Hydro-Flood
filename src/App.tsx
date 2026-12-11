import React, { useState, useRef, useEffect } from 'react';
import { Upload, Play, Droplets, Map as MapIcon, Info, AlertCircle, Download, Globe, Layers, BarChart3, X, ChevronRight, ChevronLeft, FileText, MapPin, HelpCircle, Bell } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import BathtubWorker from './workers/bathtub-worker?worker';
import proj4 from 'proj4';
import * as turf from '@turf/turf';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import 'jspdf-autotable';

import { MapContainer, TileLayer, ImageOverlay, Polyline, CircleMarker, Polygon } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import Dashboard from './components/Dashboard';
import Analysis from './components/Analysis';
import About from './components/About';
import DXFAnalysis, { CADLayer } from './components/DXFAnalysis';
import DEMGenerator from './components/DEMGenerator';
import OneDAnalysis from './components/OneDAnalysis';
import { MapAutoCenter, MapClickHandler } from './components/MapHelpers';
import Footer from './components/Footer';
import Header from './components/Header';
import Settings from './components/Settings';
import ITwinWorkspace from './components/ITwinWorkspace';
import ExportTemplateModal from './components/ExportTemplateModal';
import { ExportProjectSnapshot } from './utils/projectExportTypes';
import { extractDemBoundaryPolygons } from './utils/demBoundary';
import { reprojectCanvasToWgs84 } from './utils/geoReproject';
import { MIN_FLOOD_DEPTH, enforceSourceConnectedFloodMask } from './utils/floodMask';
import { streamGeoTiffFromFile } from './utils/geoTiffStream';
import {
  CADSheetEntry,
  buildMergedCADState,
  hydrateSheetsFromCache,
} from './utils/multiCadManager';
import {
  clearAllWorkspaceCache,
  clearCachedCADSheets,
  deleteCachedCADSheet,
  loadCachedDEM,
  loadWorkspaceMeta,
  saveCachedDEM,
  saveWorkspaceMeta,
  updateCachedCADSheetVisibility,
} from './utils/workspaceCache';

// Common Turkish and International Coordinate Systems with EPSG Codes
const CRS_LIST = [
  // Global & Web Standard Systems
  { code: 'EPSG:4326', name: 'WGS 84 (Coğrafi - Global)', def: '+proj=longlat +datum=WGS84 +no_defs' },
  { code: 'EPSG:3857', name: 'WGS 84 / Pseudo-Mercator (Web Mercator)', def: '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs' },
  
  // Turkey TUREF / TM (3-Degree)
  { code: 'EPSG:5253', name: 'TUREF / TM27 (3°)', def: '+proj=tmerc +lat_0=0 +lon_0=27 +k=1 +x_0=500000 +y_0=0 +ellps=GRS80 +units=m +no_defs' },
  { code: 'EPSG:5254', name: 'TUREF / TM30 (3°)', def: '+proj=tmerc +lat_0=0 +lon_0=30 +k=1 +x_0=500000 +y_0=0 +ellps=GRS80 +units=m +no_defs' },
  { code: 'EPSG:5255', name: 'TUREF / TM33 (3°)', def: '+proj=tmerc +lat_0=0 +lon_0=33 +k=1 +x_0=500000 +y_0=0 +ellps=GRS80 +units=m +no_defs' },
  { code: 'EPSG:5256', name: 'TUREF / TM36 (3°)', def: '+proj=tmerc +lat_0=0 +lon_0=36 +k=1 +x_0=500000 +y_0=0 +ellps=GRS80 +units=m +no_defs' },
  { code: 'EPSG:5257', name: 'TUREF / TM39 (3°)', def: '+proj=tmerc +lat_0=0 +lon_0=39 +k=1 +x_0=500000 +y_0=0 +ellps=GRS80 +units=m +no_defs' },
  { code: 'EPSG:5258', name: 'TUREF / TM42 (3°)', def: '+proj=tmerc +lat_0=0 +lon_0=42 +k=1 +x_0=500000 +y_0=0 +ellps=GRS80 +units=m +no_defs' },
  { code: 'EPSG:5259', name: 'TUREF / TM45 (3°)', def: '+proj=tmerc +lat_0=0 +lon_0=45 +k=1 +x_0=500000 +y_0=0 +ellps=GRS80 +units=m +no_defs' },
  
  // WGS 84 / UTM Northern Hemisphere (6-Degree) - Commonly Used globally
  { code: 'EPSG:32630', name: 'WGS 84 / UTM Zone 30N', def: '+proj=utm +zone=30 +datum=WGS84 +units=m +no_defs' },
  { code: 'EPSG:32631', name: 'WGS 84 / UTM Zone 31N', def: '+proj=utm +zone=31 +datum=WGS84 +units=m +no_defs' },
  { code: 'EPSG:32632', name: 'WGS 84 / UTM Zone 32N', def: '+proj=utm +zone=32 +datum=WGS84 +units=m +no_defs' },
  { code: 'EPSG:32633', name: 'WGS 84 / UTM Zone 33N', def: '+proj=utm +zone=33 +datum=WGS84 +units=m +no_defs' },
  { code: 'EPSG:32634', name: 'WGS 84 / UTM Zone 34N', def: '+proj=utm +zone=34 +datum=WGS84 +units=m +no_defs' },
  { code: 'EPSG:32635', name: 'WGS 84 / UTM Zone 35N', def: '+proj=utm +zone=35 +datum=WGS84 +units=m +no_defs' },
  { code: 'EPSG:32636', name: 'WGS 84 / UTM Zone 36N', def: '+proj=utm +zone=36 +datum=WGS84 +units=m +no_defs' },
  { code: 'EPSG:32637', name: 'WGS 84 / UTM Zone 37N', def: '+proj=utm +zone=37 +datum=WGS84 +units=m +no_defs' },
  { code: 'EPSG:32638', name: 'WGS 84 / UTM Zone 38N', def: '+proj=utm +zone=38 +datum=WGS84 +units=m +no_defs' },

  // WGS 84 / UTM Southern Hemisphere (6-Degree)
  { code: 'EPSG:32735', name: 'WGS 84 / UTM Zone 35S', def: '+proj=utm +zone=35 +south +datum=WGS84 +units=m +no_defs' },
  { code: 'EPSG:32736', name: 'WGS 84 / UTM Zone 36S', def: '+proj=utm +zone=36 +south +datum=WGS84 +units=m +no_defs' },

  // European Coordinate Systems
  { code: 'EPSG:25832', name: 'ETRS89 / UTM Zone 32N (Avrupa)', def: '+proj=utm +zone=32 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs' },
  { code: 'EPSG:3035', name: 'ETRS89 / LAEA Europe (Avrupa Karasal)', def: '+proj=laea +lat_0=52 +lon_0=10 +x_0=4321000 +y_0=3210000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs' },
  { code: 'EPSG:27700', name: 'OSGB 1936 / British National Grid (İngiltere)', def: '+proj=tmerc +lat_0=49 +lon_0=-2 +k=0.9996012717 +x_0=400000 +y_0=-100000 +ellps=airy +datum=OSGB36 +units=m +no_defs' },
  { code: 'EPSG:2154', name: 'RGF93 / Lambert-93 (Fransa)', def: '+proj=lcc +lat_1=49 +lat_2=44 +lat_0=46.5 +lon_0=3 +x_0=700000 +y_0=6600000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs' },
  { code: 'EPSG:31467', name: 'DHDN / Gauss-Kruger Zone 3 (Almanya)', def: '+proj=tmerc +lat_0=0 +lon_0=9 +k=1 +x_0=3500000 +y_0=0 +ellps=bessel +datum=potsdam +units=m +no_defs' },

  // North American Systems (NAD83 & NAD27)
  { code: 'EPSG:4269', name: 'NAD83 (Kuzey Amerika Coğrafi)', def: '+proj=longlat +datum=NAD83 +no_defs' },
  { code: 'EPSG:26910', name: 'NAD83 / UTM Zone 10N (ABD Batı Yakası)', def: '+proj=utm +zone=10 +datum=NAD83 +units=m +no_defs' },
  { code: 'EPSG:26911', name: 'NAD83 / UTM Zone 11N (ABD Güneybatı)', def: '+proj=utm +zone=11 +datum=NAD83 +units=m +no_defs' },
  { code: 'EPSG:26912', name: 'NAD83 / UTM Zone 12N (ABD Kayalık Dağlar)', def: '+proj=utm +zone=12 +datum=NAD83 +units=m +no_defs' },
  { code: 'EPSG:26913', name: 'NAD83 / UTM Zone 13N (ABD Merkez)', def: '+proj=utm +zone=13 +datum=NAD83 +units=m +no_defs' },
  { code: 'EPSG:26915', name: 'NAD83 / UTM Zone 15N (ABD Ortabatı)', def: '+proj=utm +zone=15 +datum=NAD83 +units=m +no_defs' },
  { code: 'EPSG:26917', name: 'NAD83 / UTM Zone 17N (ABD Doğu Yakası)', def: '+proj=utm +zone=17 +datum=NAD83 +units=m +no_defs' },
  { code: 'EPSG:26918', name: 'NAD83 / UTM Zone 18N (ABD Kuzeydoğu)', def: '+proj=utm +zone=18 +datum=NAD83 +units=m +no_defs' },
  { code: 'EPSG:4267', name: 'NAD27 (Kuzey Amerika Tarihsel)', def: '+proj=longlat +datum=NAD27 +no_defs' },

  // Asia-Pacific Systems
  { code: 'EPSG:6676', name: 'JGD2011 / Japan Plane Rectangular CS VI (Japonya)', def: '+proj=tmerc +lat_0=36 +lon_0=136 +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs' },
  { code: 'EPSG:7855', name: 'GDA2020 / MGA Zone 55 (Avustralya Doğu)', def: '+proj=utm +zone=55 +south +ellps=GRS80 +units=m +no_defs' },
  { code: 'EPSG:7856', name: 'GDA2020 / MGA Zone 56 (Sidney/Brisbane)', def: '+proj=utm +zone=56 +south +ellps=GRS80 +units=m +no_defs' },
  { code: 'EPSG:4490', name: 'CGCS2000 (Çin Coğrafi)', def: '+proj=longlat +ellps=GRS80 +no_defs' },

  // ED50 (European Datum 1950) 3-Degree (TM)
  { code: 'EPSG:5220', name: 'ED50 / TM27 (3°)', def: '+proj=tmerc +lat_0=0 +lon_0=27 +k=1 +x_0=500000 +y_0=0 +ellps=intl +towgs84=-87,-98,-121,0,0,0,0 +units=m +no_defs' },
  { code: 'EPSG:5221', name: 'ED50 / TM30 (3°)', def: '+proj=tmerc +lat_0=0 +lon_0=30 +k=1 +x_0=500000 +y_0=0 +ellps=intl +towgs84=-87,-98,-121,0,0,0,0 +units=m +no_defs' },
  { code: 'EPSG:5222', name: 'ED50 / TM33 (3°)', def: '+proj=tmerc +lat_0=0 +lon_0=33 +k=1 +x_0=500000 +y_0=0 +ellps=intl +towgs84=-87,-98,-121,0,0,0,0 +units=m +no_defs' },
  { code: 'EPSG:5223', name: 'ED50 / TM36 (3°)', def: '+proj=tmerc +lat_0=0 +lon_0=36 +k=1 +x_0=500000 +y_0=0 +ellps=intl +towgs84=-87,-98,-121,0,0,0,0 +units=m +no_defs' },
  { code: 'EPSG:5224', name: 'ED50 / TM39 (3°)', def: '+proj=tmerc +lat_0=0 +lon_0=39 +k=1 +x_0=500000 +y_0=0 +ellps=intl +towgs84=-87,-98,-121,0,0,0,0 +units=m +no_defs' },
  { code: 'EPSG:5225', name: 'ED50 / TM42 (3°)', def: '+proj=tmerc +lat_0=0 +lon_0=42 +k=1 +x_0=500000 +y_0=0 +ellps=intl +towgs84=-87,-98,-121,0,0,0,0 +units=m +no_defs' },
  { code: 'EPSG:5226', name: 'ED50 / TM45 (3°)', def: '+proj=tmerc +lat_0=0 +lon_0=45 +k=1 +x_0=500000 +y_0=0 +ellps=intl +towgs84=-87,-98,-121,0,0,0,0 +units=m +no_defs' },
  
  // ED50 (European Datum 1950) 6-Degree (UTM)
  { code: 'EPSG:23035', name: 'ED50 / UTM Zone 35N (6°)', def: '+proj=utm +zone=35 +ellps=intl +towgs84=-87,-98,-121,0,0,0,0 +units=m +no_defs' },
  { code: 'EPSG:23036', name: 'ED50 / UTM Zone 36N (6°)', def: '+proj=utm +zone=36 +ellps=intl +towgs84=-87,-98,-121,0,0,0,0 +units=m +no_defs' },
  { code: 'EPSG:23037', name: 'ED50 / UTM Zone 37N (6°)', def: '+proj=utm +zone=37 +ellps=intl +towgs84=-87,-98,-121,0,0,0,0 +units=m +no_defs' },
  { code: 'EPSG:23038', name: 'ED50 / UTM Zone 38N (6°)', def: '+proj=utm +zone=38 +ellps=intl +towgs84=-87,-98,-121,0,0,0,0 +units=m +no_defs' },
];

interface DEMData {
  data: Float32Array;
  slope?: Float32Array;
  width: number;
  height: number;
  min: number;
  max: number;
  xll: number;
  yll: number;
  cellSize: number;
}

// Manning's n Presets
const MANNING_PRESETS = [
  { label: 'Beton / Asfalt', value: 0.013 },
  { label: 'Dere Yatağı (Temiz)', value: 0.030 },
  { label: 'Dere Yatağı (Otlu/Çakıllı)', value: 0.040 },
  { label: 'Tarım Arazisi', value: 0.050 },
  { label: 'Orman / Yoğun Bitki', value: 0.100 },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<'dashboard' | 'static-analysis' | 'about' | 'settings' | 'dxf-analysis' | 'dem-generator' | 'hydrodynamic-analysis'>('dashboard');
  const [dxfSubTab, setDxfSubTab] = useState<'viewer' | 'converter'>('viewer');
  const [cadSheets, setCadSheets] = useState<CADSheetEntry[]>([]);
  const [dxfData, setDxfData] = useState<any>(null);
  const [dxfLayers, setDxfLayers] = useState<CADLayer[]>([]);
  const [dxfCrs, setDxfCrs] = useState<string>('NONE');
  const [dxfFileName, setDxfFileName] = useState<string | null>(null);
  const [isCacheHydrated, setIsCacheHydrated] = useState(false);
  const [currentStep, setCurrentStep] = useState(1);
  const [dem, setDem] = useState<DEMData | null>(null);
  const [params, setParams] = useState({
    manning: 0.040,
    flowRate: 100,
    duration: 3600,
    dt: 1.0,
    sourceX: 0,
    sourceY: 0
  });
  const [coords, setCoords] = useState({
    lat: 39.0,
    lon: 35.0,
    cellSize: 10.0
  });
  const [selectedCRS, setSelectedCRS] = useState(CRS_LIST[0]);
  const [isSimulating, setIsSimulating] = useState(false);
  const [progress, setProgress] = useState(0);
  const [isDemLoading, setIsDemLoading] = useState(false);
  const [demUploadProgress, setDemUploadProgress] = useState(0);
  const [demLoadingStatus, setDemLoadingStatus] = useState('');
  const [demFileName, setDemFileName] = useState<string | null>(null);
  const [waterDepth, setWaterDepth] = useState<Float32Array | null>(null);
  const [outflowType, setOutflowType] = useState<'free' | 'normal'>('free');
  const [showStats, setShowStats] = useState(false);
  const [simMethod, setSimMethod] = useState<'hydraulic' | 'bathtub' | null>('bathtub');
  const [bathtubLevel, setBathtubLevel] = useState(2.0);
  const [waterLevelMode, setWaterLevelMode] = useState<'increase' | 'targetElev'>('increase');
  const [targetWaterElevation, setTargetWaterElevation] = useState<number | null>(null);
  const [flowThreshold, setFlowThreshold] = useState(100);
  const [floodImage, setFloodImage] = useState<string | null>(null);
  const [elevationImage, setElevationImage] = useState<string | null>(null);
  const [streamImage, setStreamImage] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'height' | 'slope' | 'flow'>('height');
  const [reliefImage, setReliefImage] = useState<string | null>(null);
  const [flowAcc, setFlowAcc] = useState<Float32Array | null>(null);
  const [riverKml, setRiverKml] = useState<{ name: string; coords: [number, number][] } | null>(null);
  const [sourceKmlName, setSourceKmlName] = useState<string | null>(null);
  const [sourceWgs, setSourceWgs] = useState<[number, number] | null>(null);
  const [areaKml, setAreaKml] = useState<{ name: string; coords: [number, number][] } | null>(null);
  const [areaMask, setAreaMask] = useState<Uint8Array | null>(null);
  const [simSourceCell, setSimSourceCell] = useState<{ x: number; y: number } | null>(null);
  const [demSourceFile, setDemSourceFile] = useState<File | null>(null);
  const [isStaticZipModalOpen, setIsStaticZipModalOpen] = useState(false);
  const [staticZipSnapshot, setStaticZipSnapshot] = useState<ExportProjectSnapshot | null>(null);

  const workerRef = useRef<Worker | null>(null);

  const connectedFloodMask = React.useMemo(() => {
    if (!waterDepth || !dem) return null;
    const sx = simSourceCell ? simSourceCell.x : params.sourceX;
    const sy = simSourceCell ? simSourceCell.y : params.sourceY;
    return enforceSourceConnectedFloodMask(
      waterDepth,
      dem.data,
      dem.width,
      dem.height,
      sx,
      sy,
      MIN_FLOOD_DEPTH
    );
  }, [waterDepth, dem, simSourceCell]);

  useEffect(() => {
    return () => {
      if (workerRef.current) workerRef.current.terminate();
    };
  }, []);

  // Açılışta IndexedDB önbelleğinden CAD paftalarını, son DEM verisini ve CRS tercihini geri yükle
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [cachedSheets, cachedCrs, cachedDem] = await Promise.all([
          hydrateSheetsFromCache(),
          loadWorkspaceMeta<string>('dxfCrs'),
          loadCachedDEM('active-2d-dem'),
        ]);

        if (cancelled) return;

        if (cachedCrs && typeof cachedCrs === 'string') {
          setDxfCrs(cachedCrs);
        }

        if (cachedSheets.length > 0) {
          setCadSheets(cachedSheets);
        }

        if (cachedDem && cachedDem.data instanceof Float32Array && cachedDem.width > 1 && cachedDem.height > 1) {
          setDemFileName(cachedDem.fileName);
          if (cachedDem.crsCode) {
            const matchedCrs = CRS_LIST.find((c) => c.code === cachedDem.crsCode);
            if (matchedCrs) setSelectedCRS(matchedCrs);
          }
          setDem({
            data: cachedDem.data,
            slope: cachedDem.slope,
            width: cachedDem.width,
            height: cachedDem.height,
            min: cachedDem.min,
            max: cachedDem.max,
            xll: cachedDem.xll,
            yll: cachedDem.yll,
            cellSize: cachedDem.cellSize,
          });
          if (cachedDem.validationReport) {
            setValidationReport(cachedDem.validationReport);
          }
          setCoords({
            lon: cachedDem.xll,
            lat: cachedDem.yll,
            cellSize: cachedDem.cellSize,
          });
          setParams((prev) => ({
            ...prev,
            sourceX: Math.floor(cachedDem.width / 2),
            sourceY: Math.floor(cachedDem.height / 2),
          }));

          const flowWorker = new Worker(new URL('./workers/flow-accumulation-worker.ts', import.meta.url), { type: 'module' });
          flowWorker.onmessage = (e) => {
            if (e.data.accumulation) {
              setFlowAcc(e.data.accumulation);
              flowWorker.terminate();
            }
          };
          flowWorker.postMessage({
            dem: cachedDem.data,
            width: cachedDem.width,
            height: cachedDem.height,
            params: { cellSize: cachedDem.cellSize },
          });
        }
      } catch (err) {
        console.warn('IndexedDB oturum geri yükleme atlandı:', err);
      } finally {
        if (!cancelled) setIsCacheHydrated(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  // Görünür CAD paftaları değiştikçe birleşik sahne ve katmanları otomatik güncelle
  useEffect(() => {
    if (!isCacheHydrated && cadSheets.length === 0) return;
    if (cadSheets.length === 0) {
      setDxfData(null);
      setDxfLayers([]);
      setDxfFileName(null);
      return;
    }

    const readyCount = cadSheets.filter((s) => s.status === 'ready').length;
    if (readyCount === 0) return;

    const merged = buildMergedCADState(cadSheets, dxfLayers);
    setDxfData(merged.mergedParsed);
    setDxfLayers(merged.mergedLayers);
    setDxfFileName(merged.mergedTitle);
  }, [cadSheets, isCacheHydrated]);

  useEffect(() => {
    if (!isCacheHydrated) return;
    saveWorkspaceMeta('dxfCrs', dxfCrs);
  }, [dxfCrs, isCacheHydrated]);

  const handleToggleCADSheetVisibility = (sheetId: string) => {
    setCadSheets((prev) =>
      prev.map((s) => {
        if (s.id !== sheetId) return s;
        const nextVisible = !s.visible;
        updateCachedCADSheetVisibility(sheetId, nextVisible);
        return { ...s, visible: nextVisible };
      })
    );
  };

  const handleRemoveCADSheet = (sheetId: string) => {
    setCadSheets((prev) => prev.filter((s) => s.id !== sheetId));
    deleteCachedCADSheet(sheetId);
  };

  const handleClearAllCADSheets = () => {
    setCadSheets([]);
    setDxfData(null);
    setDxfLayers([]);
    setDxfFileName(null);
    clearCachedCADSheets();
  };

  useEffect(() => {
    // No auto-trigger for hydraulic
  }, [currentStep]);

  const wgs84Bounds = React.useMemo(() => {
    if (!dem) return null;
    try {
      const fromCRS = selectedCRS.def;
      const toCRS = '+proj=longlat +datum=WGS84 +no_defs';
      
      const pSW = proj4(fromCRS, toCRS, [dem.xll, dem.yll]);
      const pNW = proj4(fromCRS, toCRS, [dem.xll, dem.yll + dem.height * dem.cellSize]);
      const pNE = proj4(fromCRS, toCRS, [dem.xll + dem.width * dem.cellSize, dem.yll + dem.height * dem.cellSize]);
      const pSE = proj4(fromCRS, toCRS, [dem.xll + dem.width * dem.cellSize, dem.yll]);
      
      const lats = [pSW[1], pNW[1], pNE[1], pSE[1]];
      const lons = [pSW[0], pNW[0], pNE[0], pSE[0]];

      const minLat = Math.min(...lats);
      const maxLat = Math.max(...lats);
      const minLon = Math.min(...lons);
      const maxLon = Math.max(...lons);

      return [[minLat, minLon], [maxLat, maxLon]] as [[number, number], [number, number]];
    } catch (e) {
      // Fallback if proj4 fails
      return [[coords.lat, coords.lon], [coords.lat + 0.01, coords.lon + 0.01]] as [[number, number], [number, number]];
    }
  }, [dem, selectedCRS.def, coords.lat, coords.lon]);

  useEffect(() => {
    if (dem) {
      // Generate Elevation Image with Hillshade (Shaded Relief)
      const canvas = document.createElement('canvas');
      canvas.width = dem.width;
      canvas.height = dem.height;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const imageData = ctx.createImageData(dem.width, dem.height);
        const d = imageData.data;
        const { width, height, data, cellSize } = dem;
        
        // Hillshade parameters
        const azimuth = 315; // Light from NW
        const altitude = 45;
        const zFactor = 2.0; // Exaggeration
        
        const zenith_rad = (90 - altitude) * Math.PI / 180;
        const azimuth_math = 360.0 - azimuth + 90.0;
        const azimuth_rad = (azimuth_math > 360 ? azimuth_math - 360 : azimuth_math) * Math.PI / 180;

        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const i = y * width + x;
            const idx = i * 4;
            
            const cellVal = data[i];
            if (isNaN(cellVal) || cellVal <= -9000) {
              d[idx] = 0;
              d[idx + 1] = 0;
              d[idx + 2] = 0;
              d[idx + 3] = 0;
              continue;
            }

            // 1. Calculate Hillshade using Horn's method (3x3)
            let hillshade = 1.0;
            if (x > 0 && x < width - 1 && y > 0 && y < height - 1) {
              const getSafe = (index: number) => {
                const v = data[index];
                return (!isNaN(v) && v > -9000) ? v : cellVal;
              };
              const a = getSafe((y - 1) * width + (x - 1));
              const b = getSafe((y - 1) * width + x);
              const c = getSafe((y - 1) * width + (x + 1));
              const d_val = getSafe(y * width + (x - 1));
              const f = getSafe(y * width + (x + 1));
              const g = getSafe((y + 1) * width + (x - 1));
              const h = getSafe((y + 1) * width + x);
              const k = getSafe((y + 1) * width + (x + 1));

              const dz_dx = ((c + 2 * f + k) - (a + 2 * d_val + g)) / (8 * cellSize);
              const dz_dy = ((g + 2 * h + k) - (a + 2 * b + c)) / (8 * cellSize);
              
              const slope_rad = Math.atan(zFactor * Math.sqrt(dz_dx * dz_dx + dz_dy * dz_dy));
              let aspect_rad = 0;
              if (dz_dx !== 0) {
                aspect_rad = Math.atan2(dz_dy, -dz_dx);
                if (aspect_rad < 0) aspect_rad += 2 * Math.PI;
              } else {
                if (dz_dy > 0) aspect_rad = Math.PI / 2;
                else if (dz_dy < 0) aspect_rad = 2 * Math.PI - Math.PI / 2;
                else aspect_rad = 0;
              }

              hillshade = Math.max(0, Math.cos(zenith_rad) * Math.cos(slope_rad) + 
                          Math.sin(zenith_rad) * Math.sin(slope_rad) * Math.cos(azimuth_rad - aspect_rad));
            }

            // 2. Calculate Color (Terrain / Hypsometric Tinting)
            const range = Math.max(0.001, dem.max - dem.min);
            const val = Math.max(0, Math.min(1, (cellVal - dem.min) / range));
            
            // Terrain Color Stops (R, G, B)
            const stops = [
              { pos: 0.0, color: [20, 120, 20] },
              { pos: 0.2, color: [80, 180, 80] },
              { pos: 0.4, color: [230, 230, 120] },
              { pos: 0.6, color: [200, 150, 80] },
              { pos: 0.8, color: [140, 70, 30] },
              { pos: 1.0, color: [255, 255, 255] }
            ];

            let r = 255, g_col = 255, b_col = 255;
            for (let s = 0; s < stops.length - 1; s++) {
              const s1 = stops[s];
              const s2 = stops[s + 1];
              if (val >= s1.pos && val <= s2.pos) {
                const f = (val - s1.pos) / (s2.pos - s1.pos);
                r = s1.color[0] + (s2.color[0] - s1.color[0]) * f;
                g_col = s1.color[1] + (s2.color[1] - s1.color[1]) * f;
                b_col = s1.color[2] + (s2.color[2] - s1.color[2]) * f;
                break;
              }
            }

            // 3. Blend Color with Hillshade
            const factor = 0.6 + (hillshade * 0.5); 
            d[idx] = Math.min(255, r * factor);
            d[idx + 1] = Math.min(255, g_col * factor);
            d[idx + 2] = Math.min(255, b_col * factor);
            d[idx + 3] = 255;
          }
        }
        // Generate Relief (Grayscale Hillshade Only) for Satellite Blending
        const reliefCanvas = document.createElement('canvas');
        reliefCanvas.width = dem.width;
        reliefCanvas.height = dem.height;
        const reliefCtx = reliefCanvas.getContext('2d');
        if (reliefCtx) {
          const reliefImageData = reliefCtx.createImageData(dem.width, dem.height);
          const rd = reliefImageData.data;
          
          for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
              const i = y * width + x;
              const idx = i * 4;
              
              // Recalculate or reuse hillshade for relief
              // We'll use the same logic as above but store in a second loop 
              // (or integrated if we prefer, but for clarity let's do it right here)
              
              let hs = 1.0;
              if (x > 0 && x < width - 1 && y > 0 && y < height - 1) {
                const a = data[(y - 1) * width + (x - 1)];
                const b = data[(y - 1) * width + x];
                const c = data[(y - 1) * width + (x + 1)];
                const d_val = data[y * width + (x - 1)];
                const f = data[y * width + (x + 1)];
                const g = data[(y + 1) * width + (x - 1)];
                const h = data[(y + 1) * width + x];
                const k = data[(y + 1) * width + (x + 1)];

                const dz_dx = ((c + 2 * f + k) - (a + 2 * d_val + g)) / (8 * cellSize);
                const dz_dy = ((g + 2 * h + k) - (a + 2 * b + c)) / (8 * cellSize);
                
                const slope_rad = Math.atan(zFactor * Math.sqrt(dz_dx * dz_dx + dz_dy * dz_dy));
                let aspect_rad = 0;
                if (dz_dx !== 0) {
                  aspect_rad = Math.atan2(dz_dy, -dz_dx);
                  if (aspect_rad < 0) aspect_rad += 2 * Math.PI;
                } else {
                  if (dz_dy > 0) aspect_rad = Math.PI / 2;
                  else if (dz_dy < 0) aspect_rad = 2 * Math.PI - Math.PI / 2;
                  else aspect_rad = 0;
                }

                hs = Math.max(0, Math.cos(zenith_rad) * Math.cos(slope_rad) + 
                             Math.sin(zenith_rad) * Math.sin(slope_rad) * Math.cos(azimuth_rad - aspect_rad));
              }

              // Relief blending needs neutral gray (128) for flat terrain
              // hs is ~0.707 for flat ground (45 deg sun).
              // We want hs=0.707 to map to 128 for 'overlay' or 'hard-light' blending.
              const gray = Math.max(0, Math.min(255, 128 + (hs - 0.707) * 180));
              rd[idx] = gray;
              rd[idx + 1] = gray;
              rd[idx + 2] = gray;
              rd[idx + 3] = 255;
            }
          }
          reliefCtx.putImageData(reliefImageData, 0, 0);
          const warpedRelief = reprojectCanvasToWgs84(reliefCanvas, dem, selectedCRS.def, wgs84Bounds);
          setReliefImage(warpedRelief);
        }

        ctx.putImageData(imageData, 0, 0);
        const warpedElev = reprojectCanvasToWgs84(canvas, dem, selectedCRS.def, wgs84Bounds);
        setElevationImage(warpedElev);
      }
    }
  }, [dem, selectedCRS.def, wgs84Bounds]);

  useEffect(() => {
    if (dem && flowAcc) {
      // Generate Stream Network Image
      const canvas = document.createElement('canvas');
      canvas.width = dem.width;
      canvas.height = dem.height;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const imageData = ctx.createImageData(dem.width, dem.height);
        const d = imageData.data;
        for (let i = 0; i < flowAcc.length; i++) {
          const idx = i * 4;
          if (flowAcc[i] > flowThreshold) {
            d[idx] = 0;
            d[idx + 1] = 150;
            d[idx + 2] = 255;
            d[idx + 3] = 255;
          } else {
            d[idx + 3] = 0;
          }
        }
        ctx.putImageData(imageData, 0, 0);
        const warpedStream = reprojectCanvasToWgs84(canvas, dem, selectedCRS.def, wgs84Bounds, {
          maxOutputDim: 2048,
          preserveOpaqueFeatures: true,
        });
        setStreamImage(warpedStream);
      }
    }
  }, [dem, flowAcc, flowThreshold, selectedCRS.def, wgs84Bounds]);

  useEffect(() => {
    if (!waterDepth || !dem || !connectedFloodMask) {
      setFloodImage(null);
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = dem.width;
    canvas.height = dem.height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const imageData = ctx.createImageData(dem.width, dem.height);
      const d = imageData.data;
      for (let i = 0; i < waterDepth.length; i++) {
        const idx = i * 4;
        if (connectedFloodMask[i] === 1) {
          const isRiskArea = Boolean(areaMask && areaMask[i] === 1);
          const wVal = Math.min(1, waterDepth[i] / 2);

          if (isRiskArea) {
            // Kırmızı renkli çalışma alanıyla kesişimi olan riskli alan
            d[idx] = 239; // R
            d[idx + 1] = Math.round(68 * (1 - wVal)); // G
            d[idx + 2] = Math.round(68 * (1 - wVal)); // B
            d[idx + 3] = 210; // Alpha ~82%
          } else {
            // Mavi renkli genel taşkın alanı
            d[idx] = 14; // R
            d[idx + 1] = Math.round(116 + 80 * (1 - wVal)); // G
            d[idx + 2] = 244; // B
            d[idx + 3] = 180; // Alpha ~70%
          }
        } else {
          d[idx + 3] = 0;
        }
      }
      ctx.putImageData(imageData, 0, 0);
      const warpedFlood = reprojectCanvasToWgs84(canvas, dem, selectedCRS.def, wgs84Bounds, {
        maxOutputDim: 2048,
        preserveOpaqueFeatures: true,
      });
      setFloodImage(warpedFlood);
    }
  }, [waterDepth, dem, connectedFloodMask, areaMask, selectedCRS.def, wgs84Bounds]);

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!dem || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const x = Math.floor(((e.clientX - rect.left) / rect.width) * dem.width);
    const y = Math.floor(((e.clientY - rect.top) / rect.height) * dem.height);
    
    setParams(prev => ({ ...prev, sourceX: x, sourceY: y }));
  };

  const parseKmlCoordinates = (xmlText: string): [number, number][] => {
    try {
      const parser = new DOMParser();
      const xmlDoc = parser.parseFromString(xmlText, "text/xml");
      const coordNodes = xmlDoc.getElementsByTagName("coordinates");
      
      const coords: [number, number][] = [];
      for (let i = 0; i < coordNodes.length; i++) {
        const text = coordNodes[i].textContent || '';
        const pairs = text.trim().split(/\s+/);
        for (const p of pairs) {
          if (!p) continue;
          const parts = p.split(',').map(Number);
          if (parts.length >= 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
            coords.push([parts[1], parts[0]]); // [lat, lon]
          }
        }
      }
      return coords;
    } catch (e) {
      console.error("KML Parse error:", e);
      return [];
    }
  };

  const computeScanlineAreaMask = (width: number, height: number, polygon: [number, number][]): Uint8Array => {
    const mask = new Uint8Array(width * height);
    if (polygon.length < 3) return mask;

    let minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < polygon.length; i++) {
      const y = polygon[i][1];
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }

    const startY = Math.max(0, Math.floor(minY));
    const endY = Math.min(height - 1, Math.ceil(maxY));
    const numEdges = polygon.length;

    for (let y = startY; y <= endY; y++) {
      const py = y + 0.5;
      const intersections: number[] = [];

      for (let i = 0; i < numEdges; i++) {
        const [x1, y1] = polygon[i];
        const [x2, y2] = polygon[(i + 1) % numEdges];

        if ((y1 <= py && y2 > py) || (y2 <= py && y1 > py)) {
          const xIntersect = x1 + (py - y1) * (x2 - x1) / (y2 - y1);
          intersections.push(xIntersect);
        }
      }

      intersections.sort((a, b) => a - b);

      for (let j = 0; j < intersections.length - 1; j += 2) {
        const xStart = Math.max(0, Math.floor(intersections[j]));
        const xEnd = Math.min(width - 1, Math.floor(intersections[j + 1]));
        for (let x = xStart; x <= xEnd; x++) {
          mask[y * width + x] = 1;
        }
      }
    }

    return mask;
  };

  useEffect(() => {
    if (areaKml && dem) {
      try {
        const gridPolygon: [number, number][] = [];
        for (const [lat, lon] of areaKml.coords) {
          if (isNaN(lat) || isNaN(lon)) continue;
          const projected = proj4('EPSG:4326', selectedCRS.def, [lon, lat]);
          if (!projected || isNaN(projected[0]) || isNaN(projected[1])) continue;
          const x = (projected[0] - dem.xll) / dem.cellSize;
          const y = dem.height - (projected[1] - dem.yll) / dem.cellSize;
          if (!isNaN(x) && !isNaN(y)) {
            gridPolygon.push([x, y]);
          }
        }
        if (gridPolygon.length >= 3) {
          const mask = computeScanlineAreaMask(dem.width, dem.height, gridPolygon);
          setAreaMask(mask);
        } else {
          setAreaMask(null);
        }
      } catch (e) {
        console.error("Failed to compute scanline mask:", e);
        setAreaMask(null);
      }
    } else {
      setAreaMask(null);
    }
  }, [areaKml, dem, selectedCRS]);

  useEffect(() => {
    if (sourceWgs && dem) {
      try {
        const [lat, lon] = sourceWgs;
        const projected = proj4('EPSG:4326', selectedCRS.def, [lon, lat]);
        const x = Math.floor((projected[0] - dem.xll) / dem.cellSize);
        const y = Math.floor(dem.height - (projected[1] - dem.yll) / dem.cellSize);
        if (x >= 0 && x < dem.width && y >= 0 && y < dem.height) {
          setParams(prev => ({ ...prev, sourceX: x, sourceY: y }));
        }
      } catch (e) {
        console.error("Failed to project source point:", e);
      }
    }
  }, [sourceWgs, dem, selectedCRS]);

  const handleKmlUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const text = event.target?.result as string;
      const coords = parseKmlCoordinates(text);
      if (coords.length >= 2) {
        setRiverKml({ name: file.name, coords });
      } else {
        alert("KML dosyasında geçerli çizgi/koordinat verisi bulunamadı.");
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleSourceKmlUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const text = event.target?.result as string;
      const coords = parseKmlCoordinates(text);
      if (coords.length > 0) {
        setSourceKmlName(file.name);
        setSourceWgs(coords[0]);
      } else {
        alert("KML dosyasında geçerli kaynak nokta koordinatı bulunamadı.");
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleAreaKmlUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const text = event.target?.result as string;
      const coords = parseKmlCoordinates(text);
      if (coords.length >= 3) {
        setAreaKml({ name: file.name, coords });
      } else {
        alert("İnceleme alanı KML dosyasında en az 3 nokta (poligon) bulunmalıdır.");
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleMapClick = (lat: number, lon: number) => {
    setSourceKmlName(null);
    setSourceWgs([lat, lon]);
    if (!dem) return;
    try {
      const projected = proj4('EPSG:4326', selectedCRS.def, [lon, lat]);
      const x = Math.floor((projected[0] - dem.xll) / dem.cellSize);
      const y = Math.floor(dem.height - (projected[1] - dem.yll) / dem.cellSize);
      
      if (x >= 0 && x < dem.width && y >= 0 && y < dem.height) {
        setParams(prev => ({ ...prev, sourceX: x, sourceY: y }));
      }
    } catch (e) {
      console.error("Map click projection failed", e);
    }
  };


  const demBoundaryWgs = React.useMemo(() => {
    if (!dem) return null;
    return extractDemBoundaryPolygons(dem, selectedCRS.def);
  }, [dem, selectedCRS.def]);

  const sourceElevation = React.useMemo<number | null>(() => {
    if (!sourceWgs || !dem || !dem.data) return null;
    try {
      const [lat, lon] = sourceWgs;
      const projected = proj4('EPSG:4326', selectedCRS.def, [lon, lat]);
      const x = Math.floor((projected[0] - dem.xll) / dem.cellSize);
      const y = Math.floor(dem.height - (projected[1] - dem.yll) / dem.cellSize);
      if (x >= 0 && x < dem.width && y >= 0 && y < dem.height) {
        const val = dem.data[y * dem.width + x];
        if (!isNaN(val) && val > -9000 && val < 90000) {
          return Number(val.toFixed(2));
        }
      }
    } catch (e) {
      console.error("Failed to calculate source elevation:", e);
    }
    return null;
  }, [sourceWgs, dem, selectedCRS]);

  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!dem || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { width, height, data, slope, min, max } = dem;
    canvas.width = width;
    canvas.height = height;

    const imageData = ctx.createImageData(width, height);
    const d = imageData.data;

    for (let i = 0; i < data.length; i++) {
      let r, g, b;
      const x = i % width;
      const y = Math.floor(i / width);

      if (viewMode === 'height') {
        const val = (data[i] - min) / (max - min);
        r = g = b = val * 255;
      } else if (viewMode === 'slope' && slope) {
        const val = Math.min(1, slope[i] * 5); // Scale for visibility
        r = val * 255;
        g = (1 - val) * 255;
        b = 0;
      } else if (viewMode === 'flow' && flowAcc) {
        const isBed = flowAcc[i] > flowThreshold;
        if (isBed) {
          r = 0;
          g = 100;
          b = 255;
        } else {
          const val = Math.min(1, Math.log(flowAcc[i]) / Math.log(flowThreshold));
          r = 20;
          g = 20 + val * 30;
          b = 40 + val * 40;
        }
      } else {
        r = g = b = 0;
      }
      
      // Overlay water depth using unified connected flood mask
      if (waterDepth && connectedFloodMask && connectedFloodMask[i] === 1) {
        const wVal = Math.min(1, waterDepth[i] / 2);
        r = r * (1 - wVal);
        g = g * (1 - wVal);
        b = 255 * wVal + b * (1 - wVal);
      }
      
      const idx = i * 4;
      d[idx] = r;
      d[idx + 1] = g;
      d[idx + 2] = b;
      d[idx + 3] = 255;
    }

    ctx.putImageData(imageData, 0, 0);

    // Draw Source Point
    if (params.sourceX >= 0 && params.sourceY >= 0) {
      ctx.beginPath();
      ctx.arc(params.sourceX, params.sourceY, 5, 0, 2 * Math.PI);
      ctx.fillStyle = "#3b82f6";
      ctx.strokeStyle = "white";
      ctx.lineWidth = 2;
      ctx.fill();
      ctx.stroke();
      
      // Pulsing effect simulation (static for canvas but we can draw a ring)
      ctx.beginPath();
      ctx.arc(params.sourceX, params.sourceY, 10, 0, 2 * Math.PI);
      ctx.strokeStyle = "rgba(59, 130, 246, 0.5)";
      ctx.stroke();
    }
  }, [dem, viewMode, flowAcc, waterDepth, connectedFloodMask]);

  const [validationReport, setValidationReport] = useState<{
    minHeight: number;
    maxHeight: number;
    avgHeight: number;
    maxSlope: number;
    avgSlope: number;
    isValid: boolean;
  } | null>(null);

  const calculateSlope = (data: Float32Array, width: number, height: number, cellSize: number, lat?: number) => {
    const slope = new Float32Array(width * height);
    let maxSlope = 0;
    let sumSlope = 0;

    // Heuristic: If cellSize is very small, it's likely in degrees (WGS84)
    // We need to convert horizontal distance to meters for a meaningful slope %
    let effectiveCellSize = cellSize;
    if (cellSize < 0.1 && lat !== undefined) {
      // 1 degree latitude is ~111.32 km
      // 1 degree longitude is ~111.32 * cos(lat) km
      const metersPerDegree = 111320; 
      const latRad = (lat * Math.PI) / 180;
      const metersPerDegreeLon = metersPerDegree * Math.cos(latRad);
      // Use average for simplicity in gradient calculation
      effectiveCellSize = cellSize * (metersPerDegree + metersPerDegreeLon) / 2;
    }

    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const i = y * width + x;
        
        // 3x3 Sobel-like filter for gradients
        const dzdx = ((data[i - width + 1] + 2 * data[i + 1] + data[i + width + 1]) - 
                      (data[i - width - 1] + 2 * data[i - 1] + data[i + width - 1])) / (8 * effectiveCellSize);
        
        const dzdy = ((data[i + width - 1] + 2 * data[i + width] + data[i + width + 1]) - 
                      (data[i - width - 1] + 2 * data[i - width] + data[i - width + 1])) / (8 * effectiveCellSize);
        
        const s = Math.sqrt(dzdx * dzdx + dzdy * dzdy);
        slope[i] = s;
        if (s > maxSlope) maxSlope = s;
        sumSlope += s;
      }
    }

    return { 
      data: slope, 
      maxSlope: maxSlope * 100, // as percentage
      avgSlope: (sumSlope / (width * height)) * 100 
    };
  };

  const loadDemFile = async (file: File) => {
    setDemFileName(file.name);
    setDemSourceFile(file);
    setIsDemLoading(true);
    setDemUploadProgress(5);
    setDemLoadingStatus('Dosya okunuyor...');
    await new Promise(r => setTimeout(r, 20));

    try {
      const lowerName = file.name.toLowerCase();
      if (lowerName.endsWith('.tif') || lowerName.endsWith('.tiff')) {
        await handleGeoTIFF(file);
      } else {
        const reader = new FileReader();
        reader.onprogress = (evt) => {
          if (evt.lengthComputable) {
            const pct = Math.round((evt.loaded / evt.total) * 35) + 5;
            setDemUploadProgress(pct);
          }
        };
        reader.onload = async (event) => {
          const text = event.target?.result as string;
          await parseASCII(text, file.name, file.size);
        };
        reader.onerror = () => {
          setIsDemLoading(false);
          setDemUploadProgress(0);
          alert("Dosya okunamadı.");
        };
        reader.readAsText(file);
      }
    } catch (err) {
      console.error("DEM upload error:", err);
      setIsDemLoading(false);
      setDemUploadProgress(0);
    }
  };

  const handleDemUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await loadDemFile(file);
    e.target.value = '';
  };

  const handleGeoTIFF = async (file: File) => {
    try {
      const streamed = await streamGeoTiffFromFile(file, {
        maxDim: 2048,
        maxPixels: 2048 * 2048,
        fallbackOrigin: { xll: coords.lon, yll: coords.lat, cellSize: 10 },
        onProgress: (pct, message) => {
          setDemUploadProgress(pct);
          setDemLoadingStatus(message);
        },
      });

      const {
        data: floatData,
        width,
        height,
        rawWidth,
        rawHeight,
        downsampleFactor,
        xll,
        yll,
        cellSize,
        rawCellSize,
        min,
        max,
        validSum,
        validCount,
      } = streamed;

      setDemUploadProgress(80);
      setDemLoadingStatus('Eğim (Slope) matrisi hesaplanıyor...');
      await new Promise(r => setTimeout(r, 10));

      const slopeInfo = calculateSlope(floatData, width, height, cellSize, yll);
      
      // Start flow accumulation calculation in background
      const flowWorker = new Worker(new URL('./workers/flow-accumulation-worker.ts', import.meta.url), { type: 'module' });
      flowWorker.onmessage = (e) => {
        if (e.data.accumulation) {
          setFlowAcc(e.data.accumulation);
          flowWorker.terminate();
        }
      };
      flowWorker.postMessage({
        dem: floatData,
        width,
        height,
        params: { cellSize }
      });

      setDemUploadProgress(92);
      setDemLoadingStatus('Topografya IndexedDB önbelleğine kaydediliyor...');
      await new Promise(r => setTimeout(r, 10));

      const report = {
        minHeight: min,
        maxHeight: max,
        avgHeight: validCount > 0 ? validSum / validCount : 0,
        maxSlope: slopeInfo.maxSlope,
        avgSlope: slopeInfo.avgSlope,
        isValid: max > min && cellSize > 0
      };

      setDem({
        data: floatData,
        slope: slopeInfo.data,
        width,
        height,
        min,
        max,
        xll,
        yll,
        cellSize
      });

      setValidationReport(report);
      
      setCoords({
        lon: xll,
        lat: yll,
        cellSize: cellSize
      });

      setParams(prev => ({ ...prev, sourceX: Math.floor(width / 2), sourceY: Math.floor(height / 2) }));
      setWaterDepth(null);
      setFloodImage(null);
      setSimSourceCell(null);

      await saveCachedDEM({
        id: 'active-2d-dem',
        fileName: file.name,
        fileSize: file.size,
        crsCode: selectedCRS.code,
        width,
        height,
        rawWidth,
        rawHeight,
        downsampleFactor,
        min,
        max,
        xll,
        yll,
        cellSize,
        rawCellSize,
        data: floatData,
        slope: slopeInfo.data,
        validationReport: report,
        updatedAt: Date.now(),
      });

      setDemUploadProgress(100);
      setDemLoadingStatus(
        downsampleFactor > 1.05
          ? `Tamamlandı (${rawWidth}×${rawHeight} → ${width}×${height} otomatik örneklendi)`
          : 'Tamamlandı'
      );
      await new Promise(r => setTimeout(r, 250));
      setIsDemLoading(false);
    } catch (err) {
      console.error("GeoTIFF parsing error:", err);
      setIsDemLoading(false);
      setDemUploadProgress(0);
      alert("GeoTIFF dosyası işlenirken hata oluştu.");
    }
  };

  const parseASCII = async (text: string, sourceFileName = 'dem.asc', sourceFileSize = 0) => {
    try {
      setDemUploadProgress(40);
      setDemLoadingStatus('ASCII verisi satırlara ayrılıyor...');
      await new Promise(r => setTimeout(r, 10));

      const lines = text.split('\n');
      let width = 0, height = 0, xll = 0, yll = 0, cellSize = 0, nodata = -9999;
      let dataStartLine = 0;

      for (let i = 0; i < 10; i++) {
        if (!lines[i]) continue;
        const parts = lines[i].trim().split(/\s+/);
        const key = parts[0].toLowerCase();
        const val = parseFloat(parts[1]);

        if (key === 'ncols') width = val;
        else if (key === 'nrows') height = val;
        else if (key === 'cellsize') cellSize = val;
        else if (key === 'nodata_value') nodata = val;
        else if (key === 'xllcorner') xll = val;
        else if (key === 'yllcorner') yll = val;
        else if (key === 'xllcenter') xll = val - (cellSize > 0 ? 0.5 * cellSize : 0);
        else if (key === 'yllcenter') yll = val - (cellSize > 0 ? 0.5 * cellSize : 0);
        
        if (!isNaN(val) && i > 0 && !['ncols', 'nrows', 'xllcorner', 'yllcorner', 'xllcenter', 'yllcenter', 'cellsize', 'nodata_value'].includes(key)) {
          dataStartLine = i;
          break;
        }
        if (i === 5) dataStartLine = 6;
      }

      setDemUploadProgress(55);
      setDemLoadingStatus('Sayısal piksel matrisi oluşturuluyor...');
      await new Promise(r => setTimeout(r, 10));

      const data = new Float32Array(width * height);
      let min = Infinity, max = -Infinity;
      let validSum = 0, validCount = 0;

      // First pass: find min/max and identify NoData
      for (let i = dataStartLine; i < lines.length; i++) {
        const rowValues = lines[i].trim().split(/\s+/);
        for (const valStr of rowValues) {
          if (valStr === '') continue;
          const val = parseFloat(valStr);
          if (val !== nodata && !isNaN(val) && val > -9000) {
            if (val < min) min = val;
            if (val > max) max = val;
          }
        }
      }

      if (min === Infinity) {
        min = 0;
        max = 1;
      }

      setDemUploadProgress(70);
      setDemLoadingStatus('Yükseklik değerleri dolduruluyor...');
      await new Promise(r => setTimeout(r, 10));

      // Second pass: fill data, marking NoData as NaN
      let currentIdx = 0;
      for (let i = dataStartLine; i < lines.length; i++) {
        const rowValues = lines[i].trim().split(/\s+/);
        for (const valStr of rowValues) {
          if (valStr === '') continue;
          const val = parseFloat(valStr);
          if (val !== nodata && !isNaN(val) && val > -9000) {
            data[currentIdx] = val;
            validSum += val;
            validCount++;
          } else {
            data[currentIdx] = NaN;
          }
          currentIdx++;
          if (currentIdx >= width * height) break;
        }
        if (currentIdx >= width * height) break;
      }

      setDemUploadProgress(85);
      setDemLoadingStatus('Eğim analizi yapılıyor...');
      await new Promise(r => setTimeout(r, 10));

      const slopeInfo = calculateSlope(data, width, height, cellSize, yll);
      
      // Start flow accumulation calculation in background
      const flowWorker = new Worker(new URL('./workers/flow-accumulation-worker.ts', import.meta.url), { type: 'module' });
      flowWorker.onmessage = (e) => {
        if (e.data.accumulation) {
          setFlowAcc(e.data.accumulation);
          flowWorker.terminate();
        }
      };
      flowWorker.postMessage({
        dem: data,
        width,
        height,
        params: { cellSize }
      });

      setDemUploadProgress(95);
      setDemLoadingStatus('Veriler haritaya yükleniyor...');
      await new Promise(r => setTimeout(r, 10));

      setDem({
        data,
        slope: slopeInfo.data,
        width,
        height,
        min,
        max,
        xll,
        yll,
        cellSize
      });

      const report = {
        minHeight: min,
        maxHeight: max,
        avgHeight: validCount > 0 ? validSum / validCount : 0,
        maxSlope: slopeInfo.maxSlope,
        avgSlope: slopeInfo.avgSlope,
        isValid: max > min && cellSize > 0
      };

      setValidationReport(report);

      setCoords({ lat: yll, lon: xll, cellSize });
      setParams(prev => ({ ...prev, sourceX: Math.floor(width / 2), sourceY: Math.floor(height / 2) }));
      setWaterDepth(null);
      setFloodImage(null);
      setSimSourceCell(null);

      await saveCachedDEM({
        id: 'active-2d-dem',
        fileName: sourceFileName,
        fileSize: sourceFileSize || text.length,
        crsCode: selectedCRS.code,
        width,
        height,
        rawWidth: width,
        rawHeight: height,
        downsampleFactor: 1,
        min,
        max,
        xll,
        yll,
        cellSize,
        rawCellSize: cellSize,
        data,
        slope: slopeInfo.data,
        validationReport: report,
        updatedAt: Date.now(),
      });

      setDemUploadProgress(100);
      setDemLoadingStatus('Tamamlandı');
      await new Promise(r => setTimeout(r, 200));
      setIsDemLoading(false);
    } catch (err) {
      console.error("ASCII parsing error:", err);
      setIsDemLoading(false);
      setDemUploadProgress(0);
      alert("ASCII dosyası işlenirken hata oluştu.");
    }
  };

  const startSimulation = () => {
    try {
      if (!dem) {
        console.error("Simulation failed: DEM data is missing.");
        return;
      }
      setIsSimulating(true);
      setProgress(0);

      if (workerRef.current) {
        console.log("Terminating existing worker...");
        workerRef.current.terminate();
      }

      const worker = new BathtubWorker();
      workerRef.current = worker;

      let simulatedProgress = 0;
      const progressInterval = setInterval(() => {
        simulatedProgress += (100 - simulatedProgress) * 0.12; // Smooth cubic deceleration
        setProgress(Math.min(95, simulatedProgress));
      }, 150);

      worker.onerror = (err) => {
        clearInterval(progressInterval);
        console.error("Worker error details:", {
          message: err.message,
          filename: err.filename,
          lineno: err.lineno,
          colno: err.colno,
          error: err.error
        });
        setIsSimulating(false);
        alert("Simülasyon başlatılırken bir hata oluştu. Lütfen tarayıcı konsolunu (F12) kontrol edin.");
      };

      worker.onmessage = (e) => {
        if (e.data.type === 'progress') {
          if (e.data.waterDepth) {
            setWaterDepth(e.data.waterDepth);
          }
        } else if (e.data.type === 'complete') {
          clearInterval(progressInterval);
          setProgress(100);
          if (typeof e.data.sourceX === 'number' && typeof e.data.sourceY === 'number') {
            setSimSourceCell({ x: e.data.sourceX, y: e.data.sourceY });
          }
          setWaterDepth(e.data.waterDepth);
          // Small visual delay for the "100%" complete state to be seen satisfyingly
          setTimeout(() => {
            setIsSimulating(false);
            setCurrentStep(5);
          }, 350);
        }
      };

    let effectiveCellSize = coords.cellSize;
    if (coords.cellSize < 0.1) {
      const metersPerDegree = 111320;
      const latRad = (coords.lat * Math.PI) / 180;
      const metersPerDegreeLon = metersPerDegree * Math.cos(latRad);
      effectiveCellSize = coords.cellSize * (metersPerDegree + metersPerDegreeLon) / 2;
    }

    let finalSourceX = params.sourceX;
    let finalSourceY = params.sourceY;

    // If no source KML, try to find highest point on river
    if (!sourceWgs && riverKml && dem) {
      let maxElev = -Infinity;
      for (const [lat, lon] of riverKml.coords) {
        try {
          const projected = proj4('EPSG:4326', selectedCRS.def, [lon, lat]);
          const x = Math.floor((projected[0] - dem.xll) / dem.cellSize);
          const y = Math.floor(dem.height - (projected[1] - dem.yll) / dem.cellSize);
          
          if (x >= 0 && x < dem.width && y >= 0 && y < dem.height) {
            const elev = dem.data[y * dem.width + x];
            if (elev > maxElev) {
              maxElev = elev;
              finalSourceX = x;
              finalSourceY = y;
            }
          }
        } catch (e) {}
      }
    }

    const effectiveTargetElev = waterLevelMode === 'targetElev' 
      ? (targetWaterElevation ?? (sourceElevation !== null ? sourceElevation + bathtubLevel : 6.0))
      : (sourceElevation !== null ? sourceElevation + bathtubLevel : undefined);

    const effectiveWaterLevel = waterLevelMode === 'targetElev' && sourceElevation !== null && targetWaterElevation !== null
      ? Math.max(0.01, targetWaterElevation - sourceElevation)
      : bathtubLevel;

    worker.postMessage({
      dem: dem.data,
      width: dem.width,
      height: dem.height,
      areaMask: areaMask,
      params: { 
        ...params, 
        sourceX: finalSourceX,
        sourceY: finalSourceY,
        cellSize: effectiveCellSize,
        waterLevel: effectiveWaterLevel,
        levelMode: waterLevelMode,
        targetElevation: effectiveTargetElev
      }
    });
  } catch (error) {
      console.error("Failed to start simulation:", error);
      setIsSimulating(false);
      alert("Simülasyon başlatılamadı. Lütfen tarayıcı konsolunu kontrol edin.");
    }
  };

  const buildStaticKmlString = (): string | null => {
    if (!dem || !waterDepth || !connectedFloodMask) return null;
    
    let kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>HydroFlood Taşkın Analiz Raporu</name>
    
    <!-- STYLES -->
    <Style id="study_area_style">
      <LineStyle>
        <color>ff00ff00</color> <!-- Tam Opak Yeşil Çizgi -->
        <width>2.5</width>
      </LineStyle>
      <PolyStyle>
        <color>1e00ff00</color> <!-- %12 Şeffaf Yeşil Dolgu -->
      </PolyStyle>
    </Style>

    <Style id="source_point_style">
      <IconStyle>
        <color>ff0000ff</color> <!-- Tam Opak Kırmızı İkon KML formatı (aabbggrr) -->
        <scale>1.2</scale>
        <Icon>
          <href>http://maps.google.com/mapfiles/kml/shapes/placemark_circle.png</href>
        </Icon>
      </IconStyle>
    </Style>

    <Style id="flood_area_style">
      <PolyStyle>
        <color>99ffaa00</color> <!-- %60 Opaklıkta Turkuaz/Mavi -->
        <outline>0</outline>
      </PolyStyle>
    </Style>

    <Style id="river_line_style">
      <LineStyle>
        <color>ffffaa00</color>
        <width>3.5</width>
      </LineStyle>
    </Style>

    <Style id="risk_area_style">
      <PolyStyle>
        <color>990000ff</color> <!-- %60 Opaklıkta Kırmızı -->
        <outline>0</outline>
      </PolyStyle>
    </Style>
`;

    const transform = (x: number, y: number) => {
      if (selectedCRS.code === 'EPSG:4326') return [x, y];
      try {
        return proj4(selectedCRS.def, 'EPSG:4326', [x, y]);
      } catch (e) {
        return [x, y];
      }
    };

    // Helper to calculate intersected polygons using turf.js safely
    const safeIntersect = (poly1: any, poly2: any) => {
      try {
        const fc = turf.featureCollection([poly1, poly2]);
        return turf.intersect(fc as any);
      } catch (e) {
        try {
          return (turf as any).intersect(poly1, poly2);
        } catch (err) {
          console.error("Turf intersect fallback failed:", err);
          return null;
        }
      }
    };

    // Helper to convert GeoJSON geometry to KML <Polygon> elements
    const geojsonToKmlPolygons = (geom: any): string[] => {
      if (!geom) return [];
      const polys: string[] = [];

      const convertPolygonCoordinates = (rings: number[][][]) => {
        if (rings.length === 0) return '';
        const outerRing = rings[0].map(c => `${c[0]},${c[1]},0`).join(' ');
        let kmlPoly = `          <Polygon>
            <outerBoundaryIs><LinearRing><coordinates>${outerRing}</coordinates></LinearRing></outerBoundaryIs>`;
        
        for (let i = 1; i < rings.length; i++) {
          const innerRing = rings[i].map(c => `${c[0]},${c[1]},0`).join(' ');
          kmlPoly += `\n            <innerBoundaryIs><LinearRing><coordinates>${innerRing}</coordinates></LinearRing></innerBoundaryIs>`;
        }
        kmlPoly += '\n          </Polygon>';
        return kmlPoly;
      };

      if (geom.type === 'Polygon') {
        const kmlStr = convertPolygonCoordinates(geom.coordinates);
        if (kmlStr) polys.push(kmlStr);
      } else if (geom.type === 'MultiPolygon') {
        for (const polyCoords of geom.coordinates) {
          const kmlStr = convertPolygonCoordinates(polyCoords);
          if (kmlStr) polys.push(kmlStr);
        }
      } else if (geom.type === 'GeometryCollection') {
        for (const subGeom of geom.geometries) {
          polys.push(...geojsonToKmlPolygons(subGeom));
        }
      }

      return polys;
    };

    // Helper to do greedy rectangle merging to build raw structures
    interface FloodRect {
      p1: number[];
      p2: number[];
      p3: number[];
      p4: number[];
    }

    const getMergedRectangles = (maskFn: (idx: number) => boolean): FloodRect[] => {
      const visited = new Uint8Array(dem.width * dem.height);
      const rects: FloodRect[] = [];

      for (let y = 0; y < dem.height; y++) {
        for (let x = 0; x < dem.width; x++) {
          const idx = y * dem.width + x;
          if (visited[idx]) continue;

          if (!maskFn(idx)) {
            visited[idx] = 1;
            continue;
          }

          // Find max width for this rectangle
          let width = 0;
          while (x + width + 1 < dem.width) {
            const nextIdx = y * dem.width + (x + width + 1);
            if (visited[nextIdx] || !maskFn(nextIdx)) break;
            width += 1;
          }

          // Find max height for this rectangle
          let height = 0;
          let canExpandDown = true;
          while (y + height + 1 < dem.height && canExpandDown) {
            for (let wx = 0; wx <= width; wx++) {
              const downIdx = (y + height + 1) * dem.width + (x + wx);
              if (visited[downIdx] || !maskFn(downIdx)) {
                canExpandDown = false;
                break;
              }
            }
            if (canExpandDown) height += 1;
          }

          // Mark as visited
          for (let hy = 0; hy <= height; hy++) {
            for (let wx = 0; wx <= width; wx++) {
              visited[(y + hy) * dem.width + (x + wx)] = 1;
            }
          }

          // Create exact projected coordinates (xmin, ymax, xmax, ymin) using DEM metadata
          const xmin = dem.xll + (x * dem.cellSize);
          const xmax = dem.xll + ((x + width + 1) * dem.cellSize);
          const ymax = dem.yll + ((dem.height - y) * dem.cellSize);
          const ymin = ymax - ((height + 1) * dem.cellSize);

          const p1 = transform(xmin, ymax);
          const p2 = transform(xmax, ymax);
          const p3 = transform(xmax, ymin);
          const p4 = transform(xmin, ymin);

          rects.push({ p1, p2, p3, p4 });
        }
      }
      return rects;
    };

    // Generate total flood area merged rectangles using the exact shared connected mask
    const floodRects = getMergedRectangles((idx) => connectedFloodMask[idx] === 1);
    const floodPolygons = floodRects.map(r => `          <Polygon>
            <outerBoundaryIs><LinearRing><coordinates>
              ${r.p1[0]},${r.p1[1]},0 ${r.p2[0]},${r.p2[1]},0 ${r.p3[0]},${r.p3[1]},0 ${r.p4[0]},${r.p4[1]},0 ${r.p1[0]},${r.p1[1]},0
            </coordinates></LinearRing></outerBoundaryIs>
          </Polygon>`);

    // Generate Risk Area Polygons (Fast scanline grid mask intersection instead of 50k Turf vector calls)
    let riskRects: FloodRect[] = [];
    if (areaMask) {
      riskRects = getMergedRectangles((idx) => connectedFloodMask[idx] === 1 && areaMask[idx] === 1);
    } else {
      riskRects = floodRects;
    }

    const riskPolygons = riskRects.map(r => `          <Polygon>
            <outerBoundaryIs><LinearRing><coordinates>
              ${r.p1[0]},${r.p1[1]},0 ${r.p2[0]},${r.p2[1]},0 ${r.p3[0]},${r.p3[1]},0 ${r.p4[0]},${r.p4[1]},0 ${r.p1[0]},${r.p1[1]},0
            </coordinates></LinearRing></outerBoundaryIs>
          </Polygon>`);

    // 1. Çalışma Alanı Layer
    if (areaKml) {
      kml += `    <Placemark>
      <name>1- Çalışma Alanı</name>
      <description>Yüklenen Çalışma Alanı Sınırı (${areaKml.name})</description>
      <styleUrl>#study_area_style</styleUrl>
      <Polygon>
        <outerBoundaryIs><LinearRing><coordinates>
          ${areaKml.coords.map(([lat, lon]) => `${lon},${lat},0`).join(' ')}
        </coordinates></LinearRing></outerBoundaryIs>
      </Polygon>
    </Placemark>\n`;
    } else if (demBoundaryWgs && demBoundaryWgs.length > 0) {
      const polyStrList = demBoundaryWgs.map(loop => `      <Polygon>
        <outerBoundaryIs><LinearRing><coordinates>
          ${loop.map(([lon, lat]) => `${lon},${lat},0`).join(' ')}
        </coordinates></LinearRing></outerBoundaryIs>
      </Polygon>`);
      kml += `    <Placemark>
      <name>1- Çalışma Alanı</name>
      <description>DEM Yükseklik Verisi Gerçek Dış Sınırı (Çalışma Alanı)</description>
      <styleUrl>#study_area_style</styleUrl>
${polyStrList.length > 1 ? `      <MultiGeometry>\n${polyStrList.join('\n')}\n      </MultiGeometry>` : polyStrList[0]}
    </Placemark>\n`;
    } else if (wgs84Bounds) {
      kml += `    <Placemark>
      <name>1- Çalışma Alanı</name>
      <description>DEM Coğrafi Matriks Sınırları (Çalışma Alanı)</description>
      <styleUrl>#study_area_style</styleUrl>
      <Polygon>
        <outerBoundaryIs><LinearRing><coordinates>
          ${wgs84Bounds[0][1]},${wgs84Bounds[0][0]},0
          ${wgs84Bounds[1][1]},${wgs84Bounds[0][0]},0
          ${wgs84Bounds[1][1]},${wgs84Bounds[1][0]},0
          ${wgs84Bounds[0][1]},${wgs84Bounds[1][0]},0
          ${wgs84Bounds[0][1]},${wgs84Bounds[0][0]},0
        </coordinates></LinearRing></outerBoundaryIs>
      </Polygon>
    </Placemark>\n`;
    }

    // 1B. Dere Ekseni Layer
    if (riverKml && riverKml.coords && riverKml.coords.length >= 2) {
      kml += `    <Placemark>
      <name>Dere Ekseni (${riverKml.name || 'Dere Hattı'})</name>
      <description>Yüklenen veya Çizilen Dere Ekseni</description>
      <styleUrl>#river_line_style</styleUrl>
      <LineString>
        <tessellate>1</tessellate>
        <coordinates>
          ${riverKml.coords.map(([lat, lon]: [number, number]) => `${lon},${lat},0`).join(' ')}
        </coordinates>
      </LineString>
    </Placemark>\n`;
    }

    // 2. Kaynak Noktası Layer
    if (sourceWgs) {
      const elevZ = sourceElevation !== null ? sourceElevation : 0;
      const effectiveWse = waterLevelMode === 'targetElev' && targetWaterElevation !== null 
        ? targetWaterElevation 
        : (sourceElevation !== null ? sourceElevation + bathtubLevel : elevZ + bathtubLevel);
      kml += `    <Placemark>
      <name>2- Kaynak Noktası (Kot: ${elevZ.toFixed(2)} m, Su Kotu: ${effectiveWse.toFixed(2)} m)</name>
      <description>Simülasyon Başlangıç Noktası Koordinatları. DEM Zemin Kotu: ${elevZ.toFixed(2)} m, Doldurulan Su Kotu (WSE): ${effectiveWse.toFixed(2)} m</description>
      <styleUrl>#source_point_style</styleUrl>
      <Point>
        <coordinates>${sourceWgs[1]},${sourceWgs[0]},${elevZ}</coordinates>
      </Point>
    </Placemark>\n`;
    }

    // 3. Riskli Alan Layer
    if (riskPolygons.length > 0) {
      kml += `    <Placemark>
      <name>3- Riskli Alan</name>
      <description>Üretilen Taşkın Alanı ile Çalışma Alanının Kesişiminden Oluşan Riskli Alan</description>
      <styleUrl>#risk_area_style</styleUrl>
      <MultiGeometry>
${riskPolygons.join('\n')}
      </MultiGeometry>
    </Placemark>\n`;
    }

    // 4. Taşkın Alanı Layer
    if (floodPolygons.length > 0) {
      kml += `    <Placemark>
      <name>4- Taşkın Alanı</name>
      <description>Simülasyon Sonucunda Oluşan Toplam Taşkın Alanı Sınırları</description>
      <styleUrl>#flood_area_style</styleUrl>
      <MultiGeometry>
${floodPolygons.join('\n')}
      </MultiGeometry>
    </Placemark>\n`;
    }

    kml += `  </Document>
</kml>`;
    return kml;
  };

  const buildStaticGeoJsonObject = () => {
    if (!dem || !waterDepth || !connectedFloodMask) return null;
    const transform = (x: number, y: number) => {
      if (selectedCRS.code === 'EPSG:4326') return [x, y];
      try {
        return proj4(selectedCRS.def, 'EPSG:4326', [x, y]);
      } catch {
        return [x, y];
      }
    };

    const features: any[] = [];
    if (areaKml && areaKml.coords.length >= 3) {
      features.push({
        type: 'Feature',
        properties: { layerType: 'study_area', name: areaKml.name },
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              ...areaKml.coords.map(([lat, lon]) => [lon, lat]),
              [areaKml.coords[0][1], areaKml.coords[0][0]],
            ],
          ],
        },
      });
    }
    if (riverKml && riverKml.coords.length >= 2) {
      features.push({
        type: 'Feature',
        properties: { layerType: 'river_centerline', name: riverKml.name },
        geometry: {
          type: 'LineString',
          coordinates: riverKml.coords.map(([lat, lon]) => [lon, lat]),
        },
      });
    }
    if (sourceWgs) {
      features.push({
        type: 'Feature',
        properties: {
          layerType: 'source_point',
          name: sourceKmlName || 'Kaynak Noktası',
          elevationM: sourceElevation ?? null,
        },
        geometry: {
          type: 'Point',
          coordinates: [sourceWgs[1], sourceWgs[0]],
        },
      });
    }

    // Add merged flood bounding cells as GeoJSON polygons (sample stride for compact GIS output)
    const visited = new Uint8Array(dem.width * dem.height);
    const floodCoords: number[][][][] = [];
    for (let y = 0; y < dem.height; y++) {
      for (let x = 0; x < dem.width; x++) {
        const idx = y * dem.width + x;
        if (visited[idx] || connectedFloodMask[idx] !== 1) {
          visited[idx] = 1;
          continue;
        }
        let w = 0;
        while (x + w + 1 < dem.width) {
          const nIdx = y * dem.width + (x + w + 1);
          if (visited[nIdx] || connectedFloodMask[nIdx] !== 1) break;
          w++;
        }
        let h = 0;
        let canExpand = true;
        while (y + h + 1 < dem.height && canExpand) {
          for (let wx = 0; wx <= w; wx++) {
            const dIdx = (y + h + 1) * dem.width + (x + wx);
            if (visited[dIdx] || connectedFloodMask[dIdx] !== 1) {
              canExpand = false;
              break;
            }
          }
          if (canExpand) h++;
        }
        for (let hy = 0; hy <= h; hy++) {
          for (let wx = 0; wx <= w; wx++) {
            visited[(y + hy) * dem.width + (x + wx)] = 1;
          }
        }
        const xmin = dem.xll + x * dem.cellSize;
        const xmax = dem.xll + (x + w + 1) * dem.cellSize;
        const ymax = dem.yll + (dem.height - y) * dem.cellSize;
        const ymin = ymax - (h + 1) * dem.cellSize;
        const p1 = transform(xmin, ymax);
        const p2 = transform(xmax, ymax);
        const p3 = transform(xmax, ymin);
        const p4 = transform(xmin, ymin);
        floodCoords.push([[p1, p2, p3, p4, p1]]);
      }
    }

    if (floodCoords.length > 0) {
      features.push({
        type: 'Feature',
        properties: {
          layerType: 'flood_extent',
          name: 'Statik Taşkın Yayılım Alanı',
          totalAreaM2: stats ? Math.round(stats.totalArea) : null,
          maxDepthM: stats ? Number(stats.maxDepth.toFixed(2)) : null,
        },
        geometry: {
          type: 'MultiPolygon',
          coordinates: floodCoords,
        },
      });
    }

    return { type: 'FeatureCollection', features };
  };

  const exportToKml = () => {
    const kml = buildStaticKmlString();
    if (!kml) return;

    const blob = new Blob([kml], { type: 'application/vnd.google-earth.kml+xml' });
    const url = URL.createObjectURL(blob);
    
    // Format: HydroFlood_ggaayyyy_saat.kml (e.g., HydroFlood_08062026_1303.kml)
    const d = new Date();
    const pad = (num: number) => String(num).padStart(2, '0');
    const dateStr = `${pad(d.getDate())}${pad(d.getMonth() + 1)}${d.getFullYear()}_${pad(d.getHours())}${pad(d.getMinutes())}`;
    
    const a = document.createElement('a');
    a.href = url;
    a.download = `HydroFlood_${dateStr}.kml`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleOpenStaticZipModal = () => {
    const effectiveWse =
      waterLevelMode === 'targetElev' && targetWaterElevation !== null
        ? targetWaterElevation
        : sourceElevation !== null
          ? sourceElevation + bathtubLevel
          : null;

    const studyPolys: [number, number][][] = areaKml?.coords?.length
      ? [areaKml.coords]
      : demBoundaryWgs && demBoundaryWgs.length > 0
        ? demBoundaryWgs.map((loop) => loop.map(([lon, lat]) => [lat, lon] as [number, number]))
        : [];

    const baseProjectName =
      areaKml?.name ||
      riverKml?.name ||
      demFileName?.replace(/\.(tiff?|asc)$/i, '') ||
      'Statik_Taskin_Analizi';

    const snapshot: ExportProjectSnapshot = {
      moduleType: 'static',
      moduleTitle: simMethod === 'bathtub' ? 'Statik Taşkın Analizi' : 'Hidrodinamik Taşkın Analizi',
      defaultProjectName: baseProjectName,
      crsCode: selectedCRS.code,
      crsName: selectedCRS.name,
      exportedAtIso: new Date().toISOString(),
      centerlineCoords: riverKml?.coords || [],
      centerlineName: riverKml?.name || 'Dere Ekseni',
      studyAreaPolygons: studyPolys,
      studyAreaName: areaKml?.name || (demBoundaryWgs?.length ? 'DEM Dış Sınırı' : undefined),
      sourcePoint: sourceWgs
        ? {
            label: sourceKmlName || 'Simülasyon Kaynak Noktası',
            lat: sourceWgs[0],
            lon: sourceWgs[1],
            elevationM: sourceElevation,
            waterSurfaceElevationM: effectiveWse,
            flowRateM3s: params.flowRate,
            sourceMethod: simMethod === 'bathtub' ? 'Statik Taşkın Analizi (Çanak)' : 'Hidrodinamik Akış',
          }
        : null,
      dem: dem
        ? {
            file: demSourceFile,
            fileName: demFileName || 'dem_statik.tif',
            gridInput: {
              cols: dem.width,
              rows: dem.height,
              cellSize: dem.cellSize,
              minX: dem.xll,
              minY: dem.yll,
              grid: dem.data,
            },
            minZ: dem.min,
            maxZ: dem.max,
            previewImageUrl: floodImage || elevationImage || reliefImage,
          }
        : null,
      roughness: {
        mode: 'static-uniform',
        globalManning: params.manning,
        sectionRows: [],
      },
      downstreamSlope: validationReport
        ? {
            slope: validationReport.avgSlope / 100,
            percent: validationReport.avgSlope,
            method: 'Statik DEM Yüzey Ortalama Eğimi',
            deltaZ: Number((validationReport.maxHeight - validationReport.minHeight).toFixed(2)),
          }
        : null,
      hydrograph: {
        flowMode: 'static-constant',
        peakFlowM3s: params.flowRate,
        durationHours: Number((params.duration / 3600).toFixed(2)),
        inputSeries: [
          { timeHours: 0, flowM3s: params.flowRate },
          { timeHours: Number((params.duration / 3600).toFixed(2)), flowM3s: params.flowRate },
        ],
      },
      staticFlood: stats
        ? {
            method: simMethod,
            waterLevelMode,
            bathtubLevelM: bathtubLevel,
            targetWaterElevationM: effectiveWse,
            outflowType,
            totalAreaM2: stats.totalArea,
            maxDepthM: stats.maxDepth,
            avgDepthM: stats.avgDepth,
            totalVolumeM3: stats.totalVolume,
            floodedCells: stats.floodedCells,
            areaTotalM2: stats.areaTotalM2,
            areaFloodedM2: stats.areaFloodedM2,
            areaRiskPercent: stats.areaRiskPercent,
            areaMaxDepthM: stats.areaMaxDepth,
            floodResultKml: buildStaticKmlString(),
            floodGeoJson: buildStaticGeoJsonObject(),
          }
        : null,
    };

    setStaticZipSnapshot(snapshot);
    setIsStaticZipModalOpen(true);
  };

  const calculateStats = () => {
    if (!waterDepth || !connectedFloodMask) return null;
    
    let maxDepth = 0;
    let floodedCells = 0;
    let totalVolume = 0;
    
    let areaTotalCells = 0;
    let areaFloodedCells = 0;
    let areaMaxDepth = 0;

    let effectiveCellSize = coords.cellSize || 10;
    if (effectiveCellSize < 0.1 && coords.lat !== undefined) {
      const metersPerDegree = 111320;
      const latRad = (coords.lat * Math.PI) / 180;
      const metersPerDegreeLon = metersPerDegree * Math.cos(latRad);
      effectiveCellSize = effectiveCellSize * (metersPerDegree + metersPerDegreeLon) / 2;
    }

    const cellAreaM2 = effectiveCellSize * effectiveCellSize;

    for (let i = 0; i < waterDepth.length; i++) {
      const isFlooded = connectedFloodMask[i] === 1;
      const d = isFlooded ? waterDepth[i] : 0;

      if (isFlooded) {
        if (d > maxDepth) maxDepth = d;
        floodedCells++;
        totalVolume += d * cellAreaM2;
      }

      // Polygon specific analysis
      if (areaMask && areaMask[i] === 1) {
        areaTotalCells++;
        if (isFlooded) {
          areaFloodedCells++;
          if (d > areaMaxDepth) areaMaxDepth = d;
        }
      }
    }
    
    const totalArea = floodedCells * cellAreaM2;
    const avgDepth = floodedCells > 0 ? totalVolume / totalArea : 0;
    
    const areaTotalM2 = areaTotalCells * cellAreaM2;
    const areaFloodedM2 = areaFloodedCells * cellAreaM2;
    const areaRiskPercent = areaTotalCells > 0 ? (areaFloodedCells / areaTotalCells) * 100 : 0;

    return { 
      maxDepth, totalArea, totalVolume, avgDepth, floodedCells,
      areaTotalM2, areaFloodedM2, areaRiskPercent, areaMaxDepth
    };
  };

  const stats = React.useMemo(() => calculateStats(), [waterDepth, connectedFloodMask, coords.cellSize, coords.lat, areaMask]);

  const isStandaloneITwin = window.location.search.includes('itwin=true');
  if (isStandaloneITwin) {
    return <ITwinWorkspace />;
  }

  return (
    <div className="h-screen h-[100dvh] w-screen overflow-hidden flex flex-col bg-slate-200 text-slate-800 selection:bg-blue-500/30 selection:text-slate-900">
      {/* Stats Modal */}
      <AnimatePresence>
        {showStats && stats && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-6">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowStats(false)}
              className="absolute inset-0 bg-slate-900/40 backdrop-blur-md"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className="relative w-full max-w-2xl bg-slate-100 rounded-[2.5rem] overflow-hidden border border-slate-300 shadow-2xl text-slate-800"
            >
              <div className="bg-gradient-to-r from-blue-600 to-cyan-600 p-8 text-white">
                <div className="flex justify-between items-start">
                  <div className="space-y-1">
                    <h3 className="text-2xl font-display font-bold">Simülasyon İstatistikleri</h3>
                    <p className="text-blue-100 text-sm">Detaylı taşkın analiz verileri</p>
                  </div>
                  <button 
                    onClick={() => setShowStats(false)}
                    className="p-2 hover:bg-white/20 rounded-xl transition-colors"
                  >
                    <X size={24} />
                  </button>
                </div>
              </div>
              
              <div className="p-8 grid grid-cols-2 gap-6">
                {[
                  { label: 'Taşkın Alanı', value: `${stats.totalArea.toLocaleString()} m²`, icon: <Layers className="text-blue-600" /> },
                  { label: 'Maksimum Derinlik', value: `${stats.maxDepth.toFixed(2)} m`, icon: <Droplets className="text-cyan-600" /> },
                  { label: 'Ortalama Derinlik', value: `${stats.avgDepth.toFixed(2)} m`, icon: <Droplets className="text-blue-500" /> },
                  { label: 'Toplam Hacim', value: `${stats.totalVolume.toLocaleString()} m³`, icon: <Droplets className="text-blue-700" /> },
                  { label: 'Etkilenen Hücre', value: stats.floodedCells.toLocaleString(), icon: <MapIcon className="text-slate-600" /> },
                  { label: 'Su Seviyesi Artışı', value: `+${bathtubLevel.toFixed(1)} m`, icon: <Play className="text-cyan-600" /> }
                ].map((stat, idx) => (
                  <div key={idx} className="bg-white border border-slate-200 p-5 rounded-2xl flex items-center gap-4 shadow-sm">
                    <div className="w-12 h-12 bg-slate-100 rounded-xl flex items-center justify-center shadow-inner border border-slate-200">
                      {stat.icon}
                    </div>
                    <div>
                      <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">{stat.label}</p>
                      <p className="text-lg font-display font-bold text-slate-900">{stat.value}</p>
                    </div>
                  </div>
                ))}
              </div>

              {areaKml && (
                <div className="px-8 pb-8">
                  <div className="bg-emerald-50 border border-emerald-200 p-6 rounded-3xl space-y-4">
                    <h3 className="text-sm font-bold text-emerald-700 flex items-center gap-2">
                      <Layers size={18} />
                      İnceleme Alanı Analizi ({areaKml.name})
                    </h3>
                    <div className="grid grid-cols-3 gap-4">
                      <div className="bg-white p-4 rounded-2xl shadow-sm border border-emerald-100">
                        <div className="text-[10px] text-emerald-600 uppercase mb-1 font-bold">Riskli Alan</div>
                        <div className="text-lg font-display font-bold text-emerald-800">{stats.areaFloodedM2.toLocaleString()} m²</div>
                      </div>
                      <div className="bg-white p-4 rounded-2xl shadow-sm border border-emerald-100">
                        <div className="text-[10px] text-emerald-600 uppercase mb-1 font-bold">Risk Oranı</div>
                        <div className="text-lg font-display font-bold text-emerald-800">%{stats.areaRiskPercent.toFixed(1)}</div>
                      </div>
                      <div className="bg-white p-4 rounded-2xl shadow-sm border border-emerald-100">
                        <div className="text-[10px] text-emerald-600 uppercase mb-1 font-bold">Maks. Derinlik</div>
                        <div className="text-lg font-display font-bold text-emerald-800">{stats.areaMaxDepth.toFixed(2)} m</div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              <div className="p-8 bg-slate-200/80 border-t border-slate-300 flex justify-end">
                <button 
                  onClick={() => setShowStats(false)}
                  className="px-6 py-3 bg-blue-600 outline-none text-white rounded-xl text-sm font-bold shadow-md hover:bg-blue-700 transition-all"
                >
                  Kapat
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {activeTab !== 'dashboard' && (
        <Header
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          currentStep={currentStep}
          setCurrentStep={setCurrentStep}
          isSimulating={isSimulating}
          progress={progress}
          simMethod={simMethod}
        />
      )}

      <main className={`flex-1 w-full max-w-[1920px] mx-auto px-2 sm:px-4 lg:px-6 flex flex-col min-h-0 ${
        (activeTab === 'dxf-analysis' || activeTab === 'dem-generator' || activeTab === 'static-analysis' || activeTab === 'hydrodynamic-analysis') ? 'py-1 sm:py-2 overflow-hidden' : 'py-6 overflow-y-auto'
      }`}>
        <AnimatePresence mode="wait">
          {activeTab === 'dashboard' && (
            <Dashboard 
              onSelectMethod={(method) => {
                setSimMethod(method);
                setActiveTab('static-analysis');
                setCurrentStep(1);
              }}
              onOpenAbout={() => setActiveTab('about')}
              onOpenSettings={() => setActiveTab('settings')}
              onOpenDXFAnalysis={() => setActiveTab('dxf-analysis')}
              onOpenDEMGenerator={() => setActiveTab('dem-generator')}
              onOpenHydrodynamicAnalysis={() => setActiveTab('hydrodynamic-analysis')}
              isSimulating={isSimulating}
              progress={progress}
            />
          )}
          {activeTab === 'static-analysis' && (
            <Analysis 
              key="analysis"
              {...{
                currentStep, setCurrentStep, dem, setDem, params, setParams, coords, setCoords,
                selectedCRS, setSelectedCRS, isSimulating, setIsSimulating, progress, setProgress,
                waterDepth, setWaterDepth, connectedFloodMask, outflowType, setOutflowType, showStats, setShowStats,
                simMethod, setSimMethod, bathtubLevel, setBathtubLevel, flowThreshold, setFlowThreshold,
                waterLevelMode, setWaterLevelMode, targetWaterElevation, setTargetWaterElevation,
                floodImage, setFloodImage, elevationImage, setElevationImage, reliefImage,
                streamImage, setStreamImage, 
                viewMode, setViewMode, flowAcc, setFlowAcc, riverKml, setRiverKml, sourceKmlName, setSourceKmlName,
                sourceWgs, setSourceWgs, sourceElevation, areaKml, setAreaKml, areaMask, setAreaMask, stats, wgs84Bounds, demBoundaryWgs,
                startSimulation, handleKmlUpload, handleSourceKmlUpload, handleAreaKmlUpload, handleMapClick,
                exportToKml, handleDemUpload, loadDemFile, demFileName, CRS_LIST, MANNING_PRESETS, workerRef,
                isDemLoading, demUploadProgress, demLoadingStatus
              }}
              onOpenZipExport={handleOpenStaticZipModal}
            />
          )}
          {activeTab === 'settings' && (
            <Settings
              onClearAllCache={async () => {
                await clearAllWorkspaceCache();
                setCadSheets([]);
                setDxfData(null);
                setDxfLayers([]);
                setDxfFileName(null);
                setDem(null);
                setDemFileName(null);
                setValidationReport(null);
                setWaterDepth(null);
                setFloodImage(null);
                setElevationImage(null);
                setReliefImage(null);
                setStreamImage(null);
                setFlowAcc(null);
              }}
            />
          )}
          {activeTab === 'about' && (
            <About />
          )}
          {activeTab === 'dxf-analysis' && (
            <DXFAnalysis
              dxfData={dxfData}
              setDxfData={setDxfData}
              layers={dxfLayers}
              setLayers={setDxfLayers}
              crs={dxfCrs}
              setCrs={setDxfCrs}
              dxfFileName={dxfFileName}
              setDxfFileName={setDxfFileName}
              cadSheets={cadSheets}
              setCadSheets={setCadSheets}
              onToggleSheetVisibility={handleToggleCADSheetVisibility}
              onRemoveSheet={handleRemoveCADSheet}
              onClearAllSheets={handleClearAllCADSheets}
              onNavigateToDEMGenerator={() => setActiveTab('dem-generator')}
            />
          )}
          {activeTab === 'dem-generator' && (
            <DEMGenerator
              dxfData={dxfData}
              setDxfData={setDxfData}
              layers={dxfLayers}
              setLayers={setDxfLayers}
              crs={dxfCrs}
              setCrs={setDxfCrs}
              dxfFileName={dxfFileName}
              setDxfFileName={setDxfFileName}
              cadSheets={cadSheets}
              setCadSheets={setCadSheets}
              onToggleSheetVisibility={handleToggleCADSheetVisibility}
              onRemoveSheet={handleRemoveCADSheet}
              onClearAllSheets={handleClearAllCADSheets}
              onTransferToSimulation={(demResult, ascText) => {
                const file = new File([ascText], `DEM_${demResult.cellSize}m.asc`, { type: 'text/plain' });
                
                if (dxfCrs && dxfCrs !== 'NONE') {
                  const matchingCrs = CRS_LIST.find(c => c.code === dxfCrs);
                  if (matchingCrs) {
                    setSelectedCRS(matchingCrs);
                  }
                }
                
                handleDemUpload({
                  target: {
                    files: [file]
                  }
                } as any);
                setSimMethod('bathtub');
                setActiveTab('static-analysis');
                setCurrentStep(1);
              }}
            />
          )}
          {activeTab === 'hydrodynamic-analysis' && (
            <OneDAnalysis onBackToDashboard={() => setActiveTab('dashboard')} />
          )}
        </AnimatePresence>
      </main>

      <Footer />

      <ExportTemplateModal
        isOpen={isStaticZipModalOpen}
        onClose={() => setIsStaticZipModalOpen(false)}
        snapshot={staticZipSnapshot}
      />
    </div>
  );
}

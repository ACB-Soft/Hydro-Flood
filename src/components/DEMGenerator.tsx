import React, { useState, useEffect, useRef } from 'react';
import { 
  Layers, Play, Download, AlertTriangle, 
  RefreshCw, Eye, EyeOff, Grid, Mountain, FileText,
  Upload, FileCode, Sliders, ZoomIn, RotateCcw, ArrowRight,
  Droplets, Trash2, X, CheckCircle2, AlertCircle, Plus, FileArchive
} from 'lucide-react';
import { 
  extractPointsWithStatsFromCAD,
  CADPointExtractStats,
  generateTINDEM, 
  renderDEMToCanvas, 
  exportDEMToASC, 
  exportDEMToGeoTIFF, 
  DEMResult 
} from '../utils/demGenerator';
import {
  CADDiagnosticError,
  CADDiagnosticPayload,
  convertCADSourceToV7Dgn,
} from '../utils/cadParser';
import {
  CADSheetEntry,
  buildMergedCADState,
  parseCADSheetBatch,
} from '../utils/multiCadManager';
import {
  clearCachedCADSheets,
  deleteCachedCADSheet,
  updateCachedCADSheetVisibility,
} from '../utils/workspaceCache';
import CADDiagnosticCard from './CADDiagnosticCard';
import ExportTemplateModal from './ExportTemplateModal';
import { ExportProjectSnapshot } from '../utils/projectExportTypes';

export interface CADLayer {
  name: string;
  color: number;
  visible: boolean;
}

interface DEMGeneratorProps {
  dxfData: any;
  setDxfData: (data: any) => void;
  layers: CADLayer[];
  setLayers: React.Dispatch<React.SetStateAction<CADLayer[]>>;
  crs: string;
  setCrs: (crs: string) => void;
  dxfFileName: string | null;
  setDxfFileName: (name: string | null) => void;
  cadSheets?: CADSheetEntry[];
  setCadSheets?: React.Dispatch<React.SetStateAction<CADSheetEntry[]>>;
  onToggleSheetVisibility?: (sheetId: string) => void;
  onRemoveSheet?: (sheetId: string) => void;
  onClearAllSheets?: () => void;
  onTransferToSimulation?: (demResult: DEMResult, ascText: string) => void;
}

const CELL_SIZES = [
  { value: 0.5, label: '0.5m', desc: 'Çok Yüksek' },
  { value: 1.0, label: '1.0m', desc: 'Yüksek Detay' },
  { value: 2.0, label: '2.0m', desc: 'Önerilen' },
  { value: 3.0, label: '3.0m', desc: 'Orta' },
  { value: 4.0, label: '4.0m', desc: 'Hızlı' },
  { value: 5.0, label: '5.0m', desc: 'Genel' },
];

const CRS_LIST = [
  { code: 'NONE', name: 'Seçilmedi (Yerel Koordinat)' },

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

  // WGS 84 / UTM Northern Hemisphere (6-Degree)
  { code: 'EPSG:32635', name: 'WGS 84 / UTM Zone 35N (6°)', def: '+proj=utm +zone=35 +datum=WGS84 +units=m +no_defs' },
  { code: 'EPSG:32636', name: 'WGS 84 / UTM Zone 36N (6°)', def: '+proj=utm +zone=36 +datum=WGS84 +units=m +no_defs' },
  { code: 'EPSG:32637', name: 'WGS 84 / UTM Zone 37N (6°)', def: '+proj=utm +zone=37 +datum=WGS84 +units=m +no_defs' },
  { code: 'EPSG:32638', name: 'WGS 84 / UTM Zone 38N (6°)', def: '+proj=utm +zone=38 +datum=WGS84 +units=m +no_defs' },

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

const getAciColor = (colorNum?: any, defaultColor = '#38bdf8'): string => {
  if (colorNum === undefined || colorNum === null) return defaultColor;
  if (typeof colorNum === 'string') {
    if (colorNum.startsWith('#')) return colorNum;
    const parsed = parseInt(colorNum, 16);
    if (!isNaN(parsed)) return '#' + parsed.toString(16).padStart(6, '0');
    return defaultColor;
  }
  if (typeof colorNum === 'number' && colorNum > 255) {
    const hex = (colorNum & 0xFFFFFF).toString(16).padStart(6, '0');
    return `#${hex}`;
  }
  const aci = Math.abs(Math.round(Number(colorNum)));
  const baseAci: Record<number, string> = {
    1: '#ff0000', 2: '#ffff00', 3: '#00ff00', 4: '#00ffff',
    5: '#0000ff', 6: '#ff00ff', 7: '#ffffff', 8: '#7f7f7f', 9: '#c0c0c0',
  };
  return baseAci[aci] || defaultColor;
};

const DEMGenerator: React.FC<DEMGeneratorProps> = ({
  dxfData,
  setDxfData,
  layers,
  setLayers,
  crs,
  setCrs,
  dxfFileName,
  setDxfFileName,
  cadSheets: propsCadSheets,
  setCadSheets: propsSetCadSheets,
  onToggleSheetVisibility,
  onRemoveSheet,
  onClearAllSheets,
  onTransferToSimulation
}) => {
  const [mobileTab, setMobileTab] = useState<'controls' | 'preview'>('controls');
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [localCadSheets, setLocalCadSheets] = useState<CADSheetEntry[]>([]);
  const [isParsing, setIsParsing] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number; currentName: string } | null>(null);
  const [uploadMessage, setUploadMessage] = useState<string | null>(null);
  const [cadDiagnostic, setCadDiagnostic] = useState<CADDiagnosticPayload | null>(null);
  const [parseErrorMsg, setParseErrorMsg] = useState<string | null>(null);
  const [exportingSheetId, setExportingSheetId] = useState<string | null>(null);
  const [parseWarnings, setParseWarnings] = useState<string[]>([]);
  const [isDragOver, setIsDragOver] = useState(false);

  const cadSheets = propsCadSheets ?? localCadSheets;
  const setCadSheets = propsSetCadSheets ?? setLocalCadSheets;

  const [cellSize, setCellSize] = useState<number>(2.0);

  // CAD Elevation Extraction Options
  const [includeBlocks, setIncludeBlocks] = useState<boolean>(true);
  const [extractTextElevations, setExtractTextElevations] = useState<boolean>(false);
  const [excludeZeroZ, setExcludeZeroZ] = useState<boolean>(false);

  const [minZFilter, setMinZFilter] = useState<string>('');
  const [maxZFilter, setMaxZFilter] = useState<string>('');
  const [detectedMinZ, setDetectedMinZ] = useState<number | null>(null);
  const [detectedMaxZ, setDetectedMaxZ] = useState<number | null>(null);
  const [zeroCount, setZeroCount] = useState<number>(0);
  const [totalDetectedPoints, setTotalDetectedPoints] = useState<number>(0);
  const [nonZeroMinZ, setNonZeroMinZ] = useState<number | null>(null);
  const [extractStats, setExtractStats] = useState<CADPointExtractStats>({
    totalPoints: 0,
    blockPoints: 0,
    textKotPoints: 0,
    zeroPoints: 0,
    excludedZeroPoints: 0,
  });

  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [demResult, setDemResult] = useState<DEMResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isZipModalOpen, setIsZipModalOpen] = useState<boolean>(false);
  const [zipSnapshot, setZipSnapshot] = useState<ExportProjectSnapshot | null>(null);

  // Canvas Viewport Transforms
  const demCanvasRef = useRef<HTMLCanvasElement>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [startPan, setStartPan] = useState({ x: 0, y: 0 });

  const activeLayers = layers.filter(l => l.visible);
  const activeLayerNames = new Set(activeLayers.map(l => l.name));
  const cadFormat: string = dxfData?.metadata?.format || 'DXF';

  // Detect Z statistics from active layers and CAD extraction options
  useEffect(() => {
    if (!dxfData) {
      setDetectedMinZ(null);
      setDetectedMaxZ(null);
      setZeroCount(0);
      setTotalDetectedPoints(0);
      setNonZeroMinZ(null);
      setExtractStats({
        totalPoints: 0,
        blockPoints: 0,
        textKotPoints: 0,
        zeroPoints: 0,
        excludedZeroPoints: 0,
      });
      return;
    }

    const { points, stats } = extractPointsWithStatsFromCAD(dxfData, activeLayerNames, {
      includeBlocks,
      extractTextElevations,
      excludeZeroZ,
    });
    setExtractStats(stats);

    if (points.length === 0) {
      setDetectedMinZ(null);
      setDetectedMaxZ(null);
      setZeroCount(stats.zeroPoints);
      setTotalDetectedPoints(0);
      setNonZeroMinZ(null);
      return;
    }

    let minZ = Infinity;
    let maxZ = -Infinity;
    let posMinZ = Infinity;

    points.forEach(p => {
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
      if (p.z > 0 && p.z < posMinZ) {
        posMinZ = p.z;
      }
    });

    setDetectedMinZ(minZ === Infinity ? null : minZ);
    setDetectedMaxZ(maxZ === -Infinity ? null : maxZ);
    setZeroCount(stats.zeroPoints);
    setTotalDetectedPoints(points.length);
    setNonZeroMinZ(posMinZ === Infinity ? null : posMinZ);
  }, [dxfData, layers, includeBlocks, extractTextElevations, excludeZeroZ]);

  // Render canvas whenever DEM result changes
  useEffect(() => {
    if (demResult && demCanvasRef.current) {
      renderDEMToCanvas(demCanvasRef.current, demResult);
    }
  }, [demResult]);

  // Standalone fallback sync if DEMGenerator is mounted without propsCadSheets
  useEffect(() => {
    if (propsCadSheets) return;
    if (localCadSheets.length === 0) {
      setDxfData(null);
      setLayers([]);
      setDxfFileName(null);
      return;
    }
    const readyCount = localCadSheets.filter((s) => s.status === 'ready').length;
    if (readyCount === 0) return;
    const merged = buildMergedCADState(localCadSheets, layers);
    setDxfData(merged.mergedParsed);
    setLayers(merged.mergedLayers);
    setDxfFileName(merged.mergedTitle);
  }, [localCadSheets, propsCadSheets]);

  const parseFilesBatch = async (files: File[], replaceExisting: boolean) => {
    if (files.length === 0) return;
    setIsParsing(true);
    setErrorMsg(null);
    setParseErrorMsg(null);
    setCadDiagnostic(null);
    setParseWarnings([]);
    setBatchProgress({ done: 0, total: files.length, currentName: files[0].name });
    setUploadMessage(`${files.length} pafta sırayla ayrıştırılıyor...`);

    try {
      const baseSheets = replaceExisting ? [] : cadSheets;
      const result = await parseCADSheetBatch(files, baseSheets, {
        encoding: 'auto',
        onSheetsUpdate: (nextSheets) => {
          setCadSheets(nextSheets);
        },
        onProgress: (done, total, currentName) => {
          setBatchProgress({ done, total, currentName });
          setUploadMessage(`Paftalar işleniyor (${done}/${total}): ${currentName}`);
        },
      });

      const firstErr = result.sheets.find((s) => s.status === 'error');
      if (firstErr) {
        if (firstErr.diagnostic) setCadDiagnostic(firstErr.diagnostic);
        if (result.successCount === 0) {
          setParseErrorMsg(firstErr.errorMessage || 'Seçilen CAD dosyaları ayrıştırılamadı.');
        } else {
          setParseWarnings((prev) => [
            ...prev,
            `${result.errorCount} paftada hata oluştu, ${result.successCount} pafta başarıyla yüklendi.`,
          ]);
        }
      }

      if (result.quotaExceeded) {
        setParseWarnings((prev) => [
          ...prev,
          'Tarayıcı önbellek kotası dolduğu için bazı paftalar yalnızca oturum belleğinde tutuldu.',
        ]);
      }

      if (result.successCount > 0) {
        setDemResult(null);
        setPendingFiles([]);
        const merged = buildMergedCADState(result.sheets, layers);
        setUploadMessage(
          `${merged.readyCount} pafta yüklendi (${merged.mergedLayers.length} katman, ${merged.totalEntities} obje).`
        );
      }
    } catch (err: any) {
      if (err instanceof CADDiagnosticError) {
        setCadDiagnostic(err.diagnostic);
        setParseErrorMsg(err.message);
      } else {
        setCadDiagnostic(null);
        setParseErrorMsg(err?.message || 'CAD dosyaları ayrıştırılamadı.');
      }
      setUploadMessage(null);
    } finally {
      setIsParsing(false);
      setBatchProgress(null);
    }
  };

  const handleDownloadSheetV7Dgn = async (sheet: CADSheetEntry) => {
    if (!sheet.sourceFile || exportingSheetId) return;
    setExportingSheetId(sheet.id);
    try {
      const { blob, fileName } = await convertCADSourceToV7Dgn(sheet.sourceFile);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setParseWarnings((prev) => [...prev, `${sheet.fileName}: ${err?.message || 'V7 DGN oluşturulamadı.'}`]);
    } finally {
      setExportingSheetId(null);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    if (files.length === 0) return;
    setPendingFiles(files);
    setErrorMsg(null);
    setParseErrorMsg(null);
    setCadDiagnostic(null);
    setUploadMessage(
      files.length === 1
        ? `Dosya seçildi: ${files[0].name}`
        : `${files.length} pafta seçildi. "Paftaları Ayrıştır" ile yükleyebilirsiniz.`
    );
    e.target.value = '';
  };

  const handleAddFilesUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (files.length === 0) return;
    await parseFilesBatch(files, false);
  };

  const handleParseDXF = async () => {
    if (pendingFiles.length === 0) return;
    await parseFilesBatch(pendingFiles, false);
  };

  const handleToggleSheet = (sheetId: string) => {
    if (onToggleSheetVisibility) {
      onToggleSheetVisibility(sheetId);
    } else {
      setCadSheets((prev) =>
        prev.map((s) => {
          if (s.id !== sheetId) return s;
          const nextVis = !s.visible;
          updateCachedCADSheetVisibility(sheetId, nextVis);
          return { ...s, visible: nextVis };
        })
      );
    }
    setDemResult(null);
  };

  const handleRemoveSheet = (sheetId: string) => {
    if (onRemoveSheet) {
      onRemoveSheet(sheetId);
    } else {
      setCadSheets((prev) => prev.filter((s) => s.id !== sheetId));
      deleteCachedCADSheet(sheetId);
    }
    setDemResult(null);
  };

  const handleClearSheets = () => {
    if (onClearAllSheets) {
      onClearAllSheets();
    } else {
      setCadSheets([]);
      setDxfData(null);
      setLayers([]);
      setDxfFileName(null);
      clearCachedCADSheets();
    }
    setDemResult(null);
    setPendingFiles([]);
    setParseErrorMsg(null);
    setCadDiagnostic(null);
    setParseWarnings([]);
    setUploadMessage(null);
  };

  const toggleLayer = (layerName: string) => {
    setLayers(prev => prev.map(l => l.name === layerName ? { ...l, visible: !l.visible } : l));
  };

  const handleGenerateDEM = async () => {
    if (!dxfData) {
      setErrorMsg('Lütfen önce geçerli bir DXF, DWG veya V7 DGN dosyası yükleyin.');
      return;
    }

    setIsGenerating(true);
    setErrorMsg(null);
    setDemResult(null);

    await new Promise(resolve => setTimeout(resolve, 50));

    try {
      let { points } = extractPointsWithStatsFromCAD(dxfData, activeLayerNames, {
        includeBlocks,
        extractTextElevations,
        excludeZeroZ,
      });

      // Apply Min Z & Max Z Filter
      if (minZFilter.trim() !== '' && !isNaN(Number(minZFilter))) {
        const minVal = Number(minZFilter);
        points = points.filter(p => p.z >= minVal);
      }
      if (maxZFilter.trim() !== '' && !isNaN(Number(maxZFilter))) {
        const maxVal = Number(maxZFilter);
        points = points.filter(p => p.z <= maxVal);
      }

      if (points.length < 3) {
        throw new Error(
          `Seçili katmanlarda ve uygulanan Z filtresine (${minZFilter || '-∞'}m - ${maxZFilter || '+∞'}m) uyan en az 3 adet 3D nokta bulunamadı. 2D çizimlerde 'Yazılardan sayısal kot oku' seçeneğini açmayı deneyin.`
        );
      }

      const result = generateTINDEM(points, cellSize);
      setDemResult(result);

      // Automatically switch to preview tab on mobile
      setMobileTab('preview');
      setZoom(1);
      setPan({ x: 0, y: 0 });

    } catch (err: any) {
      console.error('DEM Generation Error:', err);
      setErrorMsg(err.message || 'DEM üretilirken beklenmeyen bir hata oluştu.');
    } finally {
      setIsGenerating(false);
    }
  };

  const downloadCanvasImage = () => {
    if (!demCanvasRef.current) return;
    const link = document.createElement('a');
    link.download = `DEM_Haritasi_${cellSize}m.png`;
    link.href = demCanvasRef.current.toDataURL('image/png');
    link.click();
  };

  // Canvas Pan & Zoom Handlers
  const handleMouseDown = (e: React.MouseEvent) => {
    setIsPanning(true);
    setStartPan({ x: e.clientX - pan.x, y: e.clientY - pan.y });
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!isPanning) return;
    setPan({ x: e.clientX - startPan.x, y: e.clientY - startPan.y });
  };

  const handleMouseUp = () => setIsPanning(false);

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const zoomFactor = e.deltaY < 0 ? 1.15 : 0.85;
    setZoom(prev => Math.min(Math.max(0.5, prev * zoomFactor), 8));
  };

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  return (
    <div className="h-full flex flex-col overflow-hidden space-y-2 sm:space-y-3">
      
      {/* Mobile Tab Switcher */}
      <div className="flex lg:hidden bg-slate-200 border border-slate-300 rounded-xl p-1 mb-2 shrink-0">
        <button
          onClick={() => setMobileTab('controls')}
          className={`flex-1 py-2 text-xs font-bold rounded-lg flex items-center justify-center gap-1.5 transition-all ${
            mobileTab === 'controls'
              ? 'bg-cyan-700 text-white shadow-sm'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-300/50'
          }`}
        >
          <Sliders size={13} />
          <span>Sol Panel (Ayarlar)</span>
        </button>
        <button
          onClick={() => setMobileTab('preview')}
          className={`flex-1 py-2 text-xs font-bold rounded-lg flex items-center justify-center gap-1.5 transition-all ${
            mobileTab === 'preview'
              ? 'bg-cyan-700 text-white shadow-sm'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-300/50'
          }`}
        >
          <Eye size={13} />
          <span>DEM Haritası {demResult && '✓'}</span>
        </button>
      </div>

      {/* Main Grid: 1/4 Left Controls Sidebar (3/12) & 3/4 Right Main Viewer (9/12) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 flex-1 min-h-0 overflow-hidden">
        
        {/* LEFT COLUMN: Controls & Parameters (1/4 Layout = lg:col-span-3) */}
        <div className={`lg:col-span-3 flex flex-col h-full min-h-0 space-y-2.5 overflow-y-auto custom-scrollbar pr-0.5 ${
          mobileTab === 'controls' ? 'flex' : 'hidden lg:flex'
        }`}>
          
          {/* Card 1: Çoklu CAD Dosya Kaynağı & Koordinat Sistemi */}
          <div className="bg-white border border-slate-300 rounded-2xl p-3 shrink-0 shadow-sm space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <FileCode size={14} className="text-cyan-700" />
                1. Çoklu CAD Dosya Kaynağı
              </h3>
              <span className="text-[10px] font-mono text-slate-500">
                {dxfData ? cadFormat : 'DXF · DWG · DGN'}
              </span>
            </div>

            {dxfData || cadSheets.length > 0 ? (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-2 space-y-2">
                <div className="flex items-center justify-between text-xs gap-2">
                  <span className="text-slate-900 font-mono font-bold truncate" title={dxfFileName || undefined}>
                    {dxfFileName || 'CAD_Harita'}
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <label className="text-[10px] text-cyan-700 hover:text-cyan-900 font-bold cursor-pointer flex items-center gap-0.5 underline">
                      <Plus size={10} />
                      <span>{isParsing ? 'Yükleniyor...' : 'Pafta Ekle'}</span>
                      <input
                        type="file"
                        multiple
                        accept=".dxf,.dwg,.dgn,.geojson,.json,.kml,.gml,.gpkg,.zip"
                        disabled={isParsing}
                        onChange={handleAddFilesUpload}
                        className="hidden"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={handleClearSheets}
                      disabled={isParsing}
                      className="text-[10px] text-red-600 hover:underline font-bold cursor-pointer disabled:opacity-50"
                    >
                      Temizle
                    </button>
                  </div>
                </div>

                {batchProgress && (
                  <div className="space-y-1">
                    <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-cyan-600 transition-all duration-200"
                        style={{
                          width: `${Math.round((batchProgress.done / Math.max(1, batchProgress.total)) * 100)}%`,
                        }}
                      />
                    </div>
                    <p className="text-[10px] text-slate-600 truncate font-mono tabular-nums">
                      {batchProgress.done}/{batchProgress.total} · {batchProgress.currentName}
                    </p>
                  </div>
                )}

                <div className="flex items-center justify-between text-[11px] pt-1 border-t border-slate-200 font-mono tabular-nums">
                  <span className="text-slate-600 font-sans">Aktif Katman</span>
                  <span className="text-emerald-700 font-bold">{activeLayers.length} / {layers.length}</span>
                </div>

                {cadSheets.length > 0 && (
                  <div className="max-h-32 overflow-y-auto space-y-1 pr-0.5 custom-scrollbar pt-1 border-t border-slate-200">
                    {cadSheets.map((sheet) => (
                      <div
                        key={sheet.id}
                        className={`p-1.5 rounded-lg border text-[10px] flex items-center justify-between gap-1.5 ${
                          sheet.status === 'error'
                            ? 'bg-red-50 border-red-200 text-red-900'
                            : 'bg-white border-slate-200 text-slate-800'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1">
                            {sheet.status === 'parsing' || sheet.status === 'pending' ? (
                              <RefreshCw size={10} className="text-cyan-600 animate-spin shrink-0" />
                            ) : sheet.status === 'error' ? (
                              <AlertCircle size={10} className="text-red-600 shrink-0" />
                            ) : (
                              <CheckCircle2 size={10} className="text-emerald-600 shrink-0" />
                            )}
                            <span className="font-semibold truncate" title={sheet.fileName}>
                              {sheet.fileName}
                            </span>
                          </div>
                          <div className="text-[9px] text-slate-500 font-mono tabular-nums truncate pl-3.5">
                            {sheet.status === 'error'
                              ? sheet.errorMessage || 'Ayrıştırma hatası'
                              : sheet.status === 'ready'
                              ? `${sheet.format} · ${sheet.entityCount} obje`
                              : 'Kuyrukta...'}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {sheet.status === 'ready' && sheet.canExportV7Dgn && sheet.sourceFile && (
                            <button
                              type="button"
                              onClick={() => handleDownloadSheetV7Dgn(sheet)}
                              disabled={exportingSheetId === sheet.id}
                              className="p-1 rounded bg-slate-50 border border-slate-200 text-slate-700 hover:bg-slate-100 cursor-pointer"
                              title="MicroStation V7 DGN kopyası indir"
                            >
                              <Download size={10} />
                            </button>
                          )}
                          {sheet.status === 'ready' && (
                            <button
                              type="button"
                              onClick={() => handleToggleSheet(sheet.id)}
                              className={`p-1 rounded border cursor-pointer ${
                                sheet.visible
                                  ? 'bg-cyan-50 border-cyan-200 text-cyan-700'
                                  : 'bg-slate-50 border-slate-200 text-slate-400'
                              }`}
                              title={sheet.visible ? 'Paftayı Gizle' : 'Paftayı Göster'}
                            >
                              {sheet.visible ? <Eye size={10} /> : <EyeOff size={10} />}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleRemoveSheet(sheet.id)}
                            disabled={isParsing}
                            className="p-1 rounded bg-slate-50 border border-slate-200 text-slate-500 hover:text-red-600 cursor-pointer disabled:opacity-50"
                            title="Paftayı Kaldır"
                          >
                            <X size={10} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {parseWarnings.length > 0 && (
                  <p className="text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1 leading-snug">
                    {parseWarnings.join(' ')}
                  </p>
                )}
                {(cadDiagnostic || parseErrorMsg) && (
                  <CADDiagnosticCard diagnostic={cadDiagnostic} fallbackMessage={parseErrorMsg} />
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <label
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragOver(true);
                  }}
                  onDragLeave={() => setIsDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragOver(false);
                    const files = e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
                    if (files.length > 0) {
                      setPendingFiles(files);
                      setErrorMsg(null);
                      setParseErrorMsg(null);
                      setCadDiagnostic(null);
                      setUploadMessage(
                        files.length === 1
                          ? `Dosya seçildi: ${files[0].name}`
                          : `${files.length} pafta seçildi. "Paftaları Ayrıştır" ile yükleyebilirsiniz.`
                      );
                    }
                  }}
                  className={`border-2 border-dashed rounded-xl p-2.5 text-center cursor-pointer block transition-colors shadow-sm ${
                    isDragOver
                      ? 'border-cyan-600 bg-cyan-50'
                      : 'border-slate-300 hover:border-cyan-600 bg-slate-50 hover:bg-slate-100/80'
                  }`}
                >
                  <Upload size={18} className="mx-auto text-slate-500 mb-1" />
                  <span className="text-xs text-slate-800 font-bold block">
                    Tekli veya Çoklu (.dxf / .dwg / .dgn) Pafta Seçin
                  </span>
                  <span className="text-[10px] text-slate-500 block">
                    10+ DGN paftası birlikte yüklenip tek DEM'de birleştirilebilir
                  </span>
                  <input
                    type="file"
                    multiple
                    accept=".dxf,.dwg,.dgn,.geojson,.json,.kml,.gml,.gpkg,.zip"
                    onChange={handleFileUpload}
                    className="hidden"
                  />
                </label>

                {pendingFiles.length > 0 && (
                  <button
                    onClick={handleParseDXF}
                    disabled={isParsing}
                    className="w-full py-2 bg-cyan-700 hover:bg-cyan-800 text-white rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 shadow-sm cursor-pointer"
                  >
                    {isParsing ? <RefreshCw size={13} className="animate-spin" /> : <Eye size={13} />}
                    <span>
                      {isParsing
                        ? batchProgress
                          ? `İşleniyor (${batchProgress.done}/${batchProgress.total})...`
                          : 'Ayrıştırılıyor...'
                        : pendingFiles.length > 1
                        ? `${pendingFiles.length} Paftayı Ayrıştır ve Birleştir`
                        : 'CAD Dosyasını Ayrıştır'}
                    </span>
                  </button>
                )}

                {uploadMessage && (
                  <div className="text-[10px] p-2 rounded-xl bg-slate-100 border border-slate-300 text-slate-700 font-medium">
                    {uploadMessage}
                  </div>
                )}

                {(cadDiagnostic || parseErrorMsg) && (
                  <CADDiagnosticCard diagnostic={cadDiagnostic} fallbackMessage={parseErrorMsg} />
                )}
              </div>
            )}

            {/* CRS Selection Dropdown - Always Visible */}
            <div className="space-y-1 pt-1 border-t border-slate-200">
              <label className="text-[10px] text-slate-700 font-bold block flex items-center justify-between">
                <span>Koordinat Sistemi (CRS):</span>
                {crs !== 'NONE' && (
                  <span className="text-[9px] font-mono text-cyan-800 font-bold bg-cyan-50 px-1.5 py-0.2 rounded border border-cyan-200">
                    {crs}
                  </span>
                )}
              </label>
              <select
                value={crs || 'NONE'}
                onChange={(e) => setCrs(e.target.value)}
                className="w-full bg-white border border-slate-300 focus:border-cyan-600 rounded-xl px-2 py-1.5 text-xs font-bold text-cyan-900 outline-none cursor-pointer transition-all shadow-sm"
              >
                <option value="NONE" className="bg-white text-slate-900">Seçilmedi (Yerel Koordinat)</option>
                <optgroup label="TUREF / TM (3° - Türkiye)">
                  {CRS_LIST.filter(c => c.code.startsWith('EPSG:525')).map(item => (
                    <option key={item.code} value={item.code} className="bg-white text-slate-900">
                      {item.code} - {item.name}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="ED50 / TM (3° - Türkiye)">
                  {CRS_LIST.filter(c => c.code.startsWith('EPSG:522')).map(item => (
                    <option key={item.code} value={item.code} className="bg-white text-slate-900">
                      {item.code} - {item.name}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="WGS 84 / UTM (6° - Türkiye & Bölgesel)">
                  {CRS_LIST.filter(c => ['EPSG:32635', 'EPSG:32636', 'EPSG:32637', 'EPSG:32638'].includes(c.code)).map(item => (
                    <option key={item.code} value={item.code} className="bg-white text-slate-900">
                      {item.code} - {item.name}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="ED50 / UTM (6° - Türkiye & Bölgesel)">
                  {CRS_LIST.filter(c => ['EPSG:23035', 'EPSG:23036', 'EPSG:23037', 'EPSG:23038'].includes(c.code)).map(item => (
                    <option key={item.code} value={item.code} className="bg-white text-slate-900">
                      {item.code} - {item.name}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Global & Standartlar">
                  {CRS_LIST.filter(c => ['EPSG:4326', 'EPSG:3857'].includes(c.code)).map(item => (
                    <option key={item.code} value={item.code} className="bg-white text-slate-900">
                      {item.code} - {item.name}
                    </option>
                  ))}
                </optgroup>
              </select>
            </div>
          </div>

          {/* Card 2: Katman Yöneticisi - Always Visible */}
          <div className="bg-white border border-slate-300 rounded-2xl p-3 flex flex-col flex-1 min-h-[140px] shadow-sm overflow-hidden">
            <div className="flex items-center justify-between mb-2 shrink-0">
              <h3 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <Layers size={13} className="text-cyan-700" />
                2. Katman Yöneticisi
              </h3>
              <div className="flex items-center gap-1.5">
                {layers.length > 0 && (
                  <button
                    onClick={() => {
                      const allVisible = layers.every(l => l.visible);
                      setLayers(prev => prev.map(l => ({ ...l, visible: !allVisible })));
                    }}
                    className="text-[10px] text-cyan-700 hover:underline font-bold cursor-pointer"
                  >
                    {layers.every(l => l.visible) ? 'Tümünü Gizle' : 'Tümünü Aç'}
                  </button>
                )}
                <span className="text-[10px] text-slate-700 bg-slate-100 px-2 py-0.5 rounded-full font-semibold border border-slate-200">
                  {layers.length} Katman
                </span>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto space-y-1 pr-1 min-h-0 custom-scrollbar">
              {layers.length > 0 ? (
                layers.map((l, idx) => (
                  <div key={idx} className="flex items-center justify-between p-1.5 rounded-xl bg-slate-50 border border-slate-200">
                    <div className="flex items-center gap-2 min-w-0 pr-2">
                      <span 
                        className="w-2.5 h-2.5 rounded-full shrink-0 border border-slate-300 shadow-sm" 
                        style={{ backgroundColor: getAciColor(l.color) }}
                      />
                      <span className="text-xs text-slate-800 font-semibold truncate">{l.name}</span>
                    </div>
                    <button
                      onClick={() => toggleLayer(l.name)}
                      className={`w-8 h-4 rounded-full relative transition-colors shrink-0 cursor-pointer ${l.visible ? 'bg-cyan-600' : 'bg-slate-300'}`}
                    >
                      <div className={`w-3 h-3 bg-white rounded-full absolute top-0.5 transition-all shadow-sm ${l.visible ? 'left-[18px]' : 'left-0.5'}`} />
                    </button>
                  </div>
                ))
              ) : (
                <div className="h-full min-h-[90px] flex flex-col items-center justify-center text-center p-3 text-slate-400 space-y-1.5 bg-slate-50/70 rounded-xl border border-dashed border-slate-200">
                  <Layers size={22} className="text-slate-300" />
                  <p className="text-[11px] text-slate-500 font-medium leading-tight">
                    CAD dosyası (.dxf, .dwg, .dgn) yüklendiğinde katmanlar burada listelenecektir.
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Card 3: Kot Okuma Seçenekleri & Z Filtresi */}
          <div className="bg-white border border-slate-300 rounded-2xl p-3 shrink-0 shadow-sm space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <Sliders size={13} className="text-cyan-700" />
                3. Kot Okuma & Z Filtresi
              </label>
              {(minZFilter || maxZFilter) && (
                <button
                  onClick={() => { setMinZFilter(''); setMaxZFilter(''); }}
                  className="text-[10px] text-cyan-700 hover:underline font-mono font-bold cursor-pointer"
                >
                  Temizle
                </button>
              )}
            </div>

            {/* CAD Elevation Extraction Options */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-2 space-y-1.5">
              <label className="flex items-center justify-between gap-2 text-[11px] text-slate-800 font-medium cursor-pointer select-none">
                <span>Blok (INSERT) noktalarını çöz</span>
                <input
                  type="checkbox"
                  checked={includeBlocks}
                  onChange={(e) => setIncludeBlocks(e.target.checked)}
                  className="accent-cyan-700 w-3.5 h-3.5 cursor-pointer"
                />
              </label>

              <label className="flex items-center justify-between gap-2 text-[11px] text-slate-800 font-medium cursor-pointer select-none">
                <span>Yazılardan (TEXT/MTEXT) kot oku</span>
                <input
                  type="checkbox"
                  checked={extractTextElevations}
                  onChange={(e) => setExtractTextElevations(e.target.checked)}
                  className="accent-cyan-700 w-3.5 h-3.5 cursor-pointer"
                />
              </label>

              <label className="flex items-center justify-between gap-2 text-[11px] text-slate-800 font-medium cursor-pointer select-none">
                <span>Z = 0.00 m noktalarını hariç tut</span>
                <input
                  type="checkbox"
                  checked={excludeZeroZ}
                  onChange={(e) => setExcludeZeroZ(e.target.checked)}
                  className="accent-cyan-700 w-3.5 h-3.5 cursor-pointer"
                />
              </label>
            </div>

            {/* Detected Stats Info Box */}
            {dxfData && (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-2 space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-600 font-medium">Kot Aralığı:</span>
                  <span className="font-mono tabular-nums font-bold text-cyan-800">
                    {detectedMinZ !== null && detectedMaxZ !== null
                      ? `${detectedMinZ.toFixed(1)}m — ${detectedMaxZ.toFixed(1)}m`
                      : 'Kot verisi yok'}
                  </span>
                </div>
                <div className="text-[10px] text-slate-600 font-mono tabular-nums flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                  <span>
                    Nokta: <strong className="text-slate-900">{totalDetectedPoints}</strong>
                    {extractStats.blockPoints > 0 && ` · Blok: ${extractStats.blockPoints}`}
                    {extractStats.textKotPoints > 0 && ` · Yazı: ${extractStats.textKotPoints}`}
                  </span>
                  {zeroCount > 0 && (
                    <span className="text-amber-700 font-semibold">
                      Z=0: {zeroCount}{excludeZeroZ ? ' (hariç)' : ''}
                    </span>
                  )}
                </div>

                {!excludeZeroZ && zeroCount > 0 && nonZeroMinZ !== null && (
                  <button
                    onClick={() => setExcludeZeroZ(true)}
                    className="w-full mt-1 py-1 px-2 bg-amber-100 hover:bg-amber-200 border border-amber-300 text-amber-900 rounded-lg text-[10px] font-bold flex items-center justify-center gap-1 transition-all cursor-pointer"
                  >
                    <span>Z = 0.00 m ({zeroCount} nokta) Hariç Tut</span>
                  </button>
                )}
              </div>
            )}

            {/* Min Z & Max Z Input Fields */}
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[10px] font-semibold text-slate-600 block">Min Kot Z (m)</label>
                <div className="relative">
                  <input
                    type="number"
                    step="any"
                    placeholder={detectedMinZ !== null ? String(detectedMinZ.toFixed(1)) : 'Min'}
                    value={minZFilter}
                    onChange={(e) => setMinZFilter(e.target.value)}
                    className="w-full bg-white border border-slate-300 focus:border-cyan-600 text-xs text-slate-900 px-2 py-1.5 rounded-xl outline-none font-mono tabular-nums shadow-sm"
                  />
                  {minZFilter && (
                    <button 
                      onClick={() => setMinZFilter('')} 
                      className="absolute right-2 top-1.5 text-slate-400 hover:text-slate-700 text-xs font-bold"
                    >
                      ×
                    </button>
                  )}
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[10px] font-semibold text-slate-600 block">Max Kot Z (m)</label>
                <div className="relative">
                  <input
                    type="number"
                    step="any"
                    placeholder={detectedMaxZ !== null ? String(detectedMaxZ.toFixed(1)) : 'Max'}
                    value={maxZFilter}
                    onChange={(e) => setMaxZFilter(e.target.value)}
                    className="w-full bg-white border border-slate-300 focus:border-cyan-600 text-xs text-slate-900 px-2 py-1.5 rounded-xl outline-none font-mono tabular-nums shadow-sm"
                  />
                  {maxZFilter && (
                    <button 
                      onClick={() => setMaxZFilter('')} 
                      className="absolute right-2 top-1.5 text-slate-400 hover:text-slate-700 text-xs font-bold"
                    >
                      ×
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Card 4: Çözünürlük (Cell Size) Seçici */}
          <div className="bg-white border border-slate-300 rounded-2xl p-3 shrink-0 shadow-sm space-y-2">
            <label className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <Grid size={13} className="text-cyan-700" />
              4. Grid Çözünürlüğü (Cell Size)
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              {CELL_SIZES.map((cs) => (
                <button
                  key={cs.value}
                  onClick={() => setCellSize(cs.value)}
                  className={`p-1.5 sm:p-2 rounded-xl border text-center transition-all cursor-pointer ${
                    cellSize === cs.value
                      ? 'bg-cyan-100 border-cyan-600 text-cyan-900 font-bold shadow-sm'
                      : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <div className="text-xs font-bold flex items-center justify-center gap-1">
                    <span>{cs.value}m</span>
                    {cellSize === cs.value && <div className="w-1.5 h-1.5 rounded-full bg-cyan-700 shrink-0" />}
                  </div>
                  <div className="text-[9px] text-slate-500 truncate mt-0.5">
                    {cs.desc}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* Card 5: DEM Oluştur Butonu */}
          <div className="bg-white border border-slate-300 rounded-2xl p-3 shrink-0 shadow-sm space-y-2">
            <button
              onClick={handleGenerateDEM}
              disabled={isGenerating || !dxfData || activeLayers.length === 0}
              className={`w-full py-2.5 px-3 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-2 shadow-sm ${
                isGenerating || !dxfData || activeLayers.length === 0
                  ? 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed'
                  : 'bg-gradient-to-r from-cyan-700 via-blue-700 to-cyan-800 hover:from-cyan-800 hover:to-blue-800 text-white shadow-md border border-cyan-600 cursor-pointer'
              }`}
            >
              {isGenerating ? (
                <>
                  <RefreshCw size={14} className="animate-spin" />
                  <span>TIN DEM Hesaplanıyor...</span>
                </>
              ) : (
                <>
                  <Play size={14} className="fill-current" />
                  <span>Sayısal Yükseklik Modeli Üret</span>
                </>
              )}
            </button>

            {errorMsg && (
              <div className="p-2 bg-rose-50 border border-rose-200 rounded-xl text-rose-800 text-[11px] font-semibold flex items-center gap-1.5">
                <AlertTriangle size={14} className="shrink-0 text-rose-600" />
                <span>{errorMsg}</span>
              </div>
            )}
          </div>

        </div>

        {/* RIGHT COLUMN: DEM Map Viewer & Results Panel (3/4 Layout = lg:col-span-9) */}
        <div className={`lg:col-span-9 bg-white border border-slate-300 rounded-2xl overflow-hidden flex flex-col relative shadow-sm h-full min-h-0 ${
          mobileTab === 'preview' ? 'flex' : 'hidden lg:flex'
        }`}>
          
          {/* Viewer Toolbar Header */}
          <div className="px-3 py-2 bg-slate-100 border-b border-slate-300 flex items-center justify-between z-10 shrink-0">
            <div className="flex items-center gap-2.5">
              <h3 className="text-xs font-bold text-slate-900">Topoğrafik Yükseklik Haritası (DEM)</h3>
              {demResult && (
                <span className="text-[11px] font-mono tabular-nums text-slate-500">
                  Delaunay TIN · {demResult.cols}×{demResult.rows} · {demResult.pointCount} Nokta
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              {/* Quick Mobile Settings Button */}
              <button
                onClick={() => setMobileTab('controls')}
                className="lg:hidden px-2.5 py-1 bg-cyan-100 hover:bg-cyan-200 text-cyan-800 border border-cyan-300 rounded-lg text-xs font-medium flex items-center gap-1 transition-colors"
              >
                <Sliders size={12} />
                <span>Paneli Aç</span>
              </button>

              <div className="bg-slate-100 px-2 py-1 rounded-lg border border-slate-300 text-[11px] font-mono text-cyan-700 font-bold flex items-center gap-1">
                <ZoomIn size={12} />
                <span>{Math.round(zoom * 100)}%</span>
              </div>
              <button
                onClick={resetView}
                disabled={!demResult}
                className="p-1 bg-slate-100 hover:bg-slate-200 disabled:opacity-40 text-slate-700 border border-slate-300 rounded-lg transition-colors cursor-pointer"
                title="Sıfırla"
              >
                <RotateCcw size={12} />
              </button>
            </div>
          </div>

          {/* Canvas Display Body */}
          <div className="flex-1 relative w-full h-full min-h-0 bg-slate-900 flex items-center justify-center overflow-hidden">
            
            {demResult ? (
              <div 
                className="relative w-full h-full flex items-center justify-center cursor-grab active:cursor-grabbing p-4"
                onMouseDown={handleMouseDown}
                onMouseMove={handleMouseMove}
                onMouseUp={handleMouseUp}
                onMouseLeave={handleMouseUp}
                onWheel={handleWheel}
              >
                <div 
                  style={{
                    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                    transition: isPanning ? 'none' : 'transform 0.1s ease-out',
                  }}
                  className="max-w-full max-h-full flex items-center justify-center"
                >
                  <canvas 
                    ref={demCanvasRef} 
                    className="max-w-full max-h-[65vh] object-contain rounded-xl shadow-2xl border border-slate-800"
                  />
                </div>

                {/* Color Elevation Legend Overlay Bar */}
                <div className="absolute bottom-3 left-3 right-3 bg-slate-900/90 border border-slate-700 backdrop-blur-md rounded-xl p-2.5 shadow-xl space-y-1 max-w-lg mx-auto pointer-events-none">
                  <div className="h-2.5 rounded-full w-full bg-gradient-to-r from-[#107c41] via-[#46af5a] via-[#ebd76e] via-[#cd7d2d] via-[#8c4b23] via-[#a0a5b0] to-[#fafaff] border border-white/10" />
                  <div className="flex justify-between text-[10px] text-slate-200 font-mono">
                    <span className="text-emerald-400 font-bold">{demResult.minZ.toFixed(1)} m (Düşük)</span>
                    <span className="text-amber-300">{(demResult.minZ + (demResult.maxZ - demResult.minZ) / 2).toFixed(1)} m</span>
                    <span className="text-slate-100 font-bold">{demResult.maxZ.toFixed(1)} m (Yüksek)</span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-600 gap-3 p-6 text-center bg-slate-100">
                <div className="w-14 h-14 rounded-2xl bg-white border border-slate-300 flex items-center justify-center text-slate-500 shadow-sm">
                  <Mountain size={28} />
                </div>
                <div className="space-y-1 max-w-sm">
                  <p className="text-sm font-semibold text-slate-900">DEM Harita Görüntüleyici Hazır</p>
                  <p className="text-xs text-slate-600">
                    {mobileTab === 'preview' ? (
                      <>
                        Üstteki <span className="text-cyan-700 font-bold">Paneli Aç</span> butonundan çözünürlüğü seçip DEM üretebilirsiniz.
                      </>
                    ) : (
                      <>
                        Sol taraftaki panelden çözünürlüğü seçip &apos;Sayısal Yükseklik Modeli Üret&apos; butonuna basarak haritanızı ekrana yükleyebilirsiniz.
                      </>
                    )}
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Bottom Results & Export Footer Bar */}
          {demResult && (
            <div className="p-3 bg-slate-50 border-t border-slate-300 shrink-0 space-y-2.5">
              
              {/* Statistic Badges */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                <div className="bg-white border border-slate-300 rounded-xl p-2 shadow-sm">
                  <p className="text-[9px] text-slate-500 font-bold uppercase">Minimum Kot (Z-Min)</p>
                  <p className="text-xs font-bold text-emerald-700 font-mono mt-0.5">{demResult.minZ.toFixed(2)} m</p>
                </div>

                <div className="bg-white border border-slate-300 rounded-xl p-2 shadow-sm">
                  <p className="text-[9px] text-slate-500 font-bold uppercase">Maksimum Kot (Z-Max)</p>
                  <p className="text-xs font-bold text-amber-700 font-mono mt-0.5">{demResult.maxZ.toFixed(2)} m</p>
                </div>

                <div className="bg-white border border-slate-300 rounded-xl p-2 shadow-sm">
                  <p className="text-[9px] text-slate-500 font-bold uppercase">Ortalama Kot (Z-Ort)</p>
                  <p className="text-xs font-bold text-cyan-700 font-mono mt-0.5">{demResult.meanZ.toFixed(2)} m</p>
                </div>

                <div className="bg-white border border-slate-300 rounded-xl p-2 shadow-sm">
                  <p className="text-[9px] text-slate-500 font-bold uppercase">Matris Çözünürlüğü</p>
                  <p className="text-xs font-bold text-slate-800 font-mono mt-0.5">{demResult.cols} x {demResult.rows}</p>
                </div>

                <div className="bg-white border border-slate-300 rounded-xl p-2 shadow-sm">
                  <p className="text-[9px] text-slate-500 font-bold uppercase">Nokta Sayısı</p>
                  <p className="text-xs font-bold text-purple-700 font-mono mt-0.5">{demResult.pointCount}</p>
                </div>

                <div className="bg-white border border-slate-300 rounded-xl p-2 shadow-sm">
                  <p className="text-[9px] text-slate-500 font-bold uppercase">TIN Üçgen Sayısı</p>
                  <p className="text-xs font-bold text-indigo-700 font-mono mt-0.5">{demResult.triangleCount}</p>
                </div>
              </div>

              {/* Export Buttons */}
              <div className="flex items-center justify-between gap-2 flex-wrap pt-1 border-t border-slate-200">
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    onClick={() => exportDEMToASC(demResult, `DEM_${cellSize}m.asc`)}
                    className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all shadow-sm cursor-pointer"
                  >
                    <FileText size={13} />
                    <span>ESRI ASCII (.asc) İndir</span>
                  </button>

                  <button
                    onClick={() => exportDEMToGeoTIFF(demResult, `DEM_${cellSize}m.tif`)}
                    className="px-3 py-1.5 bg-cyan-800 hover:bg-cyan-900 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all shadow-sm cursor-pointer"
                    title="GeoTIFF Coğrafi Raster Formatı (.tif)"
                  >
                    <Download size={13} />
                    <span>GeoTIFF (.tif) İndir</span>
                  </button>

                  <button
                    onClick={downloadCanvasImage}
                    className="px-3 py-1.5 bg-slate-800 hover:bg-slate-900 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all shadow-sm cursor-pointer"
                  >
                    <Eye size={13} />
                    <span>PNG Görseli</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (!demResult) return;
                      const matchedCrs = CRS_LIST.find((c) => c.code === crs);
                      const baseName =
                        dxfFileName?.replace(/\.(dgn|dxf|dwg)$/i, '') ||
                        `DEM_${demResult.cellSize}m`;
                      setZipSnapshot({
                        moduleType: 'dem-generator',
                        moduleTitle: 'Sayısal Yükseklik Modeli (DEM) Üretici',
                        defaultProjectName: baseName,
                        crsCode: crs === 'NONE' ? 'Yerel' : crs,
                        crsName: matchedCrs?.name || 'Yerel Koordinat',
                        exportedAtIso: new Date().toISOString(),
                        centerlineCoords: [],
                        studyAreaPolygons: [],
                        dem: {
                          fileName: `${baseName}.tif`,
                          gridInput: {
                            cols: demResult.cols,
                            rows: demResult.rows,
                            cellSize: demResult.cellSize,
                            minX: demResult.minX,
                            minY: demResult.minY,
                            grid: demResult.grid,
                          },
                          minZ: demResult.minZ,
                          maxZ: demResult.maxZ,
                          meanZ: demResult.meanZ,
                          pointCount: demResult.pointCount,
                          triangleCount: demResult.triangleCount,
                          previewCanvas: demCanvasRef.current,
                        },
                        roughness: { mode: 'none', sectionRows: [] },
                      });
                      setIsZipModalOpen(true);
                    }}
                    className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all shadow-sm cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <FileArchive size={13} />
                    <span>ZIP Paketi İndir</span>
                  </button>
                </div>

                {onTransferToSimulation && (
                  <button
                    onClick={() => {
                      // Format to ASC text string
                      const lines: string[] = [
                        `ncols         ${demResult.cols}`,
                        `nrows         ${demResult.rows}`,
                        `xllcorner     ${demResult.minX.toFixed(3)}`,
                        `yllcorner     ${demResult.minY.toFixed(3)}`,
                        `cellsize      ${demResult.cellSize}`,
                        `NODATA_value  -9999`
                      ];
                      for (let r = demResult.rows - 1; r >= 0; r--) {
                        const rowVals: string[] = [];
                        for (let c = 0; c < demResult.cols; c++) {
                          const val = demResult.grid[r * demResult.cols + c];
                          rowVals.push(isNaN(val) ? '-9999' : val.toFixed(2));
                        }
                        lines.push(rowVals.join(' '));
                      }
                      onTransferToSimulation(demResult, lines.join('\n'));
                    }}
                    className="px-3.5 py-1.5 bg-gradient-to-r from-blue-700 to-cyan-700 hover:from-blue-800 hover:to-cyan-800 text-white font-bold text-xs rounded-lg flex items-center gap-1.5 shadow-md transition-all cursor-pointer"
                  >
                    <Droplets size={14} />
                    <span>Taşkın Simülasyonunda Kullan</span>
                    <ArrowRight size={13} />
                  </button>
                )}
              </div>

            </div>
          )}

        </div>

      </div>

      <ExportTemplateModal
        isOpen={isZipModalOpen}
        onClose={() => setIsZipModalOpen(false)}
        snapshot={zipSnapshot}
      />
    </div>
  );
};

export default DEMGenerator;

import {
  CrossSection,
  DynamicRoutingResult,
  HydraulicStructure,
  RoutingResult,
  StructureHydraulicResult,
} from './OneDEngine';
import { GeoTIFFGridInput } from './demGenerator';

export type ExportModuleType = 'hydrodynamic' | 'static' | 'dem-generator';

export type ExportItemId =
  | 'kml_centerline'
  | 'kml_banks'
  | 'kml_study_area'
  | 'kml_source_point'
  | 'kml_cross_sections'
  | 'kml_flood_result'
  | 'kml_structures'
  | 'dem_geotiff'
  | 'dem_asc'
  | 'jpg_cross_sections'
  | 'jpg_longitudinal_profile'
  | 'jpg_hydrograph'
  | 'jpg_dem_preview'
  | 'report_excel'
  | 'report_pdf'
  | 'report_csv_json';

export type CrossSectionJpgScope = 'all' | 'overbank' | 'selected';
export type JpgQualityPreset = 'standard' | 'high';
export type LargeDemPolicy = 'original' | 'active-grid';

export interface ExportDemSource {
  file?: File | null;
  fileName?: string | null;
  gridInput?: GeoTIFFGridInput | null;
  ascText?: string | null;
  minZ?: number;
  maxZ?: number;
  meanZ?: number;
  pointCount?: number;
  triangleCount?: number;
  previewCanvas?: HTMLCanvasElement | null;
  previewImageUrl?: string | null;
}

export interface ExportSourcePointData {
  label: string;
  lat: number;
  lon: number;
  elevationM?: number | null;
  waterSurfaceElevationM?: number | null;
  flowRateM3s?: number | null;
  stationM?: number | null;
  sourceMethod?: string;
}

export interface ExportRoughnessReport {
  mode: 'hydrodynamic-zoned' | 'static-uniform' | 'none';
  globalManning?: number | null;
  manningLOB?: number | null;
  manningMain?: number | null;
  manningROB?: number | null;
  sectionRows: Array<{
    station: number;
    nLOB: number;
    nMain: number;
    nROB: number;
    isOverbank?: boolean;
  }>;
}

export interface ExportDownstreamSlopeReport {
  slope: number;
  percent: number;
  method: string;
  deltaZ?: number | null;
  reachLengthM?: number | null;
  upstreamZ?: number | null;
  downstreamZ?: number | null;
}

export interface ExportHydrographData {
  flowMode: 'steady' | 'hydrograph' | 'static-constant';
  peakFlowM3s: number;
  durationHours: number;
  sourceLabel?: string | null;
  inputSeries: Array<{ timeHours: number; flowM3s: number }>;
  upstreamSeries?: Array<{ timeHours: number; flowM3s: number }>;
  downstreamSeries?: Array<{ timeHours: number; flowM3s: number }>;
  peakTimeHours?: number | null;
}

export interface ExportStaticFloodData {
  method: 'bathtub' | 'hydraulic' | null;
  waterLevelMode: 'increase' | 'targetElev';
  bathtubLevelM: number;
  targetWaterElevationM?: number | null;
  outflowType: 'free' | 'normal';
  totalAreaM2: number;
  maxDepthM: number;
  avgDepthM: number;
  totalVolumeM3: number;
  floodedCells: number;
  areaTotalM2?: number;
  areaFloodedM2?: number;
  areaRiskPercent?: number;
  areaMaxDepthM?: number;
  floodResultKml?: string | null;
  floodGeoJson?: any | null;
}

export interface ExportHydrodynamicFloodData {
  sections: CrossSection[];
  simResults: RoutingResult[];
  dynamicResults?: DynamicRoutingResult | null;
  structures: HydraulicStructure[];
  structureResults: StructureHydraulicResult[];
  floodResultKml?: string | null;
  rasMapperKml?: string | null;
  floodGeoJson?: any | null;
  totalFloodAreaM2?: number;
  totalFloodAreaHa?: number;
  totalReachLengthM?: number;
  rasMapperAreaM2?: number;
  maxPixelDepthM?: number;
  studyAreaOverlapAreaM2?: number;
  studyAreaOverlapPercent?: number;
}

export interface ExportProjectSnapshot {
  moduleType: ExportModuleType;
  moduleTitle: string;
  defaultProjectName: string;
  crsCode: string;
  crsName: string;
  exportedAtIso: string;

  // Vektor KML verileri
  centerlineCoords: [number, number][];
  centerlineName?: string;
  thalwegCoords?: [number, number][];
  leftBankCoords?: [number, number][];
  rightBankCoords?: [number, number][];
  studyAreaPolygons: [number, number][][];
  studyAreaName?: string;
  studyAreaHa?: number;
  sourcePoint?: ExportSourcePointData | null;

  // Raster DEM
  dem?: ExportDemSource | null;

  // Mühendislik Parametreleri & Raporlar
  roughness: ExportRoughnessReport;
  downstreamSlope?: ExportDownstreamSlopeReport | null;
  hydrograph?: ExportHydrographData | null;

  // Modüle Özel Taşkın Sonuçları
  hydrodynamic?: ExportHydrodynamicFloodData | null;
  staticFlood?: ExportStaticFloodData | null;
}

export interface ExportSelectionConfig {
  projectName: string;
  selectedItems: Record<ExportItemId, boolean>;
  crossSectionScope: CrossSectionJpgScope;
  selectedStations: number[];
  jpgQuality: JpgQualityPreset;
  largeDemPolicy: LargeDemPolicy;
}

export interface ExportProgressState {
  percent: number;
  stageLabel: string;
  detailLabel?: string;
}

export function sanitizeArchiveName(rawName: string): string {
  const trMap: Record<string, string> = {
    ç: 'c',
    Ç: 'C',
    ğ: 'g',
    Ğ: 'G',
    ı: 'i',
    İ: 'I',
    ö: 'o',
    Ö: 'O',
    ş: 's',
    Ş: 'S',
    ü: 'u',
    Ü: 'U',
  };
  const replaced = (rawName || 'HydroFlood_Proje')
    .trim()
    .replace(/[çÇğĞıİöÖşŞüÜ]/g, (ch) => trMap[ch] || ch)
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return replaced || 'HydroFlood_Proje';
}

export function buildZipTimestampSuffix(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getDate())}${pad(date.getMonth() + 1)}${date.getFullYear()}_${pad(date.getHours())}${pad(date.getMinutes())}`;
}

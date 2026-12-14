import * as GeoTIFF from 'geotiff';
import proj4 from 'proj4';
import { CRSItem } from './crsList';
import { buildGeoTIFFFile } from './demGenerator';

export type DemProviderId = 'fabdem-30m' | 'aws-terrarium';

export interface DemVectorInputs {
  areaRings?: [number, number][][];
  riverCoords?: [number, number][];
  sourceCoord?: [number, number] | null;
}

export interface DemExtentSummary {
  rawMinLat: number;
  rawMaxLat: number;
  rawMinLon: number;
  rawMaxLon: number;
  bufferedMinLat: number;
  bufferedMaxLat: number;
  bufferedMinLon: number;
  bufferedMaxLon: number;
  centerLat: number;
  centerLon: number;
  widthMeters: number;
  heightMeters: number;
  areaKm2: number;
  hasOnlyPoint: boolean;
  sourceDescription: string;
}

export interface MetricGridPlan {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  cols: number;
  rows: number;
  requestedCellSize: number;
  effectiveCellSize: number;
  wasResolutionAutoAdjusted: boolean;
}

export interface FetchDemOptions {
  provider: DemProviderId;
  extent: DemExtentSummary;
  targetCrs: CRSItem;
  cellSizeMeters: number;
  onProgress?: (percent: number, status: string) => void;
}

export interface FetchedDemResult {
  file: File;
  crs: CRSItem;
  provider: DemProviderId;
  providerLabel: string;
  nativeResolutionLabel: string;
  cols: number;
  rows: number;
  cellSize: number;
  requestedCellSize: number;
  wasResolutionAutoAdjusted: boolean;
  minElev: number;
  maxElev: number;
  meanElev: number;
  nodataCount: number;
  validCount: number;
  previewDataUrl: string;
  warnings: string[];
}

export const MAX_GRID_DIM = 2560;
const MIN_GRID_DIM = 16;
const MAX_AREA_KM2 = 10000;
const BLOCK_SIZE = 16;

function isPointInsideTurkey(lat: number, lon: number): boolean {
  return lat >= 35.5 && lat <= 42.6 && lon >= 25.4 && lon <= 45.2;
}

/**
 * Automatically selects the best local metric CRS (TUREF / TM 3° in Turkey, WGS84 / UTM 6° globally)
 * based on the geographic centroid of the KML vectors.
 */
export function suggestMetricCrsForLocation(
  lat: number,
  lon: number,
  crsList: CRSItem[]
): CRSItem {
  if (isPointInsideTurkey(lat, lon)) {
    let epsg = 'EPSG:5255';
    if (lon < 28.5) epsg = 'EPSG:5253';
    else if (lon < 31.5) epsg = 'EPSG:5254';
    else if (lon < 34.5) epsg = 'EPSG:5255';
    else if (lon < 37.5) epsg = 'EPSG:5256';
    else if (lon < 40.5) epsg = 'EPSG:5257';
    else if (lon < 43.5) epsg = 'EPSG:5258';
    else epsg = 'EPSG:5259';

    const match = crsList.find((c) => c.code === epsg);
    if (match) return match;
  }

  const clampedLon = Math.max(-180, Math.min(179.9999, lon));
  const zone = Math.max(1, Math.min(60, Math.floor((clampedLon + 180) / 6) + 1));
  const isNorth = lat >= 0;
  const epsgCode = `EPSG:${(isNorth ? 32600 : 32700) + zone}`;
  const existing = crsList.find((c) => c.code === epsgCode);
  if (existing) return existing;

  return {
    code: epsgCode,
    name: `WGS 84 / UTM Zone ${zone}${isNorth ? 'N' : 'S'}`,
    def: `+proj=utm +zone=${zone}${isNorth ? '' : ' +south'} +datum=WGS84 +units=m +no_defs`,
  };
}

/**
 * Computes a buffered WGS84 bounding extent from uploaded/drawn KML vectors.
 */
export function computeDemExtentFromVectors(
  vectors: DemVectorInputs,
  bufferMeters: number
): DemExtentSummary | null {
  const pts: [number, number][] = [];
  const sources: string[] = [];

  if (vectors.areaRings && vectors.areaRings.length > 0) {
    let added = 0;
    for (const ring of vectors.areaRings) {
      for (const pt of ring) {
        if (Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
          pts.push(pt);
          added++;
        }
      }
    }
    if (added > 0) sources.push('İnceleme Alanı');
  }

  if (vectors.riverCoords && vectors.riverCoords.length > 0) {
    let added = 0;
    for (const pt of vectors.riverCoords) {
      if (Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
        pts.push(pt);
        added++;
      }
    }
    if (added > 0) sources.push('Dere Ekseni');
  }

  if (
    vectors.sourceCoord &&
    Number.isFinite(vectors.sourceCoord[0]) &&
    Number.isFinite(vectors.sourceCoord[1])
  ) {
    pts.push(vectors.sourceCoord);
    sources.push('Kaynak Nokta');
  }

  if (pts.length === 0) return null;

  let rawMinLat = Infinity;
  let rawMaxLat = -Infinity;
  let rawMinLon = Infinity;
  let rawMaxLon = -Infinity;

  for (const [lat, lon] of pts) {
    if (lat < rawMinLat) rawMinLat = lat;
    if (lat > rawMaxLat) rawMaxLat = lat;
    if (lon < rawMinLon) rawMinLon = lon;
    if (lon > rawMaxLon) rawMaxLon = lon;
  }

  const centerLat = (rawMinLat + rawMaxLat) / 2;
  const centerLon = (rawMinLon + rawMaxLon) / 2;
  const hasOnlyPoint =
    rawMaxLat - rawMinLat < 0.0002 && rawMaxLon - rawMinLon < 0.0002;

  const safeBufferMeters = Math.max(100, bufferMeters);
  const metersPerDegLat = 111320;
  const metersPerDegLon =
    111320 * Math.max(0.2, Math.cos((centerLat * Math.PI) / 180));

  const padLat = safeBufferMeters / metersPerDegLat;
  const padLon = safeBufferMeters / metersPerDegLon;

  const bufferedMinLat = Math.max(-85, rawMinLat - padLat);
  const bufferedMaxLat = Math.min(85, rawMaxLat + padLat);
  const bufferedMinLon = Math.max(-180, rawMinLon - padLon);
  const bufferedMaxLon = Math.min(180, rawMaxLon + padLon);

  const widthMeters = (bufferedMaxLon - bufferedMinLon) * metersPerDegLon;
  const heightMeters = (bufferedMaxLat - bufferedMinLat) * metersPerDegLat;
  const areaKm2 = (widthMeters * heightMeters) / 1_000_000;

  return {
    rawMinLat,
    rawMaxLat,
    rawMinLon,
    rawMaxLon,
    bufferedMinLat,
    bufferedMaxLat,
    bufferedMinLon,
    bufferedMaxLon,
    centerLat,
    centerLon,
    widthMeters,
    heightMeters,
    areaKm2,
    hasOnlyPoint,
    sourceDescription: sources.join(' + '),
  };
}

/**
 * Computes the exact projected metric grid bounding box and resolution (clamped to MAX_GRID_DIM).
 */
export function estimateMetricGridDimensions(
  extent: DemExtentSummary,
  targetCrs: CRSItem,
  requestedCellSize: number
): MetricGridPlan {
  const safeReq = Math.max(1, requestedCellSize);
  const {
    bufferedMinLat,
    bufferedMaxLat,
    bufferedMinLon,
    bufferedMaxLon,
  } = extent;

  const midLat = (bufferedMinLat + bufferedMaxLat) / 2;
  const midLon = (bufferedMinLon + bufferedMaxLon) / 2;
  const sampleWgs: [number, number][] = [
    [bufferedMinLon, bufferedMinLat],
    [midLon, bufferedMinLat],
    [bufferedMaxLon, bufferedMinLat],
    [bufferedMaxLon, midLat],
    [bufferedMaxLon, bufferedMaxLat],
    [midLon, bufferedMaxLat],
    [bufferedMinLon, bufferedMaxLat],
    [bufferedMinLon, midLat],
  ];

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const [lon, lat] of sampleWgs) {
    const [px, py] = proj4('EPSG:4326', targetCrs.def, [lon, lat]);
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }

  minX = Math.floor(minX);
  minY = Math.floor(minY);
  maxX = Math.ceil(maxX);
  maxY = Math.ceil(maxY);

  const spanX = Math.max(safeReq * MIN_GRID_DIM, maxX - minX);
  const spanY = Math.max(safeReq * MIN_GRID_DIM, maxY - minY);

  let effectiveCellSize = safeReq;
  let cols = Math.max(MIN_GRID_DIM, Math.ceil(spanX / effectiveCellSize));
  let rows = Math.max(MIN_GRID_DIM, Math.ceil(spanY / effectiveCellSize));
  let wasResolutionAutoAdjusted = false;

  if (cols > MAX_GRID_DIM || rows > MAX_GRID_DIM) {
    effectiveCellSize = Math.ceil(Math.max(spanX, spanY) / MAX_GRID_DIM);
    cols = Math.max(MIN_GRID_DIM, Math.ceil(spanX / effectiveCellSize));
    rows = Math.max(MIN_GRID_DIM, Math.ceil(spanY / effectiveCellSize));
    wasResolutionAutoAdjusted = true;
  }

  return {
    minX,
    maxX: minX + cols * effectiveCellSize,
    minY,
    maxY: minY + rows * effectiveCellSize,
    cols,
    rows,
    requestedCellSize: safeReq,
    effectiveCellSize,
    wasResolutionAutoAdjusted,
  };
}

/**
 * Precomputes WGS84 (lon, lat) coordinates for every metric grid cell center
 * using fast 16x16 proj4 tie-point blocks + bilinear interpolation.
 */
function projectMetricGridCentersToWgs84(
  plan: MetricGridPlan,
  crsDef: string
): { lons: Float64Array; lats: Float64Array } {
  const { cols, rows, minX, minY, effectiveCellSize } = plan;
  const numBx = Math.ceil(cols / BLOCK_SIZE);
  const numBy = Math.ceil(rows / BLOCK_SIZE);

  const tieLon = new Float64Array((numBx + 1) * (numBy + 1));
  const tieLat = new Float64Array((numBx + 1) * (numBy + 1));

  for (let by = 0; by <= numBy; by++) {
    const r = Math.min(by * BLOCK_SIZE, rows - 1);
    const py = minY + (r + 0.5) * effectiveCellSize;
    for (let bx = 0; bx <= numBx; bx++) {
      const c = Math.min(bx * BLOCK_SIZE, cols - 1);
      const px = minX + (c + 0.5) * effectiveCellSize;
      const [lon, lat] = proj4(crsDef, 'EPSG:4326', [px, py]);
      const idx = by * (numBx + 1) + bx;
      tieLon[idx] = lon;
      tieLat[idx] = lat;
    }
  }

  const lons = new Float64Array(cols * rows);
  const lats = new Float64Array(cols * rows);

  for (let by = 0; by < numBy; by++) {
    const rStart = by * BLOCK_SIZE;
    const rEnd = Math.min(rStart + BLOCK_SIZE, rows);
    const blockH = Math.max(1, rEnd - rStart);
    const row0 = by * (numBx + 1);
    const row1 = (by + 1) * (numBx + 1);

    for (let bx = 0; bx < numBx; bx++) {
      const cStart = bx * BLOCK_SIZE;
      const cEnd = Math.min(cStart + BLOCK_SIZE, cols);
      const blockW = Math.max(1, cEnd - cStart);

      const tlIdx = row0 + bx;
      const trIdx = row0 + bx + 1;
      const blIdx = row1 + bx;
      const brIdx = row1 + bx + 1;

      const tlLon = tieLon[tlIdx], tlLat = tieLat[tlIdx];
      const trLon = tieLon[trIdx], trLat = tieLat[trIdx];
      const blLon = tieLon[blIdx], blLat = tieLat[blIdx];
      const brLon = tieLon[brIdx], brLat = tieLat[brIdx];

      for (let r = rStart; r < rEnd; r++) {
        const v = blockH === 1 ? 0 : (r - rStart) / blockH;
        const leftLon = tlLon + (blLon - tlLon) * v;
        const leftLat = tlLat + (blLat - tlLat) * v;
        const rightLon = trLon + (brLon - trLon) * v;
        const rightLat = trLat + (brLat - trLat) * v;
        const rowOffset = r * cols;

        for (let c = cStart; c < cEnd; c++) {
          const u = blockW === 1 ? 0 : (c - cStart) / blockW;
          lons[rowOffset + c] = leftLon + (rightLon - leftLon) * u;
          lats[rowOffset + c] = leftLat + (rightLat - leftLat) * u;
        }
      }
    }
  }

  return { lons, lats };
}

// ============================================================================
// Provider 1: FABDEM V1.2 (~30 m Bare-Earth DTM via Hugging Face COG Range)
// ============================================================================

interface FabdemTileBlock {
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
  width: number;
  height: number;
  data: Float32Array | Int16Array | Uint16Array | Float64Array;
  noData: number;
}

function formatFabdemLat(deg: number): string {
  return deg >= 0
    ? `N${String(deg).padStart(2, '0')}`
    : `S${String(Math.abs(deg)).padStart(2, '0')}`;
}

function formatFabdemLon(deg: number): string {
  return deg >= 0
    ? `E${String(deg).padStart(3, '0')}`
    : `W${String(Math.abs(deg)).padStart(3, '0')}`;
}

function buildFabdemTileUrl(latFloor: number, lonFloor: number): { tileKey: string; url: string } {
  const latGroupStart = Math.floor(latFloor / 10) * 10;
  const latGroupEnd = latGroupStart + 10;
  const lonGroupStart = Math.floor(lonFloor / 10) * 10;
  const lonGroupEnd = lonGroupStart + 10;

  const groupFolder = `${formatFabdemLat(latGroupStart)}${formatFabdemLon(lonGroupStart)}-${formatFabdemLat(latGroupEnd)}${formatFabdemLon(lonGroupEnd)}_FABDEM_V1-2`;
  const tilePrefix = `${formatFabdemLat(latFloor)}${formatFabdemLon(lonFloor)}`;
  const fileName = `${tilePrefix}_FABDEM_V1-2.tif`;

  return {
    tileKey: tilePrefix,
    url: `https://huggingface.co/buckets/links-ads/fabdem/resolve/tiles/${groupFolder}/${fileName}`,
  };
}

async function fetchFabdemSampleGrid(
  extent: DemExtentSummary,
  plan: MetricGridPlan,
  lons: Float64Array,
  lats: Float64Array,
  onProgress?: (pct: number, status: string) => void
): Promise<{ grid: Float32Array; tileCount: number; missingTileNotes: string[] }> {
  const latStart = Math.floor(extent.bufferedMinLat);
  const latEnd = Math.floor(extent.bufferedMaxLat);
  const lonStart = Math.floor(extent.bufferedMinLon);
  const lonEnd = Math.floor(extent.bufferedMaxLon);

  const neededTiles: { latFloor: number; lonFloor: number; tileKey: string; url: string }[] = [];
  for (let latF = latStart; latF <= latEnd; latF++) {
    for (let lonF = lonStart; lonF <= lonEnd; lonF++) {
      const info = buildFabdemTileUrl(latF, lonF);
      neededTiles.push({ latFloor: latF, lonFloor: lonF, ...info });
    }
  }

  if (neededTiles.length > 9) {
    throw new Error(
      `Seçilen çalışma alanı çok fazla FABDEM karosuna (${neededTiles.length} adet 1°×1° karo) yayılıyor. Lütfen tampon mesafesini veya inceleme alanını küçültün.`
    );
  }

  const blocks: FabdemTileBlock[] = [];
  const missingTileNotes: string[] = [];

  for (let idx = 0; idx < neededTiles.length; idx++) {
    const t = neededTiles[idx];
    const basePct = 10 + Math.round((idx / neededTiles.length) * 55);
    onProgress?.(
      basePct,
      `FABDEM V1.2 COG penceresi okunuyor (${t.tileKey}, ${idx + 1}/${neededTiles.length})...`
    );

    const probeResp = await fetch(t.url, {
      method: 'GET',
      mode: 'cors',
      headers: { Range: 'bytes=0-0' },
    });

    if (probeResp.status === 404) {
      missingTileNotes.push(`${t.tileKey} karosu karasal kapsam dışında (deniz/boşluk).`);
      continue;
    }

    if (!probeResp.ok && probeResp.status !== 206) {
      throw new Error(
        `FABDEM sunucusuna erişilemedi (HTTP ${probeResp.status} · ${t.tileKey}). Alternatif olarak AWS Terrain sağlayıcısını deneyebilirsiniz.`
      );
    }

    const resolvedUrl = probeResp.url || t.url;
    const tiff = await GeoTIFF.fromUrl(resolvedUrl);
    const image = await tiff.getImage();
    const [tileMinLon, tileMinLat, tileMaxLon, tileMaxLat] = image.getBoundingBox();
    const imgW = image.getWidth();
    const imgH = image.getHeight();
    const noData = image.getGDALNoData() ?? -9999;

    const ovMinLon = Math.max(tileMinLon, extent.bufferedMinLon);
    const ovMaxLon = Math.min(tileMaxLon, extent.bufferedMaxLon);
    const ovMinLat = Math.max(tileMinLat, extent.bufferedMinLat);
    const ovMaxLat = Math.min(tileMaxLat, extent.bufferedMaxLat);

    if (ovMaxLon <= ovMinLon || ovMaxLat <= ovMinLat) continue;

    const lonSpan = tileMaxLon - tileMinLon;
    const latSpan = tileMaxLat - tileMinLat;

    const x0 = Math.max(0, Math.floor(((ovMinLon - tileMinLon) / lonSpan) * imgW) - 2);
    const x1 = Math.min(imgW, Math.ceil(((ovMaxLon - tileMinLon) / lonSpan) * imgW) + 2);
    const y0 = Math.max(0, Math.floor(((tileMaxLat - ovMaxLat) / latSpan) * imgH) - 2);
    const y1 = Math.min(imgH, Math.ceil(((tileMaxLat - ovMinLat) / latSpan) * imgH) + 2);

    const winW = Math.max(1, x1 - x0);
    const winH = Math.max(1, y1 - y0);

    const rasters = await image.readRasters({ window: [x0, y0, x1, y1] });
    const data = rasters[0] as Float32Array | Int16Array | Uint16Array | Float64Array;

    blocks.push({
      minLon: tileMinLon + (x0 / imgW) * lonSpan,
      maxLon: tileMinLon + (x1 / imgW) * lonSpan,
      minLat: tileMaxLat - (y1 / imgH) * latSpan,
      maxLat: tileMaxLat - (y0 / imgH) * latSpan,
      width: winW,
      height: winH,
      data,
      noData,
    });
  }

  if (blocks.length === 0) {
    throw new Error(
      'Seçilen bölgede FABDEM V1.2 karasal yükseklik verisi bulunamadı (açık deniz veya kapsam dışı olabilir). AWS Terrain Tiles sağlayıcısını deneyebilirsiniz.'
    );
  }

  onProgress?.(72, 'Bilinear enterpolasyon ile metrik CRS ızgarasına dönüştürülüyor...');

  const { cols, rows } = plan;
  const grid = new Float32Array(cols * rows);
  grid.fill(NaN);

  const sampleBlock = (block: FabdemTileBlock, lon: number, lat: number): number => {
    const u = ((lon - block.minLon) / (block.maxLon - block.minLon)) * block.width - 0.5;
    const v = ((block.maxLat - lat) / (block.maxLat - block.minLat)) * block.height - 0.5;

    const c0 = Math.max(0, Math.min(block.width - 1, Math.floor(u)));
    const c1 = Math.max(0, Math.min(block.width - 1, c0 + 1));
    const r0 = Math.max(0, Math.min(block.height - 1, Math.floor(v)));
    const r1 = Math.max(0, Math.min(block.height - 1, r0 + 1));

    const fx = Math.max(0, Math.min(1, u - c0));
    const fy = Math.max(0, Math.min(1, v - r0));

    const isOk = (val: number) =>
      Number.isFinite(val) && val > -9000 && val < 90000 && val !== block.noData;

    const v00 = block.data[r0 * block.width + c0];
    const v10 = block.data[r0 * block.width + c1];
    const v01 = block.data[r1 * block.width + c0];
    const v11 = block.data[r1 * block.width + c1];

    if (isOk(v00) && isOk(v10) && isOk(v01) && isOk(v11)) {
      const top = v00 * (1 - fx) + v10 * fx;
      const bot = v01 * (1 - fx) + v11 * fx;
      return top * (1 - fy) + bot * fy;
    }

    // Nearest valid neighbor fallback at edges/nodata borders
    const candidates = [
      { v: v00, w: (1 - fx) * (1 - fy) },
      { v: v10, w: fx * (1 - fy) },
      { v: v01, w: (1 - fx) * fy },
      { v: v11, w: fx * fy },
    ].filter((item) => isOk(item.v));

    if (candidates.length === 0) return NaN;
    let wSum = 0;
    let valSum = 0;
    for (const cand of candidates) {
      wSum += cand.w;
      valSum += cand.v * cand.w;
    }
    if (wSum > 0) return valSum / wSum;
    return candidates[0].v;
  };

  for (let i = 0; i < grid.length; i++) {
    const lon = lons[i];
    const lat = lats[i];
    for (let b = 0; b < blocks.length; b++) {
      const blk = blocks[b];
      if (
        lon >= blk.minLon &&
        lon <= blk.maxLon &&
        lat >= blk.minLat &&
        lat <= blk.maxLat
      ) {
        const val = sampleBlock(blk, lon, lat);
        if (Number.isFinite(val)) {
          grid[i] = val;
          break;
        }
      }
    }
  }

  return { grid, tileCount: blocks.length, missingTileNotes };
}

// ============================================================================
// Provider 2: AWS Terrain Tiles (Mapzen Terrarium PNG)
// ============================================================================

function lonLatToTileXY(lon: number, lat: number, zoom: number): { x: number; y: number } {
  const n = Math.pow(2, zoom);
  const clampedLat = Math.max(-85.051128, Math.min(85.051128, lat));
  const latRad = (clampedLat * Math.PI) / 180;
  const x = Math.floor(((lon + 180) / 360) * n);
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  return {
    x: Math.max(0, Math.min(n - 1, x)),
    y: Math.max(0, Math.min(n - 1, y)),
  };
}

function chooseAwsZoom(extent: DemExtentSummary): {
  zoom: number;
  txMin: number;
  txMax: number;
  tyMin: number;
  tyMax: number;
  tileCount: number;
  nativePxMeters: number;
} {
  for (let z = 15; z >= 9; z--) {
    const nw = lonLatToTileXY(extent.bufferedMinLon, extent.bufferedMaxLat, z);
    const se = lonLatToTileXY(extent.bufferedMaxLon, extent.bufferedMinLat, z);
    const txMin = Math.min(nw.x, se.x);
    const txMax = Math.max(nw.x, se.x);
    const tyMin = Math.min(nw.y, se.y);
    const tyMax = Math.max(nw.y, se.y);
    const count = (txMax - txMin + 1) * (tyMax - tyMin + 1);
    if (count <= 49 || z === 9) {
      const nativePxMeters =
        (156543.03392 * Math.cos((extent.centerLat * Math.PI) / 180)) / Math.pow(2, z);
      return {
        zoom: z,
        txMin,
        txMax,
        tyMin,
        tyMax,
        tileCount: count,
        nativePxMeters,
      };
    }
  }
  const nw = lonLatToTileXY(extent.bufferedMinLon, extent.bufferedMaxLat, 9);
  const se = lonLatToTileXY(extent.bufferedMaxLon, extent.bufferedMinLat, 9);
  return {
    zoom: 9,
    txMin: Math.min(nw.x, se.x),
    txMax: Math.max(nw.x, se.x),
    tyMin: Math.min(nw.y, se.y),
    tyMax: Math.max(nw.y, se.y),
    tileCount: (Math.abs(se.x - nw.x) + 1) * (Math.abs(se.y - nw.y) + 1),
    nativePxMeters:
      (156543.03392 * Math.cos((extent.centerLat * Math.PI) / 180)) / Math.pow(2, 9),
  };
}

async function decodePngToRgba(blob: Blob): Promise<Uint8ClampedArray> {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Tarayıcı 2B Canvas bağlamı oluşturulamadı.');

  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(blob);
    try {
      ctx.drawImage(bmp, 0, 0, 256, 256);
    } finally {
      bmp.close();
    }
    return ctx.getImageData(0, 0, 256, 256).data;
  }

  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.crossOrigin = 'anonymous';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Terrarium PNG kutucuğu çözülemedi.'));
      el.src = url;
    });
    ctx.drawImage(img, 0, 0, 256, 256);
    return ctx.getImageData(0, 0, 256, 256).data;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function fetchAwsTerrariumGrid(
  extent: DemExtentSummary,
  plan: MetricGridPlan,
  lons: Float64Array,
  lats: Float64Array,
  onProgress?: (pct: number, status: string) => void
): Promise<{ grid: Float32Array; zoom: number; nativePxMeters: number; tileCount: number }> {
  const selection = chooseAwsZoom(extent);
  const { zoom, txMin, txMax, tyMin, tyMax, tileCount, nativePxMeters } = selection;

  if (tileCount > 120) {
    throw new Error(
      `Seçilen alan çok büyük (${tileCount} kutucuk). Lütfen inceleme alanını veya tampon mesafesini küçültün.`
    );
  }

  const tileList: { tx: number; ty: number }[] = [];
  for (let ty = tyMin; ty <= tyMax; ty++) {
    for (let tx = txMin; tx <= txMax; tx++) {
      tileList.push({ tx, ty });
    }
  }

  const tileMap = new Map<string, Uint8ClampedArray>();
  let completed = 0;

  // Bounded concurrency (max 6 concurrent PNG tile fetches)
  const queue = [...tileList];
  const workers = Array.from({ length: Math.min(6, queue.length) }, async () => {
    while (queue.length > 0) {
      const next = queue.shift();
      if (!next) break;
      const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${zoom}/${next.tx}/${next.ty}.png`;
      const resp = await fetch(url, { mode: 'cors' });
      if (!resp.ok) {
        throw new Error(
          `AWS Terrain kutucuğu indirilemedi (HTTP ${resp.status} · z${zoom}/${next.tx}/${next.ty}).`
        );
      }
      const blob = await resp.blob();
      const rgba = await decodePngToRgba(blob);
      tileMap.set(`${next.tx}:${next.ty}`, rgba);
      completed++;
      const pct = 10 + Math.round((completed / tileList.length) * 60);
      onProgress?.(
        pct,
        `AWS Terrain kutucukları indiriliyor (Zoom ${zoom} · ${completed}/${tileList.length})...`
      );
    }
  });

  await Promise.all(workers);

  onProgress?.(74, 'Terrarium RGB kodları yüksekliğe çözülüyor ve örnekleniyor...');

  const { cols, rows } = plan;
  const grid = new Float32Array(cols * rows);
  grid.fill(NaN);

  const n = Math.pow(2, zoom);
  const sampleTerrariumPixel = (pxInt: number, pyInt: number): number => {
    const tx = Math.floor(pxInt / 256);
    const ty = Math.floor(pyInt / 256);
    const rgba = tileMap.get(`${tx}:${ty}`);
    if (!rgba) return NaN;
    const lx = ((pxInt % 256) + 256) % 256;
    const ly = ((pyInt % 256) + 256) % 256;
    const idx = (ly * 256 + lx) * 4;
    if (rgba[idx + 3] === 0) return NaN;
    const r = rgba[idx];
    const g = rgba[idx + 1];
    const b = rgba[idx + 2];
    return r * 256 + g + b / 256 - 32768;
  };

  for (let i = 0; i < grid.length; i++) {
    const lon = lons[i];
    const lat = Math.max(-85.051128, Math.min(85.051128, lats[i]));
    const latRad = (lat * Math.PI) / 180;

    const gx = ((lon + 180) / 360) * n * 256 - 0.5;
    const gy =
      ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) *
        n *
        256 -
      0.5;

    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const fx = gx - x0;
    const fy = gy - y0;

    const e00 = sampleTerrariumPixel(x0, y0);
    const e10 = sampleTerrariumPixel(x0 + 1, y0);
    const e01 = sampleTerrariumPixel(x0, y0 + 1);
    const e11 = sampleTerrariumPixel(x0 + 1, y0 + 1);

    if (
      Number.isFinite(e00) &&
      Number.isFinite(e10) &&
      Number.isFinite(e01) &&
      Number.isFinite(e11)
    ) {
      const top = e00 * (1 - fx) + e10 * fx;
      const bot = e01 * (1 - fx) + e11 * fx;
      grid[i] = top * (1 - fy) + bot * fy;
    } else if (Number.isFinite(e00)) {
      grid[i] = e00;
    }
  }

  return {
    grid,
    zoom,
    nativePxMeters,
    tileCount: tileList.length,
  };
}

// ============================================================================
// Preview Image Builder (Hypsometric Tinting + Hillshade matching app palette)
// ============================================================================

function buildDemPreviewDataUrl(
  bottomUpGrid: Float32Array,
  cols: number,
  rows: number,
  cellSize: number,
  minElev: number,
  maxElev: number
): string {
  const canvas = document.createElement('canvas');
  canvas.width = cols;
  canvas.height = rows;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const img = ctx.createImageData(cols, rows);
  const d = img.data;
  const range = Math.max(0.01, maxElev - minElev);

  const stops = [
    { pos: 0.0, color: [20, 120, 20] },
    { pos: 0.2, color: [80, 180, 80] },
    { pos: 0.4, color: [230, 230, 120] },
    { pos: 0.6, color: [200, 150, 80] },
    { pos: 0.8, color: [140, 70, 30] },
    { pos: 1.0, color: [255, 255, 255] },
  ];

  const azimuth = 315;
  const altitude = 45;
  const zFactor = 2.0;
  const zenithRad = ((90 - altitude) * Math.PI) / 180;
  const azimuthMath = 360 - azimuth + 90;
  const azimuthRad =
    ((azimuthMath > 360 ? azimuthMath - 360 : azimuthMath) * Math.PI) / 180;

  // Render top-down for visual display: canvas row y=0 corresponds to North (mapR = rows - 1)
  for (let y = 0; y < rows; y++) {
    const mapR = rows - 1 - y;
    for (let x = 0; x < cols; x++) {
      const gridIdx = mapR * cols + x;
      const outIdx = (y * cols + x) * 4;
      const v = bottomUpGrid[gridIdx];

      if (!Number.isFinite(v)) {
        d[outIdx] = 241;
        d[outIdx + 1] = 245;
        d[outIdx + 2] = 249;
        d[outIdx + 3] = 255;
        continue;
      }

      let hillshade = 0.72;
      if (x > 0 && x < cols - 1 && mapR > 0 && mapR < rows - 1) {
        const safeAt = (mr: number, mc: number) => {
          const val = bottomUpGrid[mr * cols + mc];
          return Number.isFinite(val) ? val : v;
        };
        const a = safeAt(mapR + 1, x - 1);
        const b = safeAt(mapR + 1, x);
        const c = safeAt(mapR + 1, x + 1);
        const dVal = safeAt(mapR, x - 1);
        const f = safeAt(mapR, x + 1);
        const g = safeAt(mapR - 1, x - 1);
        const h = safeAt(mapR - 1, x);
        const k = safeAt(mapR - 1, x + 1);

        const dzDx = (c + 2 * f + k - (a + 2 * dVal + g)) / (8 * cellSize);
        const dzDy = (g + 2 * h + k - (a + 2 * b + c)) / (8 * cellSize);
        const slopeRad = Math.atan(zFactor * Math.sqrt(dzDx * dzDx + dzDy * dzDy));
        let aspectRad = 0;
        if (dzDx !== 0) {
          aspectRad = Math.atan2(dzDy, -dzDx);
          if (aspectRad < 0) aspectRad += 2 * Math.PI;
        } else if (dzDy > 0) {
          aspectRad = Math.PI / 2;
        } else if (dzDy < 0) {
          aspectRad = 2 * Math.PI - Math.PI / 2;
        }
        hillshade = Math.max(
          0,
          Math.cos(zenithRad) * Math.cos(slopeRad) +
            Math.sin(zenithRad) * Math.sin(slopeRad) * Math.cos(azimuthRad - aspectRad)
        );
      }

      const norm = Math.max(0, Math.min(1, (v - minElev) / range));
      let r = 255, gCol = 255, bCol = 255;
      for (let s = 0; s < stops.length - 1; s++) {
        const s1 = stops[s];
        const s2 = stops[s + 1];
        if (norm >= s1.pos && norm <= s2.pos) {
          const f = (norm - s1.pos) / (s2.pos - s1.pos);
          r = s1.color[0] + (s2.color[0] - s1.color[0]) * f;
          gCol = s1.color[1] + (s2.color[1] - s1.color[1]) * f;
          bCol = s1.color[2] + (s2.color[2] - s1.color[2]) * f;
          break;
        }
      }

      const factor = 0.6 + hillshade * 0.5;
      d[outIdx] = Math.min(255, Math.round(r * factor));
      d[outIdx + 1] = Math.min(255, Math.round(gCol * factor));
      d[outIdx + 2] = Math.min(255, Math.round(bCol * factor));
      d[outIdx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}

// ============================================================================
// Public Unified Fetch Entrypoint
// ============================================================================

export async function fetchOpenDemToGeoTIFF(
  options: FetchDemOptions
): Promise<FetchedDemResult> {
  const { provider, extent, targetCrs, cellSizeMeters, onProgress } = options;

  if (extent.areaKm2 > MAX_AREA_KM2) {
    throw new Error(
      `Seçilen alan çok büyük (${extent.areaKm2.toFixed(1)} km²). Açık DEM aktarımı en fazla ${MAX_AREA_KM2} km² büyüklüğündeki havzalar için desteklenmektedir. Lütfen tampon mesafesini veya inceleme alanını küçültün.`
    );
  }

  onProgress?.(4, 'Hedef metrik CRS ızgarası planlanıyor...');
  const plan = estimateMetricGridDimensions(extent, targetCrs, cellSizeMeters);
  const { lons, lats } = projectMetricGridCentersToWgs84(plan, targetCrs.def);

  const warnings: string[] = [];
  if (plan.wasResolutionAutoAdjusted) {
    warnings.push(
      `İnceleme alanı genişliği nedeniyle ızgara üst sınırı (${MAX_GRID_DIM}×${MAX_GRID_DIM} px) korunarak piksel boyutu ${plan.requestedCellSize} m yerine otomatik ${plan.effectiveCellSize} m olarak ayarlandı.`
    );
  }

  let grid: Float32Array;
  let providerLabel = '';
  let nativeResolutionLabel = '';
  let fileName = '';

  if (provider === 'fabdem-30m') {
    const res = await fetchFabdemSampleGrid(extent, plan, lons, lats, onProgress);
    grid = res.grid;
    providerLabel = 'FABDEM V1.2 (Çıplak Zemin DTM)';
    nativeResolutionLabel = `~30 m (1 yay-sn) · ${res.tileCount} COG penceresi`;
    fileName = `FABDEM_V1-2_${plan.effectiveCellSize}m_${targetCrs.code.replace(':', '_')}.tif`;
    if (res.missingTileNotes.length > 0) {
      warnings.push(...res.missingTileNotes);
    }
  } else {
    const res = await fetchAwsTerrariumGrid(extent, plan, lons, lats, onProgress);
    grid = res.grid;
    providerLabel = 'AWS Terrain Tiles (Terrarium)';
    nativeResolutionLabel = `Zoom ${res.zoom} (~${res.nativePxMeters.toFixed(1)} m/px kutucuk)`;
    fileName = `AWS_Terrain_z${res.zoom}_${plan.effectiveCellSize}m_${targetCrs.code.replace(':', '_')}.tif`;
  }

  onProgress?.(86, 'Yükseklik istatistikleri ve önizleme hesaplanıyor...');

  let minElev = Infinity;
  let maxElev = -Infinity;
  let sumElev = 0;
  let validCount = 0;
  let nodataCount = 0;

  for (let i = 0; i < grid.length; i++) {
    const v = grid[i];
    if (Number.isFinite(v) && v > -9000 && v < 90000) {
      if (v < minElev) minElev = v;
      if (v > maxElev) maxElev = v;
      sumElev += v;
      validCount++;
    } else {
      nodataCount++;
    }
  }

  if (validCount === 0) {
    throw new Error(
      'Alınan veri içinde geçerli yükseklik hücresi bulunamadı. Lütfen koordinat kapsamını veya diğer DEM sağlayıcısını deneyin.'
    );
  }

  const meanElev = sumElev / validCount;
  if (nodataCount > 0) {
    const pct = ((nodataCount / grid.length) * 100).toFixed(1);
    warnings.push(
      `Izgaradaki hücrelerin %${pct} kadarı (${nodataCount.toLocaleString('tr-TR')} px) NoData içeriyor (kıyı/sınır boşluğu olabilir).`
    );
  }

  const previewDataUrl = buildDemPreviewDataUrl(
    grid,
    plan.cols,
    plan.rows,
    plan.effectiveCellSize,
    minElev,
    maxElev
  );

  onProgress?.(94, '32-bit GeoTIFF dosyası oluşturuluyor...');
  const file = buildGeoTIFFFile(
    {
      cols: plan.cols,
      rows: plan.rows,
      cellSize: plan.effectiveCellSize,
      minX: plan.minX,
      minY: plan.minY,
      grid,
    },
    fileName
  );

  onProgress?.(100, 'DEM verisi aktarıma hazır.');

  return {
    file,
    crs: targetCrs,
    provider,
    providerLabel,
    nativeResolutionLabel,
    cols: plan.cols,
    rows: plan.rows,
    cellSize: plan.effectiveCellSize,
    requestedCellSize: plan.requestedCellSize,
    wasResolutionAutoAdjusted: plan.wasResolutionAutoAdjusted,
    minElev,
    maxElev,
    meanElev,
    nodataCount,
    validCount,
    previewDataUrl,
    warnings,
  };
}

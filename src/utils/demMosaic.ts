import * as GeoTIFF from 'geotiff';
import { streamGeoTiffFromFile } from './geoTiffStream';
import { WatershedDEM } from './watershedHydrology';
import { MAX_GRID_DIM } from './demFetcher';

export interface DemMosaicProgress {
  percent: number;
  status: string;
}

export interface MergedDemResult {
  dem: WatershedDEM;
  fileCount: number;
  fileNames: string[];
  wasDownsampled: boolean;
  nativeMinCellSize: number;
  mergedFileName: string;
}

export function parseAsciiGridText(text: string): WatershedDEM {
  const lines = text.split('\n');
  let width = 0;
  let height = 0;
  let xll = 0;
  let yll = 0;
  let cellSize = 0;
  let nodata = -9999;
  let dataStartLine = 0;

  for (let i = 0; i < Math.min(12, lines.length); i++) {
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

    if (
      !Number.isNaN(val) &&
      i > 0 &&
      !['ncols', 'nrows', 'xllcorner', 'yllcorner', 'xllcenter', 'yllcenter', 'cellsize', 'nodata_value'].includes(key)
    ) {
      dataStartLine = i;
      break;
    }
    if (i === 5) dataStartLine = 6;
  }

  if (width <= 1 || height <= 1 || cellSize <= 0) {
    throw new Error('Geçersiz ESRI ASCII Grid (.asc) başlığı.');
  }

  const data = new Float32Array(width * height);
  let min = Infinity;
  let max = -Infinity;
  let currentIdx = 0;

  for (let i = dataStartLine; i < lines.length; i++) {
    const rowValues = lines[i].trim().split(/\s+/);
    for (const valStr of rowValues) {
      if (!valStr) continue;
      const val = parseFloat(valStr);
      if (val !== nodata && !Number.isNaN(val) && val > -9000 && val < 25000) {
        data[currentIdx] = val;
        if (val < min) min = val;
        if (val > max) max = val;
      } else {
        data[currentIdx] = NaN;
      }
      currentIdx++;
      if (currentIdx >= width * height) break;
    }
    if (currentIdx >= width * height) break;
  }

  if (min === Infinity) {
    min = 0;
    max = 1;
  }

  return { data, width, height, min, max, xll, yll, cellSize };
}

interface TileHeaderMeta {
  file: File;
  isTiff: boolean;
  rawWidth: number;
  rawHeight: number;
  xll: number;
  yll: number;
  maxX: number;
  maxY: number;
  rawCellSize: number;
  parsedAsc?: WatershedDEM;
}

async function inspectDemFileHeader(file: File): Promise<TileHeaderMeta> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.tif') || lower.endsWith('.tiff')) {
    const tiff = await GeoTIFF.fromBlob(file);
    (tiff as unknown as { cache?: boolean }).cache = false;
    const image = await tiff.getImage(0);
    const rawWidth = image.getWidth();
    const rawHeight = image.getHeight();

    let xll = 35.0;
    let yll = 39.0;
    let maxX = xll + rawWidth * 10;
    let maxY = yll + rawHeight * 10;
    let rawCellSize = 10;
    let gotExtent = false;

    try {
      const bbox = image.getBoundingBox();
      if (
        Array.isArray(bbox) &&
        bbox.length >= 4 &&
        bbox.every((v) => typeof v === 'number' && Number.isFinite(v)) &&
        Math.abs(bbox[2] - bbox[0]) > 0 &&
        Math.abs(bbox[3] - bbox[1]) > 0
      ) {
        xll = Math.min(bbox[0], bbox[2]);
        maxX = Math.max(bbox[0], bbox[2]);
        yll = Math.min(bbox[1], bbox[3]);
        maxY = Math.max(bbox[1], bbox[3]);
        rawCellSize = Math.abs((maxX - xll) / Math.max(1, rawWidth));
        gotExtent = true;
      }
    } catch {
      // Fallback below
    }

    if (!gotExtent) {
      try {
        const origin = image.getOrigin();
        const res = image.getResolution();
        const cellX = res && Number.isFinite(res[0]) ? Math.abs(res[0]) : 10;
        const cellY = res && Number.isFinite(res[1]) ? Math.abs(res[1]) : cellX;
        const ox = origin && Number.isFinite(origin[0]) ? origin[0] : 35.0;
        const oy = origin && Number.isFinite(origin[1]) ? origin[1] : 39.0 + rawHeight * cellY;
        xll = ox;
        maxY = oy;
        yll = oy - rawHeight * cellY;
        maxX = ox + rawWidth * cellX;
        rawCellSize = cellX;
      } catch {
        // Keep defaults
      }
    }

    return {
      file,
      isTiff: true,
      rawWidth,
      rawHeight,
      xll,
      yll,
      maxX,
      maxY,
      rawCellSize,
    };
  }

  if (lower.endsWith('.asc')) {
    const text = await file.text();
    const parsed = parseAsciiGridText(text);
    return {
      file,
      isTiff: false,
      rawWidth: parsed.width,
      rawHeight: parsed.height,
      xll: parsed.xll,
      yll: parsed.yll,
      maxX: parsed.xll + parsed.width * parsed.cellSize,
      maxY: parsed.yll + parsed.height * parsed.cellSize,
      rawCellSize: parsed.cellSize,
      parsedAsc: parsed,
    };
  }

  throw new Error(
    `Desteklenmeyen DEM formatı (${file.name}). Lütfen .tif, .tiff veya .asc dosyaları seçin.`
  );
}

/**
 * Loads 1 or more DEM pafta files (.tif/.tiff/.asc) and merges them seamlessly
 * into a single unified north-up WatershedDEM grid (up to MAX_GRID_DIM × MAX_GRID_DIM).
 */
export async function loadAndMergeDemFiles(
  files: File[],
  onProgress?: (percent: number, status: string) => void
): Promise<MergedDemResult> {
  if (!files || files.length === 0) {
    throw new Error('Yüklenecek DEM dosyası seçilmedi.');
  }

  // Single file fast path
  if (files.length === 1) {
    const file = files[0];
    const lower = file.name.toLowerCase();
    let dem: WatershedDEM;
    let wasDownsampled = false;
    let nativeCellSize = 10;

    if (lower.endsWith('.tif') || lower.endsWith('.tiff')) {
      const streamed = await streamGeoTiffFromFile(file, {
        maxDim: MAX_GRID_DIM,
        maxPixels: MAX_GRID_DIM * MAX_GRID_DIM,
        fallbackOrigin: { xll: 35.0, yll: 39.0, cellSize: 10 },
        onProgress,
      });
      dem = {
        data: streamed.data,
        width: streamed.width,
        height: streamed.height,
        min: streamed.min,
        max: streamed.max,
        xll: streamed.xll,
        yll: streamed.yll,
        cellSize: streamed.cellSize,
      };
      wasDownsampled = streamed.downsampleFactor > 1.01;
      nativeCellSize = streamed.rawCellSize;
    } else if (lower.endsWith('.asc')) {
      onProgress?.(35, 'ESRI ASCII Grid çözümleniyor...');
      const text = await file.text();
      dem = parseAsciiGridText(text);
      nativeCellSize = dem.cellSize;
    } else {
      throw new Error('Desteklenmeyen DEM formatı. Lütfen .tif, .tiff veya .asc dosyası yükleyin.');
    }

    return {
      dem,
      fileCount: 1,
      fileNames: [file.name],
      wasDownsampled,
      nativeMinCellSize: nativeCellSize,
      mergedFileName: file.name,
    };
  }

  // Multi-pafta mosaic path
  const metas: TileHeaderMeta[] = [];
  for (let i = 0; i < files.length; i++) {
    onProgress?.(
      Math.round(((i + 1) / files.length) * 15),
      `Pafta başlıkları okunuyor (${i + 1}/${files.length}): ${files[i].name}`
    );
    metas.push(await inspectDemFileHeader(files[i]));
  }

  // Check coordinate unit compatibility across tiles
  let minCell = Infinity;
  let maxCell = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const m of metas) {
    if (m.rawCellSize < minCell) minCell = m.rawCellSize;
    if (m.rawCellSize > maxCell) maxCell = m.rawCellSize;
    if (m.xll < minX) minX = m.xll;
    if (m.maxX > maxX) maxX = m.maxX;
    if (m.yll < minY) minY = m.yll;
    if (m.maxY > maxY) maxY = m.maxY;
  }

  if (minCell < 0.05 && maxCell >= 0.5) {
    throw new Error(
      'Seçilen DEM paftaları farklı koordinat birimlerinde (coğrafi derece ve metrik UTM/TM karışık). Lütfen aynı koordinat sistemindeki paftaları yükleyin.'
    );
  }

  const spanX = Math.max(minCell * 2, maxX - minX);
  const spanY = Math.max(minCell * 2, maxY - minY);

  // Guard against accidental mixing of distant UTM zones (> 500 km span for metric DEMs)
  if (minCell >= 0.5 && Math.max(spanX, spanY) > 500_000) {
    throw new Error(
      `Birleştirilecek paftalar arasındaki toplam mesafe çok büyük (${(Math.max(spanX, spanY) / 1000).toFixed(0)} km). Paftaların aynı CRS/dilimde olduğundan emin olun.`
    );
  }

  let outCellSize = minCell;
  let outWidth = Math.max(2, Math.round(spanX / outCellSize));
  let outHeight = Math.max(2, Math.round(spanY / outCellSize));
  let wasDownsampled = false;

  if (outWidth > MAX_GRID_DIM || outHeight > MAX_GRID_DIM || outWidth * outHeight > MAX_GRID_DIM * MAX_GRID_DIM) {
    const dimScale = MAX_GRID_DIM / Math.max(outWidth, outHeight);
    const areaScale = Math.sqrt((MAX_GRID_DIM * MAX_GRID_DIM) / (outWidth * outHeight));
    const scale = Math.min(dimScale, areaScale);
    outCellSize = minCell / scale;
    outWidth = Math.max(2, Math.round(spanX / outCellSize));
    outHeight = Math.max(2, Math.round(spanY / outCellSize));
    wasDownsampled = true;
  }

  const totalOut = outWidth * outHeight;
  const sumGrid = new Float32Array(totalOut);
  const countGrid = new Uint16Array(totalOut);
  const outMaxY = minY + outHeight * outCellSize;

  for (let idx = 0; idx < metas.length; idx++) {
    const meta = metas[idx];
    const basePct = 15 + Math.round((idx / metas.length) * 78);
    onProgress?.(
      basePct,
      `Pafta birleştiriliyor (${idx + 1}/${metas.length}): ${meta.file.name}...`
    );

    let tileDem: WatershedDEM;
    if (meta.isTiff) {
      const tileSpanX = Math.max(outCellSize, meta.maxX - meta.xll);
      const tileSpanY = Math.max(outCellSize, meta.maxY - meta.yll);
      // Sample each tile slightly oversampled (1.25x) when downsampling so bilinear merge stays sharp
      const targetTileW = Math.min(meta.rawWidth, Math.max(4, Math.ceil((tileSpanX / outCellSize) * 1.25)));
      const targetTileH = Math.min(meta.rawHeight, Math.max(4, Math.ceil((tileSpanY / outCellSize) * 1.25)));
      const streamed = await streamGeoTiffFromFile(meta.file, {
        maxDim: Math.max(targetTileW, targetTileH),
        maxPixels: targetTileW * targetTileH,
        fallbackOrigin: { xll: meta.xll, yll: meta.yll, cellSize: meta.rawCellSize },
      });
      tileDem = {
        data: streamed.data,
        width: streamed.width,
        height: streamed.height,
        min: streamed.min,
        max: streamed.max,
        xll: streamed.xll,
        yll: streamed.yll,
        cellSize: streamed.cellSize,
      };
    } else {
      tileDem = meta.parsedAsc!;
    }

    const tWidth = tileDem.width;
    const tHeight = tileDem.height;
    const tCell = tileDem.cellSize;
    const tMaxX = tileDem.xll + tWidth * tCell;
    const tMaxY = tileDem.yll + tHeight * tCell;
    const tData = tileDem.data;

    // Fast exact copy if grid aligns 1:1 (identical cellSize and integer pixel offset)
    const cStart = Math.max(0, Math.floor((tileDem.xll - minX) / outCellSize) - 1);
    const cEnd = Math.min(outWidth - 1, Math.ceil((tMaxX - minX) / outCellSize) + 1);
    const rStart = Math.max(0, Math.floor((outMaxY - tMaxY) / outCellSize) - 1);
    const rEnd = Math.min(outHeight - 1, Math.ceil((outMaxY - tileDem.yll) / outCellSize) + 1);

    for (let oy = rStart; oy <= rEnd; oy++) {
      const wy = outMaxY - (oy + 0.5) * outCellSize;
      if (wy < tileDem.yll - outCellSize * 0.5 || wy > tMaxY + outCellSize * 0.5) continue;

      let fy = (tMaxY - wy) / tCell - 0.5;
      if (fy < -0.5 || fy > tHeight - 0.5) continue;
      fy = Math.max(0, Math.min(tHeight - 1, fy));
      const y0 = Math.floor(fy);
      const y1 = Math.min(tHeight - 1, y0 + 1);
      const dy = fy - y0;

      const rowOut = oy * outWidth;
      const rowT0 = y0 * tWidth;
      const rowT1 = y1 * tWidth;

      for (let ox = cStart; ox <= cEnd; ox++) {
        const wx = minX + (ox + 0.5) * outCellSize;
        if (wx < tileDem.xll - outCellSize * 0.5 || wx > tMaxX + outCellSize * 0.5) continue;

        let fx = (wx - tileDem.xll) / tCell - 0.5;
        if (fx < -0.5 || fx > tWidth - 0.5) continue;
        fx = Math.max(0, Math.min(tWidth - 1, fx));
        const x0 = Math.floor(fx);
        const x1 = Math.min(tWidth - 1, x0 + 1);
        const dx = fx - x0;

        const v00 = tData[rowT0 + x0];
        const v10 = tData[rowT0 + x1];
        const v01 = tData[rowT1 + x0];
        const v11 = tData[rowT1 + x1];

        let wSum = 0;
        let valSum = 0;

        if (!Number.isNaN(v00)) {
          const w = (1 - dx) * (1 - dy);
          wSum += w;
          valSum += v00 * w;
        }
        if (!Number.isNaN(v10)) {
          const w = dx * (1 - dy);
          wSum += w;
          valSum += v10 * w;
        }
        if (!Number.isNaN(v01)) {
          const w = (1 - dx) * dy;
          wSum += w;
          valSum += v01 * w;
        }
        if (!Number.isNaN(v11)) {
          const w = dx * dy;
          wSum += w;
          valSum += v11 * w;
        }

        if (wSum > 0) {
          const oIdx = rowOut + ox;
          sumGrid[oIdx] += valSum / wSum;
          countGrid[oIdx]++;
        }
      }
    }

    // Yield to UI thread between tiles
    await new Promise((r) => setTimeout(r, 0));
  }

  onProgress?.(96, 'Birleşik DEM istatistikleri hesaplanıyor...');

  const mergedData = new Float32Array(totalOut);
  let minElev = Infinity;
  let maxElev = -Infinity;
  let validCount = 0;

  for (let i = 0; i < totalOut; i++) {
    const c = countGrid[i];
    if (c > 0) {
      const val = sumGrid[i] / c;
      mergedData[i] = val;
      if (val < minElev) minElev = val;
      if (val > maxElev) maxElev = val;
      validCount++;
    } else {
      mergedData[i] = NaN;
    }
  }

  if (validCount === 0) {
    throw new Error('Seçilen paftalarda geçerli yükseklik verisi bulunamadı.');
  }

  const dem: WatershedDEM = {
    data: mergedData,
    width: outWidth,
    height: outHeight,
    min: minElev,
    max: maxElev,
    xll: minX,
    yll: minY,
    cellSize: outCellSize,
  };

  onProgress?.(100, `${files.length} pafta birleştirildi`);

  return {
    dem,
    fileCount: files.length,
    fileNames: files.map((f) => f.name),
    wasDownsampled,
    nativeMinCellSize: minCell,
    mergedFileName: `${files.length} Pafta Birleşik DEM`,
  };
}

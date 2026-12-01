import * as GeoTIFF from 'geotiff';

export interface StreamedGeoTIFFOptions {
  /** Hedef ızgarada tek kenar maksimum piksel sayısı (varsayılan: 2048) */
  maxDim?: number;
  /** Hedef ızgarada toplam maksimum piksel bütçesi (varsayılan: 2048 * 2048) */
  maxPixels?: number;
  /** İlerleme geri bildirimi (0-100 arası yüzde ve durum mesajı) */
  onProgress?: (percent: number, message: string) => void;
  /** Varsayılan X/Y köşe koordinatları (etiketsiz TIFF için yedek) */
  fallbackOrigin?: { xll: number; yll: number; cellSize?: number };
}

export interface StreamedGeoTIFFResult {
  data: Float32Array;
  width: number;
  height: number;
  rawWidth: number;
  rawHeight: number;
  downsampleFactor: number;
  usedOverview: boolean;
  bbox: [number, number, number, number];
  xll: number;
  yll: number;
  cellSize: number;
  rawCellSize: number;
  noDataVal: number;
  min: number;
  max: number;
  validSum: number;
  validCount: number;
}

function normalizeElevationSample(val: number, noDataVal: number): number {
  if (!Number.isFinite(val) || val <= -9000 || val > 20000 || val === noDataVal) {
    return NaN;
  }
  return val;
}

function extractImageExtent(
  image: GeoTIFF.GeoTIFFImage,
  rawWidth: number,
  rawHeight: number,
  fallbackOrigin?: { xll: number; yll: number; cellSize?: number }
): { bbox: [number, number, number, number]; xll: number; yll: number; rawCellSize: number } {
  const fallbackX = fallbackOrigin?.xll ?? 35.0;
  const fallbackY = fallbackOrigin?.yll ?? 39.0;
  const fallbackCell = fallbackOrigin?.cellSize ?? 10;

  try {
    const bbox = image.getBoundingBox();
    if (
      Array.isArray(bbox) &&
      bbox.length >= 4 &&
      bbox.every((v) => typeof v === 'number' && Number.isFinite(v)) &&
      Math.abs(bbox[2] - bbox[0]) > 0 &&
      Math.abs(bbox[3] - bbox[1]) > 0
    ) {
      const minX = Math.min(bbox[0], bbox[2]);
      const maxX = Math.max(bbox[0], bbox[2]);
      const minY = Math.min(bbox[1], bbox[3]);
      const maxY = Math.max(bbox[1], bbox[3]);
      const rawCellSize = Math.abs((maxX - minX) / Math.max(1, rawWidth));
      return {
        bbox: [minX, minY, maxX, maxY],
        xll: minX,
        yll: minY,
        rawCellSize,
      };
    }
  } catch {
    // Fallback to origin + resolution
  }

  try {
    const origin = image.getOrigin();
    const res = image.getResolution();
    const cellX = res && Number.isFinite(res[0]) ? Math.abs(res[0]) : fallbackCell;
    const cellY = res && Number.isFinite(res[1]) ? Math.abs(res[1]) : cellX;
    const ox = origin && Number.isFinite(origin[0]) ? origin[0] : fallbackX;
    const oy = origin && Number.isFinite(origin[1]) ? origin[1] : fallbackY + rawHeight * cellY;
    const yll = oy - rawHeight * cellY;
    return {
      bbox: [ox, yll, ox + rawWidth * cellX, oy],
      xll: ox,
      yll,
      rawCellSize: cellX,
    };
  } catch {
    const maxX = fallbackX + rawWidth * fallbackCell;
    const maxY = fallbackY + rawHeight * fallbackCell;
    return {
      bbox: [fallbackX, fallbackY, maxX, maxY],
      xll: fallbackX,
      yll: fallbackY,
      rawCellSize: fallbackCell,
    };
  }
}

/**
 * 1 GB ve üzeri büyük GeoTIFF / BigTIFF dosyalarını tümünü belleğe (ArrayBuffer) almadan
 * Blob dilimleme (GeoTIFF.fromBlob) ve satır bandı bazlı otomatik örnekleme ile okur.
 */
export async function streamGeoTiffFromFile(
  file: File | Blob,
  options: StreamedGeoTIFFOptions = {}
): Promise<StreamedGeoTIFFResult> {
  const maxDim = options.maxDim ?? 2048;
  const maxPixels = options.maxPixels ?? 2048 * 2048;
  const onProgress = options.onProgress;

  onProgress?.(10, 'GeoTIFF başlık ve koordinat etiketleri (Blob) okunuyor...');
  await new Promise((r) => setTimeout(r, 0));

  const tiff = await GeoTIFF.fromBlob(file);
  // Büyük dosyalarda tüm decode edilmiş karoları bellekte tutmamak için dahili tile önbelleğini kapat
  (tiff as unknown as { cache?: boolean }).cache = false;

  const primaryImage = await tiff.getImage(0);
  const rawWidth = primaryImage.getWidth();
  const rawHeight = primaryImage.getHeight();
  const noDataVal = primaryImage.getGDALNoData() ?? -9999;

  const { bbox, xll, yll, rawCellSize } = extractImageExtent(
    primaryImage,
    rawWidth,
    rawHeight,
    options.fallbackOrigin
  );

  // Hedef boyutları güvenli bellek bütçesine göre hesapla
  let targetWidth = rawWidth;
  let targetHeight = rawHeight;
  const totalRawPixels = rawWidth * rawHeight;

  if (Math.max(rawWidth, rawHeight) > maxDim || totalRawPixels > maxPixels) {
    const dimScale = maxDim / Math.max(rawWidth, rawHeight);
    const areaScale = Math.sqrt(maxPixels / Math.max(1, totalRawPixels));
    const scale = Math.min(dimScale, areaScale, 1);
    targetWidth = Math.max(2, Math.round(rawWidth * scale));
    targetHeight = Math.max(2, Math.round(rawHeight * scale));
  }

  // Eğer TIFF içinde hazır piramit alt çözünürlük (Overview IFD) varsa ve bütçeye uygunsa kullan
  let sourceImage = primaryImage;
  let usedOverview = false;

  if (targetWidth < rawWidth || targetHeight < rawHeight) {
    try {
      const imageCount = await tiff.getImageCount();
      if (imageCount > 1) {
        let bestOverview: GeoTIFF.GeoTIFFImage | null = null;
        let bestOverviewPixels = 0;

        for (let idx = 1; idx < Math.min(imageCount, 12); idx++) {
          const ov = await tiff.getImage(idx);
          const ow = ov.getWidth();
          const oh = ov.getHeight();
          const op = ow * oh;
          // Yeterli detay (>= 512px) ve bütçe içinde (<= maxPixels * 1.25) olan en büyük overview'ı seç
          if (Math.max(ow, oh) >= Math.min(512, maxDim) && op <= maxPixels * 1.25) {
            if (op > bestOverviewPixels) {
              bestOverview = ov;
              bestOverviewPixels = op;
            }
          }
        }

        if (bestOverview) {
          sourceImage = bestOverview;
          usedOverview = true;
          const ow = bestOverview.getWidth();
          const oh = bestOverview.getHeight();
          if (Math.max(ow, oh) <= maxDim && ow * oh <= maxPixels) {
            targetWidth = ow;
            targetHeight = oh;
          }
        }
      }
    } catch {
      // Overview taraması başarısız olursa ana görüntüden örneklemeye devam et
    }
  }

  const srcWidth = sourceImage.getWidth();
  const srcHeight = sourceImage.getHeight();
  const downsampleFactor = Math.max(rawWidth / targetWidth, rawHeight / targetHeight);
  const isDownsampled = targetWidth < rawWidth || targetHeight < rawHeight;

  const sizeLabel =
    'size' in file && typeof file.size === 'number'
      ? `${(file.size / (1024 * 1024)).toFixed(1)} MB`
      : '';

  onProgress?.(
    25,
    isDownsampled
      ? `Büyük GeoTIFF${sizeLabel ? ` (${sizeLabel})` : ''} ${rawWidth}×${rawHeight} → ${targetWidth}×${targetHeight} ölçeğinde parçalı okunuyor...`
      : `Raster piksel matrisi (${targetWidth}×${targetHeight}) okunuyor...`
  );
  await new Promise((r) => setTimeout(r, 0));

  const floatData = new Float32Array(targetWidth * targetHeight);
  let min = Infinity;
  let max = -Infinity;
  let validSum = 0;
  let validCount = 0;

  // Küçük dosyalar tek parçada, büyük veya yüksek satırlı dosyalar bellek sıçramasını önlemek için yatay şeritler halinde okunur
  const shouldChunk = srcWidth * srcHeight > 1_500_000 || targetHeight > 512;
  const chunkTargetRows = shouldChunk ? 128 : targetHeight;

  for (let dstY0 = 0; dstY0 < targetHeight; dstY0 += chunkTargetRows) {
    const dstY1 = Math.min(targetHeight, dstY0 + chunkTargetRows);
    const chunkRows = dstY1 - dstY0;

    const srcY0 = Math.max(0, Math.floor((dstY0 / targetHeight) * srcHeight));
    const srcY1 = Math.max(
      srcY0 + 1,
      Math.min(srcHeight, Math.ceil((dstY1 / targetHeight) * srcHeight))
    );

    const rasters = await sourceImage.readRasters({
      samples: [0],
      window: [0, srcY0, srcWidth, srcY1],
      width: targetWidth,
      height: chunkRows,
      resampleMethod: 'nearest',
    });

    // Decode edilen karoların bellekte birikmesini önle
    if (Array.isArray(sourceImage.tiles)) {
      sourceImage.tiles.length = 0;
    }

    const band = rasters[0] as ArrayLike<number>;
    const dstOffset = dstY0 * targetWidth;

    for (let i = 0; i < band.length && dstOffset + i < floatData.length; i++) {
      const cleaned = normalizeElevationSample(Number(band[i]), noDataVal);
      floatData[dstOffset + i] = cleaned;
      if (!Number.isNaN(cleaned)) {
        if (cleaned < min) min = cleaned;
        if (cleaned > max) max = cleaned;
        validSum += cleaned;
        validCount++;
      }
    }

    const pct = 25 + Math.round((dstY1 / targetHeight) * 50);
    onProgress?.(
      pct,
      isDownsampled
        ? `Parçalı GeoTIFF akışı: %${Math.round((dstY1 / targetHeight) * 100)} (${dstY1}/${targetHeight} satır)`
        : `Raster matrisi okunuyor: %${Math.round((dstY1 / targetHeight) * 100)}`
    );

    if (dstY1 < targetHeight) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  if (validCount === 0) {
    min = 0;
    max = 1;
  }

  const effectiveCellSize = Math.abs((bbox[2] - bbox[0]) / Math.max(1, targetWidth));

  return {
    data: floatData,
    width: targetWidth,
    height: targetHeight,
    rawWidth,
    rawHeight,
    downsampleFactor,
    usedOverview,
    bbox,
    xll,
    yll,
    cellSize: effectiveCellSize,
    rawCellSize,
    noDataVal,
    min,
    max,
    validSum,
    validCount,
  };
}

import {
  CADDiagnosticError,
  CADDiagnosticPayload,
  CADTextEncoding,
  parseCADFile,
} from './cadParser';
import {
  CachedCADSheetRecord,
  saveCachedCADSheet,
  loadCachedCADSheets,
} from './workspaceCache';

export interface CADLayerItem {
  name: string;
  color: number;
  visible: boolean;
  lineWeight?: number;
}

export interface CADSheetBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface CADSheetEntry {
  id: string;
  fileName: string;
  fileSize: number;
  format: string;
  visible: boolean;
  status: 'pending' | 'parsing' | 'ready' | 'error';
  errorMessage?: string;
  diagnostic?: CADDiagnosticPayload | null;
  warnings: string[];
  entityCount: number;
  layerCount: number;
  canExportV7Dgn: boolean;
  encoding?: CADTextEncoding;
  bounds: CADSheetBounds | null;
  parsed?: any;
  extractedLayers: CADLayerItem[];
  sourceFile?: File;
  addedAt: number;
}

export function computeParsedBounds(parsed: any): CADSheetBounds | null {
  if (!parsed || !Array.isArray(parsed.entities) || parsed.entities.length === 0) {
    return null;
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const updatePt = (x: unknown, y: unknown) => {
    if (typeof x !== 'number' || typeof y !== 'number') return;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (Math.abs(x) > 1e12 || Math.abs(y) > 1e12) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  for (const entity of parsed.entities) {
    if (!entity) continue;
    if (Array.isArray(entity.vertices)) {
      for (const v of entity.vertices) {
        updatePt(v?.x, v?.y);
      }
    }
    if (entity.position) updatePt(entity.position.x, entity.position.y);
    if (entity.startPoint) updatePt(entity.startPoint.x, entity.startPoint.y);
    if (entity.endPoint) updatePt(entity.endPoint.x, entity.endPoint.y);
    if (entity.center) {
      const r = typeof entity.radius === 'number' && Number.isFinite(entity.radius) ? entity.radius : 0;
      updatePt(entity.center.x - r, entity.center.y - r);
      updatePt(entity.center.x + r, entity.center.y + r);
    }
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  return { minX, minY, maxX, maxY };
}

/**
 * Görünür ve hazır durumdaki tüm CAD paftalarını tek bir birleşik sahnede toplar.
 * Blok adları çakışmasını önlemek için her paftanın bloklarını pafta ID ön ekiyle yalıtır.
 */
export function buildMergedCADState(
  sheets: CADSheetEntry[],
  previousLayers: CADLayerItem[] = []
): {
  mergedParsed: any | null;
  mergedLayers: CADLayerItem[];
  mergedTitle: string | null;
  mergedWarnings: string[];
  totalEntities: number;
  visibleReadyCount: number;
  readyCount: number;
} {
  const readySheets = sheets.filter((s) => s.status === 'ready' && s.parsed);
  const visibleSheets = readySheets.filter((s) => s.visible);

  if (readySheets.length === 0) {
    return {
      mergedParsed: null,
      mergedLayers: [],
      mergedTitle: null,
      mergedWarnings: [],
      totalEntities: 0,
      visibleReadyCount: 0,
      readyCount: 0,
    };
  }

  const prevVisibility = new Map<string, boolean>();
  for (const layer of previousLayers) {
    prevVisibility.set(layer.name, layer.visible);
  }

  const layerMap = new Map<string, CADLayerItem>();
  const combinedEntities: any[] = [];
  const combinedBlocks: Record<string, any> = {};
  const formats = new Set<string>();
  const warningSet = new Set<string>();

  for (const sheet of visibleSheets) {
    const formatLabel = sheet.parsed?.metadata?.format || sheet.format || 'CAD';
    formats.add(formatLabel);

    for (const w of sheet.warnings || []) {
      warningSet.add(`${sheet.fileName}: ${w}`);
    }

    for (const layer of sheet.extractedLayers || []) {
      if (!layerMap.has(layer.name)) {
        const preservedVisible = prevVisibility.has(layer.name)
          ? prevVisibility.get(layer.name)!
          : layer.visible;
        layerMap.set(layer.name, {
          ...layer,
          visible: preservedVisible,
        });
      }
    }

    const sheetBlocks = sheet.parsed?.blocks;
    const hasBlocks =
      sheetBlocks && typeof sheetBlocks === 'object' && Object.keys(sheetBlocks).length > 0;

    if (hasBlocks && visibleSheets.length > 1) {
      const prefix = `${sheet.id}::`;
      for (const [blkName, blkDef] of Object.entries(sheetBlocks)) {
        combinedBlocks[`${prefix}${blkName}`] = blkDef;
      }
      const entities = Array.isArray(sheet.parsed?.entities) ? sheet.parsed.entities : [];
      for (const entity of entities) {
        if (entity?.type === 'INSERT' && entity.name && sheetBlocks[entity.name]) {
          combinedEntities.push({
            ...entity,
            name: `${prefix}${entity.name}`,
            __sheetId: sheet.id,
            __sheetName: sheet.fileName,
          });
        } else {
          combinedEntities.push(entity);
        }
      }
    } else {
      if (hasBlocks) {
        Object.assign(combinedBlocks, sheetBlocks);
      }
      const entities = Array.isArray(sheet.parsed?.entities) ? sheet.parsed.entities : [];
      for (const entity of entities) {
        combinedEntities.push(entity);
      }
    }
  }

  // Tüm görünür paftalarda hiç katman kalmasa bile hazır paftaların katmanlarını koru
  if (visibleSheets.length === 0) {
    for (const sheet of readySheets) {
      for (const layer of sheet.extractedLayers || []) {
        if (!layerMap.has(layer.name)) {
          layerMap.set(layer.name, {
            ...layer,
            visible: prevVisibility.get(layer.name) ?? layer.visible,
          });
        }
      }
    }
  }

  const formatSummary = Array.from(formats).join(' + ') || 'CAD';
  const mergedTitle =
    readySheets.length === 1
      ? readySheets[0].fileName
      : `${readySheets.length} Pafta (${visibleSheets.length} Görünür)`;

  const mergedParsed =
    visibleSheets.length > 0
      ? {
          entities: combinedEntities,
          blocks: combinedBlocks,
          tables: visibleSheets[0]?.parsed?.tables || {},
          metadata: {
            format:
              visibleSheets.length > 1
                ? `${visibleSheets.length} Pafta Birleşik (${formatSummary})`
                : formatSummary,
            sheetCount: visibleSheets.length,
            totalSheetCount: readySheets.length,
          },
        }
      : {
          entities: [],
          blocks: {},
          tables: {},
          metadata: {
            format: `${readySheets.length} Pafta (Tümü Gizli)`,
            sheetCount: 0,
            totalSheetCount: readySheets.length,
          },
        };

  return {
    mergedParsed,
    mergedLayers: Array.from(layerMap.values()).sort((a, b) => a.name.localeCompare(b.name, 'tr')),
    mergedTitle,
    mergedWarnings: Array.from(warningSet),
    totalEntities: combinedEntities.length,
    visibleReadyCount: visibleSheets.length,
    readyCount: readySheets.length,
  };
}

export async function parseCADSheetBatch(
  files: File[],
  existingSheets: CADSheetEntry[],
  options: {
    encoding?: CADTextEncoding;
    onSheetsUpdate: (nextSheets: CADSheetEntry[]) => void;
    onProgress?: (completed: number, total: number, currentFileName: string) => void;
  }
): Promise<{
  sheets: CADSheetEntry[];
  successCount: number;
  errorCount: number;
  quotaExceeded: boolean;
}> {
  const encoding = options.encoding ?? 'auto';
  const stamp = Date.now();

  const newEntries: CADSheetEntry[] = files.map((file, idx) => ({
    id: `sheet_${stamp}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
    fileName: file.name,
    fileSize: file.size,
    format: file.name.split('.').pop()?.toUpperCase() || 'CAD',
    visible: true,
    status: 'pending',
    warnings: [],
    entityCount: 0,
    layerCount: 0,
    canExportV7Dgn: false,
    encoding,
    bounds: null,
    extractedLayers: [],
    sourceFile: file,
    addedAt: stamp + idx,
  }));

  let workingSheets = [...existingSheets, ...newEntries];
  options.onSheetsUpdate(workingSheets);

  let successCount = 0;
  let errorCount = 0;
  let quotaExceeded = false;

  for (let i = 0; i < newEntries.length; i++) {
    const entry = newEntries[i];
    const file = files[i];

    workingSheets = workingSheets.map((s) =>
      s.id === entry.id ? { ...s, status: 'parsing' } : s
    );
    options.onSheetsUpdate(workingSheets);
    options.onProgress?.(i, newEntries.length, file.name);

    // UI'nin ilerleme çubuğunu akıcı biçimde boyaması için kısa nefes payı
    await new Promise((r) => setTimeout(r, 15));

    try {
      const result = await parseCADFile(file, { encoding });
      const bounds = computeParsedBounds(result.parsed);
      const formatLabel = result.parsed?.metadata?.format || result.format;

      const updated: CADSheetEntry = {
        ...entry,
        status: 'ready',
        format: formatLabel,
        warnings: result.warnings || [],
        entityCount: result.stats.entityCount,
        layerCount: result.extractedLayers.length,
        canExportV7Dgn: Boolean(result.stats.canExportV7Dgn),
        encoding,
        bounds,
        parsed: result.parsed,
        extractedLayers: result.extractedLayers,
        sourceFile: file,
      };

      workingSheets = workingSheets.map((s) => (s.id === entry.id ? updated : s));
      options.onSheetsUpdate(workingSheets);
      successCount++;

      const cacheRes = await saveCachedCADSheet({
        id: updated.id,
        fileName: updated.fileName,
        fileSize: updated.fileSize,
        format: updated.format,
        visible: updated.visible,
        entityCount: updated.entityCount,
        layerCount: updated.layerCount,
        warnings: updated.warnings,
        bounds: updated.bounds,
        canExportV7Dgn: updated.canExportV7Dgn,
        encoding: updated.encoding,
        parsed: updated.parsed,
        extractedLayers: updated.extractedLayers,
        sourceBlob: file,
        addedAt: updated.addedAt,
      });

      if (cacheRes.quotaExceeded) {
        quotaExceeded = true;
      }
    } catch (err: any) {
      errorCount++;
      const diagnostic = err instanceof CADDiagnosticError ? err.diagnostic : null;
      const errorMessage =
        err?.message ||
        'Pafta ayrıştırılamadı. Geçerli bir DXF, DWG veya DGN (V7/V8) dosyası olduğundan emin olun.';

      workingSheets = workingSheets.map((s) =>
        s.id === entry.id
          ? {
              ...s,
              status: 'error',
              errorMessage,
              diagnostic,
            }
          : s
      );
      options.onSheetsUpdate(workingSheets);
    }

    options.onProgress?.(i + 1, newEntries.length, file.name);
  }

  return {
    sheets: workingSheets,
    successCount,
    errorCount,
    quotaExceeded,
  };
}

export async function hydrateSheetsFromCache(): Promise<CADSheetEntry[]> {
  const cached: CachedCADSheetRecord[] = await loadCachedCADSheets();
  return cached.map((rec) => {
    const restoredFile =
      rec.sourceBlob instanceof Blob
        ? new File([rec.sourceBlob], rec.fileName, { type: rec.sourceBlob.type || 'application/octet-stream' })
        : undefined;

    return {
      id: rec.id,
      fileName: rec.fileName,
      fileSize: rec.fileSize,
      format: rec.format,
      visible: rec.visible,
      status: 'ready',
      warnings: rec.warnings || [],
      entityCount: rec.entityCount,
      layerCount: rec.layerCount,
      canExportV7Dgn: rec.canExportV7Dgn,
      encoding: (rec.encoding as CADTextEncoding) || 'auto',
      bounds: rec.bounds,
      parsed: rec.parsed,
      extractedLayers: rec.extractedLayers || [],
      sourceFile: restoredFile,
      addedAt: rec.addedAt,
    };
  });
}

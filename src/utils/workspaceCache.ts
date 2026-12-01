/**
 * IndexedDB tabanlı tarayıcı çalışma alanı önbelleği.
 * Çoklu CAD paftaları, ayrıştırılmış katman/geometri verileri,
 * örneklenmiş DEM raster matrisleri ve çalışma alanı ayarlarını kalıcı olarak saklar.
 */

export interface CachedCADSheetRecord {
  id: string;
  fileName: string;
  fileSize: number;
  format: string;
  visible: boolean;
  entityCount: number;
  layerCount: number;
  warnings: string[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
  canExportV7Dgn: boolean;
  encoding?: string;
  parsed: any;
  extractedLayers: Array<{ name: string; color: number; visible: boolean; lineWeight?: number }>;
  /** Kaynak dosya <= 25 MB ise yeniden kodlama / V7 dışa aktarım için Blob olarak tutulur */
  sourceBlob?: Blob | null;
  addedAt: number;
}

export interface CachedDEMRecord {
  id: string; // 'active-2d-dem'
  fileName: string;
  fileSize: number;
  crsCode: string;
  width: number;
  height: number;
  rawWidth: number;
  rawHeight: number;
  downsampleFactor: number;
  min: number;
  max: number;
  xll: number;
  yll: number;
  cellSize: number;
  rawCellSize: number;
  data: Float32Array;
  slope?: Float32Array;
  validationReport: {
    minHeight: number;
    maxHeight: number;
    avgHeight: number;
    maxSlope: number;
    avgSlope: number;
    isValid: boolean;
  } | null;
  updatedAt: number;
}

export interface WorkspaceCacheStats {
  sheetCount: number;
  hasDem: boolean;
  demFileName: string | null;
  estimatedBytes: number;
}

export interface CacheWriteResult {
  ok: boolean;
  quotaExceeded?: boolean;
  error?: string;
}

const DB_NAME = 'hydroflood-workspace-db';
const DB_VERSION = 1;
const STORE_CAD_SHEETS = 'cad_sheets';
const STORE_DEM_RASTERS = 'dem_rasters';
const STORE_WORKSPACE_META = 'workspace_meta';
const MAX_SOURCE_BLOB_BYTES = 25 * 1024 * 1024; // 25 MB / pafta

let dbPromise: Promise<IDBDatabase> | null = null;

function isIndexedDBAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openWorkspaceDB(): Promise<IDBDatabase> {
  if (!isIndexedDBAvailable()) {
    return Promise.reject(new Error('Tarayıcıda IndexedDB desteği bulunamadı.'));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_CAD_SHEETS)) {
          db.createObjectStore(STORE_CAD_SHEETS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_DEM_RASTERS)) {
          db.createObjectStore(STORE_DEM_RASTERS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_WORKSPACE_META)) {
          db.createObjectStore(STORE_WORKSPACE_META, { keyPath: 'key' });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };

      request.onerror = () => {
        dbPromise = null;
        reject(request.error || new Error('IndexedDB açılamadı.'));
      };
    } catch (err) {
      dbPromise = null;
      reject(err);
    }
  });

  return dbPromise;
}

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: string }).name || '';
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED';
}

export async function saveCachedCADSheet(record: CachedCADSheetRecord): Promise<CacheWriteResult> {
  try {
    const db = await openWorkspaceDB();
    const sanitized: CachedCADSheetRecord = {
      ...record,
      sourceBlob:
        record.sourceBlob && record.sourceBlob.size <= MAX_SOURCE_BLOB_BYTES
          ? record.sourceBlob
          : null,
    };

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_CAD_SHEETS, 'readwrite');
      tx.objectStore(STORE_CAD_SHEETS).put(sanitized);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('IndexedDB yazma işlemi iptal edildi.'));
    });

    return { ok: true };
  } catch (err: any) {
    if (isQuotaError(err)) {
      return {
        ok: false,
        quotaExceeded: true,
        error: 'Tarayıcı önbellek kotası doldu. Eski paftaları veya önbelleği temizleyebilirsiniz.',
      };
    }
    return { ok: false, error: err?.message || 'IndexedDB kaydı başarısız.' };
  }
}

export async function updateCachedCADSheetVisibility(id: string, visible: boolean): Promise<void> {
  try {
    const db = await openWorkspaceDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_CAD_SHEETS, 'readwrite');
      const store = tx.objectStore(STORE_CAD_SHEETS);
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const existing = getReq.result as CachedCADSheetRecord | undefined;
        if (existing) {
          existing.visible = visible;
          store.put(existing);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal
  }
}

export async function loadCachedCADSheets(): Promise<CachedCADSheetRecord[]> {
  try {
    const db = await openWorkspaceDB();
    return await new Promise<CachedCADSheetRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_CAD_SHEETS, 'readonly');
      const req = tx.objectStore(STORE_CAD_SHEETS).getAll();
      req.onsuccess = () => {
        const items = (req.result as CachedCADSheetRecord[]) || [];
        items.sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0));
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function deleteCachedCADSheet(id: string): Promise<void> {
  try {
    const db = await openWorkspaceDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_CAD_SHEETS, 'readwrite');
      tx.objectStore(STORE_CAD_SHEETS).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal
  }
}

export async function clearCachedCADSheets(): Promise<void> {
  try {
    const db = await openWorkspaceDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_CAD_SHEETS, 'readwrite');
      tx.objectStore(STORE_CAD_SHEETS).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal
  }
}

export async function saveCachedDEM(record: CachedDEMRecord): Promise<CacheWriteResult> {
  try {
    const db = await openWorkspaceDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_DEM_RASTERS, 'readwrite');
      tx.objectStore(STORE_DEM_RASTERS).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('DEM önbellek yazımı iptal edildi.'));
    });
    return { ok: true };
  } catch (err: any) {
    if (isQuotaError(err)) {
      return {
        ok: false,
        quotaExceeded: true,
        error: 'DEM verisi tarayıcı önbellek kotasını aştığı için yalnızca oturum belleğinde tutuldu.',
      };
    }
    return { ok: false, error: err?.message || 'DEM önbellek kaydı başarısız.' };
  }
}

export async function loadCachedDEM(id = 'active-2d-dem'): Promise<CachedDEMRecord | null> {
  try {
    const db = await openWorkspaceDB();
    return await new Promise<CachedDEMRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_DEM_RASTERS, 'readonly');
      const req = tx.objectStore(STORE_DEM_RASTERS).get(id);
      req.onsuccess = () => resolve((req.result as CachedDEMRecord) || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function clearCachedDEM(id = 'active-2d-dem'): Promise<void> {
  try {
    const db = await openWorkspaceDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_DEM_RASTERS, 'readwrite');
      tx.objectStore(STORE_DEM_RASTERS).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal
  }
}

export async function saveWorkspaceMeta(key: string, value: unknown): Promise<void> {
  try {
    const db = await openWorkspaceDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_WORKSPACE_META, 'readwrite');
      tx.objectStore(STORE_WORKSPACE_META).put({ key, value, updatedAt: Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal
  }
}

export async function loadWorkspaceMeta<T = unknown>(key: string): Promise<T | null> {
  try {
    const db = await openWorkspaceDB();
    return await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction(STORE_WORKSPACE_META, 'readonly');
      const req = tx.objectStore(STORE_WORKSPACE_META).get(key);
      req.onsuccess = () => {
        const res = req.result as { key: string; value: T } | undefined;
        resolve(res ? res.value : null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function getWorkspaceCacheStats(): Promise<WorkspaceCacheStats> {
  try {
    const [sheets, dem] = await Promise.all([loadCachedCADSheets(), loadCachedDEM()]);
    let estimatedBytes = 0;

    for (const s of sheets) {
      estimatedBytes += (s.sourceBlob?.size || 0) + Math.min(s.fileSize || 0, 2 * 1024 * 1024);
    }
    if (dem) {
      estimatedBytes += (dem.data?.byteLength || 0) + (dem.slope?.byteLength || 0);
    }

    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      try {
        const est = await navigator.storage.estimate();
        if (typeof est.usage === 'number' && est.usage > 0 && (sheets.length > 0 || dem)) {
          estimatedBytes = Math.max(estimatedBytes, est.usage);
        }
      } catch {
        // Ignore storage.estimate errors
      }
    }

    return {
      sheetCount: sheets.length,
      hasDem: Boolean(dem),
      demFileName: dem?.fileName || null,
      estimatedBytes,
    };
  } catch {
    return {
      sheetCount: 0,
      hasDem: false,
      demFileName: null,
      estimatedBytes: 0,
    };
  }
}

export async function clearAllWorkspaceCache(): Promise<void> {
  try {
    const db = await openWorkspaceDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_CAD_SHEETS, STORE_DEM_RASTERS, STORE_WORKSPACE_META], 'readwrite');
      tx.objectStore(STORE_CAD_SHEETS).clear();
      tx.objectStore(STORE_DEM_RASTERS).clear();
      tx.objectStore(STORE_WORKSPACE_META).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal
  }
}

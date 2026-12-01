/**
 * DGN & CAD Format Auto-Detection, OLE2 V8 Container Diagnostics, and GDAL-JS Recovery / V7 Conversion Helpers.
 */

export type DetectedBinaryKind =
  | 'DGN_V8'
  | 'DGN_V7'
  | 'DWG'
  | 'DXF_ASCII'
  | 'DXF_BINARY'
  | 'GEOJSON'
  | 'KML'
  | 'GML'
  | 'GPKG'
  | 'SHP'
  | 'ZIP'
  | 'UNKNOWN';

export interface Ole2V8Diagnostic {
  isOle2Container: boolean;
  isMicroStationV8: boolean;
  cfbMajorVersion: number;
  sectorSize: number;
  streamNames: string[];
  modelStreamCount: number;
  fileSizeBytes: number;
}

export interface CADFileSignatureInfo {
  kind: DetectedBinaryKind;
  label: string;
  extension: string;
  versionDetail?: string;
  ole2?: Ole2V8Diagnostic;
}

export interface CADDiagnosticPayload {
  code: 'DGN_V8_UNSUPPORTED' | 'CAD_PARSE_FAILED';
  title: string;
  summary: string;
  fileName: string;
  signature: CADFileSignatureInfo;
  steps?: string[];
}

export class CADDiagnosticError extends Error {
  public readonly diagnostic: CADDiagnosticPayload;

  constructor(message: string, diagnostic: CADDiagnosticPayload) {
    super(message);
    this.name = 'CADDiagnosticError';
    this.diagnostic = diagnostic;
  }
}

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const FREESECT = 0xffffffff;
const ENDOFCHAIN = 0xfffffffe;
const FATSECT = 0xfffffffd;
const DIFSECT = 0xfffffffc;

export function hasOle2Header(bytes: Uint8Array): boolean {
  if (bytes.length < OLE2_MAGIC.length) return false;
  for (let i = 0; i < OLE2_MAGIC.length; i++) {
    if (bytes[i] !== OLE2_MAGIC[i]) return false;
  }
  return true;
}

function readUint16LE(view: DataView, offset: number): number {
  if (offset + 2 > view.byteLength) return 0;
  return view.getUint16(offset, true);
}

function readUint32LE(view: DataView, offset: number): number {
  if (offset + 4 > view.byteLength) return 0;
  return view.getUint32(offset, true);
}

function decodeUtf16LeName(bytes: Uint8Array, byteLength: number): string {
  const safeLen = Math.min(byteLength, 64);
  if (safeLen < 2) return '';
  const chars: string[] = [];
  for (let i = 0; i + 1 < safeLen; i += 2) {
    const code = bytes[i] | (bytes[i + 1] << 8);
    if (code === 0) break;
    chars.push(String.fromCharCode(code));
  }
  return chars.join('');
}

/**
 * Parses the OLE2 / Compound File Binary (CFB) directory entries in pure TypeScript
 * to identify MicroStation V8 DGN streams (Dgn~H, Dgn^S, Dgn~Mh, etc.) safely in < 10 ms.
 */
export async function inspectOle2V8Container(file: File): Promise<Ole2V8Diagnostic> {
  const maxInspectBytes = Math.min(file.size, 2 * 1024 * 1024);
  const buf = await file.slice(0, maxInspectBytes).arrayBuffer();
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);

  if (!hasOle2Header(bytes) || bytes.length < 512) {
    return {
      isOle2Container: false,
      isMicroStationV8: false,
      cfbMajorVersion: 0,
      sectorSize: 512,
      streamNames: [],
      modelStreamCount: 0,
      fileSizeBytes: file.size,
    };
  }

  const cfbMajorVersion = readUint16LE(view, 0x1a) || 3;
  const sectorShift = readUint16LE(view, 0x1e) || 9;
  const sectorSize = Math.min(4096, Math.max(512, 1 << sectorShift));
  const firstDirSector = readUint32LE(view, 0x30);

  // Build initial FAT table from the 109 DIFAT entries in the CFB header (0x4C .. 0x1FF)
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) {
    const secId = readUint32LE(view, 0x4c + i * 4);
    if (secId === FREESECT || secId >= DIFSECT) break;
    fatSectors.push(secId);
  }

  const fatEntries: number[] = [];
  for (const fatSec of fatSectors) {
    const secOffset = (fatSec + 1) * sectorSize;
    if (secOffset + sectorSize > bytes.length) break;
    const intsInSec = sectorSize / 4;
    for (let j = 0; j < intsInSec; j++) {
      fatEntries.push(readUint32LE(view, secOffset + j * 4));
    }
  }

  const streamNames: string[] = [];
  const seenNames = new Set<string>();
  const visitedSectors = new Set<number>();

  let curDirSec = firstDirSector;
  let stepGuard = 0;
  while (
    curDirSec !== ENDOFCHAIN &&
    curDirSec !== FREESECT &&
    curDirSec < FATSECT &&
    stepGuard < 64
  ) {
    stepGuard++;
    if (visitedSectors.has(curDirSec)) break;
    visitedSectors.add(curDirSec);

    const secOffset = (curDirSec + 1) * sectorSize;
    if (secOffset + sectorSize <= bytes.length) {
      const entriesPerSec = Math.floor(sectorSize / 128);
      for (let e = 0; e < entriesPerSec; e++) {
        const entryOff = secOffset + e * 128;
        const objType = bytes[entryOff + 0x42]; // 1=storage, 2=stream, 5=root
        if (objType === 0) continue;
        const nameLen = readUint16LE(view, entryOff + 0x40);
        const name = decodeUtf16LeName(bytes.subarray(entryOff, entryOff + 64), nameLen).trim();
        if (name && !seenNames.has(name)) {
          seenNames.add(name);
          streamNames.push(name);
        }
      }
    }

    if (curDirSec < fatEntries.length) {
      curDirSec = fatEntries[curDirSec];
    } else {
      break;
    }
  }

  // Fallback ASCII/UTF-16LE signature scan if directory chain sat beyond the 2 MB slice
  if (streamNames.length === 0) {
    const knownTokens = ['Dgn~H', 'Dgn^S', 'Dgn~Mh', 'Dgn~Mf', 'Dgn~G', 'Dgn~R', 'Dgn~O'];
    const sliceText = extractUtf16Tokens(bytes);
    for (const tok of knownTokens) {
      if (sliceText.includes(tok) && !seenNames.has(tok)) {
        seenNames.add(tok);
        streamNames.push(tok);
      }
    }
  }

  const isMicroStationV8 = streamNames.some((n) => /^Dgn[~^]/i.test(n));
  const modelStreamCount = streamNames.filter((n) => /^Dgn~M/i.test(n)).length;

  return {
    isOle2Container: true,
    isMicroStationV8,
    cfbMajorVersion,
    sectorSize,
    streamNames: streamNames.slice(0, 16),
    modelStreamCount,
    fileSizeBytes: file.size,
  };
}

function extractUtf16Tokens(bytes: Uint8Array): string {
  const out: string[] = [];
  const limit = Math.min(bytes.length, 256 * 1024);
  for (let i = 0; i + 1 < limit; i += 2) {
    const ch = bytes[i];
    if (bytes[i + 1] === 0 && ch >= 32 && ch <= 126) {
      out.push(String.fromCharCode(ch));
    }
  }
  return out.join('');
}

function looksLikeV7IsffDgn(bytes: Uint8Array): boolean {
  if (bytes.length < 16) return false;
  // MicroStation V7 ISFF files begin with an Element Type 9 (TCB - Type 9) or Type 8/10 header.
  // Common V7 word 0 layouts: [0x08, 0x09, ...] or [0x09, 0x08, ...] (type 9 = TCB, level 8)
  const w0TypeLow = bytes[0] & 0x7f;
  const w1TypeHigh = bytes[1] & 0x7f;
  if ((w1TypeHigh === 9 && (bytes[0] === 0x08 || bytes[0] === 0x00)) || (w0TypeLow === 9 && bytes[1] === 0x08)) {
    return true;
  }
  // Check second common ISFF word length (Type 9 TCB is almost always 766 words = 0x02FE)
  const wordLenLE = bytes[2] | (bytes[3] << 8);
  if ((w1TypeHigh === 9 || w0TypeLow === 9) && wordLenLE >= 64 && wordLenLE <= 2048) {
    return true;
  }
  return false;
}

/**
 * Inspects binary magic bytes & text headers to determine the true format and version
 * regardless of whether the file extension was renamed.
 */
export async function inspectCADFileSignature(file: File): Promise<CADFileSignatureInfo> {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  const headSize = Math.min(file.size, 8192);
  const headBuf = await file.slice(0, headSize).arrayBuffer();
  const bytes = new Uint8Array(headBuf);

  // 1. OLE2 / MicroStation V8 DGN
  if (hasOle2Header(bytes)) {
    const ole2 = await inspectOle2V8Container(file);
    return {
      kind: 'DGN_V8',
      label: ole2.isMicroStationV8
        ? 'MicroStation V8 DGN (OLE2 Konteyner)'
        : 'OLE2 Bileşik Belge / DGN V8',
      extension: ext,
      versionDetail: `CFB v${ole2.cfbMajorVersion}`,
      ole2,
    };
  }

  // 2. AutoCAD DWG (AC10xx)
  const asciiPrefix = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 32)));
  const dwgMatch = asciiPrefix.match(/^(AC10\d{2})/);
  if (dwgMatch) {
    return {
      kind: 'DWG',
      label: `AutoCAD DWG (${dwgMatch[1]})`,
      extension: ext,
      versionDetail: dwgMatch[1],
    };
  }

  // 3. Binary DXF
  if (asciiPrefix.startsWith('AutoCAD Binary DXF')) {
    return {
      kind: 'DXF_BINARY',
      label: 'AutoCAD İkili DXF',
      extension: ext,
    };
  }

  // 4. SQLite / GeoPackage
  if (asciiPrefix.startsWith('SQLite format 3')) {
    return {
      kind: 'GPKG',
      label: 'GeoPackage / SQLite Vektör',
      extension: ext,
    };
  }

  // 5. ZIP archive (e.g. zipped Shapefile)
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return {
      kind: 'ZIP',
      label: 'ZIP Arşivi (Shapefile / Vektör Paketi)',
      extension: ext,
    };
  }

  // 6. ESRI Shapefile (.shp magic 9994 big-endian)
  if (bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x27 && bytes[3] === 0x0a) {
    return {
      kind: 'SHP',
      label: 'ESRI Shapefile (.shp)',
      extension: ext,
    };
  }

  // 7. Text-based formats (ASCII DXF, GeoJSON, KML, GML)
  const headText = new TextDecoder('utf-8', { fatal: false }).decode(bytes).replace(/^\uFEFF/, '').trimStart();
  if (/^\s*0\s*[\r\n]+\s*SECTION\b/i.test(headText) || /\bENTITIES\b[\r\n]+\s*0\b/i.test(headText)) {
    const verMatch = headText.match(/\$ACADVER[\r\n]+\s*1\s*[\r\n]+\s*(AC\d+)/i);
    return {
      kind: 'DXF_ASCII',
      label: verMatch ? `AutoCAD DXF (${verMatch[1]})` : 'AutoCAD ASCII DXF',
      extension: ext,
      versionDetail: verMatch?.[1],
    };
  }

  if ((headText.startsWith('{') || headText.startsWith('[')) && /"(?:type|features|geometry|coordinates)"/i.test(headText)) {
    return {
      kind: 'GEOJSON',
      label: 'GeoJSON Vektör Verisi',
      extension: ext,
    };
  }

  if (/^<\?xml|<kml\b|<gml\b|<FeatureCollection\b/i.test(headText)) {
    const isKml = /<kml\b|opengis\.net\/kml/i.test(headText);
    return {
      kind: isKml ? 'KML' : 'GML',
      label: isKml ? 'KML Vektör Verisi' : 'GML / XML Coğrafi Veri',
      extension: ext,
    };
  }

  // 8. MicroStation V7 ISFF DGN
  if (looksLikeV7IsffDgn(bytes) || ext === 'dgn') {
    return {
      kind: 'DGN_V7',
      label: 'MicroStation V7 DGN (ISFF)',
      extension: ext,
      versionDetail: 'V7',
    };
  }

  return {
    kind: 'UNKNOWN',
    label: ext ? `Bilinmeyen / .${ext.toUpperCase()} Dosyası` : 'Bilinmeyen Dosya Formatı',
    extension: ext,
  };
}

/**
 * Clones a File with a corrected extension so GDAL/OGR / LibreDWG / DXF drivers
 * do not reject files whose extension does not match their binary content.
 */
export function cloneFileWithExtension(file: File, targetExt: string): File {
  const cleanExt = targetExt.replace(/^\./, '');
  const baseName = file.name.replace(/\.[^.]+$/, '') || 'harita';
  return new File([file], `${baseName}.${cleanExt}`, {
    type: file.type || 'application/octet-stream',
    lastModified: file.lastModified,
  });
}

/**
 * Uses gdal3.js (ogr2ogr) to convert any GDAL-readable vector dataset into
 * a downloadable standard MicroStation V7 (.dgn) file.
 */
export async function convertFileToV7DgnWithGdal(
  file: File,
  getGdal: () => Promise<any>,
  signatureHint?: CADFileSignatureInfo
): Promise<{ blob: Blob; fileName: string }> {
  const Gdal = await getGdal();
  let inputFile = file;

  if (signatureHint) {
    if (signatureHint.kind === 'GEOJSON' && !file.name.toLowerCase().endsWith('.geojson')) {
      inputFile = cloneFileWithExtension(file, 'geojson');
    } else if (signatureHint.kind === 'KML' && !file.name.toLowerCase().endsWith('.kml')) {
      inputFile = cloneFileWithExtension(file, 'kml');
    } else if (signatureHint.kind === 'GML' && !file.name.toLowerCase().endsWith('.gml')) {
      inputFile = cloneFileWithExtension(file, 'gml');
    } else if (signatureHint.kind === 'DXF_ASCII' && !file.name.toLowerCase().endsWith('.dxf')) {
      inputFile = cloneFileWithExtension(file, 'dxf');
    }
  }

  const opened = await Gdal.open(inputFile);
  const dataset = opened?.datasets?.[0];
  if (!dataset) {
    const errText = opened?.errors?.join(' ') || 'Veri seti GDAL tarafından açılamadı.';
    throw new Error(`V7 DGN dönüşümü başlatılamadı: ${errText}`);
  }

  try {
    const baseOut = file.name.replace(/\.[^.]+$/, '') || 'harita';
    const outPath = await Gdal.ogr2ogr(
      dataset,
      ['-f', 'DGN', '-skipfailures', '-dim', 'XYZ'],
      `${baseOut}_v7.dgn`
    );
    const bytes: Uint8Array = await Gdal.getFileBytes(outPath);
    if (!bytes || bytes.length === 0) {
      throw new Error('GDAL V7 DGN çıktısı boş üretildi.');
    }
    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    return {
      blob: new Blob([copy.buffer], { type: 'application/octet-stream' }),
      fileName: `${baseOut}_v7.dgn`,
    };
  } finally {
    await Gdal.close(dataset).catch(() => {});
  }
}

/**
 * Creates a standardized CADDiagnosticError for MicroStation V8 DGN files
 * with OLE2 container stream diagnostics and V7 export guidance.
 */
export function buildDgnV8DiagnosticError(
  file: File,
  signature: CADFileSignatureInfo,
  detailReason?: string
): CADDiagnosticError {
  const streams = signature.ole2?.streamNames || [];
  const streamPreview = streams.length > 0 ? streams.slice(0, 6).join(', ') : 'Dgn~H / OLE2';
  const summary =
    `Dosya MicroStation V8 DGN (OLE2 / CFB v${signature.ole2?.cfbMajorVersion || 3}) formatındadır ` +
    `(tespit edilen akışlar: ${streamPreview}). ` +
    (detailReason
      ? `Yerleşik V8 okuyucu geometrileri çıkaramadı (${detailReason}).`
      : `V8 dosya içeriğinde okunabilir standart vektör çizim öğesi bulunamadı.`);

  return new CADDiagnosticError(summary, {
    code: 'DGN_V8_UNSUPPORTED',
    title: 'MicroStation V8 DGN Tanılama Bilgisi',
    summary,
    fileName: file.name,
    signature,
    steps: [
      'Dosyanın şifreli veya boş/yalnızca harici referans (XREF) bağlantılı olmadığından emin olun.',
      "Gerekirse MicroStation, Bentley View veya NetCAD'de açıp 'Save As → MicroStation V7 Files (*.dgn)' veya 'DXF/DWG' olarak kaydedin.",
      'Oluşan dosyayı tekrar yükleyin.',
    ],
  });
}

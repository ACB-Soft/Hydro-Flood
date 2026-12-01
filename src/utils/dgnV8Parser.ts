/**
 * 100% Browser-Native MicroStation V8 DGN Binary Parser (TypeScript).
 *
 * Modeled after the open-source V8 binary format specification in xware-net/v8file.net (MIT):
 * - Parses OLE2 / Compound File Binary (CFB) container FAT, MiniFAT, MiniStream, and Directory tree
 * - Decompresses Bentley zlib-compressed model & non-model cache streams (0x78 0x5E / Deflate)
 * - Reads ModelHeaderElm (UorPerMaster, GlobalOrigin, MasterUnitLabel, ModelName)
 * - Reads Non-Model LevelTableElm (LevelId -> LevelName / ByLevelColor) and ColorTable (256 RGB entries)
 * - Extracts 2D & 3D graphic elements (LINE, LINE_STRING, SHAPE, CURVE, ARC, ELLIPSE, POINT_STRING, TEXT,
 *   TEXT_NODE, COMPLEX_STRING, COMPLEX_SHAPE, CELL, SHARED_CELL) into standard CAD entities
 */

import { CADTextEncoding, decodeCADBytes, fixTurkishDxfText } from './cadGeometry';
import type { CADParseResult } from './cadParser';
import type { ExtractedLayer } from './dxfUtils';

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const FREESECT = 0xffffffff;
const ENDOFCHAIN = 0xfffffffe;
const FATSECT = 0xfffffffd;
const DIFSECT = 0xfffffffc;
const MAXREGSECT = 0xfffffffa;

const LINKAGEID_STRING = 0x56d2; // 22226
const STRING_LINKAGE_KEY_NAME = 1;

interface Ole2DirEntry {
  id: number;
  name: string;
  objType: number; // 1=storage, 2=stream, 5=root
  leftSiblingId: number;
  rightSiblingId: number;
  childId: number;
  startSector: number;
  streamSize: number;
}

export interface Ole2StreamMap {
  cfbMajorVersion: number;
  sectorSize: number;
  streams: Map<string, Uint8Array>;
}

function u32(view: DataView, offset: number): number {
  if (offset < 0 || offset + 4 > view.byteLength) return 0;
  return view.getUint32(offset, true);
}

function i32(view: DataView, offset: number): number {
  if (offset < 0 || offset + 4 > view.byteLength) return 0;
  return view.getInt32(offset, true);
}

function u16(view: DataView, offset: number): number {
  if (offset < 0 || offset + 2 > view.byteLength) return 0;
  return view.getUint16(offset, true);
}

function f64(view: DataView, offset: number): number {
  if (offset < 0 || offset + 8 > view.byteLength) return 0;
  return view.getFloat64(offset, true);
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

function normalizeV8StreamSegment(name: string): string {
  // Mirrors V8FileOLEStorage.cs: 0x05 -> '$', '^' -> '_'
  return name.replace(/\u0005/g, '$').replace(/\^/g, '_');
}

function readFatChain(
  fileBytes: Uint8Array,
  fat: number[],
  startSector: number,
  sectorSize: number,
  maxBytes?: number
): Uint8Array {
  if (startSector > MAXREGSECT || startSector === ENDOFCHAIN || startSector === FREESECT) {
    return new Uint8Array(0);
  }
  const chunks: Uint8Array[] = [];
  const visited = new Set<number>();
  let totalLen = 0;
  let cur = startSector;
  let guard = 0;

  while (cur <= MAXREGSECT && guard < 500000) {
    guard++;
    if (visited.has(cur)) break;
    visited.add(cur);

    const offset = (cur + 1) * sectorSize;
    if (offset >= fileBytes.length) break;
    const end = Math.min(fileBytes.length, offset + sectorSize);
    const slice = fileBytes.subarray(offset, end);
    chunks.push(slice);
    totalLen += slice.length;

    if (maxBytes !== undefined && totalLen >= maxBytes) break;
    cur = cur < fat.length ? fat[cur] : ENDOFCHAIN;
  }

  const outLen = maxBytes !== undefined ? Math.min(totalLen, maxBytes) : totalLen;
  const out = new Uint8Array(outLen);
  let pos = 0;
  for (const c of chunks) {
    if (pos >= outLen) break;
    const copyLen = Math.min(c.length, outLen - pos);
    out.set(c.subarray(0, copyLen), pos);
    pos += copyLen;
  }
  return out;
}

function readMiniFatChain(
  miniStream: Uint8Array,
  miniFat: number[],
  startSector: number,
  miniSectorSize: number,
  streamSize: number
): Uint8Array {
  if (
    streamSize <= 0 ||
    startSector > MAXREGSECT ||
    startSector === ENDOFCHAIN ||
    startSector === FREESECT
  ) {
    return new Uint8Array(0);
  }

  const out = new Uint8Array(Math.min(streamSize, miniStream.length));
  const visited = new Set<number>();
  let pos = 0;
  let cur = startSector;
  let guard = 0;

  while (cur <= MAXREGSECT && pos < out.length && guard < 500000) {
    guard++;
    if (visited.has(cur)) break;
    visited.add(cur);

    const offset = cur * miniSectorSize;
    if (offset >= miniStream.length) break;
    const avail = Math.min(miniSectorSize, miniStream.length - offset, out.length - pos);
    if (avail <= 0) break;
    out.set(miniStream.subarray(offset, offset + avail), pos);
    pos += avail;
    cur = cur < miniFat.length ? miniFat[cur] : ENDOFCHAIN;
  }

  return pos === out.length ? out : out.subarray(0, pos);
}

/**
 * Full OLE2 / Compound File Binary (CFB) parser returning every stream keyed by hierarchical path.
 */
export function parseOle2Streams(buffer: ArrayBuffer): Ole2StreamMap {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  if (bytes.length < 512) {
    throw new Error('OLE2 dosya başlığı geçersiz (dosya çok kısa).');
  }
  for (let i = 0; i < OLE2_MAGIC.length; i++) {
    if (bytes[i] !== OLE2_MAGIC[i]) {
      throw new Error('Geçerli OLE2 (CFB) imzası bulunamadı.');
    }
  }

  const cfbMajorVersion = u16(view, 0x1a) || 3;
  const sectorShift = u16(view, 0x1e) || 9;
  const sectorSize = Math.min(4096, Math.max(512, 1 << sectorShift));
  const miniSectorShift = u16(view, 0x20) || 6;
  const miniSectorSize = Math.min(512, Math.max(32, 1 << miniSectorShift));

  const firstDirSector = u32(view, 0x30);
  const miniStreamCutoff = u32(view, 0x38) || 4096;
  const firstMiniFatSector = u32(view, 0x3c);
  const firstDifatSector = u32(view, 0x44);

  // 1. Collect all FAT sector indices (109 header entries + extended DIFAT chain)
  const fatSectorIds: number[] = [];
  for (let i = 0; i < 109; i++) {
    const sid = u32(view, 0x4c + i * 4);
    if (sid === FREESECT || sid > MAXREGSECT) break;
    fatSectorIds.push(sid);
  }

  let curDifat = firstDifatSector;
  const visitedDifat = new Set<number>();
  let difatGuard = 0;
  const difatEntriesPerSector = Math.max(1, sectorSize / 4 - 1);
  while (curDifat <= MAXREGSECT && difatGuard < 1024) {
    difatGuard++;
    if (visitedDifat.has(curDifat)) break;
    visitedDifat.add(curDifat);
    const secOff = (curDifat + 1) * sectorSize;
    if (secOff + sectorSize > bytes.length) break;
    for (let i = 0; i < difatEntriesPerSector; i++) {
      const sid = u32(view, secOff + i * 4);
      if (sid !== FREESECT && sid <= MAXREGSECT) {
        fatSectorIds.push(sid);
      }
    }
    curDifat = u32(view, secOff + difatEntriesPerSector * 4);
  }

  // 2. Build complete FAT table
  const intsPerSec = sectorSize / 4;
  const fat: number[] = [];
  for (const sid of fatSectorIds) {
    const secOff = (sid + 1) * sectorSize;
    if (secOff + sectorSize > bytes.length) continue;
    for (let j = 0; j < intsPerSec; j++) {
      fat.push(u32(view, secOff + j * 4));
    }
  }

  // 3. Build MiniFAT table
  const miniFat: number[] = [];
  if (firstMiniFatSector <= MAXREGSECT) {
    const miniFatBytes = readFatChain(bytes, fat, firstMiniFatSector, sectorSize);
    const mfView = new DataView(
      miniFatBytes.buffer,
      miniFatBytes.byteOffset,
      miniFatBytes.byteLength
    );
    const count = Math.floor(miniFatBytes.length / 4);
    for (let i = 0; i < count; i++) {
      miniFat.push(mfView.getUint32(i * 4, true));
    }
  }

  // 4. Read Directory Stream
  const dirBytes = readFatChain(bytes, fat, firstDirSector, sectorSize);
  const dirView = new DataView(dirBytes.buffer, dirBytes.byteOffset, dirBytes.byteLength);
  const entryCount = Math.floor(dirBytes.length / 128);
  const entries: Ole2DirEntry[] = [];

  for (let i = 0; i < entryCount; i++) {
    const off = i * 128;
    const objType = dirBytes[off + 0x42];
    const nameLen = u16(dirView, off + 0x40);
    const name = decodeUtf16LeName(dirBytes.subarray(off, off + 64), nameLen).trim();
    const leftSiblingId = u32(dirView, off + 0x44);
    const rightSiblingId = u32(dirView, off + 0x48);
    const childId = u32(dirView, off + 0x4c);
    const startSector = u32(dirView, off + 0x74);
    const sizeLow = u32(dirView, off + 0x78);
    const sizeHigh = cfbMajorVersion >= 4 ? u32(dirView, off + 0x7c) : 0;
    const streamSize = sizeHigh * 4294967296 + sizeLow;

    entries.push({
      id: i,
      name,
      objType,
      leftSiblingId,
      rightSiblingId,
      childId,
      startSector,
      streamSize,
    });
  }

  // 5. Read Root MiniStream container
  const rootEntry = entries[0];
  const miniStream =
    rootEntry && rootEntry.objType === 5 && rootEntry.streamSize > 0
      ? readFatChain(bytes, fat, rootEntry.startSector, sectorSize, rootEntry.streamSize)
      : new Uint8Array(0);

  // 6. Traverse Red-Black directory tree to reconstruct exact storage@stream paths
  const streams = new Map<string, Uint8Array>();
  const visitedDir = new Set<number>();

  const visitTree = (entryId: number, prefix: string) => {
    if (entryId === FREESECT || entryId >= entries.length || visitedDir.has(entryId)) return;
    visitedDir.add(entryId);

    const entry = entries[entryId];
    if (!entry) return;

    if (entry.leftSiblingId !== FREESECT) {
      visitTree(entry.leftSiblingId, prefix);
    }

    if (entry.objType !== 0 && entry.name) {
      const seg = normalizeV8StreamSegment(entry.name);
      const fullPath = prefix ? `${prefix}@${seg}` : seg;

      if (entry.objType === 2) {
        const data =
          entry.streamSize < miniStreamCutoff
            ? readMiniFatChain(
                miniStream,
                miniFat,
                entry.startSector,
                miniSectorSize,
                entry.streamSize
              )
            : readFatChain(bytes, fat, entry.startSector, sectorSize, entry.streamSize);
        streams.set(fullPath, data);
      } else if ((entry.objType === 1 || entry.objType === 5) && entry.childId !== FREESECT) {
        visitTree(entry.childId, fullPath);
      }
    }

    if (entry.rightSiblingId !== FREESECT) {
      visitTree(entry.rightSiblingId, prefix);
    }
  };

  if (rootEntry && rootEntry.childId !== FREESECT) {
    visitTree(rootEntry.childId, '');
  }

  return { cfbMajorVersion, sectorSize, streams };
}

async function inflateZlibSlice(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Tarayıcı DecompressionStream API desteklemiyor.');
  }
  const copy = new Uint8Array(compressed.length);
  copy.set(compressed);
  const ds = new DecompressionStream('deflate');
  const stream = new Blob([copy]).stream().pipeThrough(ds);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let totalLen = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.length > 0) {
        chunks.push(value);
        totalLen += value.length;
      }
    }
  } catch (err) {
    // If valid decompressed bytes were already emitted before trailing junk/padding, keep them!
    if (totalLen === 0) {
      throw err;
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * Mirrors V8FileOLEStorage.V8DecodeAndWrite:
 * Locates zlib header (0x78 0x5E / 0x78 0x9C / 0x78 0xDA) after the 8-byte cache header
 * and decompresses into raw V8 cache bytes. Falls back cleanly to raw bytes if uncompressed.
 */
async function decompressV8Stream(buf: Uint8Array): Promise<Uint8Array> {
  if (buf.length < 4) return buf;

  const candidateOffsets: number[] = [];
  const isZlibHeader = (i: number) =>
    buf[i] === 0x78 &&
    (buf[i + 1] === 0x5e || buf[i + 1] === 0x9c || buf[i + 1] === 0xda || buf[i + 1] === 0x01);

  if (buf.length >= 10 && isZlibHeader(8)) {
    candidateOffsets.push(8);
  }
  const scanLimit = Math.min(buf.length - 1, 128);
  for (let i = 0; i < scanLimit; i++) {
    if (i !== 8 && isZlibHeader(i)) {
      candidateOffsets.push(i);
    }
  }

  for (const offset of candidateOffsets) {
    try {
      const decompressed = await inflateZlibSlice(buf.subarray(offset));
      if (decompressed.length > 0) {
        return decompressed;
      }
    } catch {
      // False positive 0x78 marker; try next candidate
    }
  }

  return buf;
}

interface V8ElmHdr {
  type: number;
  nonModel: number;
  isGraphics: number;
  isComplexHeader: number;
  complex: number;
  deleted: number;
  elementSize: number;
  attrOffset: number;
  level: number;
  headerPos: number;
}

function readElmHdr(view: DataView, pos: number): V8ElmHdr | null {
  if (pos + 32 > view.byteLength) return null;
  const type = u16(view, pos);
  const data1 = u16(view, pos + 2);
  const elementSize = u32(view, pos + 4);
  const attrOffset = u32(view, pos + 8);
  const level = u32(view, pos + 12);

  return {
    type,
    nonModel: (data1 >> 10) & 1,
    isGraphics: (data1 >> 12) & 1,
    isComplexHeader: (data1 >> 13) & 1,
    complex: (data1 >> 14) & 1,
    deleted: (data1 >> 15) & 1,
    elementSize,
    attrOffset,
    level,
    headerPos: pos,
  };
}

function getLinkageTotalWords(data1: number, primaryId: number): number {
  const wdMantissa = primaryId === 0 ? 3 : data1 & 0xff;
  const wdExponent = (data1 >> 8) & 0x0f;
  const user = (data1 >> 12) & 1;
  const remote = (data1 >> 14) & 1;

  if (user === 0) return 4;
  if (remote === 0) return wdMantissa + 1;
  return wdMantissa * (1 << (2 * wdExponent));
}

function extractStringLinkages(
  bytes: Uint8Array,
  view: DataView,
  ehdr: V8ElmHdr,
  nextPos: number,
  encoding: CADTextEncoding
): Map<number, string> {
  const result = new Map<number, string>();
  const attrWords = ehdr.elementSize - ehdr.attrOffset;
  if (attrWords <= 0) return result;

  const baseCandidates = [ehdr.headerPos + 2 * ehdr.attrOffset, ehdr.headerPos + 2 * ehdr.attrOffset + 4];
  for (const attrStart of baseCandidates) {
    if (attrStart < ehdr.headerPos + 32 || attrStart + 4 > nextPos) continue;
    const probeData1 = u16(view, attrStart);
    const probePrimary = u16(view, attrStart + 2);
    if (probeData1 === 0 && probePrimary === 0) continue;

    let cursor = attrStart;
    let wordsRead = 0;
    let foundAny = false;

    while (wordsRead < attrWords && cursor + 4 <= nextPos) {
      const data1 = u16(view, cursor);
      const primaryId = u16(view, cursor + 2);
      if (data1 === 0 && primaryId === 0) break;

      const totalWords = getLinkageTotalWords(data1, primaryId);
      if (totalWords <= 0 || wordsRead + totalWords > attrWords + 2) break;

      const dataStart = cursor + 4;
      const dataBytesLen = Math.max(0, (totalWords - 2) * 2);
      if (dataStart + dataBytesLen > nextPos) break;

      if (primaryId === LINKAGEID_STRING && dataBytesLen >= 8) {
        const key = i32(view, dataStart);
        let len = i32(view, dataStart + 4);
        let strOff = dataStart + 8;
        if (
          len >= 4 &&
          strOff + 4 <= dataStart + dataBytesLen &&
          bytes[strOff] === 0xff &&
          bytes[strOff + 1] === 0xfe &&
          bytes[strOff + 2] === 0x01 &&
          bytes[strOff + 3] === 0x00
        ) {
          strOff += 4;
          len -= 4;
        }
        if (len > 0 && strOff + len <= dataStart + dataBytesLen) {
          const decoded = decodeCADBytes(bytes.subarray(strOff, strOff + len), encoding)
            .replace(/\0+$/, '')
            .trim();
          const fixed = fixTurkishDxfText(decoded, encoding);
          if (fixed) {
            result.set(key, fixed);
            foundAny = true;
          }
        }
      }

      cursor += totalWords * 2;
      wordsRead += totalWords;
    }

    if (foundAny) break;
  }

  return result;
}

interface V8LevelMeta {
  id: number;
  name: string;
  colorIndex?: number;
  weight?: number;
}

interface V8ModelTransform {
  uorPerMaster: number;
  globalOriginX: number;
  globalOriginY: number;
  globalOriginZ: number;
  modelName: string;
}

function parseModelHeader(
  bytes: Uint8Array,
  encoding: CADTextEncoding
): V8ModelTransform {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fallback: V8ModelTransform = {
    uorPerMaster: 1,
    globalOriginX: 0,
    globalOriginY: 0,
    globalOriginZ: 0,
    modelName: 'Default',
  };

  // V8Models.V8GetModelInfoFromCache seeks to 0x1004; scan 0x1004 or 0x04
  const candidateOffsets = [0x1004, 0x0004, 0x0000];
  for (const base of candidateOffsets) {
    if (base + 0x1f0 > bytes.length) continue;
    const ehdr = readElmHdr(view, base);
    if (!ehdr || ehdr.elementSize < 64) continue;

    const muNum = f64(view, base + 0x50);
    const muDen = f64(view, base + 0x58);
    const gx = f64(view, base + 0x70);
    const gy = f64(view, base + 0x78);
    const gz = f64(view, base + 0x80);
    const uorsPerStorage = f64(view, base + 0xe0);
    const stNum = f64(view, base + 0xe8);
    const stDen = f64(view, base + 0xf0);

    if (
      Number.isFinite(uorsPerStorage) &&
      uorsPerStorage > 0 &&
      Number.isFinite(muNum) &&
      muNum > 0 &&
      Number.isFinite(muDen) &&
      muDen > 0 &&
      Number.isFinite(stNum) &&
      stNum > 0 &&
      Number.isFinite(stDen) &&
      stDen > 0
    ) {
      const uorPerMaster = (uorsPerStorage * (stNum / stDen)) / (muNum / muDen);
      const nextPos = Math.min(bytes.length, base + 2 * ehdr.elementSize + 4);
      const linkages = extractStringLinkages(bytes, view, ehdr, nextPos, encoding);
      return {
        uorPerMaster: Number.isFinite(uorPerMaster) && uorPerMaster > 0 ? uorPerMaster : 1,
        globalOriginX: Number.isFinite(gx) ? gx : 0,
        globalOriginY: Number.isFinite(gy) ? gy : 0,
        globalOriginZ: Number.isFinite(gz) ? gz : 0,
        modelName: linkages.get(STRING_LINKAGE_KEY_NAME) || 'Default',
      };
    }
  }

  return fallback;
}

function rgbToHex(r: number, g: number, b: number): string {
  const toH = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${toH(r)}${toH(g)}${toH(b)}`;
}

function parseNonModelTables(
  nonModelStreams: Uint8Array[],
  encoding: CADTextEncoding
): {
  levels: Map<number, V8LevelMeta>;
  colorTable: string[];
} {
  const levels = new Map<number, V8LevelMeta>();
  const colorTable: string[] = [];

  for (const bytes of nonModelStreams) {
    if (bytes.length < 36) continue;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let pos = 4;

    while (pos + 32 <= bytes.length) {
      const ehdr = readElmHdr(view, pos);
      if (!ehdr || ehdr.elementSize < 14) break;
      const nextPos = pos + 2 * ehdr.elementSize + 4;
      if (nextPos <= pos || nextPos > bytes.length) break;

      if (ehdr.deleted === 0 && ehdr.isGraphics === 0) {
        // Type 95, Level 1 -> LevelTableElm
        if (ehdr.type === 95 && ehdr.level === 1 && pos + 84 <= nextPos) {
          const levelId = u32(view, pos + 32);
          const byLevelWeight = u32(view, pos + 68);
          const byLevelColor = u32(view, pos + 72);
          const linkages = extractStringLinkages(bytes, view, ehdr, nextPos, encoding);
          const name = linkages.get(STRING_LINKAGE_KEY_NAME) || `Seviye ${levelId}`;
          levels.set(levelId, {
            id: levelId,
            name,
            colorIndex: byLevelColor <= 255 ? byLevelColor : undefined,
            weight: byLevelWeight <= 31 ? byLevelWeight : undefined,
          });
        }

        // Type 5, Level 1 -> ColorTable (256 * 3 bytes RGB starting at pos + 34)
        if (ehdr.type === 5 && ehdr.level === 1 && pos + 34 + 256 * 3 <= nextPos) {
          for (let c = 0; c < 256; c++) {
            const off = pos + 34 + c * 3;
            colorTable[c] = rgbToHex(bytes[off], bytes[off + 1], bytes[off + 2]);
          }
        }
      }

      pos = nextPos;
    }
  }

  return { levels, colorTable };
}

function quatToZRotationDeg(q: [number, number, number, number]): number {
  // MicroStation quaternions: verify yaw angle about Z in degrees
  const [w, x, y, z] = q;
  const sinyCosp = 2 * (w * z + x * y);
  const cosyCosp = 1 - 2 * (y * y + z * z);
  const rad = Math.atan2(sinyCosp, cosyCosp);
  return Number.isFinite(rad) ? (rad * 180) / Math.PI : 0;
}

function rotatePoint3DByQuat(
  vx: number,
  vy: number,
  vz: number,
  q: [number, number, number, number]
): [number, number, number] {
  const [qw, qx, qy, qz] = q;
  const ix = qw * vx + qy * vz - qz * vy;
  const iy = qw * vy + qz * vx - qx * vz;
  const iz = qw * vz + qx * vy - qy * vx;
  const iw = -qx * vx - qy * vy - qz * vz;

  return [
    ix * qw + iw * -qx + iy * -qz - iz * -qy,
    iy * qw + iw * -qy + iz * -qx - ix * -qz,
    iz * qw + iw * -qz + ix * -qy - iy * -qx,
  ];
}

function decodeV8TextBytes(
  rawBytes: Uint8Array,
  numChars: number,
  encoding: CADTextEncoding
): string {
  if (rawBytes.length === 0 || numChars === 0) return '';

  // Heuristic check for UTF-16LE (common in newer V8 TrueType/RSC text)
  const expectedUtf16Len = numChars * 2;
  if (rawBytes.length >= expectedUtf16Len) {
    let highZeroOrTrCount = 0;
    for (let i = 0; i < numChars; i++) {
      const hi = rawBytes[i * 2 + 1];
      if (hi === 0x00 || hi === 0x01) {
        highZeroOrTrCount++;
      }
    }
    if (highZeroOrTrCount >= Math.max(1, Math.floor(numChars * 0.6))) {
      const slice = rawBytes.subarray(0, expectedUtf16Len);
      const decoded = new TextDecoder('utf-16le', { fatal: false }).decode(slice).replace(/\0+$/, '');
      if (decoded.trim()) {
        return fixTurkishDxfText(decoded, encoding).trim();
      }
    }
  }

  // Otherwise single-byte / UTF-8
  const byteLen = Math.min(rawBytes.length, Math.max(numChars, 1));
  let endLen = byteLen;
  for (let i = 0; i < byteLen; i++) {
    if (rawBytes[i] === 0) {
      endLen = i;
      break;
    }
  }
  const decoded = decodeCADBytes(rawBytes.subarray(0, endLen), encoding);
  return fixTurkishDxfText(decoded, encoding).trim();
}

function resolveV8Color(
  rawColor: number,
  levelMeta: V8LevelMeta | undefined,
  colorTable: string[]
): number | string | undefined {
  // 0xffffffff (-1) in V8 means ByLevel
  const effectiveIdx =
    rawColor === 0xffffffff || rawColor > 0xffffff
      ? levelMeta?.colorIndex
      : rawColor;

  if (effectiveIdx === undefined) return undefined;
  if (effectiveIdx <= 255) {
    if (colorTable[effectiveIdx]) return colorTable[effectiveIdx];
    return effectiveIdx === 0 ? 7 : effectiveIdx;
  }
  // Direct RGB packed color
  return effectiveIdx & 0xffffff;
}

/**
 * Parses a MicroStation V8 DGN File into the unified CADParseResult format used across
 * 2D CAD Viewer and DEM Generator.
 */
export async function parseV8DgnFile(
  file: File,
  encoding: CADTextEncoding = 'auto'
): Promise<CADParseResult> {
  const buffer = await file.arrayBuffer();
  const { cfbMajorVersion, streams } = parseOle2Streams(buffer);

  // 1. Decompress Non-Model tables (Levels & ColorTable)
  const nonModelRaw: Uint8Array[] = [];
  for (const [path, data] of streams.entries()) {
    if (/^Dgn[_^~]Nm@/i.test(path)) {
      nonModelRaw.push(await decompressV8Stream(data));
    }
  }
  const { levels: levelMap, colorTable } = parseNonModelTables(nonModelRaw, encoding);

  // 2. Discover models (Dgn-Md@#XXXXXX@Dgn~Mh) & graphic streams (Dgn-Md@#XXXXXX@Dgn_G@...)
  const modelHeaders = new Map<string, Uint8Array>();
  const modelGraphics = new Map<string, Uint8Array[]>();

  for (const [path, data] of streams.entries()) {
    const modelMatch = path.match(/^Dgn-Md@#?([0-9a-fA-F]+)@(.+)$/i);
    if (!modelMatch) continue;
    const modelId = modelMatch[1].toUpperCase();
    const subPath = modelMatch[2];

    if (/^Dgn[~^_]Mh$/i.test(subPath)) {
      modelHeaders.set(modelId, await decompressV8Stream(data));
    } else if (/^Dgn[_^~]G@/i.test(subPath)) {
      const list = modelGraphics.get(modelId) || [];
      list.push(await decompressV8Stream(data));
      modelGraphics.set(modelId, list);
    }
  }

  const entities: any[] = [];
  const layerDict: Record<string, any> = {};
  const extractedLayers: ExtractedLayer[] = [];
  const seenLayers = new Set<string>();

  const ensureLayer = (name: string, colorVal?: number | string, weight?: number) => {
    const numericColor = typeof colorVal === 'number' ? colorVal : 7;
    if (!seenLayers.has(name)) {
      seenLayers.add(name);
      const lineWeight = typeof weight === 'number' && weight > 0 ? weight * 25 : undefined;
      layerDict[name] = { name, color: numericColor, visible: true, lineWeight };
      extractedLayers.push({
        name,
        color: numericColor,
        visible: true,
        lineWeight,
      });
    }
  };

  let primaryModelName = 'Default';
  let totalSkippedComplex = 0;

  const modelIds = Array.from(
    new Set([...modelHeaders.keys(), ...modelGraphics.keys()])
  ).sort();

  for (const modelId of modelIds) {
    const hdrBytes = modelHeaders.get(modelId);
    const modelTx = hdrBytes
      ? parseModelHeader(hdrBytes, encoding)
      : {
          uorPerMaster: 1,
          globalOriginX: 0,
          globalOriginY: 0,
          globalOriginZ: 0,
          modelName: `Model ${modelId}`,
        };

    if (modelIds.indexOf(modelId) === 0 && modelTx.modelName) {
      primaryModelName = modelTx.modelName;
    }

    const toMasterX = (ux: number) => (ux - modelTx.globalOriginX) / modelTx.uorPerMaster;
    const toMasterY = (uy: number) => (uy - modelTx.globalOriginY) / modelTx.uorPerMaster;
    const toMasterZ = (uz: number) => (uz - modelTx.globalOriginZ) / modelTx.uorPerMaster;

    const readPt2 = (view: DataView, off: number) => ({
      x: toMasterX(f64(view, off)),
      y: toMasterY(f64(view, off + 8)),
      z: 0,
    });
    const readPt3 = (view: DataView, off: number) => ({
      x: toMasterX(f64(view, off)),
      y: toMasterY(f64(view, off + 8)),
      z: toMasterZ(f64(view, off + 16)),
    });

    const graphicCaches = modelGraphics.get(modelId) || [];
    for (const cacheBytes of graphicCaches) {
      if (cacheBytes.length < 36) continue;
      const view = new DataView(
        cacheBytes.buffer,
        cacheBytes.byteOffset,
        cacheBytes.byteLength
      );

      let pos = 4;
      while (pos + 32 <= cacheBytes.length) {
        const ehdr = readElmHdr(view, pos);
        if (!ehdr || ehdr.elementSize < 14) break;
        const nextPos = pos + 2 * ehdr.elementSize + 4;
        if (nextPos <= pos || nextPos > cacheBytes.length) break;

        if (ehdr.deleted === 0 && ehdr.isGraphics !== 0 && pos + 104 <= nextPos) {
          const propsS = u16(view, pos + 32 + 8);
          const invisible = (propsS >> 4) & 1;
          const is3d = ((propsS >> 8) & 1) === 1;

          const weightRaw = u32(view, pos + 32 + 16);
          const colorRaw = u32(view, pos + 32 + 20);
          const levelMeta = levelMap.get(ehdr.level);
          const layerName =
            levelMeta?.name || (ehdr.level === 0 ? 'Default' : `Seviye ${ehdr.level}`);
          const lineWeight =
            weightRaw <= 31 && weightRaw > 0
              ? weightRaw * 25
              : levelMeta?.weight
                ? levelMeta.weight * 25
                : undefined;
          const color = resolveV8Color(colorRaw, levelMeta, colorTable);

          ensureLayer(layerName, color, weightRaw <= 31 ? weightRaw : levelMeta?.weight);

          if (!invisible) {
            const p = pos + 104; // payload start right after Elm_hdr (32) + Disp_hdr (72)

            switch (ehdr.type) {
              case 3: {
                // Line_2d / Line_3d
                if (!is3d && p + 32 <= nextPos) {
                  entities.push({
                    type: 'LINE',
                    layer: layerName,
                    color,
                    lineWeight,
                    startPoint: readPt2(view, p),
                    endPoint: readPt2(view, p + 16),
                  });
                } else if (is3d && p + 48 <= nextPos) {
                  entities.push({
                    type: 'LINE',
                    layer: layerName,
                    color,
                    lineWeight,
                    startPoint: readPt3(view, p),
                    endPoint: readPt3(view, p + 24),
                  });
                }
                break;
              }

              case 4: // Line_String
              case 6: // Shape (closed polygon)
              case 11: {
                // Curve
                if (p + 8 <= nextPos) {
                  const numVerts = u32(view, p);
                  const ptStride = is3d ? 24 : 16;
                  const maxPossible = Math.floor((nextPos - (p + 8)) / ptStride);
                  const safeCount = Math.min(numVerts, maxPossible, 100000);
                  if (safeCount >= 2) {
                    const vertices: Array<{ x: number; y: number; z: number }> = [];
                    for (let i = 0; i < safeCount; i++) {
                      const vOff = p + 8 + i * ptStride;
                      vertices.push(is3d ? readPt3(view, vOff) : readPt2(view, vOff));
                    }
                    const isClosed = ehdr.type === 6;
                    entities.push({
                      type: 'POLYLINE',
                      layer: layerName,
                      color,
                      lineWeight,
                      closed: isClosed,
                      shape: isClosed,
                      vertices,
                    });
                  }
                }
                break;
              }

              case 22: {
                // Point_string_2d / Point_string_3d
                if (p + 8 <= nextPos) {
                  const numPts = u32(view, p);
                  const ptStride = is3d ? 24 : 16;
                  const maxPossible = Math.floor((nextPos - (p + 8)) / ptStride);
                  const safeCount = Math.min(numPts, maxPossible, 50000);
                  for (let i = 0; i < safeCount; i++) {
                    const vOff = p + 8 + i * ptStride;
                    entities.push({
                      type: 'POINT',
                      layer: layerName,
                      color,
                      position: is3d ? readPt3(view, vOff) : readPt2(view, vOff),
                    });
                  }
                }
                break;
              }

              case 15: {
                // Ellipse_2d / Ellipse_3d
                if (!is3d && p + 40 <= nextPos) {
                  const primary = f64(view, p) / modelTx.uorPerMaster;
                  const secondary = f64(view, p + 8) / modelTx.uorPerMaster;
                  const rotRad = f64(view, p + 16);
                  const origin = readPt2(view, p + 24);
                  if (Math.abs(primary - secondary) <= Math.max(primary, secondary) * 0.01) {
                    entities.push({
                      type: 'CIRCLE',
                      layer: layerName,
                      color,
                      lineWeight,
                      center: origin,
                      radius: Math.abs(primary),
                    });
                  } else if (primary > 0 && secondary > 0) {
                    const vertices: Array<{ x: number; y: number; z: number }> = [];
                    const cosR = Math.cos(rotRad);
                    const sinR = Math.sin(rotRad);
                    for (let i = 0; i < 48; i++) {
                      const t = (i / 48) * 2 * Math.PI;
                      const lx = primary * Math.cos(t);
                      const ly = secondary * Math.sin(t);
                      vertices.push({
                        x: origin.x + lx * cosR - ly * sinR,
                        y: origin.y + lx * sinR + ly * cosR,
                        z: 0,
                      });
                    }
                    entities.push({
                      type: 'POLYLINE',
                      layer: layerName,
                      color,
                      lineWeight,
                      closed: true,
                      shape: true,
                      vertices,
                    });
                  }
                } else if (is3d && p + 72 <= nextPos) {
                  const primary = f64(view, p) / modelTx.uorPerMaster;
                  const secondary = f64(view, p + 8) / modelTx.uorPerMaster;
                  const q: [number, number, number, number] = [
                    f64(view, p + 16),
                    f64(view, p + 24),
                    f64(view, p + 32),
                    f64(view, p + 40),
                  ];
                  const origin = readPt3(view, p + 48);
                  if (primary > 0 && secondary > 0) {
                    const vertices: Array<{ x: number; y: number; z: number }> = [];
                    for (let i = 0; i < 48; i++) {
                      const t = (i / 48) * 2 * Math.PI;
                      const [rx, ry, rz] = rotatePoint3DByQuat(
                        primary * Math.cos(t),
                        secondary * Math.sin(t),
                        0,
                        q
                      );
                      vertices.push({
                        x: origin.x + rx,
                        y: origin.y + ry,
                        z: origin.z + rz,
                      });
                    }
                    entities.push({
                      type: 'POLYLINE',
                      layer: layerName,
                      color,
                      lineWeight,
                      closed: true,
                      shape: true,
                      vertices,
                    });
                  }
                }
                break;
              }

              case 16: {
                // Arc_2d / Arc_3d
                if (!is3d && p + 56 <= nextPos) {
                  const startAngle = f64(view, p);
                  const sweepAngle = f64(view, p + 8);
                  const primary = f64(view, p + 16) / modelTx.uorPerMaster;
                  const secondary = f64(view, p + 24) / modelTx.uorPerMaster;
                  const rotRad = f64(view, p + 32);
                  const origin = readPt2(view, p + 40);

                  if (Math.abs(primary - secondary) <= Math.max(primary, secondary) * 0.01) {
                    const a0 = rotRad + startAngle;
                    const a1 = a0 + sweepAngle;
                    entities.push({
                      type: 'ARC',
                      layer: layerName,
                      color,
                      lineWeight,
                      center: origin,
                      radius: Math.abs(primary),
                      startAngle: sweepAngle >= 0 ? a0 : a1,
                      endAngle: sweepAngle >= 0 ? a1 : a0,
                    });
                  } else if (primary > 0 && secondary > 0) {
                    const steps = Math.max(12, Math.ceil((Math.abs(sweepAngle) / (2 * Math.PI)) * 48));
                    const cosR = Math.cos(rotRad);
                    const sinR = Math.sin(rotRad);
                    const vertices: Array<{ x: number; y: number; z: number }> = [];
                    for (let i = 0; i <= steps; i++) {
                      const t = startAngle + (i / steps) * sweepAngle;
                      const lx = primary * Math.cos(t);
                      const ly = secondary * Math.sin(t);
                      vertices.push({
                        x: origin.x + lx * cosR - ly * sinR,
                        y: origin.y + lx * sinR + ly * cosR,
                        z: 0,
                      });
                    }
                    entities.push({
                      type: 'POLYLINE',
                      layer: layerName,
                      color,
                      lineWeight,
                      closed: false,
                      vertices,
                    });
                  }
                } else if (is3d && p + 88 <= nextPos) {
                  const startAngle = f64(view, p);
                  const sweepAngle = f64(view, p + 8);
                  const primary = f64(view, p + 16) / modelTx.uorPerMaster;
                  const secondary = f64(view, p + 24) / modelTx.uorPerMaster;
                  const q: [number, number, number, number] = [
                    f64(view, p + 32),
                    f64(view, p + 40),
                    f64(view, p + 48),
                    f64(view, p + 56),
                  ];
                  const origin = readPt3(view, p + 64);
                  if (primary > 0 && secondary > 0) {
                    const steps = Math.max(12, Math.ceil((Math.abs(sweepAngle) / (2 * Math.PI)) * 48));
                    const vertices: Array<{ x: number; y: number; z: number }> = [];
                    for (let i = 0; i <= steps; i++) {
                      const t = startAngle + (i / steps) * sweepAngle;
                      const [rx, ry, rz] = rotatePoint3DByQuat(
                        primary * Math.cos(t),
                        secondary * Math.sin(t),
                        0,
                        q
                      );
                      vertices.push({
                        x: origin.x + rx,
                        y: origin.y + ry,
                        z: origin.z + rz,
                      });
                    }
                    entities.push({
                      type: 'POLYLINE',
                      layer: layerName,
                      color,
                      lineWeight,
                      closed: false,
                      vertices,
                    });
                  }
                }
                break;
              }

              case 17: {
                // Text_2d / Text_3d
                if (!is3d && p + 66 <= nextPos) {
                  const numChars = u16(view, p + 6);
                  const height = Math.abs(f64(view, p + 32)) / modelTx.uorPerMaster;
                  const rotRad = f64(view, p + 40);
                  const origin = readPt2(view, p + 48);
                  const attrByteLimit = Math.min(nextPos, pos + 2 * ehdr.attrOffset + 4);
                  const strEnd = Math.max(p + 66, attrByteLimit);
                  const txt = decodeV8TextBytes(
                    cacheBytes.subarray(p + 66, strEnd),
                    numChars,
                    encoding
                  );
                  if (txt) {
                    entities.push({
                      type: 'TEXT',
                      layer: layerName,
                      color,
                      text: txt,
                      position: origin,
                      startPoint: origin,
                      height: Number.isFinite(height) && height > 0 ? height : undefined,
                      rotation: Number.isFinite(rotRad) ? (rotRad * 180) / Math.PI : 0,
                    });
                  }
                } else if (is3d && p + 98 <= nextPos) {
                  const numChars = u16(view, p + 6);
                  const height = Math.abs(f64(view, p + 32)) / modelTx.uorPerMaster;
                  const q: [number, number, number, number] = [
                    f64(view, p + 40),
                    f64(view, p + 48),
                    f64(view, p + 56),
                    f64(view, p + 64),
                  ];
                  const origin = readPt3(view, p + 72);
                  const attrByteLimit = Math.min(nextPos, pos + 2 * ehdr.attrOffset + 4);
                  const strEnd = Math.max(p + 98, attrByteLimit);
                  const txt = decodeV8TextBytes(
                    cacheBytes.subarray(p + 98, strEnd),
                    numChars,
                    encoding
                  );
                  if (txt) {
                    entities.push({
                      type: 'TEXT',
                      layer: layerName,
                      color,
                      text: txt,
                      position: origin,
                      startPoint: origin,
                      height: Number.isFinite(height) && height > 0 ? height : undefined,
                      rotation: quatToZRotationDeg(q),
                    });
                  }
                }
                break;
              }

              case 2: // Cell header (children follow sequentially)
              case 7: // TextNode header (Text children follow sequentially)
              case 12: // ComplexString header (Line/Arc children follow sequentially)
              case 14: // ComplexShape header (Line/Arc children follow sequentially)
                break;

              default:
                totalSkippedComplex++;
                break;
            }
          }
        }

        pos = nextPos;
      }
    }
  }

  const warnings: string[] = [];
  if (totalSkippedComplex > 0) {
    warnings.push(
      `${totalSkippedComplex} adet özel/karmaşık V8 DGN öğesi (ör. tarama, ölçü, 3B katı yüzey) atlandı.`
    );
  }
  if (entities.length === 0) {
    warnings.push('V8 DGN içerisinde görüntülenebilir standart vektör geometrisi bulunamadı.');
  }

  const versionLabel = `MicroStation V8 DGN (CFB v${cfbMajorVersion} · ${primaryModelName})`;
  return {
    parsed: {
      header: {},
      tables: { layer: { layers: layerDict } },
      blocks: {},
      entities,
      metadata: {
        format: 'DGN',
        version: versionLabel,
      },
    },
    extractedLayers,
    format: 'DGN',
    warnings,
    stats: {
      entityCount: entities.length,
      blockCount: 0,
      version: versionLabel,
      canExportV7Dgn: entities.length > 0,
      detectedSignatureLabel: 'MicroStation V8 DGN (Doğrudan Okuyucu)',
    },
  };
}

/**
 * Converts parsed CADParseResult entities into a GeoJSON File so GDAL-JS (ogr2ogr -f DGN)
 * can export a compatible MicroStation V7 DGN download even from V8 DGN sources.
 */
export function cadParseResultToGeoJsonFile(
  result: CADParseResult,
  sourceFileName: string
): File {
  const toCoord = (pt: any): [number, number, number] => [
    Number(pt?.x) || 0,
    Number(pt?.y) || 0,
    Number(pt?.z) || 0,
  ];

  const features: any[] = [];
  for (const ent of result?.parsed?.entities || []) {
    if (!ent) continue;
    const props: Record<string, any> = {
      Layer: ent.layer || 'Default',
    };
    if (typeof ent.text === 'string' && ent.text.trim()) {
      props.Text = ent.text;
    }

    if (ent.type === 'LINE' && ent.startPoint && ent.endPoint) {
      features.push({
        type: 'Feature',
        properties: props,
        geometry: {
          type: 'LineString',
          coordinates: [toCoord(ent.startPoint), toCoord(ent.endPoint)],
        },
      });
    } else if (ent.type === 'POLYLINE' && Array.isArray(ent.vertices) && ent.vertices.length >= 2) {
      const coords = ent.vertices.map(toCoord);
      if (ent.closed || ent.shape) {
        const first = coords[0];
        const last = coords[coords.length - 1];
        if (first[0] !== last[0] || first[1] !== last[1] || first[2] !== last[2]) {
          coords.push([...first]);
        }
        if (coords.length >= 4) {
          features.push({
            type: 'Feature',
            properties: props,
            geometry: { type: 'Polygon', coordinates: [coords] },
          });
          continue;
        }
      }
      features.push({
        type: 'Feature',
        properties: props,
        geometry: { type: 'LineString', coordinates: coords },
      });
    } else if ((ent.type === 'POINT' || ent.type === 'TEXT') && (ent.position || ent.startPoint)) {
      features.push({
        type: 'Feature',
        properties: props,
        geometry: {
          type: 'Point',
          coordinates: toCoord(ent.position || ent.startPoint),
        },
      });
    } else if ((ent.type === 'CIRCLE' || ent.type === 'ARC') && ent.center && ent.radius > 0) {
      const start = ent.type === 'ARC' ? (ent.startAngle || 0) : 0;
      const end = ent.type === 'ARC' ? (ent.endAngle || Math.PI * 2) : Math.PI * 2;
      const steps = 36;
      const coords: [number, number, number][] = [];
      for (let i = 0; i <= steps; i++) {
        const a = start + (i / steps) * (end - start);
        coords.push([
          (Number(ent.center.x) || 0) + ent.radius * Math.cos(a),
          (Number(ent.center.y) || 0) + ent.radius * Math.sin(a),
          Number(ent.center.z) || 0,
        ]);
      }
      features.push({
        type: 'Feature',
        properties: props,
        geometry: { type: 'LineString', coordinates: coords },
      });
    }
  }

  const baseName = sourceFileName.replace(/\.[^.]+$/, '') || 'harita';
  const payload = JSON.stringify({ type: 'FeatureCollection', features });
  return new File([payload], `${baseName}.geojson`, { type: 'application/geo+json' });
}

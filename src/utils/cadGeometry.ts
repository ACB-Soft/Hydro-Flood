/**
 * Shared CAD geometry helpers for MTEXT cleanup, numeric kot parsing,
 * recursive INSERT block transformation, and entity bounding boxes.
 */

export interface CADPoint3D {
  x: number;
  y: number;
  z?: number;
}

export type CADTextEncoding = 'auto' | 'utf-8' | 'windows-1254' | 'cp857' | 'iso-8859-9';

const CP857_HIGH_MAP: string[] = [
  'Ç','ü','é','â','ä','à','å','ç','ê','ë','è','ï','î','ı','Ä','Å', // 0x80-0x8F
  'É','æ','Æ','ô','ö','ò','û','ù','İ','Ö','Ü','ø','£','Ø','Ş','ş', // 0x90-0x9F
  'á','í','ó','ú','ñ','Ñ','Ğ','ğ','¿','®','¬','½','¼','¡','«','»', // 0xA0-0xAF
  '░','▒','▓','│','┤','Á','Â','À','©','╣','║','╗','╝','¢','¥','┐', // 0xB0-0xBF
  '└','┴','┬','├','─','┼','ã','Ã','╚','╔','╩','╦','╠','═','╬','¤', // 0xC0-0xCF
  'º','ª','Ê','Ë','È','\u20AC','Í','Î','Ï','┘','┌','█','▄','¦','Ì','▀', // 0xD0-0xDF
  'Ó','ß','Ô','Ò','õ','Õ','µ','\u00AD','×','Ú','Û','Ù','ì','ÿ','¯','´', // 0xE0-0xEF
  '\u00AD','±','\u2017','¾','¶','§','÷','¸','°','¨','·','¹','³','²','■','\u00A0', // 0xF0-0xFF
];

export function decodeCP857(bytes: Uint8Array): string {
  const chunks: string[] = [];
  let asciiStart = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b >= 0x80) {
      if (i > asciiStart) {
        chunks.push(new TextDecoder('latin1').decode(bytes.subarray(asciiStart, i)));
      }
      chunks.push(CP857_HIGH_MAP[b - 0x80] ?? '?');
      asciiStart = i + 1;
    }
  }
  if (asciiStart < bytes.length) {
    chunks.push(new TextDecoder('latin1').decode(bytes.subarray(asciiStart)));
  }
  return chunks.join('');
}

function scoreTurkishReadability(text: string): number {
  let score = 0;
  const sample = text.length > 65536 ? text.slice(0, 65536) : text;
  for (let i = 0; i < sample.length; i++) {
    const ch = sample[i];
    if ('ğĞşŞıİçÇöÖüÜ'.includes(ch)) score += 3;
    else if (ch === '\uFFFD') score -= 10;
    else if ('░▒▓│┤╣║╗╝┐└┴┬├─┼╚╔╩╦╠═╬█▄▀'.includes(ch)) score -= 5;
  }
  return score;
}

/**
 * Decodes raw CAD/GIS file bytes using explicit or automatic Turkish encoding detection
 * (UTF-8, Windows-1254 / ISO-8859-9, and DOS CP857).
 */
export function decodeCADBytes(
  input: ArrayBuffer | Uint8Array,
  encoding: CADTextEncoding = 'auto'
): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);

  if (encoding === 'cp857') {
    return decodeCP857(bytes);
  }
  if (encoding === 'windows-1254' || encoding === 'iso-8859-9') {
    return new TextDecoder('windows-1254').decode(bytes);
  }
  if (encoding === 'utf-8') {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }

  // Auto-detect
  try {
    const utf8Text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (
      utf8Text.includes('$DWGCODEPAGE') &&
      (utf8Text.includes('1254') || utf8Text.includes('8859-9') || utf8Text.includes('ANSI_1254'))
    ) {
      return new TextDecoder('windows-1254').decode(bytes);
    }
    return utf8Text;
  } catch {
    const cp1254Text = new TextDecoder('windows-1254').decode(bytes);
    const cp857Text = decodeCP857(bytes);
    return scoreTurkishReadability(cp857Text) > scoreTurkishReadability(cp1254Text)
      ? cp857Text
      : cp1254Text;
  }
}

/**
 * Re-decodes strings containing raw single-byte codepoints (0x80..0xFF) produced by
 * legacy binary readers (e.g., older R14/2000 DWG files) into Turkish characters.
 */
export function redecodeLegacySingleByteText(
  text: string,
  encoding: CADTextEncoding = 'auto'
): string {
  if (!text) return '';
  let hasHighLatin1 = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0x80 && c <= 0xff) {
      hasHighLatin1 = true;
      break;
    }
  }
  if (!hasHighLatin1) return text;
  // Check if all chars fit in 0..255
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0xff) return text;
  }
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    bytes[i] = text.charCodeAt(i);
  }
  return decodeCADBytes(bytes, encoding);
}

const AUTOCAD_PERCENT_MAP: Record<number, string> = {
  // Windows-1254 / ANSI Turkish decimal %%nnn codes
  199: 'Ç', 231: 'ç',
  208: 'Ğ', 240: 'ğ',
  221: 'İ', 253: 'ı',
  214: 'Ö', 246: 'ö',
  222: 'Ş', 254: 'ş',
  220: 'Ü', 252: 'ü',
  // DOS CP857 Turkish decimal %%nnn codes
  128: 'Ç', 135: 'ç',
  166: 'Ğ', 167: 'ğ',
  152: 'İ', 141: 'ı',
  153: 'Ö', 148: 'ö',
  158: 'Ş', 159: 'ş',
  154: 'Ü', 129: 'ü',
  // Common CAD symbols
  176: '°', 177: '±', 216: 'Ø', 248: 'ø',
};

/**
 * Normalizes Turkish characters from CAD text / layer names.
 * Handles AutoCAD \U+XXXX unicode escapes, \M+nXXXX MIF escapes, %%nnn / %%c / %%d / %%p codes,
 * UTF-8-as-Latin1 mojibake, and CP1254 characters mis-decoded into ISO-8859-1.
 */
export function fixTurkishDxfText(
  text: string | null | undefined,
  encodingHint: CADTextEncoding = 'auto'
): string {
  if (!text) return '';
  let s = redecodeLegacySingleByteText(String(text), encodingHint);

  // AutoCAD Unicode escapes (\U+XXXX or \\U+XXXX)
  s = s.replace(/\\{1,2}U\+([0-9A-Fa-f]{4})/gi, (_, hex) => {
    try {
      return String.fromCharCode(parseInt(hex, 16));
    } catch {
      return _;
    }
  });

  // AutoCAD MIF codepage escapes (\M+1XXXX .. \M+5XXXX)
  s = s.replace(/\\{1,2}M\+[1-5]([0-9A-Fa-f]{4})/gi, (_, hex) => {
    try {
      return String.fromCharCode(parseInt(hex, 16));
    } catch {
      return _;
    }
  });

  // AutoCAD %%nnn & standard %%c / %%d / %%p codes
  s = s
    .replace(/%%c/gi, 'Ø')
    .replace(/%%d/gi, '°')
    .replace(/%%p/gi, '±')
    .replace(/%%(\d{3})/g, (match, numStr) => {
      const code = parseInt(numStr, 10);
      if (AUTOCAD_PERCENT_MAP[code]) return AUTOCAD_PERCENT_MAP[code];
      if (code >= 32 && code <= 126) return String.fromCharCode(code);
      return match;
    });

  // Repair double-decoded UTF-8-as-Latin1/CP1252 Turkish sequences
  s = s
    .replace(/Ä°/g, 'İ')
    .replace(/Ä±/g, 'ı')
    .replace(/Åž/g, 'Ş')
    .replace(/ÅŸ/g, 'ş')
    .replace(/Äž/g, 'Ğ')
    .replace(/ÄŸ/g, 'ğ')
    .replace(/Ã‡/g, 'Ç')
    .replace(/Ã§/g, 'ç')
    .replace(/Ã–/g, 'Ö')
    .replace(/Ã¶/g, 'ö')
    .replace(/Ãœ/g, 'Ü')
    .replace(/Ã¼/g, 'ü');

  // Repair Windows-1254 characters mis-decoded as ISO-8859-1 (Latin-1)
  s = s
    .replace(/Þ/g, 'Ş')
    .replace(/þ/g, 'ş')
    .replace(/Ð/g, 'Ğ')
    .replace(/ð/g, 'ğ')
    .replace(/Ý/g, 'İ')
    .replace(/ý/g, 'ı');

  return s;
}

/**
 * Strips MTEXT formatting codes (\P, \f..., \H..., \{, \}) and returns clean plain text.
 */
export function cleanCADTextString(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  const fixed = fixTurkishDxfText(String(raw));
  return fixed
    .replace(/\\P/gi, ' ')
    .replace(/\\~/g, ' ')
    .replace(/\\[A-Za-z][^;{}]*;/g, '')
    .replace(/\\L|\\O|\\K|\\l|\\o|\\k/g, '')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parses numeric elevation (kot) from CAD TEXT/MTEXT/ATTRIB strings.
 * Examples supported: "142.58", "142,58", "K=142.58", "KOT: 142,50", "Z=142.5", "142.58 m".
 */
export function parseNumericElevationFromText(raw: unknown): number | null {
  const cleaned = cleanCADTextString(raw);
  if (!cleaned) return null;

  // Pattern A: Explicit Kot/Z prefix (e.g. "K=142.58", "KOT: 142,50", "EL: -3.20 m")
  const prefixMatch = cleaned.match(
    /^(?:kot|k|z|el|elev)\s*[:=]?\s*([+-]?\d{1,5}(?:[.,]\d{1,4})?)\s*m?$/i
  );
  if (prefixMatch) {
    const val = Number(prefixMatch[1].replace(',', '.'));
    if (Number.isFinite(val) && val >= -500 && val <= 9000) {
      return val;
    }
    return null;
  }

  // Pattern B: Standalone numeric kot (e.g. "142.58", "+12.40", "142,58m")
  const normalized = cleaned.replace(/^±\s*/, '');
  const numericMatch = normalized.match(/^([+-]?\d{1,5}(?:[.,]\d{1,4})?)\s*m?$/i);
  if (numericMatch) {
    const val = Number(numericMatch[1].replace(',', '.'));
    if (Number.isFinite(val) && val >= -500 && val <= 9000) {
      return val;
    }
  }

  return null;
}

interface Affine2DPlusZ {
  bx: number;
  by: number;
  bz: number;
  ix: number;
  iy: number;
  iz: number;
  xScale: number;
  yScale: number;
  zScale: number;
  cosR: number;
  sinR: number;
  rotDeg: number;
}

function transformPoint(pt: any, m: Affine2DPlusZ): { x: number; y: number; z: number } {
  const px = typeof pt?.x === 'number' && Number.isFinite(pt.x) ? pt.x : 0;
  const py = typeof pt?.y === 'number' && Number.isFinite(pt.y) ? pt.y : 0;
  const pz = typeof pt?.z === 'number' && Number.isFinite(pt.z) ? pt.z : 0;

  const lx = (px - m.bx) * m.xScale;
  const ly = (py - m.by) * m.yScale;
  const lz = (pz - m.bz) * m.zScale;

  const rx = lx * m.cosR - ly * m.sinR;
  const ry = lx * m.sinR + ly * m.cosR;

  return {
    x: m.ix + rx,
    y: m.iy + ry,
    z: m.iz + lz,
  };
}

function cloneAndTransformEntity(entity: any, m: Affine2DPlusZ, inheritedLayer: string): any {
  const resolvedLayer = !entity.layer || entity.layer === '0' ? inheritedLayer : entity.layer;
  const next: any = {
    ...entity,
    layer: resolvedLayer,
    _fromBlock: true,
  };

  const baseElev = typeof entity.elevation === 'number' && Number.isFinite(entity.elevation)
    ? entity.elevation
    : undefined;

  if (baseElev !== undefined) {
    next.elevation = m.iz + (baseElev - m.bz) * m.zScale;
  }

  if (entity.position) {
    const posWithZ = {
      x: entity.position.x,
      y: entity.position.y,
      z: entity.position.z ?? baseElev ?? 0,
    };
    next.position = transformPoint(posWithZ, m);
  }
  if (entity.startPoint) {
    const spWithZ = {
      x: entity.startPoint.x,
      y: entity.startPoint.y,
      z: entity.startPoint.z ?? baseElev ?? 0,
    };
    next.startPoint = transformPoint(spWithZ, m);
  }
  if (entity.endPoint) {
    const epWithZ = {
      x: entity.endPoint.x,
      y: entity.endPoint.y,
      z: entity.endPoint.z ?? baseElev ?? 0,
    };
    next.endPoint = transformPoint(epWithZ, m);
  }
  if (entity.center) {
    const cWithZ = {
      x: entity.center.x,
      y: entity.center.y,
      z: entity.center.z ?? baseElev ?? 0,
    };
    next.center = transformPoint(cWithZ, m);
    if (typeof entity.radius === 'number') {
      const avgScale = (Math.abs(m.xScale) + Math.abs(m.yScale)) / 2;
      next.radius = entity.radius * avgScale;
    }
    if (entity.type === 'ARC' && m.rotDeg !== 0) {
      const rotRad = (m.rotDeg * Math.PI) / 180;
      next.startAngle = (entity.startAngle || 0) + rotRad;
      next.endAngle = (entity.endAngle || 0) + rotRad;
    }
  }
  if (Array.isArray(entity.vertices)) {
    next.vertices = entity.vertices.map((v: any) =>
      transformPoint({ x: v.x, y: v.y, z: v.z ?? baseElev ?? 0 }, m)
    );
  }
  if (typeof entity.rotation === 'number') {
    next.rotation = entity.rotation + m.rotDeg;
  } else if (m.rotDeg !== 0 && (entity.type === 'TEXT' || entity.type === 'MTEXT')) {
    next.rotation = m.rotDeg;
  }
  if (typeof entity.height === 'number') {
    next.height = entity.height * Math.abs(m.yScale);
  }
  if (typeof entity.textHeight === 'number') {
    next.textHeight = entity.textHeight * Math.abs(m.yScale);
  }

  return next;
}

/**
 * Expands INSERT entities recursively using dxfData.blocks so both
 * 2D Canvas viewer/inspector and DEM extractor handle block geometries uniformly.
 */
export function expandCADEntities(
  entities: any[],
  blocks: Record<string, any> | undefined,
  options: { expandInserts?: boolean; maxDepth?: number } = {}
): any[] {
  const { expandInserts = true, maxDepth = 6 } = options;
  if (!Array.isArray(entities) || entities.length === 0) return [];
  if (!expandInserts) {
    return entities;
  }
  const blockMap = blocks || {};

  const out: any[] = [];

  const visit = (ent: any, depth: number, visitedBlocks: Set<string>, parentLayer?: string) => {
    if (!ent) return;
    if (ent.type !== 'INSERT') {
      out.push(ent);
      return;
    }

    const blockName = ent.name;
    const block = blockName ? blockMap[blockName] : undefined;
    const resolvedInsertLayer = (!ent.layer || ent.layer === '0') && parentLayer ? parentLayer : (ent.layer || '0');

    // Emit any ATTRIBs attached to this INSERT (they are already in parent/world space)
    if (Array.isArray(ent.attribs)) {
      for (const attrib of ent.attribs) {
        if (!attrib) continue;
        out.push({
          ...attrib,
          type: attrib.type || 'ATTRIB',
          layer: !attrib.layer || attrib.layer === '0' ? resolvedInsertLayer : attrib.layer,
        });
      }
    }

    if (!block || !Array.isArray(block.entities) || block.entities.length === 0 || depth >= maxDepth || visitedBlocks.has(blockName)) {
      // Keep raw INSERT as fallback marker if block definition has no entities
      out.push(ent);
      return;
    }

    const insPt = ent.position || ent.insertionPoint || { x: 0, y: 0, z: 0 };
    const basePt = block.position || block.basePoint || { x: 0, y: 0, z: 0 };
    const xScale = typeof ent.xScale === 'number' && ent.xScale !== 0 ? ent.xScale : 1;
    const yScale = typeof ent.yScale === 'number' && ent.yScale !== 0 ? ent.yScale : 1;
    const zScale = typeof ent.zScale === 'number' && ent.zScale !== 0 ? ent.zScale : 1;
    const rotDeg = typeof ent.rotation === 'number' && Number.isFinite(ent.rotation) ? ent.rotation : 0;
    const rotRad = (rotDeg * Math.PI) / 180;

    const cols = Math.max(1, Math.min(50, Number(ent.columnCount) || 1));
    const rows = Math.max(1, Math.min(50, Number(ent.rowCount) || 1));
    const colSpacing = Number(ent.columnSpacing) || 0;
    const rowSpacing = Number(ent.rowSpacing) || 0;
    const totalInstances = cols * rows <= 250 ? cols * rows : 1;

    const cosR = Math.cos(rotRad);
    const sinR = Math.sin(rotRad);

    const nextVisited = new Set(visitedBlocks);
    nextVisited.add(blockName);

    let emitted = 0;
    for (let r = 0; r < rows && emitted < totalInstances; r++) {
      for (let c = 0; c < cols && emitted < totalInstances; c++) {
        emitted++;
        const offsetLocalX = c * colSpacing;
        const offsetLocalY = r * rowSpacing;
        const offsetX = offsetLocalX * cosR - offsetLocalY * sinR;
        const offsetY = offsetLocalX * sinR + offsetLocalY * cosR;

        const matrix: Affine2DPlusZ = {
          bx: basePt.x || 0,
          by: basePt.y || 0,
          bz: basePt.z || 0,
          ix: (insPt.x || 0) + offsetX,
          iy: (insPt.y || 0) + offsetY,
          iz: insPt.z || 0,
          xScale,
          yScale,
          zScale,
          cosR,
          sinR,
          rotDeg,
        };

        for (const child of block.entities) {
          if (!child) continue;
          if (child.type === 'ATTDEF') continue; // ATTDEF inside block template shouldn't be plotted as literal placeholder
          const transformed = cloneAndTransformEntity(child, matrix, resolvedInsertLayer);
          if (transformed.type === 'INSERT') {
            visit(transformed, depth + 1, nextVisited, resolvedInsertLayer);
          } else {
            out.push(transformed);
          }
        }
      }
    }
  };

  for (const entity of entities) {
    visit(entity, 0, new Set<string>());
  }

  return out;
}

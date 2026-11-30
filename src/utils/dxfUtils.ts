import DxfParser from 'dxf-parser';
import {
  CADTextEncoding,
  decodeCADBytes,
  fixTurkishDxfText,
} from './cadGeometry';

export { fixTurkishDxfText };
export type { CADTextEncoding };

export interface ExtractedLayer {
  name: string;
  color: number;
  visible: boolean;
  lineWeight?: number;
}

function normalizeDxfEntity(entity: any, encoding: CADTextEncoding = 'auto') {
  if (!entity || typeof entity !== 'object') return;
  if (entity.layer) {
    entity.layer = fixTurkishDxfText(entity.layer, encoding);
  } else {
    entity.layer = '0';
  }
  if (entity.text) {
    entity.text = fixTurkishDxfText(entity.text, encoding);
  }
  if (entity.string) {
    entity.string = fixTurkishDxfText(entity.string, encoding);
  }
  if (entity.name) {
    entity.name = fixTurkishDxfText(entity.name, encoding);
  }
  if (entity.tag) {
    entity.tag = fixTurkishDxfText(entity.tag, encoding);
  }
  if (entity.type === 'SPLINE' && !Array.isArray(entity.vertices)) {
    if (Array.isArray(entity.fitPoints) && entity.fitPoints.length > 0) {
      entity.vertices = entity.fitPoints;
    } else if (Array.isArray(entity.controlPoints) && entity.controlPoints.length > 0) {
      entity.vertices = entity.controlPoints;
    }
  }
  if (Array.isArray(entity.attribs)) {
    entity.attribs.forEach((attrib: any) => normalizeDxfEntity(attrib, encoding));
  }
}

/**
 * Reads array buffer from DXF file, auto-detects or applies explicit Turkish encoding
 * (UTF-8 / Windows-1254 / DOS CP857), parses with DxfParser, and normalizes Turkish characters,
 * blocks, and SPLINE vertices.
 */
export function parseDXFBuffer(
  arrayBuffer: ArrayBuffer,
  encoding: CADTextEncoding = 'auto'
): { parsed: any; extractedLayers: ExtractedLayer[] } {
  const content = decodeCADBytes(arrayBuffer, encoding);

  const parser = new DxfParser();
  const parsed = parser.parseSync(content);

  const extractedLayers: ExtractedLayer[] = [];
  const seenLayers = new Set<string>();

  if (parsed && parsed.tables && parsed.tables.layer && parsed.tables.layer.layers) {
    const layerDict = parsed.tables.layer.layers;
    const newLayerDict: Record<string, any> = {};

    for (const rawLayerName in layerDict) {
      const fixedName = fixTurkishDxfText(rawLayerName, encoding);
      const layerObj = layerDict[rawLayerName];
      if (layerObj) {
        layerObj.name = fixedName;
        newLayerDict[fixedName] = layerObj;
      }
      seenLayers.add(fixedName);
      extractedLayers.push({
        name: fixedName,
        color: layerObj?.color ?? 7,
        visible: true,
        lineWeight: (layerObj as any)?.lineWeight,
      });
    }
    parsed.tables.layer.layers = newLayerDict;
  }

  if (parsed && Array.isArray(parsed.entities)) {
    parsed.entities.forEach((entity: any) => {
      normalizeDxfEntity(entity, encoding);
      if (entity.layer && !seenLayers.has(entity.layer)) {
        seenLayers.add(entity.layer);
        extractedLayers.push({
          name: entity.layer,
          color: 7,
          visible: true,
        });
      }
    });
  }

  if (parsed && parsed.blocks && typeof parsed.blocks === 'object') {
    const newBlocks: Record<string, any> = {};
    for (const blockKey of Object.keys(parsed.blocks)) {
      const fixedBlockKey = fixTurkishDxfText(blockKey, encoding);
      const block = parsed.blocks[blockKey];
      if (block) {
        if (block.name) {
          block.name = fixTurkishDxfText(block.name, encoding);
        }
        if (Array.isArray(block.entities)) {
          block.entities.forEach((entity: any) => normalizeDxfEntity(entity, encoding));
        }
        newBlocks[fixedBlockKey] = block;
      }
    }
    parsed.blocks = newBlocks;
  }

  return { parsed, extractedLayers };
}

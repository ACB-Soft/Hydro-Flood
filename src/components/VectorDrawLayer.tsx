import React, { useEffect, useState } from 'react';
import L from 'leaflet';
import { Check, PenTool, Trash2, Undo2, X } from 'lucide-react';
import { CircleMarker, Polygon, Polyline, Tooltip, useMap, useMapEvents } from 'react-leaflet';

export type VectorDrawMode = 'none' | 'area' | 'river';

interface VectorDrawLayerProps {
  mode: VectorDrawMode;
  draftCoords: [number, number][];
  onAddPoint: (coord: [number, number]) => void;
  onCompletePolygon?: () => void;
}

export const VectorDrawLayer: React.FC<VectorDrawLayerProps> = ({
  mode,
  draftCoords,
  onAddPoint,
  onCompletePolygon,
}) => {
  const map = useMap();
  const [hoverCoord, setHoverCoord] = useState<[number, number] | null>(null);

  useEffect(() => {
    if (mode === 'none') {
      setHoverCoord(null);
      map.doubleClickZoom.enable();
      return;
    }
    map.doubleClickZoom.disable();
    return () => {
      map.doubleClickZoom.enable();
    };
  }, [mode, map]);

  useMapEvents({
    click(e) {
      if (mode === 'none') return;
      onAddPoint([Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6))]);
    },
    mousemove(e) {
      if (mode === 'none') return;
      setHoverCoord([Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6))]);
    },
    mouseout() {
      if (mode === 'none') return;
      setHoverCoord(null);
    },
  });

  if (mode === 'none') return null;

  const isArea = mode === 'area';
  const previewCoords: [number, number][] = hoverCoord
    ? [...draftCoords, hoverCoord]
    : draftCoords;

  return (
    <>
      {isArea ? (
        <>
          {previewCoords.length >= 3 && (
            <Polygon
              positions={previewCoords}
              pathOptions={{
                color: '#10b981',
                fillColor: '#10b981',
                fillOpacity: 0.22,
                weight: 2,
                dashArray: '6, 4',
              }}
              interactive={false}
            />
          )}
          {previewCoords.length === 2 && (
            <Polyline
              positions={previewCoords}
              pathOptions={{ color: '#10b981', weight: 2, dashArray: '6, 4' }}
              interactive={false}
            />
          )}
          {draftCoords.length >= 2 && (
            <Polyline
              positions={draftCoords}
              pathOptions={{ color: '#059669', weight: 2.5 }}
              interactive={false}
            />
          )}
        </>
      ) : (
        <>
          {draftCoords.length >= 2 && (
            <Polyline
              positions={draftCoords}
              pathOptions={{ color: '#2563eb', weight: 3.5 }}
              interactive={false}
            />
          )}
          {draftCoords.length >= 1 && hoverCoord && (
            <Polyline
              positions={[draftCoords[draftCoords.length - 1], hoverCoord]}
              pathOptions={{ color: '#3b82f6', weight: 2.5, dashArray: '6, 4' }}
              interactive={false}
            />
          )}
        </>
      )}

      {draftCoords.map((pt, idx) => {
        const isFirstClosable = isArea && idx === 0 && draftCoords.length >= 3 && Boolean(onCompletePolygon);
        return (
          <CircleMarker
            key={`draw-vertex-${idx}`}
            center={pt}
            radius={isFirstClosable ? 7 : 5}
            pathOptions={{
              color: '#ffffff',
              fillColor: isArea ? (isFirstClosable ? '#047857' : '#10b981') : '#2563eb',
              fillOpacity: 1,
              weight: 2,
            }}
            eventHandlers={
              isFirstClosable
                ? {
                    click: (e) => {
                      L.DomEvent.stopPropagation(e);
                      onCompletePolygon?.();
                    },
                  }
                : undefined
            }
          >
            {isFirstClosable && (
              <Tooltip direction="top" offset={[0, -8]}>
                <span className="text-[10px] font-bold">Poligonu kapatmak için tıkla</span>
              </Tooltip>
            )}
          </CircleMarker>
        );
      })}
    </>
  );
};

interface VectorDrawToolbarProps {
  mode: Exclude<VectorDrawMode, 'none'>;
  pointCount: number;
  metricText: string;
  canComplete: boolean;
  onUndo: () => void;
  onClear: () => void;
  onComplete: () => void;
  onCancel: () => void;
}

export const VectorDrawToolbar: React.FC<VectorDrawToolbarProps> = ({
  mode,
  pointCount,
  metricText,
  canComplete,
  onUndo,
  onClear,
  onComplete,
  onCancel,
}) => {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      } else if (e.key === 'Enter' && canComplete) {
        e.preventDefault();
        onComplete();
      } else if ((e.key === 'z' && (e.ctrlKey || e.metaKey)) || e.key === 'Backspace') {
        if (pointCount > 0) {
          e.preventDefault();
          onUndo();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [canComplete, onCancel, onComplete, onUndo, pointCount]);

  const isArea = mode === 'area';
  const minRequired = isArea ? 3 : 2;

  return (
    <div className="absolute top-2.5 left-2.5 z-[1160] max-w-[calc(100%-1.25rem)] bg-slate-900/95 backdrop-blur-md text-white px-3 py-2 rounded-xl text-xs flex flex-wrap items-center justify-between gap-2.5 shadow-2xl border border-slate-700">
      <div className="flex items-center gap-2 min-w-0">
        <PenTool
          size={14}
          className={isArea ? 'text-emerald-400 shrink-0' : 'text-blue-400 shrink-0'}
        />
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span className="font-bold whitespace-nowrap">
            {isArea ? 'İnceleme Alanı Çizimi (Poligon)' : 'Dere Ekseni Çizimi (Çizgi)'}
          </span>
          <span className="text-slate-500" aria-hidden="true">·</span>
          <span className="font-mono tabular-nums text-[11px] text-slate-300 whitespace-nowrap">
            {pointCount} {isArea ? 'köşe' : 'nokta'}
            {metricText ? ` · ${metricText}` : ''}
          </span>
          {pointCount < minRequired && (
            <>
              <span className="text-slate-500" aria-hidden="true">·</span>
              <span className="text-[11px] text-amber-300 whitespace-nowrap">
                Haritaya tıklayın (en az {minRequired} nokta)
              </span>
            </>
          )}
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onUndo}
          disabled={pointCount === 0}
          className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-600 text-[11px] font-semibold flex items-center gap-1 disabled:opacity-40 cursor-pointer whitespace-nowrap transition-colors"
          title="Son noktayı geri al (Backspace)"
        >
          <Undo2 size={12} />
          <span>Geri Al</span>
        </button>

        {pointCount > 0 && (
          <button
            type="button"
            onClick={onClear}
            className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-600 text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
            title="Çizimi sıfırla"
          >
            <Trash2 size={12} />
            <span>Temizle</span>
          </button>
        )}

        <button
          type="button"
          onClick={onComplete}
          disabled={!canComplete}
          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold flex items-center gap-1 disabled:opacity-40 cursor-pointer whitespace-nowrap transition-colors ${
            isArea
              ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
              : 'bg-blue-600 hover:bg-blue-500 text-white'
          }`}
          title="Çizimi tamamla ve uygula (Enter)"
        >
          <Check size={12} />
          <span>Tamamla</span>
        </button>

        <button
          type="button"
          onClick={onCancel}
          className="px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-slate-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
          title="Çizimi iptal et (Esc)"
        >
          <X size={12} />
          <span>İptal</span>
        </button>
      </div>
    </div>
  );
};

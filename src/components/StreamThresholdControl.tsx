import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Minus, Plus } from 'lucide-react';
import { StreamCurvePoint, WatershedPreprocessSummary } from '../utils/watershedHydrology';

type ThresholdUnit = 'cells' | 'km2' | 'ha';

interface StreamThresholdControlProps {
  value: number;
  onCommit: (cells: number) => void;
  effectiveCellSizeM: number;
  summary: WatershedPreprocessSummary;
  mainCount: number;
  tribCount: number;
  rawStreamCount: number;
  streamTotalFound: number;
  streamTruncated: boolean;
  hasWatersheds: boolean;
}

const SLIDER_STEPS = 1000;

function estimateBranchCount(curve: StreamCurvePoint[] | undefined, thresholdCells: number): number | null {
  if (!curve || curve.length === 0) return null;
  if (thresholdCells <= curve[0].thresholdCells) return curve[0].branchCount;
  if (thresholdCells >= curve[curve.length - 1].thresholdCells) {
    return curve[curve.length - 1].branchCount;
  }

  for (let i = 0; i < curve.length - 1; i++) {
    const a = curve[i];
    const b = curve[i + 1];
    if (thresholdCells >= a.thresholdCells && thresholdCells <= b.thresholdCells) {
      const logA = Math.log(Math.max(1, a.thresholdCells));
      const logB = Math.log(Math.max(1, b.thresholdCells));
      const t = logB > logA ? (Math.log(Math.max(1, thresholdCells)) - logA) / (logB - logA) : 0;
      const logCntA = Math.log(Math.max(1, a.branchCount));
      const logCntB = Math.log(Math.max(1, b.branchCount));
      return Math.max(0, Math.round(Math.exp(logCntA + t * (logCntB - logCntA))));
    }
  }
  return curve[curve.length - 1].branchCount;
}

function formatAreaShort(areaKm2: number): string {
  if (areaKm2 >= 10) return `${areaKm2.toFixed(1)} km²`;
  if (areaKm2 >= 1) return `${areaKm2.toFixed(2)} km²`;
  if (areaKm2 >= 0.01) return `${areaKm2.toFixed(3)} km²`;
  return `${(areaKm2 * 100).toFixed(2)} ha`;
}

export const StreamThresholdControl: React.FC<StreamThresholdControlProps> = ({
  value,
  onCommit,
  effectiveCellSizeM,
  summary,
  mainCount,
  tribCount,
  rawStreamCount,
  streamTotalFound,
  streamTruncated,
  hasWatersheds,
}) => {
  const cellAreaM2 = Math.max(1, effectiveCellSizeM * effectiveCellSizeM);
  const cellAreaKm2 = cellAreaM2 / 1e6;
  const cellAreaHa = cellAreaM2 / 10000;

  const maxCells = Math.max(50, Math.floor(summary.maxFlowAccCells * 0.75));
  const minSafeCells = Math.max(10, Math.min(maxCells, summary.minSafeThresholdCells ?? 15));
  const maxStreamLimit = summary.maxStreamLimit ?? 1200;

  const [unit, setUnit] = useState<ThresholdUnit>('km2');
  const [draftCells, setDraftCells] = useState<number>(value);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [inputText, setInputText] = useState<string>('');
  const [isEditingInput, setIsEditingInput] = useState<boolean>(false);
  const commitTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isDragging) {
      setDraftCells(value);
    }
  }, [value, isDragging]);

  useEffect(() => {
    return () => {
      if (commitTimerRef.current !== null) {
        window.clearTimeout(commitTimerRef.current);
      }
    };
  }, []);

  const toDisplayValue = (cells: number, u: ThresholdUnit): string => {
    if (u === 'cells') return String(Math.round(cells));
    if (u === 'km2') {
      const km2 = cells * cellAreaKm2;
      if (km2 >= 10) return km2.toFixed(2);
      if (km2 >= 1) return km2.toFixed(3);
      return km2.toFixed(4);
    }
    const ha = cells * cellAreaHa;
    if (ha >= 100) return ha.toFixed(1);
    return ha.toFixed(2);
  };

  useEffect(() => {
    if (!isEditingInput) {
      setInputText(toDisplayValue(draftCells, unit));
    }
  }, [draftCells, unit, isEditingInput, cellAreaKm2, cellAreaHa]);

  // Logarithmic slider conversion in [minSafeCells, maxCells]
  const logMin = Math.log(Math.max(2, minSafeCells));
  const logMax = Math.log(Math.max(minSafeCells + 1, maxCells));
  const logSpan = Math.max(1e-6, logMax - logMin);

  const cellsToSlider = (cells: number): number => {
    const clamped = Math.max(minSafeCells, Math.min(maxCells, cells));
    return Math.round(((Math.log(clamped) - logMin) / logSpan) * SLIDER_STEPS);
  };

  const sliderToCells = (pos: number): number => {
    const ratio = Math.max(0, Math.min(1, pos / SLIDER_STEPS));
    return Math.max(minSafeCells, Math.min(maxCells, Math.round(Math.exp(logMin + ratio * logSpan))));
  };

  const scheduleCommit = (cells: number, immediate = false) => {
    if (commitTimerRef.current !== null) {
      window.clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }
    const clamped = Math.max(2, Math.min(maxCells, Math.round(cells)));
    if (immediate) {
      if (clamped !== value) onCommit(clamped);
      return;
    }
    commitTimerRef.current = window.setTimeout(() => {
      if (clamped !== value) onCommit(clamped);
      commitTimerRef.current = null;
    }, 180);
  };

  const handleSliderChange = (pos: number) => {
    const nextCells = sliderToCells(pos);
    setDraftCells(nextCells);
    scheduleCommit(nextCells, false);
  };

  const handleSliderCommit = () => {
    setIsDragging(false);
    scheduleCommit(draftCells, true);
  };

  const handleNudge = (direction: -1 | 1) => {
    // Multiplicative ~12% step so large and small basins both tune smoothly
    const factor = direction > 0 ? 1.12 : 1 / 1.12;
    let next = Math.round(draftCells * factor);
    if (next === draftCells) next = draftCells + direction;
    const clamped = Math.max(minSafeCells, Math.min(maxCells, next));
    setDraftCells(clamped);
    scheduleCommit(clamped, true);
  };

  const handleApplyInput = () => {
    setIsEditingInput(false);
    const normalized = Number(inputText.replace(',', '.').trim());
    if (!Number.isFinite(normalized) || normalized <= 0) {
      setInputText(toDisplayValue(draftCells, unit));
      return;
    }
    let nextCells = normalized;
    if (unit === 'km2') nextCells = normalized / cellAreaKm2;
    else if (unit === 'ha') nextCells = normalized / cellAreaHa;
    const clamped = Math.max(2, Math.min(maxCells, Math.round(nextCells)));
    setDraftCells(clamped);
    scheduleCommit(clamped, true);
  };

  // Compute smart density presets from the exact worker curve
  const presets = useMemo(() => {
    const curve = summary.streamCurve;
    if (!curve || curve.length === 0) return [];
    const targets = [
      { id: 'main', label: 'Ana', branches: 15 },
      { id: 'mid', label: 'Orta', branches: 60 },
      { id: 'dense', label: 'Sık', branches: 180 },
      { id: 'detail', label: 'Detay', branches: 450 },
    ];
    const usedCells = new Set<number>();
    const result: Array<{ id: string; label: string; cells: number; branches: number }> = [];

    for (const target of targets) {
      let best: StreamCurvePoint | null = null;
      let bestDiff = Infinity;
      for (const pt of curve) {
        if (pt.thresholdCells < minSafeCells || pt.branchCount <= 0) continue;
        const d = Math.abs(Math.log(Math.max(1, pt.branchCount) / target.branches));
        if (d < bestDiff) {
          bestDiff = d;
          best = pt;
        }
      }
      if (!best) continue;
      // Avoid near-duplicate buttons on tiny DEMs
      const isDuplicate = [...usedCells].some(
        (existing) => Math.abs(Math.log(existing / best!.thresholdCells)) < 0.22
      );
      if (isDuplicate) continue;
      usedCells.add(best.thresholdCells);
      result.push({
        id: target.id,
        label: target.label,
        cells: best.thresholdCells,
        branches: best.branchCount,
      });
    }
    return result;
  }, [summary.streamCurve, minSafeCells]);

  // Mini log-log SVG curve showing branch distribution & current position
  const sparkline = useMemo(() => {
    const curve = (summary.streamCurve || []).filter(
      (p) => p.thresholdCells >= minSafeCells && p.thresholdCells <= maxCells && p.branchCount > 0
    );
    if (curve.length < 2) return null;

    const w = 240;
    const h = 34;
    const padX = 4;
    const padY = 4;
    const maxLogB = Math.log10(Math.max(10, ...curve.map((p) => p.branchCount)));

    const toX = (cells: number) => {
      const clamped = Math.max(minSafeCells, Math.min(maxCells, cells));
      return padX + ((Math.log(clamped) - logMin) / logSpan) * (w - padX * 2);
    };
    const toY = (branches: number) => {
      const norm = Math.log10(Math.max(1, branches)) / maxLogB;
      return h - padY - norm * (h - padY * 2);
    };

    const linePath = curve
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${toX(p.thresholdCells).toFixed(1)} ${toY(p.branchCount).toFixed(1)}`)
      .join(' ');
    const lastX = toX(curve[curve.length - 1].thresholdCells).toFixed(1);
    const firstX = toX(curve[0].thresholdCells).toFixed(1);
    const areaPath = `${linePath} L ${lastX} ${h - padY} L ${firstX} ${h - padY} Z`;

    const curX = toX(draftCells);
    const curEst = estimateBranchCount(summary.streamCurve, draftCells) ?? 1;
    const curY = toY(Math.max(1, curEst));

    return { w, h, linePath, areaPath, curX, curY };
  }, [summary.streamCurve, minSafeCells, maxCells, logMin, logSpan, draftCells]);

  const draftAreaKm2 = draftCells * cellAreaKm2;
  const estBranches = estimateBranchCount(summary.streamCurve, draftCells);
  const shownBranches = hasWatersheds ? mainCount + tribCount : rawStreamCount;
  const isPending = draftCells !== value;
  const belowSafeFloor = draftCells < minSafeCells;

  return (
    <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 space-y-2">
      {/* Header & Live Branch Readout */}
      <div className="flex items-start justify-between gap-2">
        <div>
          <span className="text-[11px] font-bold text-slate-900 block leading-tight">
            Dere Ağı Eşiği (Log)
          </span>
          <span className="text-[10px] font-mono tabular-nums text-slate-500">
            {draftCells.toLocaleString('tr-TR')} hcr · {formatAreaShort(draftAreaKm2)}
          </span>
        </div>
        <div className="text-right shrink-0">
          <div
            className={`text-[11px] font-mono tabular-nums font-bold leading-tight ${
              streamTruncated || belowSafeFloor ? 'text-amber-700' : 'text-cyan-800'
            }`}
          >
            {isPending && estBranches !== null
              ? `~${estBranches.toLocaleString('tr-TR')} kol`
              : hasWatersheds
                ? `${mainCount} ana + ${tribCount} yan`
                : `${shownBranches.toLocaleString('tr-TR')} kol`}
          </div>
          {!isPending && hasWatersheds && estBranches !== null && (
            <span className="text-[9px] font-mono tabular-nums text-slate-500">
              DEM geneli ~{estBranches.toLocaleString('tr-TR')} kol
            </span>
          )}
        </div>
      </div>

      {/* Density Presets */}
      {presets.length > 0 && (
        <div
          className="grid gap-1"
          style={{ gridTemplateColumns: `repeat(${presets.length}, minmax(0, 1fr))` }}
        >
          {presets.map((p) => {
            const isActive = Math.abs(Math.log(draftCells / p.cells)) < 0.14;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setDraftCells(p.cells);
                  scheduleCommit(p.cells, true);
                }}
                className={`py-1 px-1 rounded-lg border text-center cursor-pointer transition-colors ${
                  isActive
                    ? 'bg-cyan-700 text-white border-cyan-700'
                    : 'bg-white text-slate-700 border-slate-200 hover:border-cyan-400 hover:text-cyan-800'
                }`}
              >
                <div className="text-[10px] font-bold leading-tight">{p.label}</div>
                <div
                  className={`text-[9px] font-mono tabular-nums leading-tight ${
                    isActive ? 'text-cyan-100' : 'text-slate-500'
                  }`}
                >
                  ~{p.branches}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Mini Distribution Sparkline */}
      {sparkline && (
        <div className="bg-white border border-slate-200 rounded-lg px-1.5 py-1">
          <svg
            viewBox={`0 0 ${sparkline.w} ${sparkline.h}`}
            className="w-full h-8 overflow-visible"
            aria-label="Dere kol sayısı dağılım eğrisi"
          >
            <path d={sparkline.areaPath} fill="rgba(14, 116, 144, 0.12)" />
            <path
              d={sparkline.linePath}
              fill="none"
              stroke="#0e7490"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <line
              x1={sparkline.curX}
              x2={sparkline.curX}
              y1={2}
              y2={sparkline.h - 2}
              stroke="#0f172a"
              strokeWidth="1"
              strokeDasharray="2 2"
              opacity={0.45}
            />
            <circle
              cx={sparkline.curX}
              cy={sparkline.curY}
              r={3.2}
              fill="#0e7490"
              stroke="#ffffff"
              strokeWidth={1.2}
            />
          </svg>
        </div>
      )}

      {/* Logarithmic Slider + Fine Nudge Buttons */}
      <div className="space-y-1">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => handleNudge(-1)}
            disabled={draftCells <= minSafeCells}
            title="Eşiği %12 küçült (daha sık dere ağı)"
            className="w-6 h-6 shrink-0 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-40 flex items-center justify-center text-slate-700 cursor-pointer"
          >
            <Minus size={12} />
          </button>
          <input
            type="range"
            min={0}
            max={SLIDER_STEPS}
            step={1}
            value={cellsToSlider(draftCells)}
            onPointerDown={() => setIsDragging(true)}
            onMouseDown={() => setIsDragging(true)}
            onTouchStart={() => setIsDragging(true)}
            onChange={(e) => handleSliderChange(Number(e.target.value))}
            onPointerUp={handleSliderCommit}
            onMouseUp={handleSliderCommit}
            onTouchEnd={handleSliderCommit}
            onKeyUp={handleSliderCommit}
            className="flex-1 accent-cyan-700 cursor-pointer"
          />
          <button
            type="button"
            onClick={() => handleNudge(1)}
            disabled={draftCells >= maxCells}
            title="Eşiği %12 büyüt (sadece ana akarsular)"
            className="w-6 h-6 shrink-0 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-40 flex items-center justify-center text-slate-700 cursor-pointer"
          >
            <Plus size={12} />
          </button>
        </div>
        <div className="flex items-center justify-between text-[9px] font-mono tabular-nums text-slate-500">
          <span>Sık ({formatAreaShort(minSafeCells * cellAreaKm2)})</span>
          <span>Ana ({formatAreaShort(maxCells * cellAreaKm2)})</span>
        </div>
      </div>

      {/* Exact Numeric Input with Unit Switch */}
      <div className="flex items-center gap-1 pt-1 border-t border-slate-200">
        <div className="flex bg-white border border-slate-200 rounded-lg p-0.5 text-[9px] font-bold shrink-0">
          {(
            [
              { id: 'km2', label: 'km²' },
              { id: 'ha', label: 'ha' },
              { id: 'cells', label: 'hcr' },
            ] as Array<{ id: ThresholdUnit; label: string }>
          ).map((u) => (
            <button
              key={u.id}
              type="button"
              onClick={() => setUnit(u.id)}
              className={`px-1.5 py-0.5 rounded-md cursor-pointer transition-colors ${
                unit === u.id ? 'bg-cyan-700 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {u.label}
            </button>
          ))}
        </div>
        <input
          type="text"
          inputMode="decimal"
          value={inputText}
          onFocus={() => setIsEditingInput(true)}
          onChange={(e) => setInputText(e.target.value)}
          onBlur={handleApplyInput}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              (e.target as HTMLInputElement).blur();
            } else if (e.key === 'Escape') {
              setIsEditingInput(false);
              setInputText(toDisplayValue(draftCells, unit));
            }
          }}
          className="flex-1 min-w-0 bg-white border border-slate-300 rounded-lg px-2 py-1 text-[11px] font-mono tabular-nums font-bold text-slate-900 text-right focus:outline-none focus:border-cyan-600"
        />
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={handleApplyInput}
          className="px-2 py-1 bg-slate-800 hover:bg-slate-900 text-white rounded-lg text-[10px] font-bold cursor-pointer shrink-0"
        >
          Uygula
        </button>
      </div>

      {/* Safety / Truncation Banner */}
      {(streamTruncated || belowSafeFloor) && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-2 text-[10px] text-amber-900 space-y-1.5">
          <div className="flex items-start gap-1.5 leading-snug">
            <AlertTriangle size={12} className="text-amber-600 shrink-0 mt-0.5" />
            <span>
              {streamTruncated
                ? `Donmayı önlemek için en büyük ${shownBranches.toLocaleString('tr-TR')} / ${streamTotalFound.toLocaleString('tr-TR')} kol gösteriliyor.`
                : `Bu eşik güvenli alt sınırın altında (maks. ${maxStreamLimit.toLocaleString('tr-TR')} kol limiti uygulanır).`}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setDraftCells(minSafeCells);
              scheduleCommit(minSafeCells, true);
            }}
            className="w-full py-1 px-2 bg-amber-600 hover:bg-amber-700 text-white rounded-md font-bold text-[10px] cursor-pointer"
          >
            Güvenli Eşiğe Ayarla ({minSafeCells.toLocaleString('tr-TR')} hcr)
          </button>
        </div>
      )}
    </div>
  );
};

export default StreamThresholdControl;

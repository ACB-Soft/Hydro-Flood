import React from 'react';
import { AlertTriangle, FileWarning, ArrowRight } from 'lucide-react';
import type { CADDiagnosticPayload } from '../utils/cadParser';

interface CADDiagnosticCardProps {
  diagnostic: CADDiagnosticPayload | null;
  fallbackMessage: string | null;
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const CADDiagnosticCard: React.FC<CADDiagnosticCardProps> = ({
  diagnostic,
  fallbackMessage,
}) => {
  if (!diagnostic && !fallbackMessage) return null;

  if (!diagnostic) {
    return (
      <div className="text-[11px] p-2.5 rounded-xl border bg-rose-50 border-rose-200 text-rose-800 font-medium flex items-start gap-2 leading-snug">
        <AlertTriangle size={14} className="shrink-0 text-rose-600 mt-0.5" />
        <span>{fallbackMessage}</span>
      </div>
    );
  }

  const isV8 = diagnostic.code === 'DGN_V8_UNSUPPORTED';
  const ole2 = diagnostic.signature.ole2;

  return (
    <div
      className={`rounded-xl border p-2.5 space-y-2 text-[11px] leading-snug ${
        isV8
          ? 'bg-amber-50/90 border-amber-300 text-amber-950'
          : 'bg-rose-50 border-rose-200 text-rose-900'
      }`}
    >
      <div className="flex items-start gap-2">
        {isV8 ? (
          <FileWarning size={15} className="shrink-0 text-amber-700 mt-0.5" />
        ) : (
          <AlertTriangle size={15} className="shrink-0 text-rose-600 mt-0.5" />
        )}
        <div className="min-w-0 flex-1">
          <div className="font-bold text-xs">{diagnostic.title}</div>
          <div className="mt-0.5 text-[10px] font-mono tabular-nums opacity-85 truncate">
            {diagnostic.signature.label}
            {ole2 ? ` · ${formatFileSize(ole2.fileSizeBytes)}` : ''}
            {ole2 && ole2.modelStreamCount > 0 ? ` · ${ole2.modelStreamCount} model` : ''}
          </div>
        </div>
      </div>

      {ole2 && ole2.streamNames.length > 0 && (
        <div className="bg-white/75 border border-amber-200/80 rounded-lg px-2 py-1 text-[10px] font-mono text-slate-700 break-words">
          <span className="font-sans font-semibold text-slate-600">Konteyner Akışları: </span>
          {ole2.streamNames.slice(0, 5).join(', ')}
        </div>
      )}

      <p className="text-[10.5px] opacity-90">{diagnostic.summary}</p>

      {diagnostic.steps && diagnostic.steps.length > 0 && (
        <div className="bg-white/80 border border-amber-200/90 rounded-lg p-2 space-y-1">
          <div className="text-[10px] font-bold text-slate-800">
            Önerilen V7 DGN / DXF Dönüştürme Adımları:
          </div>
          <ol className="space-y-1 text-[10px] text-slate-700">
            {diagnostic.steps.map((step, i) => (
              <li key={i} className="flex items-start gap-1.5">
                <ArrowRight size={10} className="shrink-0 text-amber-700 mt-1" />
                <span>{step}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
};

export default CADDiagnosticCard;

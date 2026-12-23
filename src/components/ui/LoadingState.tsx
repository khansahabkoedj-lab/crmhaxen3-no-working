import React from 'react';
import { Loader2 } from 'lucide-react';

export function Spinner({ className = 'w-4 h-4' }: { className?: string }) {
  return <Loader2 className={`animate-spin ${className}`} aria-hidden="true" />;
}

export function TopLoadingBar({ active }: { active: boolean }) {
  if (!active) return null;
  return (
    <div
      className="h-0.5 w-full overflow-hidden bg-emerald-500/15 dark:bg-emerald-400/10"
      role="progressbar"
      aria-label="Loading"
    >
      <div className="h-full w-full bg-emerald-600 dark:bg-emerald-400 origin-left rp-progress-bar" />
    </div>
  );
}

export function WorkspaceSplashLoader({ label = 'Loading HAXEN CRM workspace...' }: { label?: string }) {
  return (
    <div className="min-h-[100dvh] bg-white dark:bg-slate-950 flex flex-col items-center justify-center p-6">
      <div className="flex flex-col items-center gap-4 max-w-xs w-full">
        <div className="flex items-center gap-2.5">
          <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
          <span className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-slate-50">
            HAXEN CRM
          </span>
        </div>
        <div className="w-48 h-1 rounded-full overflow-hidden bg-slate-100 dark:bg-slate-800">
          <div className="h-full w-full bg-emerald-600 dark:bg-emerald-400 rp-progress-bar" />
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400">{label}</p>
      </div>
    </div>
  );
}

export function SkeletonLine({ className = 'h-3 w-24' }: { className?: string }) {
  return <div className={`rp-skeleton rounded ${className}`} />;
}

export function SkeletonTableRows({
  rows = 6,
  cols = 6,
}: {
  rows?: number;
  cols?: number;
}) {
  return (
    <>
      {Array.from({ length: rows }).map((_, rIdx) => (
        <tr key={rIdx} className="border-b border-slate-100 dark:border-slate-800/70">
          {Array.from({ length: cols }).map((__, cIdx) => (
            <td key={cIdx} className="px-4 py-3.5">
              <div
                className={`rp-skeleton h-3.5 rounded ${
                  cIdx === 0 ? 'w-32' : cIdx === cols - 1 ? 'w-14 ml-auto' : 'w-20'
                }`}
              />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

export function SkeletonListRows({ rows = 5 }: { rows?: number }) {
  return (
    <div className="divide-y divide-slate-200/80 dark:divide-slate-800/80">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="px-5 py-4 flex items-center justify-between gap-4">
          <div className="space-y-2 flex-1">
            <div className="rp-skeleton h-3.5 w-44 rounded" />
            <div className="rp-skeleton h-2.5 w-64 max-w-full rounded" />
          </div>
          <div className="rp-skeleton h-3 w-20 rounded shrink-0" />
        </div>
      ))}
    </div>
  );
}

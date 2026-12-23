import React, { useEffect, useState } from 'react';
import { Play, XCircle } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { SkeletonTableRows, Spinner, TopLoadingBar } from '../ui/LoadingState';
import type { DashboardMetrics, FollowUpJob } from '../../types/crm';

export function AnalyticsView() {
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [followUps, setFollowUps] = useState<FollowUpJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function loadAll() {
    setLoading(true);
    try {
      const [m, f] = await Promise.all([
        apiFetch<DashboardMetrics>('/api/dashboard/metrics'),
        apiFetch<FollowUpJob[]>('/api/follow-ups'),
      ]);
      setMetrics(m);
      setFollowUps(f);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function handleRunDue() {
    setRunning(true);
    setNotice(null);
    try {
      const res = await apiFetch<{ followUpsProcessed: number; campaignsTriggered: number }>(
        '/api/follow-ups/run-due',
        { method: 'POST' }
      );
      setNotice(
        `Processed ${res.followUpsProcessed} due follow-ups and ${res.campaignsTriggered} scheduled campaigns.`
      );
      await loadAll();
    } finally {
      setRunning(false);
    }
  }

  async function handleCancelFollowUp(id: string) {
    setCancellingId(id);
    try {
      await apiFetch(`/api/follow-ups/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'cancelled' }),
      });
      await loadAll();
    } finally {
      setCancellingId(null);
    }
  }

  const funnelSteps = metrics
    ? [
        { label: 'Total Contacts', count: metrics.total_contacts },
        { label: 'Messages Sent', count: metrics.total_messages_sent },
        { label: 'Delivered', count: metrics.successfully_delivered },
        { label: 'Customer Replies', count: metrics.total_replies },
        { label: 'Interested Leads', count: metrics.interested_customers },
      ]
    : [];

  return (
    <div className="space-y-7">
      <TopLoadingBar active={loading && Boolean(metrics)} />

      {notice && (
        <div className="px-4 py-2.5 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs text-emerald-800 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {/* Conversion Funnel */}
      <div className="pb-7 border-b border-slate-200/80 dark:border-slate-800/80">
        <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-50">
          Conversion &amp; Engagement Funnel
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 mb-5">
          End-to-end progression from imported contacts to qualified software, web, and mobile leads
        </p>

        <div className="grid grid-cols-2 sm:grid-cols-5 border-t border-l border-slate-200/80 dark:border-slate-800/80">
          {loading && !metrics
            ? Array.from({ length: 5 }).map((_, i) => (
                <div
                  key={i}
                  className="p-4 border-r border-b border-slate-200/80 dark:border-slate-800/80 space-y-2"
                >
                  <div className="rp-skeleton h-3 w-20 rounded" />
                  <div className="rp-skeleton h-7 w-14 rounded" />
                </div>
              ))
            : funnelSteps.map((step) => (
                <div
                  key={step.label}
                  className="p-4 sm:p-5 border-r border-b border-slate-200/80 dark:border-slate-800/80 hover:bg-slate-50/70 dark:hover:bg-slate-900/40 transition-colors"
                >
                  <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    {step.label}
                  </div>
                  <div className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                    {step.count.toLocaleString()}
                  </div>
                </div>
              ))}
        </div>
      </div>

      {/* Automated Follow-Up Scheduler Queue */}
      <div>
        <div className="pb-4 border-b border-slate-200/80 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-50">
              Automated Follow-Up Queue
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Automatically cancels when customers reply, decline, or opt out. Respects 24-hour Meta messaging windows.
            </p>
          </div>
          <button
            type="button"
            disabled={running}
            onClick={() => void handleRunDue()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium disabled:opacity-60 transition-opacity"
          >
            {running ? <Spinner className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{running ? 'Checking...' : 'Run Due Jobs Now'}</span>
          </button>
        </div>

        <div className="max-h-[54vh] rp-scroll overflow-x-auto border-b border-slate-200/80 dark:border-slate-800/80">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 z-10 bg-slate-50/95 dark:bg-slate-900/95 backdrop-blur-xs text-slate-500 dark:text-slate-400 border-b border-slate-200/80 dark:border-slate-800/80">
              <tr>
                <th className="px-4 py-3 font-medium">Contact</th>
                <th className="px-4 py-3 font-medium">Attempt</th>
                <th className="px-4 py-3 font-medium">Scheduled For</th>
                <th className="px-4 py-3 font-medium">Message Preview</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
              {loading && followUps.length === 0 ? (
                <SkeletonTableRows rows={5} cols={6} />
              ) : followUps.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-slate-500 dark:text-slate-400">
                    No follow-up jobs scheduled yet. Follow-ups are scheduled automatically after campaign outreach.
                  </td>
                </tr>
              ) : (
                followUps.map((f) => (
                  <tr key={f.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-900/40 transition-colors">
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900 dark:text-slate-100">{f.contact_name}</div>
                      <div className="font-mono text-slate-500">{f.contact_phone}</div>
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {f.attempt_number} / {f.max_attempts}
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-slate-600 dark:text-slate-400">
                      {new Date(f.scheduled_for).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-slate-600 dark:text-slate-300 max-w-xs truncate">
                      {f.message_preview}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-700 dark:text-slate-300">
                      {f.status}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {f.status === 'scheduled' && (
                        <button
                          type="button"
                          disabled={cancellingId === f.id}
                          onClick={() => void handleCancelFollowUp(f.id)}
                          className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 hover:underline disabled:opacity-50"
                        >
                          {cancellingId === f.id ? (
                            <Spinner className="w-3.5 h-3.5" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5" />
                          )}
                          <span>Cancel</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import { ArrowUpRight, RefreshCw } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { SkeletonListRows, TopLoadingBar } from '../ui/LoadingState';
import type { ActivityLog, DashboardMetrics, NavSection, WhatsAppSettingsPublic } from '../../types/crm';

interface DashboardViewProps {
  whatsappSettings: WhatsAppSettingsPublic | null;
  onNavigate: (section: NavSection) => void;
}

export function DashboardView({ whatsappSettings, onNavigate }: DashboardViewProps) {
  const [days, setDays] = useState<number>(30);
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [loading, setLoading] = useState(true);

  async function loadData(selectedDays: number) {
    setLoading(true);
    try {
      const [m, l] = await Promise.all([
        apiFetch<DashboardMetrics>(`/api/dashboard/metrics?days=${selectedDays}`),
        apiFetch<ActivityLog[]>('/api/activity-logs'),
      ]);
      setMetrics(m);
      setLogs(l.slice(0, 8));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadData(days);
  }, [days]);

  const kpis = metrics
    ? [
        { label: 'Total Contacts', value: metrics.total_contacts },
        { label: 'Total Messages Sent', value: metrics.total_messages_sent },
        { label: 'Successfully Delivered', value: metrics.successfully_delivered, accent: 'text-emerald-600 dark:text-emerald-400' },
        { label: 'Failed Messages', value: metrics.failed_messages, accent: metrics.failed_messages > 0 ? 'text-red-600 dark:text-red-400' : undefined },
        { label: 'Total Replies', value: metrics.total_replies, accent: 'text-sky-600 dark:text-sky-400' },
        { label: 'Interested Customers', value: metrics.interested_customers, accent: 'text-emerald-600 dark:text-emerald-400' },
        { label: 'Not Interested', value: metrics.not_interested_customers },
        { label: 'Website Leads', value: metrics.website_leads },
        { label: 'App Dev Leads', value: metrics.app_development_leads },
        { label: 'Software Dev Leads', value: metrics.software_development_leads },
        { label: 'No Response', value: metrics.no_response },
        { label: 'Opted-Out Contacts', value: metrics.opted_out_contacts },
      ]
    : [];

  const maxSeriesVal = Math.max(
    1,
    ...(metrics?.daily_series.flatMap((d) => [d.sent, d.delivered, d.replies]) || [1])
  );

  return (
    <div className="space-y-7">
      <TopLoadingBar active={loading && Boolean(metrics)} />

      {whatsappSettings && whatsappSettings.connection_status !== 'connected' && (
        <div className="py-4 px-5 rounded-lg border-l-2 border-l-amber-500 border border-amber-200/80 dark:border-amber-900/60 bg-amber-50/50 dark:bg-amber-950/20 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Link Your WhatsApp Device via QR Code or 8-Digit Code
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
              Scan the live QR code or pair your phone number to activate automated n8n workflows, AI replies, and live inbox messaging.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('whatsapp')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium whitespace-nowrap shrink-0 transition-colors"
          >
            <span>Link WhatsApp Now</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-slate-200/80 dark:border-slate-800/80">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-50">
            Performance Overview
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Real-time CRM telemetry across contacts, Meta delivery statuses, and AI classifications
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <div className="inline-flex items-center p-0.5 rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/60">
            {[
              { label: '7D', value: 7 },
              { label: '30D', value: 30 },
              { label: '90D', value: 90 },
              { label: 'All', value: 0 },
            ].map((opt) => (
              <button
                key={opt.label}
                type="button"
                onClick={() => setDays(opt.value)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  days === opt.value
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-50 shadow-xs'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => void loadData(days)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200/80 dark:border-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/70 disabled:opacity-60 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* 12 Required CRM KPI Metrics — Clean hairline-divided grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 border-t border-l border-slate-200/80 dark:border-slate-800/80">
        {loading && !metrics
          ? Array.from({ length: 12 }).map((_, i) => (
              <div
                key={i}
                className="p-4 sm:p-5 border-r border-b border-slate-200/80 dark:border-slate-800/80 space-y-2.5"
              >
                <div className="rp-skeleton h-3 w-24 rounded" />
                <div className="rp-skeleton h-7 w-16 rounded" />
              </div>
            ))
          : kpis.map((item) => (
              <div
                key={item.label}
                className="p-4 sm:p-5 border-r border-b border-slate-200/80 dark:border-slate-800/80 hover:bg-slate-50/70 dark:hover:bg-slate-900/40 transition-colors"
              >
                <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
                  {item.label}
                </div>
                <div
                  className={`mt-2 font-mono text-2xl font-semibold tabular-nums ${
                    item.accent || 'text-slate-900 dark:text-slate-50'
                  }`}
                >
                  {item.value.toLocaleString()}
                </div>
              </div>
            ))}
      </div>

      {/* Chart + Classification Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 pt-2 pb-6 border-b border-slate-200/80 dark:border-slate-800/80">
        {/* Daily Volume Chart */}
        <div className="lg:col-span-2 lg:pr-8 lg:border-r border-slate-200/80 dark:border-slate-800/80">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
            <div>
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-50">
                Messaging &amp; Reply Volume
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Daily outbound messages, confirmed deliveries, and inbound customer replies
              </p>
            </div>
            <div className="flex items-center gap-3 text-xs text-slate-600 dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-xs bg-slate-300 dark:bg-slate-700" />
                Sent
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-xs bg-emerald-600" />
                Delivered
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-xs bg-sky-500" />
                Replies
              </span>
            </div>
          </div>

          {loading && !metrics ? (
            <div className="h-56 flex items-end gap-3 pt-4 border-b border-slate-200/80 dark:border-slate-800/80">
              {Array.from({ length: 10 }).map((_, i) => (
                <div key={i} className="flex-1 flex flex-col items-center gap-2 h-full justify-end">
                  <div
                    className="rp-skeleton w-full max-w-[34px] rounded-t"
                    style={{ height: `${30 + ((i * 19) % 60)}%` }}
                  />
                  <div className="rp-skeleton h-2.5 w-8 rounded mb-2" />
                </div>
              ))}
            </div>
          ) : (
            <div className="overflow-x-auto pb-1">
              <div className="h-56 min-w-[420px] flex items-end gap-2.5 pt-4 border-b border-slate-200/80 dark:border-slate-800/80">
                {(metrics?.daily_series || []).map((day) => (
                  <div key={day.date} className="flex-1 flex flex-col items-center gap-2 h-full justify-end">
                    <div className="w-full flex items-end justify-center gap-1 h-44">
                      <div
                        title={`Sent: ${day.sent}`}
                        style={{ height: `${Math.max(4, (day.sent / maxSeriesVal) * 100)}%` }}
                        className="w-2.5 rounded-t bg-slate-300 dark:bg-slate-700 transition-all duration-300"
                      />
                      <div
                        title={`Delivered: ${day.delivered}`}
                        style={{ height: `${Math.max(4, (day.delivered / maxSeriesVal) * 100)}%` }}
                        className="w-2.5 rounded-t bg-emerald-600 transition-all duration-300"
                      />
                      <div
                        title={`Replies: ${day.replies}`}
                        style={{ height: `${Math.max(4, (day.replies / maxSeriesVal) * 100)}%` }}
                        className="w-2.5 rounded-t bg-sky-500 transition-all duration-300"
                      />
                    </div>
                    <span className="font-mono text-[10px] tabular-nums text-slate-400 dark:text-slate-500 pb-2">
                      {day.date.slice(5)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Lead Classification Breakdown */}
        <div>
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-50">
            Response Classifications
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 mb-5">
            Automatic AI lead categorization
          </p>

          {loading && !metrics ? (
            <div className="space-y-4">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="space-y-1.5">
                  <div className="flex justify-between">
                    <div className="rp-skeleton h-3 w-28 rounded" />
                    <div className="rp-skeleton h-3 w-8 rounded" />
                  </div>
                  <div className="rp-skeleton h-1.5 w-full rounded-full" />
                </div>
              ))}
            </div>
          ) : (
            <div className="space-y-3">
              {(metrics?.classification_breakdown || []).map((item) => {
                const total = Math.max(1, metrics?.total_contacts || 1);
                const pct = Math.round((item.count / total) * 100);
                return (
                  <div key={item.category} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-700 dark:text-slate-300 truncate pr-2">
                        {item.category}
                      </span>
                      <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                        {item.count}
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800/80 overflow-hidden">
                      <div
                        style={{ width: `${pct}%` }}
                        className="h-full bg-emerald-600 dark:bg-emerald-500 rounded-full transition-all duration-300"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Recent Activity */}
      <div>
        <div className="pb-3 border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-50">
            Recent Automation &amp; Admin Activity
          </h3>
          <button
            type="button"
            onClick={() => onNavigate('contacts')}
            className="text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
          >
            Manage Contacts
          </button>
        </div>

        {loading && logs.length === 0 ? (
          <SkeletonListRows rows={5} />
        ) : logs.length === 0 ? (
          <div className="py-8 text-xs text-slate-500 dark:text-slate-400">
            No activity recorded yet.
          </div>
        ) : (
          <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
            {logs.map((log) => (
              <div
                key={log.id}
                className="py-3 flex items-center justify-between gap-4 text-xs hover:bg-slate-50/60 dark:hover:bg-slate-900/30 px-2 -mx-2 rounded-md transition-colors"
              >
                <div className="min-w-0">
                  <span className="font-medium text-slate-900 dark:text-slate-100">
                    {log.action}
                  </span>
                  <div className="text-slate-500 dark:text-slate-400 mt-0.5">
                    {log.actor_name} · {log.entity_type}
                  </div>
                </div>
                <span className="font-mono text-[11px] tabular-nums text-slate-400 dark:text-slate-500 shrink-0">
                  {new Date(log.created_at).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

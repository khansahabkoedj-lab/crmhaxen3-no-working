import React, { useEffect, useState } from 'react';
import { Copy, Download, UserPlus, CheckCircle2, Database } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { SkeletonListRows, Spinner, TopLoadingBar } from '../ui/LoadingState';
import type { ActivityLog, StaffProfile } from '../../types/crm';

interface SettingsViewProps {
  dark: boolean;
  onToggleDark: () => void;
}

export function SettingsView({ dark, onToggleDark }: SettingsViewProps) {
  const [profiles, setProfiles] = useState<StaffProfile[]>([]);
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [addingAgent, setAddingAgent] = useState(false);
  const [supaStatus, setSupaStatus] = useState<{
    supabase_url: string;
    url_configured: boolean;
    publishable_key_configured: boolean;
    service_role_configured: boolean;
    supabase_connected: boolean;
    schema_ready: boolean;
    status_message: string;
    gemini_configured: boolean;
    migration_sql: string;
  } | null>(null);

  const [agentName, setAgentName] = useState('');
  const [agentEmail, setAgentEmail] = useState('');
  const [agentRole, setAgentRole] = useState<'agent' | 'supervisor' | 'admin'>('agent');
  const [copiedSql, setCopiedSql] = useState(false);
  const [checkingSupa, setCheckingSupa] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function loadAll() {
    setLoading(true);
    try {
      setError(null);
      const [p, l, s] = await Promise.all([
        apiFetch<StaffProfile[]>('/api/profiles'),
        apiFetch<ActivityLog[]>('/api/activity-logs'),
        apiFetch<NonNullable<typeof supaStatus>>('/api/system/supabase-status'),
      ]);
      setProfiles(p);
      setLogs(l.slice(0, 20));
      setSupaStatus(s);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load settings.');
    } finally {
      setLoading(false);
    }
  }

  async function recheckSupabase() {
    setCheckingSupa(true);
    setError(null);
    try {
      const s = await apiFetch<NonNullable<typeof supaStatus>>('/api/system/supabase-status');
      setSupaStatus(s);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify Supabase connection.');
    } finally {
      setCheckingSupa(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function handleAddAgent(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setAddingAgent(true);
    try {
      await apiFetch('/api/profiles', {
        method: 'POST',
        body: JSON.stringify({ full_name: agentName, email: agentEmail, role: agentRole }),
      });
      setAgentName('');
      setAgentEmail('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add team member.');
    } finally {
      setAddingAgent(false);
    }
  }

  function copySql() {
    if (!supaStatus?.migration_sql) return;
    void navigator.clipboard.writeText(supaStatus.migration_sql);
    setCopiedSql(true);
    setTimeout(() => setCopiedSql(false), 2000);
  }

  function downloadSql() {
    if (!supaStatus?.migration_sql) return;
    const blob = new Blob([supaStatus.migration_sql], { type: 'text/sql;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = '001_initial_schema.sql';
    a.click();
    URL.revokeObjectURL(url);
  }

  const inputClass =
    'px-3 py-2 text-xs rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/60 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 transition-colors';

  return (
    <div className="space-y-7">
      <TopLoadingBar active={loading && Boolean(supaStatus)} />

      {error && (
        <div className="px-4 py-2.5 rounded-lg border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {/* Appearance & Team */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 pb-7 border-b border-slate-200/80 dark:border-slate-800/80">
        <div className="lg:pr-8 lg:border-r border-slate-200/80 dark:border-slate-800/80 space-y-5">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-50">
            Appearance &amp; Workspace Preferences
          </h2>

          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                Interface Color Theme
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Switch between clean white and dark slate dashboard interfaces
              </div>
            </div>
            <button
              type="button"
              onClick={onToggleDark}
              className="px-3.5 py-2 rounded-lg border border-slate-200/80 dark:border-slate-700 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/70 transition-colors whitespace-nowrap"
            >
              {dark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            </button>
          </div>

          <div className="pt-5 border-t border-slate-200/70 dark:border-slate-800/70 space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-medium text-slate-900 dark:text-slate-100">
                Backend Infrastructure Status
              </span>
              <button
                type="button"
                disabled={checkingSupa}
                onClick={() => void recheckSupabase()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-200/80 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/70 disabled:opacity-60 transition-colors"
              >
                {checkingSupa && <Spinner className="w-3 h-3" />}
                <span>{checkingSupa ? 'Checking...' : 'Test Supabase Connection'}</span>
              </button>
            </div>

            {loading && !supaStatus ? (
              <div className="space-y-2.5 pt-2">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="flex justify-between">
                    <div className="rp-skeleton h-3 w-32 rounded" />
                    <div className="rp-skeleton h-3 w-40 rounded" />
                  </div>
                ))}
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between text-slate-600 dark:text-slate-400">
                  <span>Supabase Project</span>
                  <span className="font-mono text-right truncate max-w-[260px]">
                    {supaStatus?.supabase_url || 'Not set'}
                  </span>
                </div>
                <div className="flex items-center justify-between text-slate-600 dark:text-slate-400">
                  <span>Publishable Key / Service Role</span>
                  <span className="font-mono">
                    {supaStatus?.publishable_key_configured ? 'Publishable Set' : 'Missing'} ·{' '}
                    {supaStatus?.service_role_configured ? 'Service Role Set' : 'Service Role Missing'}
                  </span>
                </div>
                <div className="flex items-center justify-between text-slate-600 dark:text-slate-400">
                  <span>Database Schema (14 Tables)</span>
                  <span className="font-mono">
                    {supaStatus?.schema_ready ? 'Ready' : 'Migration Pending'}
                  </span>
                </div>
                {supaStatus?.status_message && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 pt-1">
                    {supaStatus.status_message}
                  </p>
                )}
                <div className="flex items-center justify-between text-slate-600 dark:text-slate-400 pt-1">
                  <span>Server-Side Gemini AI Engine</span>
                  <span className="font-mono">
                    {supaStatus?.gemini_configured ? 'Configured' : 'Set GEMINI_API_KEY in Secrets'}
                  </span>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Human Agents Directory */}
        <div className="space-y-4">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-50">
            Team &amp; Escalation Agents
          </h2>
          <form onSubmit={handleAddAgent} className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <input
              type="text"
              required
              placeholder="Full Name"
              value={agentName}
              onChange={(e) => setAgentName(e.target.value)}
              className={inputClass}
            />
            <input
              type="email"
              required
              placeholder="Email"
              value={agentEmail}
              onChange={(e) => setAgentEmail(e.target.value)}
              className={inputClass}
            />
            <select
              value={agentRole}
              onChange={(e) => setAgentRole(e.target.value as 'agent' | 'supervisor' | 'admin')}
              className={inputClass}
            >
              <option value="agent">Agent</option>
              <option value="supervisor">Supervisor</option>
              <option value="admin">Admin</option>
            </select>
            <button
              type="submit"
              disabled={addingAgent}
              className="inline-flex items-center justify-center gap-1 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-medium transition-colors"
            >
              {addingAgent ? <Spinner className="w-3.5 h-3.5" /> : <UserPlus className="w-3.5 h-3.5" />}
              <span>{addingAgent ? 'Adding...' : 'Add'}</span>
            </button>
          </form>

          {loading && profiles.length === 0 ? (
            <SkeletonListRows rows={3} />
          ) : (
            <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
              {profiles.map((p) => (
                <div key={p.id} className="py-2.5 flex items-center justify-between text-xs">
                  <div>
                    <div className="font-medium text-slate-900 dark:text-slate-100">{p.full_name}</div>
                    <div className="text-slate-500">{p.email}</div>
                  </div>
                  <span className="font-mono uppercase text-[11px] text-slate-500">{p.role}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Supabase SQL Migration */}
      <div className="pb-7 border-b border-slate-200/80 dark:border-slate-800/80 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Database className="w-4 h-4 text-emerald-600 shrink-0" />
            <div>
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-50">
                Supabase PostgreSQL Migration (14 Tables + RLS + Storage)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Run this migration in your Supabase SQL Editor and set SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY in environment secrets for 24/7 cloud persistence.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={copySql}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200/80 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/70 transition-colors"
            >
              {copiedSql ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copiedSql ? 'Copied' : 'Copy SQL'}</span>
            </button>
            <button
              type="button"
              onClick={downloadSql}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium hover:opacity-90 transition-opacity"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download .sql</span>
            </button>
          </div>
        </div>

        <pre className="max-h-56 rp-scroll overflow-x-auto p-4 rounded-lg bg-slate-950 text-slate-200 text-[11px] font-mono leading-relaxed border border-slate-800">
          {supaStatus?.migration_sql || '-- Loading migration...'}
        </pre>
      </div>

      {/* Audit Logs */}
      <div>
        <div className="pb-3 border-b border-slate-200/80 dark:border-slate-800/80">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-50">
            Security &amp; Automation Audit Log
          </h3>
        </div>
        {loading && logs.length === 0 ? (
          <SkeletonListRows rows={5} />
        ) : (
          <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70 max-h-72 rp-scroll">
            {logs.map((l) => (
              <div
                key={l.id}
                className="py-3 flex items-center justify-between gap-4 text-xs hover:bg-slate-50/60 dark:hover:bg-slate-900/30 px-2 -mx-2 rounded-md transition-colors"
              >
                <div>
                  <span className="font-medium text-slate-900 dark:text-slate-100">{l.action}</span>
                  <span className="text-slate-500 ml-2">by {l.actor_name}</span>
                </div>
                <span className="font-mono text-[11px] tabular-nums text-slate-400 shrink-0">
                  {new Date(l.created_at).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

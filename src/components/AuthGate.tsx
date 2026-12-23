import React, { useState } from 'react';
import { Lock, ShieldCheck, ArrowRight, Sun, Moon } from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api';
import { Spinner } from './ui/LoadingState';
import type { StaffProfile } from '../types/crm';

interface AuthGateProps {
  authStatus: {
    configured: boolean;
    usesEnvPasscode: boolean;
    authProvider?: 'supabase' | 'local';
    supabaseConnected?: boolean;
    serviceRoleConfigured?: boolean;
    adminEmail: string | null;
  };
  sessionNotice?: string | null;
  dark: boolean;
  onToggleDark: () => void;
  onAuthenticated: (user: StaffProfile) => void;
}

export function AuthGate({
  authStatus,
  sessionNotice,
  dark,
  onToggleDark,
  onAuthenticated,
}: AuthGateProps) {
  const isSupabase = authStatus.authProvider === 'supabase';
  const defaultClaim =
    !authStatus.configured && !(isSupabase && authStatus.serviceRoleConfigured === false);

  const [mode, setMode] = useState<'login' | 'claim'>(defaultClaim ? 'claim' : 'login');
  const [email, setEmail] = useState(authStatus.adminEmail || '');
  const [fullName, setFullName] = useState('Administrator');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isClaimFlow = mode === 'claim';

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const endpoint = isClaimFlow ? '/api/auth/setup' : '/api/auth/login';
      const payload = isClaimFlow
        ? { email, full_name: fullName, password }
        : { email, password };

      const res = await apiFetch<{ token: string; user: StaffProfile }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-[100dvh] bg-white dark:bg-slate-950 flex flex-col justify-between px-6 py-5">
      <div className="flex items-center justify-between max-w-5xl w-full mx-auto pb-4 border-b border-slate-200/80 dark:border-slate-800/80">
        <div className="flex items-center gap-2.5">
          <span className="w-2 h-2 rounded-full bg-emerald-500" />
          <span className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-slate-50">
            HAXEN CRM
          </span>
        </div>
        <button
          type="button"
          onClick={onToggleDark}
          className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200/80 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors"
        >
          {dark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          <span>{dark ? 'Light' : 'Dark'}</span>
        </button>
      </div>

      <div className="w-full max-w-sm mx-auto py-10">
        <div className="flex items-center gap-3 mb-7">
          <div className="w-9 h-9 rounded-lg bg-emerald-600/10 text-emerald-700 dark:text-emerald-400 flex items-center justify-center shrink-0">
            {isClaimFlow ? <ShieldCheck className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
          </div>
          <div>
            <h1 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-50">
              {isClaimFlow ? 'Create Supabase Admin' : 'Admin Sign In'}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {isSupabase
                ? isClaimFlow
                  ? 'Registers first admin user in Supabase Auth & profiles'
                  : 'Connected to Supabase Auth & PostgreSQL'
                : authStatus.usesEnvPasscode
                  ? 'Environment passcode protection active'
                  : 'WhatsApp Cloud API CRM Console'}
            </p>
          </div>
        </div>

        {isSupabase && authStatus.serviceRoleConfigured === false && (
          <div className="mb-4 px-3.5 py-2.5 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300 leading-relaxed">
            Supabase Auth is active. Add <span className="font-mono">SUPABASE_SERVICE_ROLE_KEY</span> in
            environment secrets for full PostgreSQL database sync.
          </div>
        )}

        {sessionNotice && !error && (
          <div className="mb-4 px-3.5 py-2.5 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300">
            {sessionNotice}
          </div>
        )}

        {error && (
          <div className="mb-4 px-3.5 py-2.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {isClaimFlow && (
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Administrator Name
              </label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/60 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 transition-colors"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Administrator Email
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@company.com"
              className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/60 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 transition-colors"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              {authStatus.usesEnvPasscode && !isSupabase ? 'Admin Passcode' : 'Password'}
            </label>
            <input
              type="password"
              required
              minLength={isClaimFlow ? 8 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={isClaimFlow ? 'Minimum 8 characters' : 'Enter your Supabase password'}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/60 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 transition-colors"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-medium transition-colors"
          >
            {loading ? (
              <>
                <Spinner className="w-4 h-4" />
                <span>Authenticating...</span>
              </>
            ) : (
              <>
                <span>{isClaimFlow ? 'Create Admin & Continue' : 'Sign In'}</span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </form>

        {!authStatus.configured && isSupabase && (
          <div className="mt-5 pt-5 border-t border-slate-200/80 dark:border-slate-800/80 text-center">
            <button
              type="button"
              onClick={() => {
                setError(null);
                setMode((m) => (m === 'claim' ? 'login' : 'claim'));
              }}
              className="text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
            >
              {isClaimFlow
                ? 'Already created your user in Supabase Auth? Sign in instead'
                : 'Need to create your first admin user? Set up admin'}
            </button>
          </div>
        )}
      </div>

      <p className="text-center text-[11px] text-slate-400 dark:text-slate-500 pt-4 border-t border-slate-200/80 dark:border-slate-800/80 max-w-5xl w-full mx-auto">
        Official Meta WhatsApp Cloud API · Gemini Interactions Engine · Supabase PostgreSQL
      </p>
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Send,
  QrCode,
  Smartphone,
  RefreshCw,
  LogOut,
  ShieldCheck,
  AlertCircle,
  Wifi,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { Spinner, TopLoadingBar } from '../ui/LoadingState';

interface BaileysStatus {
  status: 'disconnected' | 'connecting' | 'qr' | 'open';
  connected: boolean;
  qrDataUrl: string | null;
  pairingCode: string | null;
  phoneNumber: string | null;
  userName: string | null;
  lastError: string | null;
  updatedAt: string;
}

interface WhatsAppIntegrationViewProps {
  onSettingsUpdated: () => void;
}

export function WhatsAppIntegrationView({ onSettingsUpdated }: WhatsAppIntegrationViewProps) {
  const [session, setSession] = useState<BaileysStatus | null>(null);
  const [linkMode, setLinkMode] = useState<'qr' | 'pairing'>('qr');
  const [pairingPhone, setPairingPhone] = useState('');
  const [requestingCode, setRequestingCode] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  const [testPhone, setTestPhone] = useState('');
  const [testBody, setTestBody] = useState(
    'Assalam-o-Alaikum! This is a live test message from HAXEN CRM via your linked WhatsApp device.'
  );
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  async function fetchStatus(notifyParent = false) {
    try {
      const data = await apiFetch<BaileysStatus>('/api/status');
      setSession((prev) => {
        if (prev && prev.connected !== data.connected) {
          onSettingsUpdated();
        }
        return data;
      });
      if (notifyParent) onSettingsUpdated();
    } catch {
      // Ignore transient poll errors
    }
  }

  useEffect(() => {
    void fetchStatus(false);
    const timer = setInterval(() => {
      void fetchStatus(false);
    }, 2500);
    return () => clearInterval(timer);
  }, []);

  async function handleResetQr() {
    setResetting(true);
    setFeedback(null);
    try {
      const next = await apiFetch<BaileysStatus>('/api/reset-qr', { method: 'POST' });
      setSession(next);
      onSettingsUpdated();
      setFeedback({
        type: 'ok',
        text: 'Session cleared. Generating a fresh WhatsApp QR code...',
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to reset WhatsApp QR session.',
      });
    } finally {
      setResetting(false);
    }
  }

  async function handleDisconnect() {
    setDisconnecting(true);
    setFeedback(null);
    try {
      const next = await apiFetch<BaileysStatus>('/api/whatsapp/disconnect', { method: 'POST' });
      setSession(next);
      onSettingsUpdated();
      setFeedback({
        type: 'ok',
        text: 'WhatsApp device unlinked and local auth_info session removed.',
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to unlink device.',
      });
    } finally {
      setDisconnecting(false);
    }
  }

  async function handleRequestPairingCode(e: React.FormEvent) {
    e.preventDefault();
    setRequestingCode(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ ok: boolean; pairingCode?: string; error?: string }>(
        '/api/whatsapp/pairing-code',
        {
          method: 'POST',
          body: JSON.stringify({ phone: pairingPhone.trim() }),
        }
      );
      if (res.ok && res.pairingCode) {
        await fetchStatus(false);
        setFeedback({
          type: 'ok',
          text: `8-digit pairing code generated: ${res.pairingCode}. Enter it in WhatsApp → Linked Devices → Link with phone number.`,
        });
      } else {
        setFeedback({ type: 'err', text: res.error || 'Could not generate pairing code.' });
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to request pairing code.',
      });
    } finally {
      setRequestingCode(false);
    }
  }

  async function handleSendTest(e: React.FormEvent) {
    e.preventDefault();
    setTesting(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ ok: boolean; meta_message_id?: string; error?: string }>(
        '/api/whatsapp/test-message',
        {
          method: 'POST',
          body: JSON.stringify({ to_phone: testPhone.trim(), message: testBody.trim() }),
        }
      );
      setFeedback({
        type: 'ok',
        text: `Test WhatsApp message sent directly from your linked device (ID: ${res.meta_message_id || 'sent'}).`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to send test message.',
      });
    } finally {
      setTesting(false);
    }
  }

  function copyPairingCode() {
    if (!session?.pairingCode) return;
    void navigator.clipboard.writeText(session.pairingCode);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2000);
  }

  const inputClass =
    'w-full px-3.5 py-2 text-sm rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/60 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 transition-colors';

  return (
    <div className="space-y-7">
      <TopLoadingBar active={!session || resetting || disconnecting || requestingCode} />

      {/* Top Live Status Header */}
      <div className="pb-6 border-b border-slate-200/80 dark:border-slate-800/80 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div
            className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
              session?.connected
                ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                : 'bg-amber-500/12 text-amber-600 dark:text-amber-400'
            }`}
          >
            {session?.connected ? (
              <CheckCircle2 className="w-5 h-5" />
            ) : (
              <QrCode className="w-5 h-5" />
            )}
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-50">
                {session?.connected
                  ? `Linked: ${session.phoneNumber || 'WhatsApp Device'}`
                  : 'Link Your WhatsApp Number (QR / 8-Digit Code)'}
              </h2>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold border ${
                  session?.connected
                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/30'
                    : session?.status === 'qr'
                      ? 'bg-sky-500/12 text-sky-700 dark:text-sky-400 border-sky-500/30'
                      : 'bg-amber-500/12 text-amber-700 dark:text-amber-400 border-amber-500/30'
                }`}
              >
                {session?.connected
                  ? 'CONNECTED'
                  : session?.status === 'qr'
                    ? 'AWAITING SCAN'
                    : session?.status === 'connecting'
                      ? 'CONNECTING...'
                      : 'DISCONNECTED'}
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Direct WhatsApp Web Multi-Device engine — no Meta Cloud API required. Session keys persist in{' '}
              <code className="font-mono text-[11px]">auth_info/</code> with automatic reconnect.
            </p>
            {session?.lastError && (
              <p className="text-xs text-amber-700 dark:text-amber-400 mt-1.5 flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{session.lastError}</span>
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={resetting}
            onClick={() => void handleResetQr()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200/90 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            {resetting ? <Spinner className="w-3.5 h-3.5" /> : <RefreshCw className="w-3.5 h-3.5" />}
            <span>{session?.connected ? 'Reset & Switch Number' : 'Refresh / Reset QR'}</span>
          </button>

          {session?.connected && (
            <button
              type="button"
              disabled={disconnecting}
              onClick={() => void handleDisconnect()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-red-200 dark:border-red-900 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-medium transition-colors"
            >
              {disconnecting ? <Spinner className="w-3.5 h-3.5" /> : <LogOut className="w-3.5 h-3.5" />}
              <span>Unlink Device</span>
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          className={`px-4 py-2.5 rounded-lg border text-xs ${
            feedback.type === 'ok'
              ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
              : 'border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 text-red-700 dark:text-red-300'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Left & Center: QR / Pairing / Active Session */}
        <div className="lg:col-span-2 lg:pr-8 lg:border-r border-slate-200/80 dark:border-slate-800/80 space-y-6">
          {session?.connected ? (
            <div className="p-6 rounded-2xl border border-emerald-500/30 bg-emerald-500/5 dark:bg-emerald-500/8 space-y-5">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                  <Wifi className="w-6 h-6" />
                </div>
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-50">
                    WhatsApp Session Active &amp; Synced
                  </div>
                  <div className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                    Incoming messages automatically trigger HAXEN n8n Workflows, AI Agent Replies, and Live Inbox.
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 border-t border-emerald-500/20 text-xs">
                <div>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 block">
                    Linked Phone Number
                  </span>
                  <span className="font-mono text-sm font-semibold text-slate-900 dark:text-slate-100 mt-0.5 block">
                    {session.phoneNumber || 'Active Session'}
                  </span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 block">
                    WhatsApp Profile
                  </span>
                  <span className="font-semibold text-slate-900 dark:text-slate-100 mt-0.5 block">
                    {session.userName || 'Linked Device'}
                  </span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 block">
                    Session Recovery
                  </span>
                  <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium mt-0.5">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>Auto-Reconnect Active</span>
                  </span>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Mode Switcher */}
              <div className="inline-flex p-1 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/60">
                <button
                  type="button"
                  onClick={() => setLinkMode('qr')}
                  className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium transition-colors ${
                    linkMode === 'qr'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-50 shadow-sm'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <QrCode className="w-3.5 h-3.5" />
                  <span>Scan QR Code</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLinkMode('pairing')}
                  className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium transition-colors ${
                    linkMode === 'pairing'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-50 shadow-sm'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>8-Digit Pairing Code</span>
                </button>
              </div>

              {linkMode === 'qr' ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-center">
                  <div className="p-5 rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col items-center justify-center min-h-[296px]">
                    {session?.qrDataUrl ? (
                      <>
                        <div className="p-3 rounded-xl bg-white shadow-sm border border-slate-100">
                          <img
                            src={session.qrDataUrl}
                            alt="WhatsApp Link QR Code"
                            className="w-56 h-56 object-contain"
                          />
                        </div>
                        <span className="mt-3 text-[11px] font-mono text-slate-400">
                          Auto-refreshes live · Scan from WhatsApp
                        </span>
                      </>
                    ) : (
                      <div className="flex flex-col items-center gap-3 text-center px-4">
                        <Spinner className="w-7 h-7 text-emerald-600" />
                        <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                          Generating Live WhatsApp QR Code...
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleResetQr()}
                          className="text-xs text-emerald-600 dark:text-emerald-400 font-medium hover:underline"
                        >
                          Click here if QR does not appear
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="space-y-3 text-xs text-slate-600 dark:text-slate-400">
                    <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-50">
                      How to Link Your Phone
                    </h3>
                    <ol className="space-y-2.5 list-decimal list-inside leading-relaxed">
                      <li>
                        Open <strong className="text-slate-900 dark:text-slate-100">WhatsApp</strong> on your mobile phone.
                      </li>
                      <li>
                        Tap <strong className="text-slate-900 dark:text-slate-100">Menu (⋮)</strong> or{' '}
                        <strong className="text-slate-900 dark:text-slate-100">Settings</strong> →{' '}
                        <strong className="text-slate-900 dark:text-slate-100">Linked Devices</strong>.
                      </li>
                      <li>
                        Tap <strong className="text-slate-900 dark:text-slate-100">Link a Device</strong> and point your camera at this QR code.
                      </li>
                      <li>
                        Once linked, your CRM Workflows, AI Replies, and Inbox go live immediately.
                      </li>
                    </ol>
                  </div>
                </div>
              ) : (
                <div className="space-y-4 max-w-md">
                  <form onSubmit={handleRequestPairingCode} className="space-y-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        WhatsApp Phone Number (without +)
                      </label>
                      <input
                        type="text"
                        required
                        value={pairingPhone}
                        onChange={(e) => setPairingPhone(e.target.value)}
                        placeholder="e.g. 923298130267"
                        className={`${inputClass} font-mono`}
                      />
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                        Include country code without &ldquo;+&rdquo; or spaces (Pakistan example: 923001234567).
                      </p>
                    </div>
                    <button
                      type="submit"
                      disabled={requestingCode}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-medium transition-colors"
                    >
                      {requestingCode ? <Spinner className="w-3.5 h-3.5" /> : <Smartphone className="w-3.5 h-3.5" />}
                      <span>{requestingCode ? 'Generating Code...' : 'Generate 8-Digit Pairing Code'}</span>
                    </button>
                  </form>

                  {session?.pairingCode && (
                    <div className="p-4 rounded-xl border border-emerald-500/35 bg-emerald-500/8 flex items-center justify-between gap-3">
                      <div>
                        <div className="text-[10px] font-mono uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                          Your 8-Digit Link Code
                        </div>
                        <div className="font-mono text-2xl font-bold tracking-[0.2em] text-slate-900 dark:text-slate-50 mt-1">
                          {session.pairingCode}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={copyPairingCode}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        <span>{copiedCode ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right: Send Test Message Panel */}
        <form onSubmit={handleSendTest} className="space-y-4 h-fit">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-50">
              Send Test WhatsApp Message
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Verify live outbound delivery directly through your linked WhatsApp device.
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Recipient Number (E.164)
            </label>
            <input
              type="text"
              required
              value={testPhone}
              onChange={(e) => setTestPhone(e.target.value)}
              placeholder="+923001234567"
              className={`${inputClass} font-mono`}
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Message Text
            </label>
            <textarea
              rows={4}
              required
              value={testBody}
              onChange={(e) => setTestBody(e.target.value)}
              className={inputClass}
            />
          </div>

          <button
            type="submit"
            disabled={testing || !session?.connected}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-medium transition-colors"
          >
            {testing ? <Spinner className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />}
            <span>
              {!session?.connected
                ? 'Link WhatsApp First to Test'
                : testing
                  ? 'Sending...'
                  : 'Send Test Message'}
            </span>
          </button>
        </form>
      </div>
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import { Sparkles, Check, Rocket, Calendar, Eye } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { SkeletonTableRows, Spinner, TopLoadingBar } from '../ui/LoadingState';
import type { Campaign, CampaignContactItem, Contact, MediaFile } from '../../types/crm';

export function CampaignsView() {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [mediaFiles, setMediaFiles] = useState<MediaFile[]>([]);
  const [loading, setLoading] = useState(true);

  // Builder state
  const [name, setName] = useState('Q1 Service Outreach');
  const [objective, setObjective] = useState('Qualify leads for web, mobile, or custom software projects');
  const [prompt, setPrompt] = useState(
    'Contact these customers and ask whether they need a website, mobile application, or custom software.'
  );
  const [messageType, setMessageType] = useState<'text' | 'voice' | 'template'>('text');
  const [mediaFileId, setMediaFileId] = useState<string>('');
  const [templateName, setTemplateName] = useState('');
  const [maxContacts, setMaxContacts] = useState(50);
  const [scheduledAt, setScheduledAt] = useState('');
  const [aiInstructions, setAiInstructions] = useState('Keep tone warm, concise, and professional.');

  const [generating, setGenerating] = useState(false);
  const [savingCampaign, setSavingCampaign] = useState(false);
  const [busyCampaignId, setBusyCampaignId] = useState<string | null>(null);
  const [draftPreview, setDraftPreview] = useState<{
    recommended_message_type: string;
    campaign_summary: string;
    compliance_notes: string;
    target_contacts: Contact[];
    drafts: Array<{ contact_id: string; message: string }>;
  } | null>(null);

  const [selectedCampaignDetail, setSelectedCampaignDetail] = useState<{
    campaign: Campaign;
    contacts: CampaignContactItem[];
  } | null>(null);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadAll() {
    setLoading(true);
    try {
      const [c, m] = await Promise.all([
        apiFetch<Campaign[]>('/api/campaigns'),
        apiFetch<MediaFile[]>('/api/media'),
      ]);
      setCampaigns(c);
      setMediaFiles(m);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function handleGenerateDrafts(e: React.FormEvent) {
    e.preventDefault();
    setGenerating(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<NonNullable<typeof draftPreview>>('/api/campaigns/draft', {
        method: 'POST',
        body: JSON.stringify({
          natural_language_prompt: prompt,
          objective,
          ai_instructions: aiInstructions,
          max_contacts: maxContacts,
        }),
      });
      setDraftPreview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate campaign drafts.');
    } finally {
      setGenerating(false);
    }
  }

  async function handleSaveCampaign(approveNow: boolean) {
    if (!draftPreview) return;
    setError(null);
    setSavingCampaign(true);
    try {
      const created = await apiFetch<Campaign>('/api/campaigns', {
        method: 'POST',
        body: JSON.stringify({
          name,
          objective,
          natural_language_prompt: prompt,
          message_type: messageType,
          media_file_id: messageType === 'voice' && mediaFileId ? mediaFileId : null,
          template_name: templateName,
          ai_instructions: aiInstructions,
          max_contacts: maxContacts,
          scheduled_at: scheduledAt ? new Date(scheduledAt).toISOString() : null,
          approve_now: approveNow,
          drafts: draftPreview.drafts.map((d) => ({
            contact_id: d.contact_id,
            generated_message: d.message,
          })),
        }),
      });
      setDraftPreview(null);
      setNotice(`Campaign "${created.name}" saved (${created.approval_status}).`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save campaign.');
    } finally {
      setSavingCampaign(false);
    }
  }

  async function handleApprove(id: string) {
    setError(null);
    setBusyCampaignId(id);
    try {
      await apiFetch(`/api/campaigns/${id}/approve`, {
        method: 'POST',
        body: JSON.stringify({ approved: true }),
      });
      await loadAll();
    } finally {
      setBusyCampaignId(null);
    }
  }

  async function handleLaunch(id: string) {
    setError(null);
    setNotice(null);
    setBusyCampaignId(id);
    try {
      const res = await apiFetch<{ summary: { sent: number; failed: number; skipped: number } }>(
        `/api/campaigns/${id}/launch`,
        { method: 'POST' }
      );
      setNotice(
        `Campaign launched: ${res.summary.sent} sent, ${res.summary.failed} failed, ${res.summary.skipped} skipped.`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Campaign launch failed.');
    } finally {
      setBusyCampaignId(null);
    }
  }

  async function openDetail(id: string) {
    setBusyCampaignId(id);
    try {
      const res = await apiFetch<{ campaign: Campaign; contacts: CampaignContactItem[] }>(
        `/api/campaigns/${id}`
      );
      setSelectedCampaignDetail(res);
    } finally {
      setBusyCampaignId(null);
    }
  }

  const inputClass =
    'w-full px-3.5 py-2 text-sm rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/60 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 transition-colors';

  return (
    <div className="space-y-7">
      <TopLoadingBar active={loading && campaigns.length > 0} />

      {notice && (
        <div className="px-4 py-2.5 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs text-emerald-800 dark:text-emerald-300">
          {notice}
        </div>
      )}
      {error && (
        <div className="px-4 py-2.5 rounded-lg border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {/* Natural Language Campaign Builder */}
      <div className="pb-7 border-b border-slate-200/80 dark:border-slate-800/80">
        <div className="mb-5">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-50">
            Create AI-Powered Campaign
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Describe your outreach goal in plain language. Gemini drafts personalized messages for opted-in contacts and requires administrator approval before sending.
          </p>
        </div>

        <form onSubmit={handleGenerateDrafts} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Campaign Name
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={inputClass}
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Campaign Objective
              </label>
              <input
                type="text"
                required
                value={objective}
                onChange={(e) => setObjective(e.target.value)}
                className={inputClass}
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Natural-Language Instruction for AI Agent
            </label>
            <textarea
              rows={3}
              required
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              className={inputClass}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Message Mode
              </label>
              <select
                value={messageType}
                onChange={(e) => setMessageType(e.target.value as 'text' | 'voice' | 'template')}
                className={inputClass}
              >
                <option value="text">Personalized AI Text</option>
                <option value="voice">Original Admin Voice Audio</option>
                <option value="template">Approved Meta Template</option>
              </select>
            </div>

            {messageType === 'voice' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Admin Voice File
                </label>
                <select
                  value={mediaFileId}
                  onChange={(e) => setMediaFileId(e.target.value)}
                  className={inputClass}
                >
                  <option value="">Select uploaded voice recording...</option>
                  {mediaFiles.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.title}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {messageType === 'template' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Meta Template Name
                </label>
                <input
                  type="text"
                  value={templateName}
                  onChange={(e) => setTemplateName(e.target.value)}
                  placeholder="e.g. service_intro_v1"
                  className={`${inputClass} font-mono`}
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Max Contacts
              </label>
              <input
                type="number"
                min={1}
                max={500}
                value={maxContacts}
                onChange={(e) => setMaxContacts(Number(e.target.value) || 50)}
                className={`${inputClass} font-mono tabular-nums`}
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Schedule (Optional)
              </label>
              <input
                type="datetime-local"
                value={scheduledAt}
                onChange={(e) => setScheduledAt(e.target.value)}
                className={`${inputClass} text-xs font-mono`}
              />
            </div>
          </div>

          <div className="flex justify-end pt-1">
            <button
              type="submit"
              disabled={generating}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-medium transition-colors"
            >
              {generating ? <Spinner className="w-4 h-4" /> : <Sparkles className="w-4 h-4" />}
              <span>{generating ? 'Drafting Personalized Messages...' : 'Preview AI Campaign Drafts'}</span>
            </button>
          </div>
        </form>

        {/* Preview & Approval Step */}
        {draftPreview && (
          <div className="mt-6 pt-6 border-t border-slate-200/80 dark:border-slate-800/80 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-50">
                  Campaign Preview &amp; Administrator Approval ({draftPreview.drafts.length} Opted-In Contacts)
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  {draftPreview.campaign_summary} · {draftPreview.compliance_notes}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={savingCampaign}
                  onClick={() => void handleSaveCampaign(false)}
                  className="px-3.5 py-2 rounded-lg border border-slate-200/80 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/70 disabled:opacity-60 transition-colors"
                >
                  Save as Pending Approval
                </button>
                <button
                  type="button"
                  disabled={savingCampaign}
                  onClick={() => void handleSaveCampaign(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-medium transition-colors"
                >
                  {savingCampaign ? <Spinner className="w-3.5 h-3.5" /> : <Check className="w-3.5 h-3.5" />}
                  <span>{savingCampaign ? 'Saving...' : 'Approve Campaign'}</span>
                </button>
              </div>
            </div>

            <div className="max-h-64 rp-scroll border border-slate-200/80 dark:border-slate-800/80 rounded-lg divide-y divide-slate-200/70 dark:divide-slate-800/70">
              {draftPreview.drafts.map((d) => {
                const c = draftPreview.target_contacts.find((x) => x.id === d.contact_id);
                return (
                  <div key={d.contact_id} className="p-3.5 text-xs space-y-1">
                    <div className="font-medium text-slate-900 dark:text-slate-100">
                      {c?.full_name || d.contact_id} · <span className="font-mono text-slate-500">{c?.phone_e164}</span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-300 leading-relaxed">{d.message}</p>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Campaigns List */}
      <div>
        <div className="pb-3 border-b border-slate-200/80 dark:border-slate-800/80">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-50">
            Campaign Queue &amp; History
          </h3>
        </div>
        <div className="max-h-[50vh] rp-scroll overflow-x-auto border-b border-slate-200/80 dark:border-slate-800/80">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 z-10 bg-slate-50/95 dark:bg-slate-900/95 backdrop-blur-xs text-slate-500 dark:text-slate-400 border-b border-slate-200/80 dark:border-slate-800/80">
              <tr>
                <th className="px-4 py-3 font-medium">Campaign</th>
                <th className="px-4 py-3 font-medium">Mode</th>
                <th className="px-4 py-3 font-medium">Approval</th>
                <th className="px-4 py-3 font-medium">Execution</th>
                <th className="px-4 py-3 font-medium text-right">Contacts</th>
                <th className="px-4 py-3 font-medium text-right">Sent / Delivered</th>
                <th className="px-4 py-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
              {loading && campaigns.length === 0 ? (
                <SkeletonTableRows rows={4} cols={7} />
              ) : campaigns.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-slate-500 dark:text-slate-400">
                    No campaigns created yet. Import opted-in contacts and generate your first AI campaign above.
                  </td>
                </tr>
              ) : (
                campaigns.map((camp) => {
                  const isBusy = busyCampaignId === camp.id;
                  return (
                    <tr key={camp.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-900/40 transition-colors">
                      <td className="px-4 py-3.5">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{camp.name}</div>
                        <div className="text-slate-500 dark:text-slate-400 truncate max-w-xs">
                          {camp.objective}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 capitalize text-slate-700 dark:text-slate-300">
                        {camp.message_type}
                      </td>
                      <td className="px-4 py-3.5 text-slate-700 dark:text-slate-300">
                        {camp.approval_status === 'approved'
                          ? 'Approved'
                          : camp.approval_status === 'rejected'
                            ? 'Rejected'
                            : 'Pending Approval'}
                      </td>
                      <td className="px-4 py-3.5 text-slate-700 dark:text-slate-300">
                        <span className="inline-flex items-center gap-1.5 capitalize">
                          {camp.scheduled_at && camp.execution_status === 'scheduled' && (
                            <Calendar className="w-3.5 h-3.5 text-amber-600" />
                          )}
                          {camp.execution_status}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        {camp.contacts_count}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        {camp.sent_count} / {camp.delivered_count}
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void openDetail(camp.id)}
                            className="p-1.5 rounded-md border border-slate-200/80 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                            title="Inspect campaign recipients"
                          >
                            {isBusy ? <Spinner className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          </button>
                          {camp.approval_status !== 'approved' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleApprove(camp.id)}
                              className="px-2.5 py-1.5 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-medium disabled:opacity-50"
                            >
                              Approve
                            </button>
                          )}
                          {camp.approval_status === 'approved' && camp.execution_status !== 'completed' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleLaunch(camp.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white font-medium disabled:opacity-50 transition-colors"
                            >
                              {isBusy ? <Spinner className="w-3 h-3" /> : <Rocket className="w-3 h-3" />}
                              <span>Launch</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {selectedCampaignDetail && (
        <div className="pt-2 space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-slate-200/80 dark:border-slate-800/80">
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-50">
              Recipient Delivery Breakdown: {selectedCampaignDetail.campaign.name}
            </h3>
            <button
              type="button"
              onClick={() => setSelectedCampaignDetail(null)}
              className="text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
            >
              Close
            </button>
          </div>
          <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70 max-h-64 rp-scroll">
            {selectedCampaignDetail.contacts.map((cc) => (
              <div key={cc.id} className="py-3 flex items-start justify-between gap-4 text-xs">
                <div>
                  <div className="font-medium text-slate-900 dark:text-slate-100">
                    {cc.contact_name} · <span className="font-mono text-slate-500">{cc.contact_phone}</span>
                  </div>
                  <p className="text-slate-600 dark:text-slate-400 mt-0.5">{cc.generated_message}</p>
                  {cc.error_message && (
                    <p className="text-red-600 dark:text-red-400 mt-0.5">{cc.error_message}</p>
                  )}
                </div>
                <span className="font-mono text-[11px] uppercase text-slate-500 dark:text-slate-400 shrink-0">
                  {cc.send_status}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

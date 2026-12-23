import React, { useEffect, useState } from 'react';
import { ClipboardCheck, Check } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { SkeletonListRows, Spinner, TopLoadingBar } from '../ui/LoadingState';
import type { AIInstructionTask, Contact, MediaFile } from '../../types/crm';

export function TaskAssignmentView() {
  const [tasks, setTasks] = useState<AIInstructionTask[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [mediaFiles, setMediaFiles] = useState<MediaFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [approvingId, setApprovingId] = useState<string | null>(null);

  const [taskName, setTaskName] = useState('Web & Mobile Discovery Outreach');
  const [taskDescription, setTaskDescription] = useState(
    'Reach out to qualified leads and confirm whether they need a new website, mobile app, or automation workflow.'
  );
  const [objective, setObjective] = useState('Identify software and digital product requirements');
  const [targetAudience, setTargetAudience] = useState('Opted-In Business Leads');
  const [messageType, setMessageType] = useState<'text' | 'voice'>('text');
  const [customMessage, setCustomMessage] = useState(
    'Hi {name}, we help teams build websites, mobile apps, and custom business software. Are you exploring any upcoming digital projects?'
  );
  const [mediaFileId, setMediaFileId] = useState('');
  const [selectedContactIds, setSelectedContactIds] = useState<string[]>([]);
  const [maxContacts, setMaxContacts] = useState(50);
  const [followUpHours, setFollowUpHours] = useState(24);
  const [maxFollowUps, setMaxFollowUps] = useState(3);
  const [scheduledAt, setScheduledAt] = useState('');
  const [instructionsText, setInstructionsText] = useState(
    'Personalize with customer name and company. Do not quote custom pricing without scoping.'
  );

  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadAll() {
    setLoading(true);
    try {
      const [t, c, m] = await Promise.all([
        apiFetch<AIInstructionTask[]>('/api/tasks'),
        apiFetch<Contact[]>('/api/contacts'),
        apiFetch<MediaFile[]>('/api/media'),
      ]);
      setTasks(t);
      setContacts(c.filter((x) => x.consent_status === 'opted_in'));
      setMediaFiles(m);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function handleCreateTask(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/tasks', {
        method: 'POST',
        body: JSON.stringify({
          task_name: taskName,
          task_description: taskDescription,
          objective,
          target_audience: targetAudience,
          message_type: messageType,
          custom_message: customMessage,
          media_file_id: messageType === 'voice' && mediaFileId ? mediaFileId : null,
          contact_ids: selectedContactIds,
          max_contacts: maxContacts,
          follow_up_interval_hours: followUpHours,
          max_follow_ups: maxFollowUps,
          scheduled_at: scheduledAt ? new Date(scheduledAt).toISOString() : null,
          instructions_text: instructionsText,
        }),
      });
      setNotice('Task saved for Administrator Preview & Approval.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create task.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleApproveTask(id: string) {
    setError(null);
    setNotice(null);
    setApprovingId(id);
    try {
      await apiFetch(`/api/tasks/${id}/approve`, { method: 'POST' });
      setNotice('Task approved and converted into an executable Campaign in Campaigns.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to approve task.');
    } finally {
      setApprovingId(null);
    }
  }

  const inputClass =
    'w-full px-3.5 py-2 text-sm rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/60 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 transition-colors';

  return (
    <div className="space-y-7">
      <TopLoadingBar active={loading && tasks.length > 0} />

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

      <form
        onSubmit={handleCreateTask}
        className="pb-7 border-b border-slate-200/80 dark:border-slate-800/80 space-y-5"
      >
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-50">
            Administrator Instruction &amp; Task Assignment Form
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Assign structured tasks to the AI Agent. Every task requires administrator approval before sending.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Task Name
            </label>
            <input
              type="text"
              required
              value={taskName}
              onChange={(e) => setTaskName(e.target.value)}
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
            Task Description
          </label>
          <textarea
            rows={2}
            value={taskDescription}
            onChange={(e) => setTaskDescription(e.target.value)}
            className={inputClass}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Target Audience
            </label>
            <input
              type="text"
              value={targetAudience}
              onChange={(e) => setTargetAudience(e.target.value)}
              className={inputClass}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Message Type
            </label>
            <select
              value={messageType}
              onChange={(e) => setMessageType(e.target.value as 'text' | 'voice')}
              className={inputClass}
            >
              <option value="text">Text Message</option>
              <option value="voice">Voice Audio</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Max Contacts
            </label>
            <input
              type="number"
              min={1}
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

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {messageType === 'text' ? (
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Custom Base Message (supports {'{name}'})
              </label>
              <textarea
                rows={3}
                value={customMessage}
                onChange={(e) => setCustomMessage(e.target.value)}
                className={inputClass}
              />
            </div>
          ) : (
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Select Original Admin Voice File
              </label>
              <select
                value={mediaFileId}
                onChange={(e) => setMediaFileId(e.target.value)}
                className={inputClass}
              >
                <option value="">Choose voice recording...</option>
                {mediaFiles.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.title}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              AI Instructions &amp; Guardrails
            </label>
            <textarea
              rows={3}
              required
              value={instructionsText}
              onChange={(e) => setInstructionsText(e.target.value)}
              className={inputClass}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Follow-Up Interval (Hours)
            </label>
            <input
              type="number"
              min={1}
              value={followUpHours}
              onChange={(e) => setFollowUpHours(Number(e.target.value) || 24)}
              className={`${inputClass} font-mono tabular-nums`}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Max Follow-Up Attempts
            </label>
            <input
              type="number"
              min={1}
              max={5}
              value={maxFollowUps}
              onChange={(e) => setMaxFollowUps(Number(e.target.value) || 3)}
              className={`${inputClass} font-mono tabular-nums`}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Specific Contacts (Optional · {selectedContactIds.length || 'All Opted-In'})
            </label>
            <select
              multiple
              value={selectedContactIds}
              onChange={(e) =>
                setSelectedContactIds(Array.from(e.target.selectedOptions, (o) => o.value))
              }
              className="w-full h-20 px-2.5 py-1.5 text-xs rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/60 text-slate-900 dark:text-slate-100 rp-scroll focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
            >
              {contacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.full_name} ({c.phone_e164})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-medium transition-colors"
          >
            {submitting ? <Spinner className="w-4 h-4" /> : <ClipboardCheck className="w-4 h-4" />}
            <span>{submitting ? 'Submitting...' : 'Submit Task for Approval'}</span>
          </button>
        </div>
      </form>

      {/* Assigned Tasks List */}
      <div>
        <div className="pb-3 border-b border-slate-200/80 dark:border-slate-800/80">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-50">
            Assigned Tasks Queue
          </h3>
        </div>
        {loading && tasks.length === 0 ? (
          <SkeletonListRows rows={3} />
        ) : tasks.length === 0 ? (
          <div className="py-8 text-xs text-slate-500 dark:text-slate-400">
            No tasks assigned yet.
          </div>
        ) : (
          <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
            {tasks.map((t) => (
              <div
                key={t.id}
                className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
              >
                <div className="space-y-1">
                  <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    {t.task_name} ·{' '}
                    <span className="text-xs font-normal text-slate-500">{t.status}</span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400">{t.objective}</p>
                  <div className="text-[11px] text-slate-500">
                    Mode: {t.message_type} · Max contacts: {t.max_contacts} · Follow-ups: up to{' '}
                    {t.max_follow_ups} every {t.follow_up_interval_hours}h
                  </div>
                </div>
                {t.status === 'pending_approval' && (
                  <button
                    type="button"
                    disabled={approvingId === t.id}
                    onClick={() => void handleApproveTask(t.id)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-medium shrink-0 transition-colors"
                  >
                    {approvingId === t.id ? (
                      <Spinner className="w-3.5 h-3.5" />
                    ) : (
                      <Check className="w-3.5 h-3.5" />
                    )}
                    <span>{approvingId === t.id ? 'Approving...' : 'Approve & Queue Campaign'}</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

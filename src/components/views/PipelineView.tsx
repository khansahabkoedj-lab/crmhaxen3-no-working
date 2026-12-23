import React, { useEffect, useState } from 'react';
import { Plus, Trash2, ArrowRight, Sparkles } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { Spinner, TopLoadingBar } from '../ui/LoadingState';
import { DEAL_STAGES, type Contact, type Deal, type DealStage } from '../../types/crm';

export function PipelineView() {
  const [deals, setDeals] = useState<Deal[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [creating, setCreating] = useState(false);

  // Form fields
  const [title, setTitle] = useState('');
  const [contactId, setContactId] = useState('');
  const [contactName, setContactName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [company, setCompany] = useState('');
  const [serviceType, setServiceType] = useState('Website Development');
  const [value, setValue] = useState(100000);
  const [currency, setCurrency] = useState('PKR');
  const [stage, setStage] = useState<DealStage>('new_lead');
  const [notes, setNotes] = useState('');

  const [error, setError] = useState<string | null>(null);

  async function loadAll() {
    setLoading(true);
    try {
      const [d, c] = await Promise.all([
        apiFetch<Deal[]>('/api/deals'),
        apiFetch<Contact[]>('/api/contacts'),
      ]);
      setDeals(d);
      setContacts(c);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load sales pipeline.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  function handlePickContact(id: string) {
    setContactId(id);
    const found = contacts.find((c) => c.id === id);
    if (found) {
      setContactName(found.full_name);
      setContactPhone(found.phone_e164);
      setCompany(found.company || '');
      if (found.service_interest) setServiceType(found.service_interest);
      if (!title) setTitle(`${found.full_name} — ${found.service_interest || 'Project'}`);
    }
  }

  async function handleCreateDeal(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    setError(null);
    try {
      await apiFetch('/api/deals', {
        method: 'POST',
        body: JSON.stringify({
          title,
          contact_id: contactId || null,
          contact_name: contactName || 'Lead',
          contact_phone: contactPhone,
          company,
          service_type: serviceType,
          value: Number(value) || 0,
          currency,
          stage,
          source: 'manual',
          notes,
        }),
      });
      setTitle('');
      setContactId('');
      setContactName('');
      setContactPhone('');
      setCompany('');
      setNotes('');
      setShowAdd(false);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create deal.');
    } finally {
      setCreating(false);
    }
  }

  async function handleStageChange(id: string, nextStage: DealStage) {
    await apiFetch(`/api/deals/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ stage: nextStage }),
    });
    await loadAll();
  }

  async function handleDeleteDeal(id: string) {
    await apiFetch(`/api/deals/${id}`, { method: 'DELETE' });
    await loadAll();
  }

  const activeDeals = deals.filter((d) => d.stage !== 'won' && d.stage !== 'lost');
  const wonDeals = deals.filter((d) => d.stage === 'won');
  const closedDeals = deals.filter((d) => d.stage === 'won' || d.stage === 'lost');
  const totalPipelineValue = activeDeals.reduce((sum, d) => sum + (d.value || 0), 0);
  const weightedForecast = activeDeals.reduce(
    (sum, d) => sum + ((d.value || 0) * (d.probability || 0)) / 100,
    0
  );
  const wonRevenue = wonDeals.reduce((sum, d) => sum + (d.value || 0), 0);
  const winRate = closedDeals.length > 0 ? Math.round((wonDeals.length / closedDeals.length) * 100) : 0;

  const inputClass =
    'px-3 py-2 text-xs rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/60 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 transition-colors';

  return (
    <div className="space-y-6">
      <TopLoadingBar active={loading && deals.length > 0} />

      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200/80 dark:border-slate-800/80">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-50">
            Sales Pipeline &amp; Deal Board
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Track website, web app, and software opportunities from initial WhatsApp inquiry to closed-won revenue.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowAdd((v) => !v)}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New Deal</span>
        </button>
      </div>

      {error && (
        <div className="px-4 py-2.5 rounded-lg border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {/* Pipeline Summary KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 border-t border-l border-slate-200/80 dark:border-slate-800/80">
        {[
          { label: 'Active Pipeline Value', value: totalPipelineValue.toLocaleString() },
          { label: 'Weighted Forecast', value: Math.round(weightedForecast).toLocaleString() },
          { label: 'Closed Won Revenue', value: wonRevenue.toLocaleString(), accent: 'text-emerald-600 dark:text-emerald-400' },
          { label: 'Win Rate / Active', value: `${winRate}% · ${activeDeals.length} open` },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="p-4 border-r border-b border-slate-200/80 dark:border-slate-800/80"
          >
            <div className="text-[11px] uppercase tracking-wider font-medium text-slate-500 dark:text-slate-400">
              {kpi.label}
            </div>
            <div className={`mt-1.5 font-mono text-xl font-semibold tabular-nums ${kpi.accent || 'text-slate-900 dark:text-slate-50'}`}>
              {kpi.value}
            </div>
          </div>
        ))}
      </div>

      {/* Add Deal Form */}
      {showAdd && (
        <form
          onSubmit={handleCreateDeal}
          className="pb-6 border-b border-slate-200/80 dark:border-slate-800/80 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3"
        >
          <select
            value={contactId}
            onChange={(e) => handlePickContact(e.target.value)}
            className={inputClass}
          >
            <option value="">Link CRM Contact (optional)</option>
            {contacts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.full_name} ({c.phone_e164})
              </option>
            ))}
          </select>
          <input
            type="text"
            required
            placeholder="Deal Title (e.g. Acme Website)"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className={inputClass}
          />
          <input
            type="text"
            placeholder="Contact Name"
            value={contactName}
            onChange={(e) => setContactName(e.target.value)}
            className={inputClass}
          />
          <input
            type="text"
            placeholder="WhatsApp Number"
            value={contactPhone}
            onChange={(e) => setContactPhone(e.target.value)}
            className={`${inputClass} font-mono`}
          />
          <select
            value={serviceType}
            onChange={(e) => setServiceType(e.target.value)}
            className={inputClass}
          >
            <option>Website Development</option>
            <option>Web Applications</option>
            <option>Mobile App Development</option>
            <option>Custom Software Development</option>
            <option>Business Automation</option>
          </select>
          <div className="flex gap-2">
            <select
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
              className={`${inputClass} w-20`}
            >
              <option value="PKR">PKR</option>
              <option value="USD">USD</option>
              <option value="AED">AED</option>
              <option value="GBP">GBP</option>
            </select>
            <input
              type="number"
              min={0}
              value={value}
              onChange={(e) => setValue(Number(e.target.value) || 0)}
              placeholder="Value"
              className={`${inputClass} flex-1 font-mono`}
            />
          </div>
          <select
            value={stage}
            onChange={(e) => setStage(e.target.value as DealStage)}
            className={inputClass}
          >
            {DEAL_STAGES.map((st) => (
              <option key={st.id} value={st.id}>
                {st.label}
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={creating}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-medium transition-colors"
          >
            {creating && <Spinner className="w-3.5 h-3.5" />}
            <span>{creating ? 'Creating...' : 'Save Deal'}</span>
          </button>
        </form>
      )}

      {/* Kanban Columns */}
      <div className="overflow-x-auto pb-2">
        <div className="grid grid-cols-6 gap-4 min-w-[1120px]">
          {DEAL_STAGES.map((col, colIdx) => {
            const colDeals = deals.filter((d) => d.stage === col.id);
            const colTotal = colDeals.reduce((s, d) => s + (d.value || 0), 0);
            const nextStage = DEAL_STAGES[colIdx + 1]?.id;

            return (
              <div
                key={col.id}
                className="flex flex-col border-t-2 border-t-slate-300 dark:border-t-slate-700 pt-3 min-h-[420px]"
              >
                <div className="flex items-center justify-between mb-3 px-1">
                  <div>
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {col.label}
                    </div>
                    <div className="text-[11px] font-mono text-slate-400">
                      {colDeals.length} · {colTotal.toLocaleString()}
                    </div>
                  </div>
                  <span className="text-[10px] font-mono text-slate-400">{col.probability}%</span>
                </div>

                <div className="space-y-2.5 flex-1">
                  {loading && deals.length === 0 ? (
                    <div className="rp-skeleton h-24 rounded-lg" />
                  ) : colDeals.length === 0 ? (
                    <div className="py-8 text-center text-[11px] text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-lg">
                      No deals
                    </div>
                  ) : (
                    colDeals.map((deal) => (
                      <div
                        key={deal.id}
                        className="p-3 rounded-lg border border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-slate-900/50 space-y-2 hover:border-emerald-500/50 transition-colors"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                            {deal.title}
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleDeleteDeal(deal.id)}
                            className="text-slate-400 hover:text-red-500 shrink-0"
                            title="Delete deal"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>

                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {deal.contact_name}
                          {deal.contact_phone ? ` · ${deal.contact_phone}` : ''}
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                            {deal.currency} {deal.value.toLocaleString()}
                          </span>
                          {deal.source === 'workflow' && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-sky-600 dark:text-sky-400">
                              <Sparkles className="w-2.5 h-2.5" /> Auto
                            </span>
                          )}
                        </div>

                        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-1.5">
                          <select
                            value={deal.stage}
                            onChange={(e) =>
                              void handleStageChange(deal.id, e.target.value as DealStage)
                            }
                            className="flex-1 text-[11px] px-1.5 py-1 rounded border border-slate-200/80 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300"
                          >
                            {DEAL_STAGES.map((st) => (
                              <option key={st.id} value={st.id}>
                                {st.label}
                              </option>
                            ))}
                          </select>
                          {nextStage && deal.stage !== 'won' && deal.stage !== 'lost' && (
                            <button
                              type="button"
                              onClick={() => void handleStageChange(deal.id, nextStage)}
                              title={`Move to ${DEAL_STAGES[colIdx + 1].label}`}
                              className="p-1 rounded border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-emerald-600 hover:border-emerald-500 transition-colors"
                            >
                              <ArrowRight className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import { Plus, Copy, CheckCircle2, Trash2, Search } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { SkeletonListRows, Spinner, TopLoadingBar } from '../ui/LoadingState';
import type { QuickReplyTemplate } from '../../types/crm';

const CATEGORIES: Array<QuickReplyTemplate['category']> = [
  'Greeting',
  'Website',
  'Web App',
  'Mobile App',
  'Pricing',
  'Follow-Up',
  'General',
];

export function TemplatesView() {
  const [templates, setTemplates] = useState<QuickReplyTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState<string>('ALL');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<QuickReplyTemplate['category']>('Website');
  const [shortcut, setShortcut] = useState('');
  const [body, setBody] = useState('');
  const [showAdd, setShowAdd] = useState(false);

  async function loadAll() {
    setLoading(true);
    try {
      const list = await apiFetch<QuickReplyTemplate[]>('/api/templates');
      setTemplates(list);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await apiFetch('/api/templates', {
        method: 'POST',
        body: JSON.stringify({ title, category, shortcut, body }),
      });
      setTitle('');
      setShortcut('');
      setBody('');
      setShowAdd(false);
      await loadAll();
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    await apiFetch(`/api/templates/${id}`, { method: 'DELETE' });
    await loadAll();
  }

  function handleCopy(tpl: QuickReplyTemplate) {
    void navigator.clipboard.writeText(tpl.body);
    setCopiedId(tpl.id);
    setTimeout(() => setCopiedId(null), 1800);
  }

  const filtered = templates.filter((t) => {
    const matchesCat = catFilter === 'ALL' || t.category === catFilter;
    const matchesSearch =
      !search ||
      t.title.toLowerCase().includes(search.toLowerCase()) ||
      t.body.toLowerCase().includes(search.toLowerCase()) ||
      t.shortcut.toLowerCase().includes(search.toLowerCase());
    return matchesCat && matchesSearch;
  });

  const inputClass =
    'px-3 py-2 text-xs rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/60 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 transition-colors';

  return (
    <div className="space-y-6">
      <TopLoadingBar active={loading && templates.length > 0} />

      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200/80 dark:border-slate-800/80">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-50">
            Quick Replies &amp; WhatsApp Message Templates
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Reusable response snippets with dynamic {'{{name}}'}, {'{{company}}'}, and {'{{service}}'} variables—available directly in the Live Inbox.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowAdd((v) => !v)}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New Template</span>
        </button>
      </div>

      {showAdd && (
        <form
          onSubmit={handleCreate}
          className="pb-6 border-b border-slate-200/80 dark:border-slate-800/80 space-y-3"
        >
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              type="text"
              required
              placeholder="Template Title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className={inputClass}
            />
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as QuickReplyTemplate['category'])}
              className={inputClass}
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <input
              type="text"
              placeholder="Shortcut (e.g. /quote)"
              value={shortcut}
              onChange={(e) => setShortcut(e.target.value)}
              className={`${inputClass} font-mono`}
            />
          </div>
          <textarea
            rows={3}
            required
            placeholder="Hi {{name}}, thanks for reaching out regarding {{service}}..."
            value={body}
            onChange={(e) => setBody(e.target.value)}
            className={`w-full ${inputClass}`}
          />
          <div className="flex items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              {['{{name}}', '{{company}}', '{{service}}'].map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setBody((prev) => `${prev} ${v}`.trim())}
                  className="px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 font-mono text-[10px] text-slate-600 dark:text-slate-300"
                >
                  + {v}
                </button>
              ))}
            </div>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-medium"
            >
              {saving && <Spinner className="w-3.5 h-3.5" />}
              <span>{saving ? 'Saving...' : 'Save Template'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Search & Category Filter */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search templates or shortcuts..."
            className={`w-full pl-9 pr-3 ${inputClass}`}
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {['ALL', ...CATEGORIES].map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCatFilter(cat)}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                catFilter === cat
                  ? 'bg-emerald-600/10 text-emerald-700 dark:text-emerald-400'
                  : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800/60'
              }`}
            >
              {cat === 'ALL' ? 'All' : cat}
            </button>
          ))}
        </div>
      </div>

      {/* Templates List */}
      <div className="border-t border-slate-200/80 dark:border-slate-800/80">
        {loading && templates.length === 0 ? (
          <SkeletonListRows rows={5} />
        ) : filtered.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500">
            No templates match your filter.
          </div>
        ) : (
          <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
            {filtered.map((tpl) => (
              <div
                key={tpl.id}
                className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4 hover:bg-slate-50/50 dark:hover:bg-slate-900/30 px-2 -mx-2 rounded-md transition-colors"
              >
                <div className="space-y-1 flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      {tpl.title}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-medium text-slate-600 dark:text-slate-300">
                      {tpl.category}
                    </span>
                    {tpl.shortcut && (
                      <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400">
                        {tpl.shortcut}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-wrap">
                    {tpl.body}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleCopy(tpl)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200/80 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                  >
                    {copiedId === tpl.id ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedId === tpl.id ? 'Copied' : 'Copy'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(tpl.id)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
                    title="Delete template"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

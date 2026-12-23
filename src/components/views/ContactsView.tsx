import React, { useEffect, useMemo, useState } from 'react';
import {
  Upload,
  Plus,
  Search,
  Download,
  Trash2,
  Check,
  X,
  Link2,
  Sparkles,
  FileText,
  Wand2,
  AlertCircle,
  CheckCircle2,
  Tag,
  Globe,
  RefreshCw,
  Send,
  Mic,
  Paperclip,
  MessageSquare,
  MessageSquareOff,
} from 'lucide-react';
import { apiFetch, getAuthToken } from '../../lib/api';
import { SkeletonTableRows, Spinner, TopLoadingBar } from '../ui/LoadingState';
import {
  LEAD_CLASSIFICATIONS,
  type ConsentStatus,
  type Contact,
  type ImportPreviewRow,
  type LeadClassification,
  type MediaFile,
  type SmartImportMeta,
} from '../../types/crm';

const COUNTRY_OPTIONS = [
  { code: '92', label: '+92 Pakistan' },
  { code: '971', label: '+971 UAE' },
  { code: '966', label: '+966 Saudi Arabia' },
  { code: '44', label: '+44 UK' },
  { code: '1', label: '+1 US / Canada' },
  { code: '91', label: '+91 India' },
  { code: '', label: 'Auto (International)' },
];

const SUGGESTED_CATEGORIES = [
  'Website Development',
  'Mobile App Development',
  'E-Commerce & Store',
  'Custom Software & CRM',
  'Business Automation & AI',
  'Pharmacy & Medical',
  'Restaurant & Food',
  'Real Estate & Property',
  'Retail & Fashion',
  'Education & Academy',
  'Automotive & Travel',
  'Salon, Beauty & Fitness',
  'Digital Marketing & Media',
  'Guest House & Hospitality',
  'General Lead',
];

const SAMPLE_MESSY_TEXT = `=== Pharmacies ===
1. Hanan Pharmacy - 0300-1234567 - Sheikh Zayed Road RYK
Al-Shifa Medical Store | 0321 7654321 | needs POS software

=== Restaurants & Cafes ===
Foodies Cafe
0345-1112233
info@foodiescafe.pk
Wants online ordering website

=== Real Estate ===
Bilal Khan (Abdullah Tiles & Marble) 0312 9988776 Thali Road
Usman Builders +92 333 4455667 - Website & WhatsApp Bot`;

function quickClientNormalizePhone(raw: string, defaultCc: string): { e164: string; valid: boolean } {
  const cleaned = raw.trim();
  if (!cleaned) return { e164: '', valid: false };
  const cc = defaultCc.replace(/\D/g, '');
  const hasPlus = cleaned.startsWith('+');
  let digits = cleaned.replace(/\D/g, '');
  if (!digits) return { e164: cleaned, valid: false };

  if (!hasPlus && digits.startsWith('00') && digits.length >= 10) {
    digits = digits.slice(2);
    const e164 = `+${digits}`;
    return { e164, valid: /^\+[1-9]\d{7,14}$/.test(e164) };
  }
  if (hasPlus) {
    if (cc && digits.startsWith(`${cc}0`) && digits.length >= cc.length + 10) {
      digits = cc + digits.slice(cc.length + 1);
    }
    const e164 = `+${digits}`;
    return { e164, valid: /^\+[1-9]\d{7,14}$/.test(e164) };
  }
  if (cc === '92') {
    if (/^03\d{9}$/.test(digits)) return { e164: `+92${digits.slice(1)}`, valid: true };
    if (/^3\d{9}$/.test(digits)) return { e164: `+92${digits}`, valid: true };
    if (/^9203\d{9}$/.test(digits)) return { e164: `+92${digits.slice(3)}`, valid: true };
    if (/^923\d{9}$/.test(digits)) return { e164: `+${digits}`, valid: true };
    if (/^0[2-9]\d{7,9}$/.test(digits)) return { e164: `+92${digits.slice(1)}`, valid: true };
  } else if (cc) {
    if (digits.startsWith('0') && digits.length >= 8 && digits.length <= 11) {
      const e164 = `+${cc}${digits.slice(1)}`;
      return { e164, valid: /^\+[1-9]\d{7,14}$/.test(e164) };
    }
    if (!digits.startsWith(cc) && digits.length >= 7 && digits.length <= 10) {
      const e164 = `+${cc}${digits}`;
      return { e164, valid: /^\+[1-9]\d{7,14}$/.test(e164) };
    }
  }
  const e164 = `+${digits}`;
  return { e164, valid: /^\+[1-9]\d{7,14}$/.test(e164) };
}

export function ContactsView() {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [loading, setLoading] = useState(true);
  const [parsing, setParsing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [addingSingle, setAddingSingle] = useState(false);
  const [exporting, setExporting] = useState(false);

  const [search, setSearch] = useState('');
  const [classFilter, setClassFilter] = useState<string>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [consentFilter, setConsentFilter] = useState<string>('ALL');
  const [outreachFilter, setOutreachFilter] = useState<'ALL' | 'NEVER_MESSAGED' | 'MESSAGED' | 'ON_WHATSAPP'>('ALL');

  // Multi-select & Bulk Same-Message Broadcast state
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [mediaFiles, setMediaFiles] = useState<MediaFile[]>([]);
  const [showBroadcastModal, setShowBroadcastModal] = useState(false);
  const [broadcastOnlyUnmessaged, setBroadcastOnlyUnmessaged] = useState(true);
  const [broadcastText, setBroadcastText] = useState('');
  const [broadcastVoiceId, setBroadcastVoiceId] = useState('');
  const [broadcastAttachId, setBroadcastAttachId] = useState('');
  const [broadcastAttachCaption, setBroadcastAttachCaption] = useState('');
  const [broadcastStagger, setBroadcastStagger] = useState(6);
  const [broadcastLimit, setBroadcastLimit] = useState('');
  const [broadcastSending, setBroadcastSending] = useState(false);

  // Smart Import Studio state
  const [importMode, setImportMode] = useState<'none' | 'file' | 'manual' | 'url'>('none');
  const [useAiImport, setUseAiImport] = useState(true);
  const [defaultCountryCode, setDefaultCountryCode] = useState('92');
  const [defaultCategory, setDefaultCategory] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [manualText, setManualText] = useState('');
  const [fileUrl, setFileUrl] = useState('');

  // Preview state
  const [previewRows, setPreviewRows] = useState<ImportPreviewRow[] | null>(null);
  const [importMeta, setImportMeta] = useState<SmartImportMeta | null>(null);
  const [previewFilter, setPreviewFilter] = useState<'all' | 'valid' | 'on_wa' | 'duplicates' | 'invalid'>('all');
  const [previewCategoryFilter, setPreviewCategoryFilter] = useState<string>('ALL');
  const [previewSearch, setPreviewSearch] = useState('');
  const [bulkCategoryInput, setBulkCategoryInput] = useState('');

  // Single contact add modal/inline + live WhatsApp check
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newCompany, setNewCompany] = useState('');
  const [newService, setNewService] = useState('Website Development');
  const [newConsent, setNewConsent] = useState<ConsentStatus>('opted_in');
  const [newNotes, setNewNotes] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);
  const [checkingPhone, setCheckingPhone] = useState(false);
  const [phoneCheck, setPhoneCheck] = useState<{
    valid: boolean;
    phone_e164: string;
    already_in_crm: boolean;
    crm_contact_name: string | null;
    crm_messaged: boolean;
    in_wa_account: boolean;
    wa_has_chat: boolean;
    wa_has_messages: boolean;
    wa_saved_name: string | null;
    registered_on_wa: boolean | null;
  } | null>(null);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadContacts() {
    setLoading(true);
    try {
      const [list, media] = await Promise.all([
        apiFetch<Contact[]>('/api/contacts'),
        apiFetch<MediaFile[]>('/api/media').catch(() => [] as MediaFile[]),
      ]);
      setContacts(list);
      setMediaFiles(media);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadContacts();
  }, []);

  // Debounced live check on Add Contact phone input
  useEffect(() => {
    if (!showAddForm) {
      setPhoneCheck(null);
      return;
    }
    const trimmed = newPhone.trim();
    if (trimmed.replace(/\D/g, '').length < 7) {
      setPhoneCheck(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setCheckingPhone(true);
      try {
        const res = await apiFetch<NonNullable<typeof phoneCheck>>('/api/contacts/check-whatsapp', {
          method: 'POST',
          body: JSON.stringify({ phone: trimmed, default_country_code: defaultCountryCode }),
        });
        if (!cancelled) setPhoneCheck(res);
      } catch {
        if (!cancelled) setPhoneCheck(null);
      } finally {
        if (!cancelled) setCheckingPhone(false);
      }
    }, 450);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [newPhone, showAddForm, defaultCountryCode]);

  const allContactCategories = useMemo(() => {
    return Array.from(new Set(contacts.map((c) => c.service_interest).filter(Boolean))).sort();
  }, [contacts]);

  const unmessagedCount = useMemo(
    () => contacts.filter((c) => c.consent_status !== 'opted_out' && (c.never_messaged ?? !c.last_message_at)).length,
    [contacts]
  );
  const messagedCount = useMemo(
    () => contacts.filter((c) => !(c.never_messaged ?? !c.last_message_at)).length,
    [contacts]
  );
  const onWaAccountCount = useMemo(
    () => contacts.filter((c) => Boolean(c.in_wa_account)).length,
    [contacts]
  );

  // Live stats computed from editable previewRows
  const liveStats = useMemo(() => {
    if (!previewRows) return null;
    const total = previewRows.length;
    const selected = previewRows.filter((r) => r.approved && r.is_valid_e164).length;
    const valid = previewRows.filter((r) => r.is_valid_e164 && !r.is_duplicate).length;
    const duplicates = previewRows.filter((r) => r.is_duplicate).length;
    const invalid = previewRows.filter((r) => !r.is_valid_e164).length;
    const onWaAccount = previewRows.filter((r) => Boolean(r.in_wa_account)).length;
    const categories = Array.from(new Set(previewRows.map((r) => r.service_interest).filter(Boolean))).sort();
    return { total, selected, valid, duplicates, invalid, onWaAccount, categories };
  }, [previewRows]);

  const visiblePreviewRows = useMemo(() => {
    if (!previewRows) return [];
    const q = previewSearch.trim().toLowerCase();
    return previewRows
      .map((row, index) => ({ row, index }))
      .filter(({ row }) => {
        if (previewFilter === 'valid' && (!row.is_valid_e164 || row.is_duplicate)) return false;
        if (previewFilter === 'on_wa' && !row.in_wa_account) return false;
        if (previewFilter === 'duplicates' && !row.is_duplicate) return false;
        if (previewFilter === 'invalid' && row.is_valid_e164) return false;
        if (previewCategoryFilter !== 'ALL' && row.service_interest !== previewCategoryFilter) return false;
        if (q) {
          const hay = `${row.full_name} ${row.phone_e164} ${row.phone_raw} ${row.service_interest} ${row.company} ${row.email} ${row.notes}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
  }, [previewRows, previewFilter, previewCategoryFilter, previewSearch]);

  async function processFile(file: File) {
    setError(null);
    setNotice(null);
    setParsing(true);
    setUploadedFileName(file.name);
    const fd = new FormData();
    fd.append('file', file);
    fd.append('use_ai', String(useAiImport));
    fd.append('default_country_code', defaultCountryCode);
    if (defaultCategory.trim()) fd.append('default_category', defaultCategory.trim());

    try {
      const res = await apiFetch<{
        total: number;
        valid_count: number;
        duplicate_count: number;
        invalid_count: number;
        rows: ImportPreviewRow[];
        meta?: SmartImportMeta;
      }>('/api/contacts/parse', { method: 'POST', body: fd });

      setPreviewRows(res.rows);
      setImportMeta(res.meta || null);
      setPreviewFilter('all');
      setPreviewCategoryFilter('ALL');
      setPreviewSearch('');
      if (res.rows.length === 0) {
        setError('No contacts or phone numbers were detected in that file.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to parse file.');
    } finally {
      setParsing(false);
    }
  }

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    await processFile(file);
    e.target.value = '';
  }

  async function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await processFile(file);
    }
  }

  async function handleParseManualOrUrl(mode: 'manual' | 'url') {
    setError(null);
    setNotice(null);
    if (mode === 'manual' && !manualText.trim()) {
      setError('Paste any text, WhatsApp lead list, or phone numbers first.');
      return;
    }
    if (mode === 'url' && !fileUrl.trim()) {
      setError('Enter a valid HTTPS URL to fetch contacts.');
      return;
    }

    setParsing(true);
    setUploadedFileName(mode === 'manual' ? 'Pasted Text' : fileUrl);
    try {
      const payload: Record<string, unknown> = {
        use_ai: useAiImport,
        default_country_code: defaultCountryCode,
        default_category: defaultCategory.trim() || undefined,
      };
      if (mode === 'manual') payload.manual_lines = manualText;
      else payload.file_url = fileUrl;

      const res = await apiFetch<{
        total: number;
        valid_count: number;
        duplicate_count: number;
        invalid_count: number;
        rows: ImportPreviewRow[];
        meta?: SmartImportMeta;
      }>('/api/contacts/parse', { method: 'POST', body: JSON.stringify(payload) });

      setPreviewRows(res.rows);
      setImportMeta(res.meta || null);
      setPreviewFilter('all');
      setPreviewCategoryFilter('ALL');
      setPreviewSearch('');
      if (res.rows.length === 0) {
        setError('No contacts or phone numbers were detected. Check the input text.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to parse contacts.');
    } finally {
      setParsing(false);
    }
  }

  function updatePreviewRow(idx: number, patch: Partial<ImportPreviewRow>) {
    setPreviewRows((prev) => {
      if (!prev) return prev;
      const copy = [...prev];
      const updated = { ...copy[idx], ...patch };

      if (patch.phone_e164 !== undefined) {
        const norm = quickClientNormalizePhone(patch.phone_e164, defaultCountryCode);
        updated.phone_e164 = patch.phone_e164;
        updated.is_valid_e164 = norm.valid;
        if (norm.valid) {
          if (updated.error?.toLowerCase().includes('invalid')) {
            updated.error = updated.is_duplicate ? 'Already in CRM (check to update)' : null;
          }
          if (!updated.is_duplicate) updated.approved = true;
        } else {
          updated.approved = false;
          updated.error = 'Invalid phone number (edit inline to fix)';
        }
      }

      copy[idx] = updated;
      return copy;
    });
  }

  function removePreviewRow(idx: number) {
    setPreviewRows((prev) => (prev ? prev.filter((_, i) => i !== idx) : prev));
  }

  function handleBulkSelect(mode: 'valid' | 'include_dups' | 'none') {
    setPreviewRows((prev) => {
      if (!prev) return prev;
      return prev.map((row) => {
        if (mode === 'none' || row.in_wa_account) return { ...row, approved: false };
        if (mode === 'valid') return { ...row, approved: row.is_valid_e164 && !row.is_duplicate && !row.in_wa_account };
        return { ...row, approved: row.is_valid_e164 && !row.in_wa_account };
      });
    });
  }

  function handleApplyBulkCategory() {
    const cat = bulkCategoryInput.trim();
    if (!cat || !previewRows) return;
    setPreviewRows((prev) =>
      prev
        ? prev.map((row) => (row.approved ? { ...row, service_interest: cat } : row))
        : prev
    );
    setBulkCategoryInput('');
  }

  async function handleCommitImport() {
    if (!previewRows) return;
    setError(null);
    setCommitting(true);
    try {
      const res = await apiFetch<{
        imported: number;
        skipped: number;
        skipped_on_whatsapp?: number;
        workflows_triggered?: number;
        contacts_queued?: number;
      }>('/api/contacts/commit', {
        method: 'POST',
        body: JSON.stringify({
          rows: previewRows,
          default_country_code: defaultCountryCode,
          trigger_workflows: true,
          skip_existing_whatsapp: true,
        }),
      });
      setPreviewRows(null);
      setImportMeta(null);
      setUploadedFileName(null);
      setImportMode('none');
      const waSkipNote =
        res.skipped_on_whatsapp && res.skipped_on_whatsapp > 0
          ? ` · ${res.skipped_on_whatsapp} blocked (already on your WhatsApp)`
          : '';
      const wfNote =
        res.contacts_queued && res.contacts_queued > 0
          ? ` · Auto-outreach workflow started for ${res.contacts_queued} contact(s) in background!`
          : '';
      setNotice(`Imported ${res.imported} new contacts (${res.skipped} skipped${waSkipNote})${wfNote}`);
      await loadContacts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import commit failed.');
    } finally {
      setCommitting(false);
    }
  }

  async function handleAddSingle(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setAddingSingle(true);
    try {
      const res = await apiFetch<{
        contact: Contact;
        created: boolean;
        workflows_triggered?: number;
        whatsapp_check?: { in_wa_account?: boolean; wa_saved_name?: string | null };
      }>('/api/contacts', {
        method: 'POST',
        body: JSON.stringify({
          full_name: newName,
          phone: newPhone,
          email: newEmail,
          company: newCompany,
          service_interest: newService,
          consent_status: newConsent,
          notes: newNotes,
        }),
      });
      setNewName('');
      setNewPhone('');
      setNewEmail('');
      setNewCompany('');
      setNewNotes('');
      setPhoneCheck(null);
      setShowAddForm(false);
      const waNote = res.whatsapp_check?.in_wa_account
        ? ` (Note: already on your WhatsApp${res.whatsapp_check.wa_saved_name ? ` as ${res.whatsapp_check.wa_saved_name}` : ''})`
        : '';
      const wfNote = res.workflows_triggered ? ` · Auto-triggered ${res.workflows_triggered} workflow(s)` : '';
      setNotice(`Contact ${res.created ? 'saved' : 'updated'}${waNote}${wfNote}.`);
      await loadContacts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save contact.');
    } finally {
      setAddingSingle(false);
    }
  }

  function toggleSelectContact(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function toggleSelectAllVisible() {
    const visibleIds = filtered.map((c) => c.id);
    const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.includes(id));
    if (allSelected) {
      setSelectedIds((prev) => prev.filter((id) => !visibleIds.includes(id)));
    } else {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
    }
  }

  function selectAllUnmessaged() {
    const ids = contacts
      .filter((c) => c.consent_status !== 'opted_out' && !c.in_wa_account && (c.never_messaged ?? !c.last_message_at))
      .map((c) => c.id);
    setSelectedIds(ids);
    setOutreachFilter('NEVER_MESSAGED');
  }

  function openUnmessagedBroadcast() {
    const ids = contacts
      .filter((c) => c.consent_status !== 'opted_out' && !c.in_wa_account && (c.never_messaged ?? !c.last_message_at))
      .map((c) => c.id);
    setSelectedIds(ids);
    setBroadcastOnlyUnmessaged(true);
    setShowBroadcastModal(true);
  }

  async function handleSendBroadcast(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBroadcastSending(true);
    try {
      const res = await apiFetch<{ ok: boolean; queued: number; stagger_seconds: number }>(
        '/api/contacts/bulk-send',
        {
          method: 'POST',
          body: JSON.stringify({
            contact_ids: selectedIds.length > 0 ? selectedIds : undefined,
            only_never_messaged: broadcastOnlyUnmessaged,
            message_text: broadcastText.trim() || undefined,
            voice_media_id: broadcastVoiceId || undefined,
            attachment_media_id: broadcastAttachId || undefined,
            attachment_caption: broadcastAttachCaption.trim() || undefined,
            stagger_seconds: broadcastStagger,
            limit: Number(broadcastLimit) > 0 ? Number(broadcastLimit) : undefined,
          }),
        }
      );
      setShowBroadcastModal(false);
      setSelectedIds([]);
      setBroadcastText('');
      setBroadcastVoiceId('');
      setBroadcastAttachId('');
      setBroadcastAttachCaption('');
      setBroadcastLimit('');
      setNotice(
        `Broadcast started for ${res.queued} contact(s) with ~${res.stagger_seconds}s anti-ban delay! They will automatically move to Messaged as messages go out.`
      );
      setTimeout(() => void loadContacts(), 3000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start broadcast.');
    } finally {
      setBroadcastSending(false);
    }
  }

  async function handleClassificationChange(id: string, lead_classification: LeadClassification) {
    await apiFetch(`/api/contacts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ lead_classification }),
    });
    await loadContacts();
  }

  async function handleConsentChange(id: string, consent_status: ConsentStatus) {
    await apiFetch(`/api/contacts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ consent_status }),
    });
    await loadContacts();
  }

  async function handleDelete(id: string) {
    await apiFetch(`/api/contacts/${id}`, { method: 'DELETE' });
    await loadContacts();
  }

  async function handleExportCsv() {
    setExporting(true);
    try {
      const token = getAuthToken();
      const res = await fetch('/api/contacts/export', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const text = await res.text();
      const blob = new Blob([text], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'haxen-contacts.csv';
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  }

  const filtered = contacts.filter((c) => {
    const q = search.toLowerCase();
    const matchesSearch =
      !search ||
      c.full_name.toLowerCase().includes(q) ||
      c.phone_e164.includes(search) ||
      c.company.toLowerCase().includes(q) ||
      c.service_interest.toLowerCase().includes(q) ||
      c.notes.toLowerCase().includes(q);
    const matchesClass = classFilter === 'ALL' || c.lead_classification === classFilter;
    const matchesCat = categoryFilter === 'ALL' || c.service_interest === categoryFilter;
    const matchesConsent = consentFilter === 'ALL' || c.consent_status === consentFilter;
    const isUnmessaged = c.never_messaged ?? !c.last_message_at;
    const matchesOutreach =
      outreachFilter === 'ALL' ||
      (outreachFilter === 'NEVER_MESSAGED' && isUnmessaged) ||
      (outreachFilter === 'MESSAGED' && !isUnmessaged) ||
      (outreachFilter === 'ON_WHATSAPP' && Boolean(c.in_wa_account));
    return matchesSearch && matchesClass && matchesCat && matchesConsent && matchesOutreach;
  });

  const inputClass =
    'px-3 py-2 text-xs rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/60 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 transition-colors';

  const inlineCellInput =
    'w-full px-2 py-1 text-xs rounded border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-emerald-500 focus:bg-white dark:focus:bg-slate-950 bg-transparent text-slate-900 dark:text-slate-100 focus:outline-none transition-colors';

  return (
    <div className="space-y-6">
      <TopLoadingBar active={loading && contacts.length > 0} />

      {/* Datalist for smart category autocomplete */}
      <datalist id="haxen-category-suggestions">
        {Array.from(new Set([...SUGGESTED_CATEGORIES, ...(liveStats?.categories || []), ...allContactCategories])).map(
          (cat) => (
            <option key={cat} value={cat} />
          )
        )}
      </datalist>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200/80 dark:border-slate-800/80">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setImportMode(importMode === 'file' ? 'none' : 'file')}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium transition-colors shadow-xs"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>AI Smart Import (.txt / .csv / .xlsx / .vcf)</span>
          </button>
          <button
            type="button"
            onClick={() => setImportMode(importMode === 'manual' ? 'none' : 'manual')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border text-xs font-medium transition-colors ${
              importMode === 'manual'
                ? 'border-emerald-600 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                : 'border-slate-200/80 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/70'
            }`}
          >
            <Wand2 className="w-3.5 h-3.5" />
            <span>Paste Messy Text</span>
          </button>
          <button
            type="button"
            onClick={() => setImportMode(importMode === 'url' ? 'none' : 'url')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border text-xs font-medium transition-colors ${
              importMode === 'url'
                ? 'border-emerald-600 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                : 'border-slate-200/80 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/70'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>Import from URL</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAddForm(!showAddForm)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-medium transition-colors ${
              showAddForm
                ? 'border-emerald-600 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                : 'border-slate-200/80 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/70'
            }`}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Contact</span>
          </button>
        </div>

        <button
          type="button"
          disabled={exporting}
          onClick={() => void handleExportCsv()}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200/80 dark:border-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium hover:bg-slate-100/80 dark:hover:bg-slate-800/70 disabled:opacity-60 transition-colors"
        >
          {exporting ? <Spinner className="w-3.5 h-3.5" /> : <Download className="w-3.5 h-3.5" />}
          <span>Export CSV</span>
        </button>
      </div>

      {notice && (
        <div className="flex items-center justify-between gap-2 px-4 py-2.5 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs text-emerald-800 dark:text-emerald-300">
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {notice}
          </span>
          <button type="button" onClick={() => setNotice(null)} className="opacity-70 hover:opacity-100">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {error && (
        <div className="flex items-center justify-between gap-2 px-4 py-2.5 rounded-lg border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
          <span className="inline-flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {error}
          </span>
          <button type="button" onClick={() => setError(null)} className="opacity-70 hover:opacity-100">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Single Contact Add */}
      {showAddForm && (
        <form
          onSubmit={handleAddSingle}
          className="pb-6 border-b border-slate-200/80 dark:border-slate-800/80 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3"
        >
          <input
            type="text"
            required
            placeholder="Customer Name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            className={inputClass}
          />
          <input
            type="text"
            required
            placeholder="WhatsApp (+923001234567)"
            value={newPhone}
            onChange={(e) => setNewPhone(e.target.value)}
            className={`${inputClass} font-mono`}
          />
          <input
            type="email"
            placeholder="Email (optional)"
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            className={inputClass}
          />
          <input
            type="text"
            placeholder="Company (optional)"
            value={newCompany}
            onChange={(e) => setNewCompany(e.target.value)}
            className={inputClass}
          />
          <input
            type="text"
            list="haxen-category-suggestions"
            placeholder="Category / Service Interest"
            value={newService}
            onChange={(e) => setNewService(e.target.value)}
            className={inputClass}
          />
          <select
            value={newConsent}
            onChange={(e) => setNewConsent(e.target.value as ConsentStatus)}
            className={inputClass}
          >
            <option value="opted_in">Opted In (Approved for Messaging)</option>
            <option value="pending">Pending Consent</option>
            <option value="opted_out">Opted Out</option>
          </select>
          <input
            type="text"
            placeholder="Custom Notes"
            value={newNotes}
            onChange={(e) => setNewNotes(e.target.value)}
            className={inputClass}
          />
          <button
            type="submit"
            disabled={addingSingle || Boolean(phoneCheck?.in_wa_account)}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-medium transition-colors"
          >
            {addingSingle && <Spinner className="w-3.5 h-3.5" />}
            <span>
              {phoneCheck?.in_wa_account
                ? 'Blocked · Already on WhatsApp'
                : addingSingle
                  ? 'Saving...'
                  : 'Save Contact'}
            </span>
          </button>

          {/* Live WhatsApp & CRM Duplicate Detection Banner */}
          {(checkingPhone || phoneCheck) && (
            <div className="sm:col-span-2 lg:col-span-4 space-y-1.5">
              {checkingPhone && (
                <div className="inline-flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                  <Spinner className="w-3 h-3" />
                  <span>Checking your WhatsApp &amp; CRM...</span>
                </div>
              )}
              {!checkingPhone && phoneCheck && phoneCheck.valid && (
                <div className="flex flex-wrap items-center gap-2">
                  {phoneCheck.already_in_crm && (
                    <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/40 text-[11px] text-amber-800 dark:text-amber-300">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        <strong>Already in CRM Website:</strong> Saved as <strong>{phoneCheck.crm_contact_name}</strong>{' '}
                        ({phoneCheck.crm_messaged ? 'Previously Messaged' : 'Not Messaged Yet'})
                      </span>
                    </div>
                  )}
                  {phoneCheck.in_wa_account && (
                    <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50/85 dark:bg-rose-950/40 text-[11px] text-rose-800 dark:text-rose-300">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        <strong>Already on your WhatsApp (Blocked):</strong>
                        {phoneCheck.wa_saved_name ? ` ${phoneCheck.wa_saved_name} · ` : ' '}
                        {phoneCheck.wa_has_messages
                          ? 'Existing WhatsApp chat/messages found'
                          : 'Saved in your WhatsApp contacts'}{' '}
                        — will NOT be added to list, chat, or messaged.
                      </span>
                    </div>
                  )}
                  {!phoneCheck.in_wa_account && phoneCheck.registered_on_wa === false && (
                    <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50/80 dark:bg-rose-950/40 text-[11px] text-rose-700 dark:text-rose-300">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>This number does not appear to be registered on WhatsApp.</span>
                    </div>
                  )}
                  {!phoneCheck.in_wa_account && !phoneCheck.already_in_crm && phoneCheck.registered_on_wa === true && (
                    <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/60 dark:bg-emerald-950/30 text-[11px] text-emerald-700 dark:text-emerald-300">
                      <Check className="w-3.5 h-3.5 shrink-0" />
                      <span>Valid WhatsApp number — new to both your WhatsApp &amp; CRM.</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </form>
      )}

      {/* Smart Import Studio Panel */}
      {importMode !== 'none' && (
        <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-950/60 p-4 space-y-4 shadow-xs">
          {/* Smart Engine Settings Row */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200/70 dark:border-slate-800/70">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                <Sparkles className="w-4 h-4" />
              </div>
              <div>
                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  AI Smart Contact Extractor
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Auto-detects Client Name, Phone Number, Category, Company, Email &amp; Notes from any messy text or file
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 text-xs cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={useAiImport}
                  onChange={(e) => setUseAiImport(e.target.checked)}
                  className="accent-emerald-600"
                />
                <Sparkles className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                <span className="font-medium text-slate-700 dark:text-slate-200">AI Auto-Detect</span>
              </label>

              <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60">
                <Globe className="w-3.5 h-3.5 text-slate-400" />
                <select
                  value={defaultCountryCode}
                  onChange={(e) => setDefaultCountryCode(e.target.value)}
                  className="bg-transparent text-xs text-slate-700 dark:text-slate-200 focus:outline-none"
                  title="Default Country Code for local numbers like 0300-1234567"
                >
                  {COUNTRY_OPTIONS.map((c) => (
                    <option key={c.code} value={c.code} className="bg-white dark:bg-slate-900">
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>

              <input
                type="text"
                list="haxen-category-suggestions"
                value={defaultCategory}
                onChange={(e) => setDefaultCategory(e.target.value)}
                placeholder="Default Category (auto)"
                className="w-40 px-2.5 py-1.5 text-xs rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 text-slate-800 dark:text-slate-200 focus:outline-none focus:border-emerald-500"
              />

              <button
                type="button"
                onClick={() => setImportMode('none')}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                title="Close Import Panel"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* File Upload Dropzone */}
          {importMode === 'file' && (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => void handleDrop(e)}
              className={`relative rounded-xl border-2 border-dashed p-6 text-center transition-colors ${
                dragActive
                  ? 'border-emerald-500 bg-emerald-50/60 dark:bg-emerald-950/20'
                  : 'border-slate-200 dark:border-slate-800 hover:border-emerald-400/70 bg-slate-50/40 dark:bg-slate-900/30'
              }`}
            >
              <div className="flex flex-col items-center gap-2.5">
                <div className="w-10 h-10 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                  {parsing ? <Spinner className="w-5 h-5" /> : <FileText className="w-5 h-5" />}
                </div>
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    {parsing
                      ? `Analyzing ${uploadedFileName || 'file'} with ${useAiImport ? 'AI + Smart Rules' : 'Smart Local Engine'}...`
                      : 'Drop any .txt, .csv, .xlsx, .tsv, .vcf, or .json file here'}
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 max-w-xl mx-auto">
                    Messy WhatsApp lead lists, multi-line notes, paragraphs, Urdu/English mixed text, or standard Excel/CSV — numbers, names, and categories are separated automatically.
                  </p>
                </div>
                <label className="mt-1 inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium cursor-pointer hover:opacity-90 transition-opacity">
                  <Upload className="w-3.5 h-3.5" />
                  <span>{parsing ? 'Extracting...' : 'Choose File'}</span>
                  <input
                    type="file"
                    accept=".txt,.csv,.xlsx,.xls,.tsv,.vcf,.json,.md"
                    disabled={parsing}
                    onChange={(e) => void handleFileUpload(e)}
                    className="hidden"
                  />
                </label>
              </div>
            </div>
          )}

          {/* Smart Paste Raw Text */}
          {importMode === 'manual' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-medium text-slate-800 dark:text-slate-200">
                  Paste any unstructured text, WhatsApp leads, or multi-line contact list
                </div>
                <button
                  type="button"
                  onClick={() => setManualText(SAMPLE_MESSY_TEXT)}
                  className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400 hover:underline"
                >
                  Load messy sample
                </button>
              </div>
              <textarea
                rows={6}
                value={manualText}
                onChange={(e) => setManualText(e.target.value)}
                placeholder={`Paste anything here, e.g.:\n=== Pharmacies ===\nHanan Pharmacy - 0300-1234567 - RYK\nBilal Traders | 0321 9876543 | Needs Website\nAli Khan 03451112223 Real Estate`}
                className={`w-full font-mono leading-relaxed ${inputClass}`}
              />
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Pakistani numbers (<code className="font-mono">03xx-xxxxxxx</code>) automatically convert to <code className="font-mono">+923xx...</code>
                </span>
                <button
                  type="button"
                  disabled={parsing}
                  onClick={() => void handleParseManualOrUrl('manual')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium disabled:opacity-60 transition-colors"
                >
                  {parsing ? <Spinner className="w-3.5 h-3.5" /> : <Sparkles className="w-3.5 h-3.5" />}
                  <span>{parsing ? 'Smart Extracting...' : 'Extract & Preview Contacts'}</span>
                </button>
              </div>
            </div>
          )}

          {/* URL Import */}
          {importMode === 'url' && (
            <div className="space-y-3">
              <div className="text-xs font-medium text-slate-800 dark:text-slate-200">
                Import Contact File from Public HTTPS URL (.txt / .csv / .xlsx / .json)
              </div>
              <div className="flex gap-2">
                <input
                  type="url"
                  value={fileUrl}
                  onChange={(e) => setFileUrl(e.target.value)}
                  placeholder="Enter public HTTPS file URL (.txt, .csv, .xlsx)"
                  className={`flex-1 ${inputClass}`}
                />
                <button
                  type="button"
                  disabled={parsing}
                  onClick={() => void handleParseManualOrUrl('url')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium whitespace-nowrap disabled:opacity-60 transition-colors"
                >
                  {parsing ? <Spinner className="w-3.5 h-3.5" /> : <Sparkles className="w-3.5 h-3.5" />}
                  <span>{parsing ? 'Fetching & Extracting...' : 'Fetch & Smart Extract'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Advanced Inline-Editable Import Preview Table */}
      {previewRows && liveStats && (
        <div className="border border-emerald-500/30 dark:border-emerald-500/20 rounded-xl overflow-hidden bg-white dark:bg-slate-950 shadow-sm">
          {/* Header & Engine Badge */}
          <div className="px-4 py-3 border-b border-slate-200/80 dark:border-slate-800/80 bg-slate-50/80 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Smart Import Preview
                </span>
                {importMeta && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20">
                    <Sparkles className="w-2.5 h-2.5" />
                    {importMeta.engine === 'ai' || importMeta.engine === 'hybrid'
                      ? `${importMeta.engine === 'hybrid' ? 'Hybrid AI' : 'AI'}: ${importMeta.provider_used || 'AI'} · ${importMeta.model_used || ''}`
                      : importMeta.engine === 'structured'
                        ? 'Structured Smart Parser'
                        : 'Smart Local Engine'}
                  </span>
                )}
                {uploadedFileName && (
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[200px]">
                    ({uploadedFileName})
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600 dark:text-slate-400">
                <span>
                  <strong className="text-slate-900 dark:text-slate-100">{liveStats.total}</strong> detected
                </span>
                <span className="text-emerald-600 dark:text-emerald-400">
                  <strong>{liveStats.valid}</strong> ready
                </span>
                <span className="text-amber-600 dark:text-amber-400">
                  <strong>{liveStats.duplicates}</strong> duplicates
                </span>
                <span className="text-red-600 dark:text-red-400">
                  <strong>{liveStats.invalid}</strong> need fix
                </span>
                {importMeta?.ai_fallback_reason && (
                  <span className="text-amber-600 dark:text-amber-400" title={importMeta.ai_fallback_reason}>
                    · Local fallback used
                  </span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setPreviewRows(null);
                  setImportMeta(null);
                }}
                className="px-3 py-1.5 rounded-lg border border-slate-200/80 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={committing || liveStats.selected === 0}
                onClick={() => void handleCommitImport()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-medium transition-colors"
              >
                {committing ? <Spinner className="w-3.5 h-3.5" /> : <Check className="w-3.5 h-3.5" />}
                <span>
                  {committing ? 'Importing...' : `Import ${liveStats.selected} Selected`}
                </span>
              </button>
            </div>
          </div>

          {/* Filter, Bulk Category & Selection Controls */}
          <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800/70 bg-white dark:bg-slate-950 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['all', `All (${liveStats.total})`],
                  ['valid', `Valid (${liveStats.valid})`],
                  ['on_wa', `On Your WA (${liveStats.onWaAccount})`],
                  ['duplicates', `Duplicates (${liveStats.duplicates})`],
                  ['invalid', `Needs Fix (${liveStats.invalid})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setPreviewFilter(key)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                    previewFilter === key
                      ? key === 'on_wa'
                        ? 'bg-teal-600 text-white'
                        : 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                      : 'bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                  }`}
                >
                  {label}
                </button>
              ))}

              {liveStats.categories.length > 1 && (
                <select
                  value={previewCategoryFilter}
                  onChange={(e) => setPreviewCategoryFilter(e.target.value)}
                  className="ml-1 px-2 py-1 text-[11px] rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 focus:outline-none"
                >
                  <option value="ALL">All Categories ({liveStats.categories.length})</option>
                  {liveStats.categories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3 h-3 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={previewSearch}
                  onChange={(e) => setPreviewSearch(e.target.value)}
                  placeholder="Filter preview..."
                  className="pl-7 pr-2.5 py-1 text-[11px] w-36 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 text-slate-800 dark:text-slate-200 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="inline-flex items-center gap-1">
                <input
                  type="text"
                  list="haxen-category-suggestions"
                  value={bulkCategoryInput}
                  onChange={(e) => setBulkCategoryInput(e.target.value)}
                  placeholder="Bulk set category..."
                  className="px-2 py-1 text-[11px] w-36 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 text-slate-800 dark:text-slate-200 focus:outline-none focus:border-emerald-500"
                />
                <button
                  type="button"
                  disabled={!bulkCategoryInput.trim()}
                  onClick={handleApplyBulkCategory}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-100 dark:bg-slate-800 hover:bg-emerald-600 hover:text-white text-[11px] font-medium text-slate-700 dark:text-slate-200 disabled:opacity-40 transition-colors"
                  title="Apply category to all checked rows"
                >
                  <Tag className="w-3 h-3" />
                  Apply
                </button>
              </div>

              <div className="flex items-center gap-1 text-[11px]">
                <button
                  type="button"
                  onClick={() => handleBulkSelect('valid')}
                  className="px-2 py-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-emerald-600 dark:text-emerald-400 font-medium"
                >
                  Valid Only
                </button>
                <button
                  type="button"
                  onClick={() => handleBulkSelect('include_dups')}
                  className="px-2 py-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-amber-600 dark:text-amber-400 font-medium"
                  title="Check duplicates too so they update existing CRM contacts"
                >
                  +Update Dups
                </button>
                <button
                  type="button"
                  onClick={() => handleBulkSelect('none')}
                  className="px-2 py-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 font-medium"
                >
                  None
                </button>
              </div>
            </div>
          </div>

          {/* Inline Editable Table */}
          <div className="max-h-[420px] rp-scroll overflow-x-auto">
            <table className="w-full text-left text-xs min-w-[860px]">
              <thead className="sticky top-0 z-10 bg-slate-50/95 dark:bg-slate-900/95 backdrop-blur-xs text-slate-500 border-b border-slate-200/80 dark:border-slate-800/80">
                <tr>
                  <th className="px-3 py-2 font-medium w-10">Save</th>
                  <th className="px-2 py-2 font-medium min-w-[160px]">Client Name</th>
                  <th className="px-2 py-2 font-medium min-w-[155px]">Phone (E.164)</th>
                  <th className="px-2 py-2 font-medium min-w-[155px]">Category</th>
                  <th className="px-2 py-2 font-medium min-w-[150px]">Company / Email</th>
                  <th className="px-2 py-2 font-medium min-w-[160px]">Notes</th>
                  <th className="px-3 py-2 font-medium w-36">Status</th>
                  <th className="px-2 py-2 w-8"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/60 dark:divide-slate-800/60">
                {visiblePreviewRows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                      No preview rows match this filter.
                    </td>
                  </tr>
                ) : (
                  visiblePreviewRows.map(({ row, index }) => (
                    <tr
                      key={`${row.row_index}-${index}`}
                      className={`transition-colors ${
                        !row.is_valid_e164
                          ? 'bg-red-50/40 dark:bg-red-950/15'
                          : row.in_wa_account
                            ? 'bg-teal-50/45 dark:bg-teal-950/20 opacity-75'
                            : row.is_duplicate
                              ? 'bg-amber-50/35 dark:bg-amber-950/10'
                              : 'hover:bg-slate-50/70 dark:hover:bg-slate-900/40'
                      }`}
                    >
                      <td className="px-3 py-1.5">
                        <input
                          type="checkbox"
                          disabled={!row.is_valid_e164 || Boolean(row.in_wa_account)}
                          checked={!row.in_wa_account && row.approved}
                          onChange={(e) => updatePreviewRow(index, { approved: e.target.checked })}
                          title={
                            row.in_wa_account
                              ? 'Already on your WhatsApp — blocked from import & messaging'
                              : undefined
                          }
                          className="accent-emerald-600 cursor-pointer disabled:cursor-not-allowed"
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="text"
                          value={row.full_name}
                          onChange={(e) => updatePreviewRow(index, { full_name: e.target.value })}
                          placeholder="Client Name"
                          className={`${inlineCellInput} font-medium`}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="text"
                          value={row.phone_e164}
                          onChange={(e) => updatePreviewRow(index, { phone_e164: e.target.value })}
                          placeholder="+923001234567"
                          className={`${inlineCellInput} font-mono ${
                            !row.is_valid_e164 ? 'text-red-600 dark:text-red-400 border-red-300 dark:border-red-800' : ''
                          }`}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="text"
                          list="haxen-category-suggestions"
                          value={row.service_interest}
                          onChange={(e) => updatePreviewRow(index, { service_interest: e.target.value })}
                          placeholder="Category"
                          className={`${inlineCellInput} text-emerald-700 dark:text-emerald-400 font-medium`}
                        />
                      </td>
                      <td className="px-2 py-1.5 space-y-0.5">
                        <input
                          type="text"
                          value={row.company}
                          onChange={(e) => updatePreviewRow(index, { company: e.target.value })}
                          placeholder="Company"
                          className={`${inlineCellInput} py-0.5`}
                        />
                        <input
                          type="text"
                          value={row.email}
                          onChange={(e) => updatePreviewRow(index, { email: e.target.value })}
                          placeholder="Email"
                          className={`${inlineCellInput} py-0.5 text-[11px] text-slate-500 dark:text-slate-400`}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="text"
                          value={row.notes}
                          onChange={(e) => updatePreviewRow(index, { notes: e.target.value })}
                          placeholder="Notes / Address"
                          className={`${inlineCellInput} text-slate-600 dark:text-slate-400`}
                        />
                      </td>
                      <td className="px-3 py-1.5 space-y-1">
                        <div>
                          {!row.is_valid_e164 ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300">
                              <X className="w-2.5 h-2.5" /> Fix Phone
                            </span>
                          ) : row.is_duplicate ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300">
                              <RefreshCw className="w-2.5 h-2.5" />
                              {row.duplicate_source === 'existing_crm' ? 'In CRM' : 'Dup in File'}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300">
                              <Check className="w-2.5 h-2.5" />
                              {row.extraction_source === 'ai'
                                ? `AI ${row.confidence ? `${row.confidence}%` : ''}`
                                : row.extraction_source === 'structured'
                                  ? 'Verified'
                                  : 'Smart'}
                            </span>
                          )}
                        </div>
                        {row.in_wa_account && (
                          <span
                            title={`Already exists on your WhatsApp${row.wa_saved_name ? ` as "${row.wa_saved_name}"` : ''}${row.wa_has_messages ? ' (has chat history)' : ' (saved in WhatsApp)'}`}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-teal-100 dark:bg-teal-950/70 text-teal-800 dark:text-teal-300"
                          >
                            <CheckCircle2 className="w-2.5 h-2.5" />
                            On Your WA{row.wa_saved_name ? ` · ${row.wa_saved_name}` : ''}
                          </span>
                        )}
                        {!row.in_wa_account && row.registered_on_wa === false && row.is_valid_e164 && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300">
                            <AlertCircle className="w-2.5 h-2.5" /> Not on WA
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        <button
                          type="button"
                          onClick={() => removePreviewRow(index)}
                          className="p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                          title="Remove row"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Outreach Quick-Filter Pills + 1-Click Unmessaged Broadcast */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ['ALL', `All (${contacts.length})`, 'slate'],
              ['NEVER_MESSAGED', `Not Messaged (${unmessagedCount})`, 'amber'],
              ['MESSAGED', `Messaged (${messagedCount})`, 'emerald'],
              ['ON_WHATSAPP', `Already on Your WhatsApp (${onWaAccountCount})`, 'teal'],
            ] as const
          ).map(([key, label, tone]) => {
            const active = outreachFilter === key;
            const activeCls =
              tone === 'amber'
                ? 'bg-amber-500 text-white border-amber-500 shadow-xs'
                : tone === 'emerald'
                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                  : tone === 'teal'
                    ? 'bg-teal-600 text-white border-teal-600 shadow-xs'
                    : 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100';
            return (
              <button
                key={key}
                type="button"
                onClick={() => setOutreachFilter(key)}
                className={`px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                  active
                    ? activeCls
                    : 'border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-950/60 text-slate-600 dark:text-slate-300 hover:bg-slate-100/80 dark:hover:bg-slate-900'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {unmessagedCount > 0 && (
            <button
              type="button"
              onClick={openUnmessagedBroadcast}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-xs font-medium transition-colors shadow-xs"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Message All Unmessaged ({unmessagedCount})</span>
            </button>
          )}
        </div>
      </div>

      {/* Bulk Selection Action Bar */}
      {selectedIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/8 dark:bg-emerald-950/30">
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <span className="font-semibold text-emerald-800 dark:text-emerald-300">
              {selectedIds.length} contact{selectedIds.length === 1 ? '' : 's'} selected
            </span>
            <button
              type="button"
              onClick={selectAllUnmessaged}
              className="text-[11px] font-medium text-amber-700 dark:text-amber-400 hover:underline"
            >
              Select All Unmessaged ({unmessagedCount})
            </button>
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
            >
              Clear
            </button>
          </div>
          <button
            type="button"
            onClick={() => {
              setBroadcastOnlyUnmessaged(false);
              setShowBroadcastModal(true);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium transition-colors shadow-xs"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Send Same Message / Voice ({selectedIds.length})</span>
          </button>
        </div>
      )}

      {/* Search & Filter Bar */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, E.164 number, category, company, or notes..."
            className={`w-full pl-9 pr-3.5 ${inputClass}`}
          />
        </div>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className={inputClass}
        >
          <option value="ALL">All Categories</option>
          {allContactCategories.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>

        <select
          value={classFilter}
          onChange={(e) => setClassFilter(e.target.value)}
          className={inputClass}
        >
          <option value="ALL">All Classifications</option>
          {LEAD_CLASSIFICATIONS.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>

        <select
          value={consentFilter}
          onChange={(e) => setConsentFilter(e.target.value)}
          className={inputClass}
        >
          <option value="ALL">All Consent Statuses</option>
          <option value="opted_in">Opted In</option>
          <option value="pending">Pending</option>
          <option value="opted_out">Opted Out</option>
        </select>
      </div>

      {/* Contacts Table */}
      <div className="border-t border-b border-slate-200/80 dark:border-slate-800/80">
        <div className="max-h-[62vh] rp-scroll overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 z-10 bg-slate-50/95 dark:bg-slate-900/95 backdrop-blur-xs text-slate-500 dark:text-slate-400 border-b border-slate-200/80 dark:border-slate-800/80">
              <tr>
                <th className="px-3 py-3 w-9">
                  <input
                    type="checkbox"
                    checked={filtered.length > 0 && filtered.every((c) => selectedIds.includes(c.id))}
                    onChange={toggleSelectAllVisible}
                    className="accent-emerald-600 cursor-pointer"
                    title="Select all visible contacts"
                  />
                </th>
                <th className="px-4 py-3 font-medium">Contact</th>
                <th className="px-4 py-3 font-medium">WhatsApp (E.164)</th>
                <th className="px-4 py-3 font-medium">Category / Service</th>
                <th className="px-4 py-3 font-medium">Outreach Status</th>
                <th className="px-4 py-3 font-medium">Classification</th>
                <th className="px-4 py-3 font-medium">Consent</th>
                <th className="px-4 py-3 font-medium">Last Activity / Notes</th>
                <th className="px-4 py-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
              {loading && contacts.length === 0 ? (
                <SkeletonTableRows rows={6} cols={9} />
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-slate-500 dark:text-slate-400">
                    No contacts match the current filters. Use AI Smart Import or Add Contact to build your WhatsApp CRM list.
                  </td>
                </tr>
              ) : (
                filtered.map((c) => {
                  const isSelected = selectedIds.includes(c.id);
                  const isUnmessaged = c.never_messaged ?? !c.last_message_at;
                  return (
                    <tr
                      key={c.id}
                      className={`transition-colors ${
                        isSelected
                          ? 'bg-emerald-50/60 dark:bg-emerald-950/20'
                          : 'hover:bg-slate-50/70 dark:hover:bg-slate-900/40'
                      }`}
                    >
                      <td className="px-3 py-3">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectContact(c.id)}
                          className="accent-emerald-600 cursor-pointer"
                        />
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{c.full_name}</div>
                        <div className="text-slate-500 dark:text-slate-400">
                          {c.company || c.email || '—'}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                          {c.phone_e164}
                        </div>
                        {c.in_wa_account && (
                          <span
                            title={`Already exists on your WhatsApp${c.wa_saved_name ? ` as "${c.wa_saved_name}"` : ''}${c.wa_has_messages ? ' (has chat history)' : ' (in WhatsApp contacts)'}`}
                            className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-teal-100 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300"
                          >
                            <CheckCircle2 className="w-2.5 h-2.5" />
                            On Your WhatsApp{c.wa_saved_name ? ` · ${c.wa_saved_name}` : ''}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300">
                          {c.service_interest}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        {isUnmessaged ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300">
                            <MessageSquareOff className="w-2.5 h-2.5" />
                            Not Messaged
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300">
                            <MessageSquare className="w-2.5 h-2.5" />
                            Messaged{c.outbound_message_count ? ` (${c.outbound_message_count})` : ''}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <select
                          value={c.lead_classification}
                          onChange={(e) =>
                            void handleClassificationChange(c.id, e.target.value as LeadClassification)
                          }
                          className="px-2 py-1 text-xs rounded-md border border-slate-200/80 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                        >
                          {LEAD_CLASSIFICATIONS.map((cat) => (
                            <option key={cat} value={cat}>
                              {cat}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-4 py-3">
                        <select
                          value={c.consent_status}
                          onChange={(e) => void handleConsentChange(c.id, e.target.value as ConsentStatus)}
                          className="px-2 py-1 text-xs rounded-md border border-slate-200/80 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                        >
                          <option value="opted_in">opted_in</option>
                          <option value="pending">pending</option>
                          <option value="opted_out">opted_out</option>
                        </select>
                      </td>
                      <td
                        className="px-4 py-3 text-slate-500 dark:text-slate-400 max-w-[220px] truncate"
                        title={c.notes || c.last_reply_text || c.last_message_text || ''}
                      >
                        {c.last_reply_text || c.last_message_text || c.notes || `Follow-up: ${c.follow_up_status}`}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => void handleDelete(c.id)}
                          aria-label={`Delete ${c.full_name}`}
                          className="p-1.5 rounded-md text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Bulk Same-Message / Voice / Media Broadcast Modal */}
      {showBroadcastModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
          <form
            onSubmit={handleSendBroadcast}
            className="w-full max-w-lg rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-950 shadow-2xl overflow-hidden"
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200/80 dark:border-slate-800">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Send Same Message to{' '}
                  {broadcastOnlyUnmessaged
                    ? `All Unmessaged (${unmessagedCount})`
                    : `${selectedIds.length} Selected Contact${selectedIds.length === 1 ? '' : 's'}`}
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Sends in background with anti-ban delay. Sent contacts automatically move out of Not Messaged.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowBroadcastModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[75vh] rp-scroll">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    WhatsApp Text Message (optional if sending Voice/Media)
                  </label>
                  <div className="flex items-center gap-1">
                    {['{{name}}', '{{company}}', '{{service}}'].map((token) => (
                      <button
                        key={token}
                        type="button"
                        onClick={() => setBroadcastText((prev) => `${prev}${prev ? ' ' : ''}${token}`)}
                        className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/15"
                      >
                        {token}
                      </button>
                    ))}
                  </div>
                </div>
                <textarea
                  rows={4}
                  value={broadcastText}
                  onChange={(e) => setBroadcastText(e.target.value)}
                  placeholder="Assalam o Alaikum {{name}}, humne aap ke liye ek special offer tayyar ki hai..."
                  className={`w-full ${inputClass}`}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                    <Mic className="w-3 h-3 text-emerald-600" />
                    Attach Voice Note (PTT)
                  </label>
                  <select
                    value={broadcastVoiceId}
                    onChange={(e) => setBroadcastVoiceId(e.target.value)}
                    className={`w-full ${inputClass}`}
                  >
                    <option value="">No Voice Note</option>
                    {mediaFiles
                      .filter((m) => m.mime_type.startsWith('audio/'))
                      .map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.title} ({m.file_name})
                        </option>
                      ))}
                  </select>
                </div>

                <div>
                  <label className="flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                    <Paperclip className="w-3 h-3 text-emerald-600" />
                    Attach Image / Video / PDF
                  </label>
                  <select
                    value={broadcastAttachId}
                    onChange={(e) => setBroadcastAttachId(e.target.value)}
                    className={`w-full ${inputClass}`}
                  >
                    <option value="">No Media Attachment</option>
                    {mediaFiles
                      .filter((m) => !m.mime_type.startsWith('audio/'))
                      .map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.title} ({m.file_name})
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              {broadcastAttachId && (
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Media Caption (optional)
                  </label>
                  <input
                    type="text"
                    value={broadcastAttachCaption}
                    onChange={(e) => setBroadcastAttachCaption(e.target.value)}
                    placeholder="Caption for your image/PDF/video..."
                    className={`w-full ${inputClass}`}
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Anti-Ban Delay (seconds)
                  </label>
                  <input
                    type="number"
                    min={3}
                    max={60}
                    value={broadcastStagger}
                    onChange={(e) => setBroadcastStagger(Number(e.target.value) || 6)}
                    className={`w-full ${inputClass}`}
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Max Contacts Limit (optional)
                  </label>
                  <input
                    type="number"
                    min={1}
                    placeholder="Send to all"
                    value={broadcastLimit}
                    onChange={(e) => setBroadcastLimit(e.target.value)}
                    className={`w-full ${inputClass}`}
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={broadcastOnlyUnmessaged}
                  onChange={(e) => setBroadcastOnlyUnmessaged(e.target.checked)}
                  className="accent-emerald-600"
                />
                <span>Strictly skip anyone who was already messaged before</span>
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-200/80 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/40">
              <button
                type="button"
                onClick={() => setShowBroadcastModal(false)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  broadcastSending ||
                  (!broadcastText.trim() && !broadcastVoiceId && !broadcastAttachId)
                }
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-medium transition-colors"
              >
                {broadcastSending ? <Spinner className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />}
                <span>{broadcastSending ? 'Starting...' : 'Send Broadcast Now'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

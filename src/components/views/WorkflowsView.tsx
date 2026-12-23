import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  Play,
  Save,
  Trash2,
  GitBranch,
  Zap,
  Filter,
  MessageSquare,
  Bot,
  Tag,
  Briefcase,
  Clock,
  UserCheck,
  Globe,
  CheckCircle2,
  XCircle,
  SkipForward,
  History,
  SlidersHorizontal,
  FlaskConical,
  Sparkles,
  ZoomIn,
  ZoomOut,
  Maximize2,
  LayoutGrid,
  X,
  ChevronDown,
  Copy,
  ArrowLeft,
  ArrowRight,
  GripHorizontal,
  Mic,
  Image as ImageIcon,
  Timer,
  StickyNote,
  PauseCircle,
  Mail,
  Users,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { Spinner } from '../ui/LoadingState';
import {
  DEAL_STAGES,
  LEAD_CLASSIFICATIONS,
  type ConsentStatus,
  type Contact,
  type DealStage,
  type LeadClassification,
  type LeadStatus,
  type MediaFile,
  type StaffProfile,
  type Workflow,
  type WorkflowNode,
  type WorkflowNodeCategory,
  type WorkflowNodeType,
  type WorkflowRun,
} from '../../types/crm';

interface NodeCatalogItem {
  type: WorkflowNodeType;
  category: WorkflowNodeCategory;
  label: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  defaultConfig: WorkflowNode['config'];
}

const NODE_WIDTH = 264;
const NODE_HEIGHT = 128;

const NODE_CATALOG: NodeCatalogItem[] = [
  {
    type: 'trigger_whatsapp_message',
    category: 'trigger',
    label: 'WhatsApp Message Received',
    description: 'Fires on any inbound customer WhatsApp message',
    icon: Zap,
    defaultConfig: {},
  },
  {
    type: 'trigger_keyword',
    category: 'trigger',
    label: 'Keyword Trigger',
    description: 'Fires when inbound message matches specific keywords',
    icon: Zap,
    defaultConfig: { keywords: ['website', 'web app'], match_mode: 'any' },
  },
  {
    type: 'trigger_new_contact',
    category: 'trigger',
    label: 'New Contact / Import Trigger',
    description: 'Auto-fires when contacts are added or imported (with anti-ban stagger)',
    icon: Zap,
    defaultConfig: { source_filter: 'any', category_filter: '' },
  },
  {
    type: 'condition_keyword',
    category: 'condition',
    label: 'IF Keyword Match',
    description: 'Continue only if customer message contains keywords',
    icon: Filter,
    defaultConfig: { keywords: ['price', 'quote'], match_mode: 'any' },
  },
  {
    type: 'condition_service',
    category: 'condition',
    label: 'IF Category / Service',
    description: 'Continue only if contact category or service matches',
    icon: Filter,
    defaultConfig: { service_match: 'Website Development' },
  },
  {
    type: 'condition_consent',
    category: 'condition',
    label: 'IF Consent Status',
    description: 'Verify contact opt-in or consent state before continuing',
    icon: Filter,
    defaultConfig: { required_consent: 'opted_in' },
  },
  {
    type: 'condition_has_email',
    category: 'condition',
    label: 'IF Has Email / Company',
    description: 'Continue only when contact has email or company info',
    icon: Mail,
    defaultConfig: { require_field: 'either' },
  },
  {
    type: 'action_delay',
    category: 'action',
    label: 'Smart Delay / Wait',
    description: 'Pause before next step with optional human random jitter',
    icon: Timer,
    defaultConfig: { delay_seconds: 5, random_jitter: true },
  },
  {
    type: 'action_send_whatsapp',
    category: 'action',
    label: 'Send WhatsApp Text',
    description: 'Send an instant templated WhatsApp text message',
    icon: MessageSquare,
    defaultConfig: {
      message_template:
        'Assalam-o-Alaikum {{name}}, thanks for connecting with HAXEN! How can we help with your {{category}} needs?',
    },
  },
  {
    type: 'action_send_voice',
    category: 'action',
    label: 'Send Voice Note (PTT)',
    description: 'Send an audio file from Voice & Media Library as a WhatsApp voice note',
    icon: Mic,
    defaultConfig: { media_file_id: '', as_voice_note: true },
  },
  {
    type: 'action_send_media',
    category: 'action',
    label: 'Send Image / Video / Doc',
    description: 'Send any file from Media Library with an optional caption',
    icon: ImageIcon,
    defaultConfig: { media_file_id: '', media_caption: 'Hi {{name}}, sharing our portfolio & details!' },
  },
  {
    type: 'action_ai_reply',
    category: 'action',
    label: 'AI Smart Message / Reply',
    description: 'Send an AI personalized intro (for new imports) or smart inbound reply',
    icon: Bot,
    defaultConfig: {
      ai_prompt:
        'Respond warmly as HAXEN Solutions Consultant. Qualify budget, timeline, and core requirements.',
      fallback_message:
        'Thank you for reaching out to HAXEN! Our team will review your requirements and respond shortly.',
    },
  },
  {
    type: 'action_classify_contact',
    category: 'action',
    label: 'Classify & Update Lead',
    description: 'Tag lead classification, service interest, and status',
    icon: Tag,
    defaultConfig: {
      lead_classification: 'Wants Website',
      service_interest: 'Website Development',
      lead_status: 'qualified',
    },
  },
  {
    type: 'action_add_note',
    category: 'action',
    label: 'Add Contact Note / Tag',
    description: 'Append a custom tag or note to the contact record',
    icon: StickyNote,
    defaultConfig: { note_text: 'Auto-messaged via workflow' },
  },
  {
    type: 'action_toggle_ai',
    category: 'action',
    label: 'Pause / Resume Chat AI',
    description: 'Turn AI auto-reply ON or OFF for this contact',
    icon: PauseCircle,
    defaultConfig: { ai_enabled: true },
  },
  {
    type: 'action_create_deal',
    category: 'action',
    label: 'Create Pipeline Deal',
    description: 'Automatically add a deal card to Sales Pipeline',
    icon: Briefcase,
    defaultConfig: {
      deal_title_template: '{{name}} — Website Project',
      deal_value: 85000,
      deal_currency: 'PKR',
      deal_stage: 'qualified',
    },
  },
  {
    type: 'action_schedule_followup',
    category: 'action',
    label: 'Schedule Follow-Up',
    description: 'Queue an automated WhatsApp follow-up reminder',
    icon: Clock,
    defaultConfig: {
      delay_hours: 24,
      followup_message:
        'Hi {{name}}, just checking in on your project inquiry. Would you like to schedule a quick call?',
    },
  },
  {
    type: 'action_assign_agent',
    category: 'action',
    label: 'Assign Human Agent',
    description: 'Route conversation to a team member',
    icon: UserCheck,
    defaultConfig: { agent_id: '' },
  },
  {
    type: 'action_http_webhook',
    category: 'action',
    label: 'HTTP Webhook Call',
    description: 'Send JSON payload to an external endpoint or automation',
    icon: Globe,
    defaultConfig: { webhook_url: '', webhook_method: 'POST' },
  },
];

const LEAD_STATUSES: LeadStatus[] = [
  'new',
  'contacted',
  'engaged',
  'qualified',
  'converted',
  'closed',
  'opted_out',
];

const CONSENT_STATUSES: ConsentStatus[] = ['opted_in', 'pending', 'opted_out'];
const VARIABLES = ['{{name}}', '{{phone}}', '{{service}}', '{{company}}', '{{message}}'];

function getCatalogItem(type: WorkflowNodeType): NodeCatalogItem {
  return NODE_CATALOG.find((item) => item.type === type) || NODE_CATALOG[0];
}

function getCategoryStyles(category: WorkflowNodeCategory) {
  if (category === 'trigger') {
    return {
      rail: 'bg-amber-500',
      badge: 'bg-amber-500/12 text-amber-700 dark:text-amber-400 border-amber-500/25',
      iconBg: 'bg-amber-500/12 text-amber-600 dark:text-amber-400',
      port: 'bg-amber-500',
      label: 'TRIGGER',
    };
  }
  if (category === 'condition') {
    return {
      rail: 'bg-sky-500',
      badge: 'bg-sky-500/12 text-sky-700 dark:text-sky-400 border-sky-500/25',
      iconBg: 'bg-sky-500/12 text-sky-600 dark:text-sky-400',
      port: 'bg-sky-500',
      label: 'CONDITION',
    };
  }
  return {
    rail: 'bg-emerald-500',
    badge: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/25',
    iconBg: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400',
    port: 'bg-emerald-500',
    label: 'ACTION',
  };
}

function ensureNodePositions(nodes?: WorkflowNode[]): WorkflowNode[] {
  return (Array.isArray(nodes) ? nodes : []).map((n, idx) => ({
    ...n,
    config: n.config || {},
    position: n.position ?? { x: 80 + idx * 336, y: 170 },
  }));
}

function summarizeNode(node: WorkflowNode): string {
  const c = node.config || {};
  switch (node.type) {
    case 'trigger_whatsapp_message':
      return 'Any inbound WhatsApp message';
    case 'trigger_new_contact': {
      const src = c.source_filter && c.source_filter !== 'any' ? ` (${c.source_filter})` : ' (add / import)';
      const cat = c.category_filter ? ` · Cat: ${c.category_filter}` : '';
      return `New contact${src}${cat}`;
    }
    case 'trigger_keyword':
    case 'condition_keyword':
      return c.keywords && c.keywords.length > 0
        ? `Match (${c.match_mode || 'any'}): ${c.keywords.slice(0, 4).join(', ')}${c.keywords.length > 4 ? '...' : ''}`
        : 'No keywords configured';
    case 'condition_service':
      return `Category contains "${c.service_match || 'any'}"`;
    case 'condition_consent':
      return `Consent is ${c.required_consent || 'opted_in'}`;
    case 'condition_has_email':
      return `Requires ${c.require_field || 'either'} (email/company)`;
    case 'action_delay':
      return `Wait ${c.delay_seconds ?? 5}s${c.random_jitter ? ' (+jitter)' : ''}`;
    case 'action_send_whatsapp':
      return c.message_template
        ? c.message_template.slice(0, 68) + (c.message_template.length > 68 ? '...' : '')
        : 'Empty message template';
    case 'action_send_voice':
      return c.media_file_id ? 'Voice Note (selected audio)' : 'Latest Voice Note from Library';
    case 'action_send_media':
      return c.media_caption
        ? `Media: ${c.media_caption.slice(0, 56)}${c.media_caption.length > 56 ? '...' : ''}`
        : 'Send selected Media file';
    case 'action_ai_reply':
      return c.ai_prompt
        ? c.ai_prompt.slice(0, 68) + (c.ai_prompt.length > 68 ? '...' : '')
        : 'Uses active AI Provider & Personality';
    case 'action_classify_contact':
      return `${c.lead_classification || 'Interested'} · ${c.service_interest || 'General'}`;
    case 'action_add_note':
      return c.note_text ? `Note: ${c.note_text.slice(0, 56)}` : 'Append contact note';
    case 'action_toggle_ai':
      return c.ai_enabled === false ? 'Pause AI auto-reply on chat' : 'Enable AI auto-reply on chat';
    case 'action_create_deal':
      return `${c.deal_title_template || 'New Deal'} (${c.deal_currency || 'PKR'} ${c.deal_value ?? 0})`;
    case 'action_schedule_followup':
      return `After ${c.delay_hours ?? 24}h follow-up`;
    case 'action_assign_agent':
      return c.agent_id ? `Assign staff ${c.agent_id.slice(0, 8)}` : 'Auto-assign available admin';
    case 'action_http_webhook':
      return c.webhook_url ? `${c.webhook_method || 'POST'} ${c.webhook_url}` : 'Webhook endpoint not set';
    default:
      return node.description || '';
  }
}

type DrawerMode = 'closed' | 'inspector' | 'catalog' | 'ai-build' | 'simulator' | 'bulk-run' | 'logs';

export function WorkflowsView() {
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [profiles, setProfiles] = useState<StaffProfile[]>([]);
  const [mediaFiles, setMediaFiles] = useState<MediaFile[]>([]);
  const [contactCategories, setContactCategories] = useState<string[]>([]);
  const [totalOptedIn, setTotalOptedIn] = useState(0);
  const [loading, setLoading] = useState(true);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Workflow | null>(null);
  const [dirty, setDirty] = useState(false);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [drawerMode, setDrawerMode] = useState<DrawerMode>('closed');
  const [switcherOpen, setSwitcherOpen] = useState(false);

  // Canvas pan & zoom
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 32, y: 32 });
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const panDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const nodeDragRef = useRef<{
    nodeId: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  // Actions state
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiBuilding, setAiBuilding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Bulk Run state
  const [bulkCategory, setBulkCategory] = useState('ALL');
  const [bulkStagger, setBulkStagger] = useState(6);
  const [bulkOnlyUnmessaged, setBulkOnlyUnmessaged] = useState(true);
  const [bulkLimit, setBulkLimit] = useState('');
  const [bulkRunning, setBulkRunning] = useState(false);

  // Simulator state
  const [simName, setSimName] = useState('Ahmed Raza');
  const [simPhone, setSimPhone] = useState('+923001234567');
  const [simMessage, setSimMessage] = useState(
    'Salam, I need a modern business website with an admin dashboard. What is the price?'
  );
  const [simDryRun, setSimDryRun] = useState(true);
  const [simRunning, setSimRunning] = useState(false);
  const [lastSimRun, setLastSimRun] = useState<WorkflowRun | null>(null);

  async function loadAll(selectFirst = false) {
    try {
      const [wfs, runHistory, staff, media, contactsList] = await Promise.all([
        apiFetch<Workflow[]>('/api/workflows'),
        apiFetch<WorkflowRun[]>('/api/workflow-runs'),
        apiFetch<StaffProfile[]>('/api/profiles'),
        apiFetch<MediaFile[]>('/api/media').catch(() => [] as MediaFile[]),
        apiFetch<Contact[]>('/api/contacts').catch(() => [] as Contact[]),
      ]);
      const normalized = wfs.map((w) => ({ ...w, nodes: ensureNodePositions(w.nodes) }));
      setWorkflows(normalized);
      setRuns(runHistory);
      setProfiles(staff);
      setMediaFiles(Array.isArray(media) ? media : []);
      if (Array.isArray(contactsList)) {
        const opted = contactsList.filter((c) => c.consent_status !== 'opted_out');
        setTotalOptedIn(opted.length);
        setContactCategories(
          Array.from(new Set(opted.map((c) => c.service_interest).filter(Boolean))).sort()
        );
      }
      if (selectFirst && normalized.length > 0) {
        const first = normalized[0];
        setSelectedId(first.id);
        setDraft(structuredClone(first));
        setSelectedNodeId(null);
        setDirty(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load workflows.');
    } finally {
      setLoading(false);
    }
  }

  async function handleRunBulkContacts(e: React.FormEvent) {
    e.preventDefault();
    if (!draft) return;
    setBulkRunning(true);
    setError(null);
    setNotice(null);
    try {
      if (dirty) {
        await handleSaveWorkflow();
      }
      const res = await apiFetch<{ ok: boolean; queued: number; stagger_seconds: number }>(
        `/api/workflows/${draft.id}/run-bulk`,
        {
          method: 'POST',
          body: JSON.stringify({
            category: bulkCategory === 'ALL' ? '' : bulkCategory,
            only_never_messaged: bulkOnlyUnmessaged,
            limit: Number(bulkLimit) > 0 ? Number(bulkLimit) : undefined,
            stagger_seconds: bulkStagger,
          }),
        }
      );
      setNotice(
        `Workflow "${draft.name}" started for ${res.queued} contact(s) with ~${res.stagger_seconds}s anti-ban gap! Check Runs tab for live progress.`
      );
      setDrawerMode('logs');
      setTimeout(() => void loadAll(false), 1800);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to launch bulk workflow.');
    } finally {
      setBulkRunning(false);
    }
  }

  async function handleQuickTemplate(templateKind: 'import_text_voice' | 'import_ai_intro') {
    setCreating(true);
    setError(null);
    const firstAudioId = mediaFiles.find((m) => m.mime_type.startsWith('audio/'))?.id || '';
    const nodes: WorkflowNode[] =
      templateKind === 'import_text_voice'
        ? [
            {
              id: `n_trig_${Date.now()}`,
              category: 'trigger',
              type: 'trigger_new_contact',
              label: 'New Contact / Import Trigger',
              description: 'Fires automatically when contacts are added or imported',
              position: { x: 80, y: 170 },
              config: { source_filter: 'any', category_filter: '' },
            },
            {
              id: `n_delay_${Date.now() + 1}`,
              category: 'action',
              type: 'action_delay',
              label: 'Smart Delay (5s)',
              description: 'Human-like pacing before outreach',
              position: { x: 416, y: 170 },
              config: { delay_seconds: 5, random_jitter: true },
            },
            {
              id: `n_txt_${Date.now() + 2}`,
              category: 'action',
              type: 'action_send_whatsapp',
              label: 'Send Welcome Text',
              description: 'Personalized intro message',
              position: { x: 752, y: 170 },
              config: {
                message_template:
                  'Assalam-o-Alaikum {{name}}! Main HAXEN se baat kar raha hoon. Hum {{category}} businesses ke liye modern Websites, Apps aur WhatsApp Automation banate hain. Kya main aapko quick demo share karoon?',
              },
            },
            {
              id: `n_voice_${Date.now() + 3}`,
              category: 'action',
              type: 'action_send_voice',
              label: 'Send Voice Note (PTT)',
              description: 'Sends your uploaded audio as a WhatsApp voice note',
              position: { x: 1088, y: 170 },
              config: { media_file_id: firstAudioId, as_voice_note: true },
            },
          ]
        : [
            {
              id: `n_trig_${Date.now()}`,
              category: 'trigger',
              type: 'trigger_new_contact',
              label: 'New Contact / Import Trigger',
              description: 'Fires automatically when contacts are added or imported',
              position: { x: 80, y: 170 },
              config: { source_filter: 'any', category_filter: '' },
            },
            {
              id: `n_delay_${Date.now() + 1}`,
              category: 'action',
              type: 'action_delay',
              label: 'Smart Delay (5s)',
              description: 'Human-like pacing',
              position: { x: 416, y: 170 },
              config: { delay_seconds: 5, random_jitter: true },
            },
            {
              id: `n_ai_${Date.now() + 2}`,
              category: 'action',
              type: 'action_ai_reply',
              label: 'AI Personalized Intro',
              description: 'Writes a custom intro per contact category',
              position: { x: 752, y: 170 },
              config: {
                ai_prompt:
                  'Write a warm, concise Roman Urdu + English WhatsApp intro tailored to their business category and offer a quick demo from HAXEN.',
                fallback_message:
                  'Assalam-o-Alaikum {{name}}! HAXEN se baat kar raha hoon — hum {{category}} ke liye custom websites & automation banate hain. Kya demo dekhenge?',
              },
            },
          ];

    try {
      const created = await apiFetch<Workflow>('/api/workflows', {
        method: 'POST',
        body: JSON.stringify({
          name:
            templateKind === 'import_text_voice'
              ? 'New Import -> Text + Voice Note'
              : 'New Import -> AI Personalized Intro',
          description: 'Auto-outreach workflow triggered whenever new contacts are added or imported.',
          is_active: true,
          stop_on_match: false,
          nodes,
        }),
      });
      await loadAll(false);
      selectWorkflow(created);
      setDrawerMode('closed');
      setNotice(`Created & activated "${created.name}"! Click any node to customize message or voice file.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create template workflow.');
    } finally {
      setCreating(false);
    }
  }

  useEffect(() => {
    void loadAll(true);
  }, []);

  function selectWorkflow(wf: Workflow) {
    const withPos = { ...wf, nodes: ensureNodePositions(wf.nodes) };
    setSelectedId(withPos.id);
    setDraft(structuredClone(withPos));
    setSelectedNodeId(null);
    setDrawerMode('closed');
    setSwitcherOpen(false);
    setDirty(false);
    setLastSimRun(null);
    setNotice(null);
    setError(null);
    setPan({ x: 32, y: 32 });
    setZoom(1);
  }

  function updateDraft(updater: (prev: Workflow) => Workflow) {
    setDraft((prev) => {
      if (!prev) return prev;
      const next = updater(prev);
      setDirty(true);
      return next;
    });
  }

  function updateNode(nodeId: string, patch: Partial<WorkflowNode>) {
    updateDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) => (n.id === nodeId ? { ...n, ...patch } : n)),
    }));
  }

  function updateNodeConfig(nodeId: string, configPatch: Partial<WorkflowNode['config']>) {
    updateDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) =>
        n.id === nodeId ? { ...n, config: { ...n.config, ...configPatch } } : n
      ),
    }));
  }

  function handleAutoLayout() {
    updateDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n, idx) => ({
        ...n,
        position: { x: 80 + idx * 336, y: 170 },
      })),
    }));
    setPan({ x: 32, y: 32 });
    setZoom(1);
  }

  function handleFitView() {
    if (!draft || draft.nodes.length === 0 || !canvasRef.current) {
      setPan({ x: 32, y: 32 });
      setZoom(1);
      return;
    }
    const rect = canvasRef.current.getBoundingClientRect();
    const xs = draft.nodes.map((n) => n.position?.x ?? 80);
    const ys = draft.nodes.map((n) => n.position?.y ?? 170);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs) + NODE_WIDTH;
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys) + NODE_HEIGHT;
    const contentW = Math.max(maxX - minX, 320);
    const contentH = Math.max(maxY - minY, 200);
    const scaleX = (rect.width - 100) / contentW;
    const scaleY = (rect.height - 140) / contentH;
    const nextZoom = Math.min(1.05, Math.max(0.45, Math.min(scaleX, scaleY)));
    setZoom(Number(nextZoom.toFixed(2)));
    setPan({
      x: Math.round((rect.width - contentW * nextZoom) / 2 - minX * nextZoom),
      y: Math.round((rect.height - contentH * nextZoom) / 2 - minY * nextZoom),
    });
  }

  function addNode(item: NodeCatalogItem) {
    if (!draft) return;
    const lastPos =
      draft.nodes.length > 0
        ? draft.nodes[draft.nodes.length - 1].position || { x: 80, y: 170 }
        : { x: -256, y: 170 };
    const newNode: WorkflowNode = {
      id: `node_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      category: item.category,
      type: item.type,
      label: item.label,
      description: item.description,
      position:
        item.category === 'trigger'
          ? { x: 80, y: 170 }
          : { x: lastPos.x + 336, y: lastPos.y },
      config: structuredClone(item.defaultConfig),
    };
    updateDraft((prev) => {
      if (item.category === 'trigger') {
        const rest = prev.nodes.filter((n) => n.category !== 'trigger');
        return {
          ...prev,
          nodes: [newNode, ...rest].map((n, idx) => ({
            ...n,
            position: { x: 80 + idx * 336, y: 170 },
          })),
        };
      }
      return { ...prev, nodes: [...prev.nodes, newNode] };
    });
    setSelectedNodeId(newNode.id);
    setDrawerMode('inspector');
  }

  function duplicateNode(node: WorkflowNode) {
    const copy: WorkflowNode = {
      ...structuredClone(node),
      id: `node_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      label: `${node.label} (Copy)`,
      position: {
        x: (node.position?.x ?? 80) + 336,
        y: (node.position?.y ?? 170) + 24,
      },
    };
    updateDraft((prev) => ({
      ...prev,
      nodes: [...prev.nodes, copy],
    }));
    setSelectedNodeId(copy.id);
    setDrawerMode('inspector');
  }

  function removeNode(nodeId: string) {
    updateDraft((prev) => {
      const nextNodes = prev.nodes.filter((n) => n.id !== nodeId);
      if (selectedNodeId === nodeId) {
        setSelectedNodeId(null);
        setDrawerMode('closed');
      }
      return { ...prev, nodes: nextNodes };
    });
  }

  function moveNodeOrder(index: number, direction: -1 | 1) {
    updateDraft((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.nodes.length) return prev;
      const copy = [...prev.nodes];
      const [moved] = copy.splice(index, 1);
      copy.splice(target, 0, moved);
      return {
        ...prev,
        nodes: copy.map((n, idx) => ({
          ...n,
          position: { x: 80 + idx * 336, y: n.position?.y ?? 170 },
        })),
      };
    });
  }

  // Pointer handlers for canvas panning & node dragging
  function handleCanvasPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest('[data-wf-node="true"]')) return;
    if ((e.target as HTMLElement).closest('button, input, textarea, select')) return;
    setSelectedNodeId(null);
    if (drawerMode === 'inspector') setDrawerMode('closed');
    panDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handleNodePointerDown(e: React.PointerEvent<HTMLDivElement>, node: WorkflowNode) {
    if ((e.target as HTMLElement).closest('button')) return;
    e.stopPropagation();
    setSelectedNodeId(node.id);
    setDrawerMode('inspector');
    nodeDragRef.current = {
      nodeId: node.id,
      startX: e.clientX,
      startY: e.clientY,
      origX: node.position?.x ?? 80,
      origY: node.position?.y ?? 170,
    };
    canvasRef.current?.setPointerCapture(e.pointerId);
  }

  function handleCanvasPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (nodeDragRef.current) {
      const d = nodeDragRef.current;
      const dx = (e.clientX - d.startX) / zoom;
      const dy = (e.clientY - d.startY) / zoom;
      const nx = Math.round((d.origX + dx) / 10) * 10;
      const ny = Math.round((d.origY + dy) / 10) * 10;
      setDraft((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          nodes: prev.nodes.map((n) =>
            n.id === d.nodeId ? { ...n, position: { x: nx, y: ny } } : n
          ),
        };
      });
      setDirty(true);
      return;
    }
    if (panDragRef.current) {
      const p = panDragRef.current;
      setPan({
        x: p.origX + (e.clientX - p.startX),
        y: p.origY + (e.clientY - p.startY),
      });
    }
  }

  function handleCanvasPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    panDragRef.current = null;
    nodeDragRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }

  function handleCanvasWheel(e: React.WheelEvent<HTMLDivElement>) {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const delta = e.deltaY > 0 ? -0.08 : 0.08;
      setZoom((z) => Number(Math.min(1.5, Math.max(0.45, z + delta)).toFixed(2)));
    } else {
      setPan((p) => ({ x: p.x - e.deltaX, y: p.y - e.deltaY }));
    }
  }

  async function handleCreateWorkflow() {
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const created = await apiFetch<Workflow>('/api/workflows', {
        method: 'POST',
        body: JSON.stringify({
          name: 'New WhatsApp Automation',
          description: 'Custom automated response and lead routing flow',
          is_active: true,
          stop_on_match: true,
          nodes: ensureNodePositions([
            {
              id: `node_trig_${Date.now()}`,
              category: 'trigger',
              type: 'trigger_keyword',
              label: 'Keyword Trigger',
              description: 'Match incoming customer keywords',
              config: { keywords: ['website', 'app', 'price'], match_mode: 'any' },
            },
            {
              id: `node_act_${Date.now() + 1}`,
              category: 'action',
              type: 'action_ai_reply',
              label: 'AI Smart Reply',
              description: 'Reply intelligently using HAXEN AI',
              config: {
                ai_prompt: 'Greet the customer warmly and ask about their project scope and timeline.',
              },
            },
          ]),
        }),
      });
      const normalized = { ...created, nodes: ensureNodePositions(created.nodes) };
      setWorkflows((prev) => [normalized, ...prev]);
      selectWorkflow(normalized);
      setNotice('New workflow created on canvas.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create workflow.');
    } finally {
      setCreating(false);
    }
  }

  async function handleAiBuildWorkflow(e: React.FormEvent) {
    e.preventDefault();
    if (!aiPrompt.trim()) return;
    setAiBuilding(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ workflow: Workflow; provider: string; model: string }>(
        '/api/workflows/ai-generate',
        {
          method: 'POST',
          body: JSON.stringify({ instruction: aiPrompt.trim() }),
        }
      );
      const normalized = { ...res.workflow, nodes: ensureNodePositions(res.workflow.nodes) };
      setWorkflows((prev) => [normalized, ...prev]);
      selectWorkflow(normalized);
      setAiPrompt('');
      setNotice(`AI built "${normalized.name}" with ${normalized.nodes.length} nodes (${res.provider}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI workflow generation failed.');
    } finally {
      setAiBuilding(false);
    }
  }

  async function handleSaveWorkflow() {
    if (!draft) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await apiFetch<Workflow>(`/api/workflows/${draft.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: draft.name,
          description: draft.description,
          is_active: draft.is_active,
          stop_on_match: draft.stop_on_match,
          nodes: draft.nodes,
        }),
      });
      const normalized = { ...updated, nodes: ensureNodePositions(updated.nodes) };
      setWorkflows((prev) => prev.map((w) => (w.id === normalized.id ? normalized : w)));
      setDraft(structuredClone(normalized));
      setDirty(false);
      setNotice('Workflow saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save workflow.');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive() {
    if (!draft) return;
    const nextActive = !draft.is_active;
    updateDraft((prev) => ({ ...prev, is_active: nextActive }));
    try {
      const updated = await apiFetch<Workflow>(`/api/workflows/${draft.id}`, {
        method: 'PUT',
        body: JSON.stringify({ is_active: nextActive }),
      });
      setWorkflows((prev) =>
        prev.map((w) => (w.id === updated.id ? { ...w, is_active: updated.is_active } : w))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update status.');
    }
  }

  async function handleDeleteWorkflow() {
    if (!draft) return;
    setDeleting(true);
    setError(null);
    try {
      await apiFetch(`/api/workflows/${draft.id}`, { method: 'DELETE' });
      const remaining = workflows.filter((w) => w.id !== draft.id);
      setWorkflows(remaining);
      if (remaining.length > 0) {
        selectWorkflow(remaining[0]);
      } else {
        setSelectedId(null);
        setDraft(null);
        setSelectedNodeId(null);
        setDrawerMode('closed');
      }
      setNotice('Workflow deleted.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete workflow.');
    } finally {
      setDeleting(false);
    }
  }

  async function handleRunSimulation(e: React.FormEvent) {
    e.preventDefault();
    if (!draft) return;
    setSimRunning(true);
    setError(null);
    try {
      if (dirty) {
        await handleSaveWorkflow();
      }
      const raw = await apiFetch<WorkflowRun | { run: WorkflowRun }>(`/api/workflows/${draft.id}/test`, {
        method: 'POST',
        body: JSON.stringify({
          customer_name: simName,
          customer_phone: simPhone,
          message: simMessage,
          dry_run: simDryRun,
        }),
      });
      const run = (raw && typeof raw === 'object' && 'run' in raw ? raw.run : raw) as WorkflowRun;
      setLastSimRun(run);
      const updatedRuns = await apiFetch<WorkflowRun[]>('/api/workflow-runs');
      setRuns(Array.isArray(updatedRuns) ? updatedRuns : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Workflow simulation failed.');
    } finally {
      setSimRunning(false);
    }
  }

  const selectedNode = useMemo(
    () => draft?.nodes.find((n) => n.id === selectedNodeId) || null,
    [draft, selectedNodeId]
  );

  const stepStatusMap = useMemo(() => {
    const map = new Map<string, WorkflowRun['steps'][number]>();
    if (lastSimRun && Array.isArray(lastSimRun.steps)) {
      for (const s of lastSimRun.steps) {
        map.set(s.node_id, s);
      }
    }
    return map;
  }, [lastSimRun]);

  const edges = useMemo(() => {
    if (!draft || draft.nodes.length < 2) return [];
    const list: Array<{
      id: string;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      passed: boolean;
    }> = [];
    for (let i = 0; i < draft.nodes.length - 1; i++) {
      const a = draft.nodes[i];
      const b = draft.nodes[i + 1];
      const ax = a.position?.x ?? 80 + i * 336;
      const ay = a.position?.y ?? 170;
      const bx = b.position?.x ?? 80 + (i + 1) * 336;
      const by = b.position?.y ?? 170;
      const stepA = stepStatusMap.get(a.id);
      list.push({
        id: `${a.id}->${b.id}`,
        x1: ax + NODE_WIDTH,
        y1: ay + NODE_HEIGHT / 2,
        x2: bx,
        y2: by + NODE_HEIGHT / 2,
        passed: stepA?.status === 'passed',
      });
    }
    return list;
  }, [draft, stepStatusMap]);

  const inputClass =
    'w-full px-3 py-2 text-xs rounded-lg border border-slate-200/90 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 transition-colors';

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center bg-slate-50 dark:bg-slate-950">
        <div className="flex items-center gap-2.5 text-xs text-slate-500 dark:text-slate-400">
          <Spinner className="w-4 h-4 text-emerald-600" />
          <span>Loading HAXEN Visual Workflow Studio...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col relative overflow-hidden bg-slate-50 dark:bg-[#080c14]">
      {/* Full-Bleed Top Studio Toolbar */}
      <div className="h-13 px-3 sm:px-4 bg-white/95 dark:bg-slate-950/95 backdrop-blur-md border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between gap-2 shrink-0 z-30">
        {/* Left: Workflow Switcher + New + AI Build */}
        <div className="flex items-center gap-2 min-w-0">
          <div className="relative">
            <button
              type="button"
              onClick={() => setSwitcherOpen((v) => !v)}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-slate-200/90 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/80 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-900 dark:text-slate-100 max-w-[220px] sm:max-w-[280px] transition-colors"
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  draft?.is_active ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'
                }`}
              />
              <span className="truncate">{draft ? draft.name : 'Select Workflow'}</span>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            </button>

            {switcherOpen && (
              <div className="absolute left-0 top-full mt-1.5 w-80 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 shadow-xl z-50 overflow-hidden">
                <div className="px-3 py-2 border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between text-[11px] font-medium text-slate-500">
                  <span>All Workflows ({workflows.length})</span>
                  <span className="font-mono text-emerald-600 dark:text-emerald-400">
                    {workflows.filter((w) => w.is_active).length} Live
                  </span>
                </div>
                <div className="max-h-72 rp-scroll divide-y divide-slate-100 dark:divide-slate-800/70">
                  {workflows.map((wf) => (
                    <button
                      key={wf.id}
                      type="button"
                      onClick={() => selectWorkflow(wf)}
                      className={`w-full text-left px-3.5 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-900 transition-colors ${
                        wf.id === selectedId ? 'bg-emerald-500/8 dark:bg-emerald-500/12' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {wf.name}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded-full text-[9px] font-mono ${
                            wf.is_active
                              ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                          }`}
                        >
                          {wf.is_active ? 'LIVE' : 'OFF'}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-2">
                        <span>{wf.nodes.length} nodes</span>
                        <span>·</span>
                        <span>{wf.executions_count} runs</span>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            disabled={creating}
            onClick={() => void handleCreateWorkflow()}
            title="Create blank workflow"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200/90 dark:border-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
          >
            {creating ? <Spinner className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
            <span className="hidden md:inline">New</span>
          </button>

          <button
            type="button"
            onClick={() => setDrawerMode((m) => (m === 'ai-build' ? 'closed' : 'ai-build'))}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors shrink-0 ${
              drawerMode === 'ai-build'
                ? 'bg-emerald-600 text-white border-emerald-600'
                : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/15'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">AI Build Flow</span>
          </button>
        </div>

        {/* Right: Active Toggle + Studio Actions */}
        {draft && (
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleToggleActive()}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-[11px] font-medium border transition-colors ${
                draft.is_active
                  ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-700 dark:text-emerald-400'
                  : 'bg-slate-100 dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  draft.is_active ? 'bg-emerald-500' : 'bg-slate-400'
                }`}
              />
              <span>{draft.is_active ? 'Active' : 'Paused'}</span>
            </button>

            <button
              type="button"
              onClick={() => setDrawerMode((m) => (m === 'catalog' ? 'closed' : 'catalog'))}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                drawerMode === 'catalog'
                  ? 'border-emerald-600 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                  : 'border-slate-200/90 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Plus className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">Add Node</span>
            </button>

            <button
              type="button"
              onClick={() => setDrawerMode((m) => (m === 'bulk-run' ? 'closed' : 'bulk-run'))}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                drawerMode === 'bulk-run'
                  ? 'border-emerald-600 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                  : 'border-emerald-500/40 bg-emerald-500/5 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/15'
              }`}
              title="Run this workflow on existing or imported contacts"
            >
              <Users className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">Run on Contacts</span>
            </button>

            <button
              type="button"
              onClick={() => setDrawerMode((m) => (m === 'simulator' ? 'closed' : 'simulator'))}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                drawerMode === 'simulator'
                  ? 'border-emerald-600 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                  : 'border-slate-200/90 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <FlaskConical className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">Test</span>
            </button>

            <button
              type="button"
              onClick={() => setDrawerMode((m) => (m === 'logs' ? 'closed' : 'logs'))}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                drawerMode === 'logs'
                  ? 'border-emerald-600 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                  : 'border-slate-200/90 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Runs</span>
            </button>

            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSaveWorkflow()}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                dirty
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  : 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90'
              }`}
            >
              {saving ? <Spinner className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
              <span>{dirty ? 'Save*' : 'Saved'}</span>
            </button>

            <button
              type="button"
              disabled={deleting}
              onClick={() => void handleDeleteWorkflow()}
              title="Delete workflow"
              className="p-1.5 rounded-lg border border-slate-200/90 dark:border-slate-800 text-slate-400 hover:text-red-600 hover:border-red-200 dark:hover:border-red-900 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Floating Toast Notices */}
      {(notice || error) && (
        <div className="absolute top-16 left-1/2 -translate-x-1/2 z-40 max-w-md w-full px-4">
          <div
            className={`px-3.5 py-2 rounded-lg border shadow-lg text-xs flex items-center justify-between gap-3 backdrop-blur-md ${
              error
                ? 'border-red-200 dark:border-red-900 bg-red-50/95 dark:bg-red-950/90 text-red-700 dark:text-red-300'
                : 'border-emerald-200 dark:border-emerald-900 bg-emerald-50/95 dark:bg-emerald-950/90 text-emerald-800 dark:text-emerald-300'
            }`}
          >
            <span>{error || notice}</span>
            <button
              type="button"
              onClick={() => {
                setError(null);
                setNotice(null);
              }}
              className="opacity-70 hover:opacity-100"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Full-Screen Infinite 2D Interactive Canvas */}
      <div
        ref={canvasRef}
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handleCanvasPointerMove}
        onPointerUp={handleCanvasPointerUp}
        onWheel={handleCanvasWheel}
        className="flex-1 relative overflow-hidden cursor-grab active:cursor-grabbing select-none"
        style={{
          backgroundImage:
            'radial-gradient(circle, rgba(148,163,184,0.28) 1.2px, transparent 1.2px)',
          backgroundSize: `${Math.round(22 * zoom)}px ${Math.round(22 * zoom)}px`,
          backgroundPosition: `${pan.x}px ${pan.y}px`,
        }}
      >
        {!draft ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
            <GitBranch className="w-8 h-8 text-slate-300 dark:text-slate-700" />
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              No workflow selected
            </p>
            <button
              type="button"
              onClick={() => void handleCreateWorkflow()}
              className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-700"
            >
              Create Your First Workflow
            </button>
          </div>
        ) : (
          <div
            className="absolute inset-0 origin-top-left"
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            }}
          >
            {/* SVG Cubic Bezier Edges Layer */}
            <svg
              className="overflow-visible absolute top-0 left-0 pointer-events-none"
              width="4000"
              height="2000"
            >
              <defs>
                <marker
                  id="wf-arrow"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="currentColor" />
                </marker>
              </defs>
              {edges.map((edge) => {
                const dx = Math.max(64, Math.abs(edge.x2 - edge.x1) * 0.45);
                const pathD = `M ${edge.x1} ${edge.y1} C ${edge.x1 + dx} ${edge.y1}, ${edge.x2 - dx} ${edge.y2}, ${edge.x2} ${edge.y2}`;
                return (
                  <g key={edge.id}>
                    <path
                      d={pathD}
                      fill="none"
                      strokeWidth={edge.passed ? 2.6 : 2}
                      className={
                        edge.passed
                          ? 'stroke-emerald-500 text-emerald-500'
                          : 'stroke-slate-300 dark:stroke-slate-700 text-slate-400 dark:text-slate-600'
                      }
                      markerEnd="url(#wf-arrow)"
                    />
                    {(draft.is_active || edge.passed) && (
                      <circle r="3.5" className="fill-emerald-500">
                        <animateMotion dur="2.2s" repeatCount="indefinite" path={pathD} />
                      </circle>
                    )}
                  </g>
                );
              })}
            </svg>

            {/* Draggable n8n Node Cards */}
            {draft.nodes.map((node, idx) => {
              const catalog = getCatalogItem(node.type);
              const Icon = catalog.icon;
              const styles = getCategoryStyles(node.category);
              const isSelected = node.id === selectedNodeId;
              const stepLog = stepStatusMap.get(node.id);
              const pos = node.position ?? { x: 80 + idx * 336, y: 170 };

              return (
                <div
                  key={node.id}
                  data-wf-node="true"
                  onPointerDown={(e) => handleNodePointerDown(e, node)}
                  style={{
                    left: pos.x,
                    top: pos.y,
                    width: NODE_WIDTH,
                    minHeight: NODE_HEIGHT,
                  }}
                  className={`absolute rounded-2xl bg-white dark:bg-slate-900 border transition-shadow cursor-pointer group ${
                    isSelected
                      ? 'border-emerald-500 ring-4 ring-emerald-500/15 shadow-xl z-20'
                      : 'border-slate-200/90 dark:border-slate-800 shadow-sm hover:shadow-md hover:border-slate-300 dark:hover:border-slate-700 z-10'
                  }`}
                >
                  {/* Top Category Accent Rail */}
                  <div className={`h-1.5 w-full rounded-t-2xl ${styles.rail}`} />

                  {/* Input Port (Left) */}
                  {idx > 0 && (
                    <span
                      aria-hidden="true"
                      className="absolute -left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full bg-white dark:bg-slate-900 border-2 border-slate-400 dark:border-slate-600"
                    />
                  )}

                  {/* Output Port (Right) */}
                  <span
                    aria-hidden="true"
                    className={`absolute -right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full border-2 border-white dark:border-slate-900 ${styles.port}`}
                  />

                  <div className="p-3.5 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div
                          className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${styles.iconBg}`}
                        >
                          <Icon className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold border ${styles.badge}`}
                            >
                              {styles.label}
                            </span>
                            <span className="text-[10px] font-mono text-slate-400">#{idx + 1}</span>
                          </div>
                          <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate mt-0.5">
                            {node.label}
                          </div>
                        </div>
                      </div>

                      <GripHorizontal className="w-3.5 h-3.5 text-slate-300 dark:text-slate-700 shrink-0 mt-0.5" />
                    </div>

                    <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2 leading-relaxed">
                      {summarizeNode(node)}
                    </p>

                    {/* Hover Quick Actions */}
                    <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between">
                      <div className="flex items-center gap-1">
                        {idx > 0 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              moveNodeOrder(idx, -1);
                            }}
                            title="Move earlier"
                            className="p-1 rounded text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <ArrowLeft className="w-3 h-3" />
                          </button>
                        )}
                        {idx < draft.nodes.length - 1 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              moveNodeOrder(idx, 1);
                            }}
                            title="Move later"
                            className="p-1 rounded text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <ArrowRight className="w-3 h-3" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            duplicateNode(node);
                          }}
                          title="Duplicate node"
                          className="p-1 rounded text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <Copy className="w-3 h-3" />
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeNode(node.id);
                        }}
                        title="Delete node"
                        className="p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>

                    {stepLog && (
                      <div className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-200/70 dark:border-slate-800 flex items-center justify-between gap-2 text-[10px]">
                        <span className="inline-flex items-center gap-1 font-medium truncate">
                          {stepLog.status === 'passed' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                          ) : stepLog.status === 'skipped' ? (
                            <SkipForward className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />
                          )}
                          <span className="text-slate-700 dark:text-slate-300 truncate">
                            {stepLog.detail}
                          </span>
                        </span>
                        <span className="font-mono text-slate-400 shrink-0">
                          {stepLog.duration_ms}ms
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {/* Inline "+" Add Next Node Button on Canvas */}
            {draft.nodes.length > 0 && (() => {
              const last = draft.nodes[draft.nodes.length - 1];
              const lx = (last.position?.x ?? 80) + NODE_WIDTH + 54;
              const ly = (last.position?.y ?? 170) + NODE_HEIGHT / 2 - 22;
              return (
                <button
                  type="button"
                  data-wf-node="true"
                  onClick={(e) => {
                    e.stopPropagation();
                    setDrawerMode('catalog');
                  }}
                  style={{ left: lx, top: ly }}
                  title="Add next node"
                  className="absolute w-11 h-11 rounded-full border-2 border-dashed border-slate-300 dark:border-slate-700 bg-white/90 dark:bg-slate-900/90 hover:border-emerald-500 hover:text-emerald-600 dark:hover:text-emerald-400 text-slate-500 flex items-center justify-center shadow-sm transition-colors z-10"
                >
                  <Plus className="w-4 h-4" />
                </button>
              );
            })()}
          </div>
        )}

        {/* Bottom-Left Floating Canvas Zoom & Layout Controls */}
        <div className="absolute bottom-4 left-4 z-30 flex items-center gap-1 p-1 rounded-xl bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-slate-200/90 dark:border-slate-800 shadow-lg">
          <button
            type="button"
            onClick={() => setZoom((z) => Number(Math.max(0.45, z - 0.1).toFixed(2)))}
            title="Zoom out"
            className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="px-2 font-mono text-[11px] text-slate-600 dark:text-slate-300 tabular-nums min-w-[44px] text-center">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Number(Math.min(1.5, z + 0.1).toFixed(2)))}
            title="Zoom in"
            className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <div className="w-px h-4 bg-slate-200 dark:bg-slate-800 mx-0.5" />
          <button
            type="button"
            onClick={handleFitView}
            title="Fit workflow to screen"
            className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleAutoLayout}
            title="Auto-arrange nodes horizontally"
            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Auto-Layout</span>
          </button>
        </div>

        {/* Bottom-Center Hint Pill */}
        <div className="hidden md:flex absolute bottom-4 left-1/2 -translate-x-1/2 z-20 px-3 py-1.5 rounded-full bg-white/85 dark:bg-slate-900/85 backdrop-blur-md border border-slate-200/80 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 pointer-events-none">
          Drag canvas to pan · Drag any node to reposition · Click any node to customize
        </div>

        {/* Floating Slide-Over Right Drawer (Only open when needed!) */}
        {drawerMode !== 'closed' && (
          <div
            data-wf-node="true"
            className="absolute top-3 right-3 bottom-3 w-[calc(100%-24px)] sm:w-[400px] z-40 rounded-2xl bg-white/98 dark:bg-slate-950/98 backdrop-blur-xl border border-slate-200/90 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden"
          >
            {/* Drawer Header */}
            <div className="px-4 py-3 border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                {drawerMode === 'inspector' && <SlidersHorizontal className="w-4 h-4 text-emerald-600" />}
                {drawerMode === 'catalog' && <Plus className="w-4 h-4 text-emerald-600" />}
                {drawerMode === 'ai-build' && <Sparkles className="w-4 h-4 text-emerald-600" />}
                {drawerMode === 'simulator' && <FlaskConical className="w-4 h-4 text-emerald-600" />}
                {drawerMode === 'bulk-run' && <Users className="w-4 h-4 text-emerald-600" />}
                {drawerMode === 'logs' && <History className="w-4 h-4 text-emerald-600" />}
                <h3 className="font-display text-xs font-semibold text-slate-900 dark:text-slate-50 truncate">
                  {drawerMode === 'inspector'
                    ? selectedNode?.label || 'Workflow Settings'
                    : drawerMode === 'catalog'
                      ? 'Add Node to Canvas'
                      : drawerMode === 'ai-build'
                        ? 'AI Workflow Architect & Templates'
                        : drawerMode === 'simulator'
                          ? 'Live Flow Simulator'
                          : drawerMode === 'bulk-run'
                            ? 'Run Workflow on Contacts'
                            : 'Workflow Run History'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDrawerMode('closed')}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 rp-scroll p-4 space-y-4">
              {drawerMode === 'bulk-run' && draft && (
                <form onSubmit={handleRunBulkContacts} className="space-y-4">
                  <div className="p-3 rounded-xl bg-emerald-500/8 border border-emerald-500/20 text-xs text-slate-700 dark:text-slate-300 space-y-1">
                    <div className="font-semibold text-emerald-700 dark:text-emerald-400">
                      Auto-Outreach for Existing / Imported Contacts
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                      Runs <strong>{draft.name}</strong> across opted-in contacts in the background with human-like anti-ban pacing.
                    </p>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                      Target Category ({totalOptedIn} opted-in contacts)
                    </label>
                    <select
                      value={bulkCategory}
                      onChange={(e) => setBulkCategory(e.target.value)}
                      className={inputClass}
                    >
                      <option value="ALL">All Opted-In Contacts ({totalOptedIn})</option>
                      {contactCategories.map((cat) => (
                        <option key={cat} value={cat}>
                          Category: {cat}
                        </option>
                      ))}
                    </select>
                  </div>

                  <label className="flex items-start gap-2.5 p-2.5 rounded-xl bg-amber-500/8 border border-amber-500/20 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bulkOnlyUnmessaged}
                      onChange={(e) => setBulkOnlyUnmessaged(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                    />
                    <span className="text-[11px] text-slate-700 dark:text-slate-300 leading-snug">
                      <strong className="block text-amber-700 dark:text-amber-400">Only Never-Messaged Contacts</strong>
                      Skip contacts who already received a message before so nobody gets duplicated.
                    </span>
                  </label>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                        Anti-Ban Delay (sec)
                      </label>
                      <input
                        type="number"
                        min={2}
                        max={60}
                        value={bulkStagger}
                        onChange={(e) => setBulkStagger(Number(e.target.value) || 6)}
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                        Max Contacts (optional)
                      </label>
                      <input
                        type="number"
                        min={1}
                        placeholder="All"
                        value={bulkLimit}
                        onChange={(e) => setBulkLimit(e.target.value)}
                        className={inputClass}
                      />
                    </div>
                  </div>
                  <p className="-mt-2 text-[10px] text-slate-400">
                    Adds +0 to 3s random jitter per contact so WhatsApp traffic stays natural.
                  </p>

                  <button
                    type="submit"
                    disabled={bulkRunning || totalOptedIn === 0}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-medium transition-colors"
                  >
                    {bulkRunning ? <Spinner className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    <span>{bulkRunning ? 'Launching...' : 'Start Workflow on Contacts'}</span>
                  </button>
                </form>
              )}

              {drawerMode === 'ai-build' && (
                <div className="space-y-4">
                  <div className="space-y-2 pb-3 border-b border-slate-200/70 dark:border-slate-800/70">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                      1-Click Auto-Import Templates
                    </div>
                    <button
                      type="button"
                      disabled={creating}
                      onClick={() => void handleQuickTemplate('import_text_voice')}
                      className="w-full text-left p-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/8 hover:bg-emerald-500/15 transition-colors space-y-0.5"
                    >
                      <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                        <Mic className="w-3.5 h-3.5" />
                        <span>New Import -&gt; Delay -&gt; Welcome Text + Voice Note</span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Automatically messages + sends your voice note whenever contacts are added or imported
                      </div>
                    </button>
                    <button
                      type="button"
                      disabled={creating}
                      onClick={() => void handleQuickTemplate('import_ai_intro')}
                      className="w-full text-left p-2.5 rounded-xl border border-slate-200/80 dark:border-slate-800 hover:border-emerald-500/50 bg-slate-50/70 dark:bg-slate-900/60 transition-colors space-y-0.5"
                    >
                      <div className="text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                        <Bot className="w-3.5 h-3.5 text-emerald-600" />
                        <span>New Import -&gt; Delay -&gt; AI Personalized Intro</span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        AI writes a unique Roman Urdu / English intro tailored to each contact&apos;s category
                      </div>
                    </button>
                  </div>

                  <form onSubmit={handleAiBuildWorkflow} className="space-y-3">
                    <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                      Or describe any custom workflow in English or Urdu — AI will build the full node flow on your canvas.
                    </p>
                    <textarea
                      rows={4}
                    value={aiPrompt}
                    onChange={(e) => setAiPrompt(e.target.value)}
                    placeholder="Example: When a customer asks about e-commerce websites or Shopify, classify as Wants Website, create a PKR 120,000 deal, reply with AI asking for product count, and schedule a 24h follow-up."
                    className={inputClass}
                  />
                  <button
                    type="submit"
                    disabled={aiBuilding || !aiPrompt.trim()}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-medium transition-colors"
                  >
                    {aiBuilding ? <Spinner className="w-3.5 h-3.5" /> : <Sparkles className="w-3.5 h-3.5" />}
                    <span>{aiBuilding ? 'Architecting Workflow...' : 'Generate Complete Flow with AI'}</span>
                  </button>
                  </form>
                </div>
              )}

              {drawerMode === 'catalog' && (
                <div className="space-y-4">
                  {(['trigger', 'condition', 'action'] as const).map((cat) => (
                    <div key={cat}>
                      <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400 mb-2">
                        {cat === 'trigger'
                          ? 'Triggers (Start Flow)'
                          : cat === 'condition'
                            ? 'Conditions (IF / Filter)'
                            : 'Actions (Execute)'}
                      </div>
                      <div className="space-y-1.5">
                        {NODE_CATALOG.filter((n) => n.category === cat).map((item) => {
                          const Icon = item.icon;
                          const styles = getCategoryStyles(cat);
                          return (
                            <button
                              key={item.type}
                              type="button"
                              onClick={() => addNode(item)}
                              className="w-full text-left p-2.5 rounded-xl border border-slate-200/80 dark:border-slate-800 hover:border-emerald-500/60 hover:bg-emerald-500/5 transition-colors flex items-center gap-3"
                            >
                              <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${styles.iconBg}`}>
                                <Icon className="w-4 h-4" />
                              </div>
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                                  {item.label}
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                  {item.description}
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {drawerMode === 'inspector' && draft && (
                <div className="space-y-4">
                  {/* Workflow Meta Quick Edit */}
                  <div className="p-3 rounded-xl bg-slate-50/80 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-800 space-y-2.5">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                      Workflow Properties
                    </div>
                    <input
                      type="text"
                      value={draft.name}
                      onChange={(e) => updateDraft((prev) => ({ ...prev, name: e.target.value }))}
                      className={inputClass}
                      placeholder="Workflow name"
                    />
                    <label className="inline-flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draft.stop_on_match}
                        onChange={(e) =>
                          updateDraft((prev) => ({ ...prev, stop_on_match: e.target.checked }))
                        }
                        className="w-3.5 h-3.5 accent-emerald-600 rounded"
                      />
                      <span>Stop other workflows when this matches</span>
                    </label>
                  </div>

                  {selectedNode && (
                    <div className="space-y-3.5 pt-2 border-t border-slate-200/80 dark:border-slate-800/80">
                      <div>
                        <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                          Node Label
                        </label>
                        <input
                          type="text"
                          value={selectedNode.label}
                          onChange={(e) => updateNode(selectedNode.id, { label: e.target.value })}
                          className={inputClass}
                        />
                      </div>

                      {(selectedNode.type === 'trigger_keyword' ||
                        selectedNode.type === 'condition_keyword') && (
                        <>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                              Keywords (comma-separated)
                            </label>
                            <textarea
                              rows={3}
                              value={(selectedNode.config.keywords || []).join(', ')}
                              onChange={(e) =>
                                updateNodeConfig(selectedNode.id, {
                                  keywords: e.target.value
                                    .split(',')
                                    .map((k) => k.trim())
                                    .filter(Boolean),
                                })
                              }
                              placeholder="website, landing page, ecommerce, shopify"
                              className={inputClass}
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                              Match Mode
                            </label>
                            <select
                              value={selectedNode.config.match_mode || 'any'}
                              onChange={(e) =>
                                updateNodeConfig(selectedNode.id, {
                                  match_mode: e.target.value as 'any' | 'all' | 'exact' | 'regex',
                                })
                              }
                              className={inputClass}
                            >
                              <option value="any">Contains ANY keyword</option>
                              <option value="all">Contains ALL keywords</option>
                              <option value="exact">Exact message match</option>
                              <option value="regex">Regular expression</option>
                            </select>
                          </div>
                        </>
                      )}

                      {selectedNode.type === 'condition_service' && (
                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                            Service Interest Contains
                          </label>
                          <input
                            type="text"
                            value={selectedNode.config.service_match || ''}
                            onChange={(e) =>
                              updateNodeConfig(selectedNode.id, { service_match: e.target.value })
                            }
                            placeholder="Website Development"
                            className={inputClass}
                          />
                        </div>
                      )}

                      {selectedNode.type === 'condition_consent' && (
                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                            Required Consent Status
                          </label>
                          <select
                            value={selectedNode.config.required_consent || 'opted_in'}
                            onChange={(e) =>
                              updateNodeConfig(selectedNode.id, {
                                required_consent: e.target.value as ConsentStatus,
                              })
                            }
                            className={inputClass}
                          >
                            {CONSENT_STATUSES.map((s) => (
                              <option key={s} value={s}>
                                {s}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {selectedNode.type === 'action_send_whatsapp' && (
                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                            WhatsApp Message Template
                          </label>
                          <textarea
                            rows={5}
                            value={selectedNode.config.message_template || ''}
                            onChange={(e) =>
                              updateNodeConfig(selectedNode.id, { message_template: e.target.value })
                            }
                            className={inputClass}
                          />
                          <div className="flex flex-wrap gap-1.5 mt-2">
                            {VARIABLES.map((v) => (
                              <button
                                key={v}
                                type="button"
                                onClick={() =>
                                  updateNodeConfig(selectedNode.id, {
                                    message_template: `${selectedNode.config.message_template || ''} ${v}`.trim(),
                                  })
                                }
                                className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono text-slate-600 dark:text-slate-300 hover:bg-emerald-500/15 hover:text-emerald-700 dark:hover:text-emerald-400"
                              >
                                {v}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {selectedNode.type === 'action_ai_reply' && (
                        <>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                              AI System Instructions for This Node
                            </label>
                            <textarea
                              rows={4}
                              value={selectedNode.config.ai_prompt || ''}
                              onChange={(e) =>
                                updateNodeConfig(selectedNode.id, { ai_prompt: e.target.value })
                              }
                              placeholder="Guide how your configured AI provider should reply..."
                              className={inputClass}
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                              Fallback Message (if AI unavailable)
                            </label>
                            <textarea
                              rows={3}
                              value={selectedNode.config.fallback_message || ''}
                              onChange={(e) =>
                                updateNodeConfig(selectedNode.id, { fallback_message: e.target.value })
                              }
                              className={inputClass}
                            />
                          </div>
                        </>
                      )}

                      {selectedNode.type === 'action_classify_contact' && (
                        <>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                              Lead Classification
                            </label>
                            <select
                              value={selectedNode.config.lead_classification || 'Interested'}
                              onChange={(e) =>
                                updateNodeConfig(selectedNode.id, {
                                  lead_classification: e.target.value as LeadClassification,
                                })
                              }
                              className={inputClass}
                            >
                              {LEAD_CLASSIFICATIONS.map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                              Service Interest
                            </label>
                            <input
                              type="text"
                              value={selectedNode.config.service_interest || ''}
                              onChange={(e) =>
                                updateNodeConfig(selectedNode.id, { service_interest: e.target.value })
                              }
                              className={inputClass}
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                              Lead Status
                            </label>
                            <select
                              value={selectedNode.config.lead_status || 'qualified'}
                              onChange={(e) =>
                                updateNodeConfig(selectedNode.id, {
                                  lead_status: e.target.value as LeadStatus,
                                })
                              }
                              className={inputClass}
                            >
                              {LEAD_STATUSES.map((s) => (
                                <option key={s} value={s}>
                                  {s}
                                </option>
                              ))}
                            </select>
                          </div>
                        </>
                      )}

                      {selectedNode.type === 'action_create_deal' && (
                        <>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                              Deal Title Template
                            </label>
                            <input
                              type="text"
                              value={selectedNode.config.deal_title_template || ''}
                              onChange={(e) =>
                                updateNodeConfig(selectedNode.id, {
                                  deal_title_template: e.target.value,
                                })
                              }
                              className={inputClass}
                            />
                          </div>
                          <div className="grid grid-cols-2 gap-2.5">
                            <div>
                              <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                                Estimated Value
                              </label>
                              <input
                                type="number"
                                min={0}
                                value={selectedNode.config.deal_value ?? 0}
                                onChange={(e) =>
                                  updateNodeConfig(selectedNode.id, {
                                    deal_value: Number(e.target.value) || 0,
                                  })
                                }
                                className={`${inputClass} font-mono`}
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                                Currency
                              </label>
                              <input
                                type="text"
                                value={selectedNode.config.deal_currency || 'PKR'}
                                onChange={(e) =>
                                  updateNodeConfig(selectedNode.id, {
                                    deal_currency: e.target.value.toUpperCase(),
                                  })
                                }
                                className={`${inputClass} font-mono`}
                              />
                            </div>
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                              Pipeline Stage
                            </label>
                            <select
                              value={selectedNode.config.deal_stage || 'qualified'}
                              onChange={(e) =>
                                updateNodeConfig(selectedNode.id, {
                                  deal_stage: e.target.value as DealStage,
                                })
                              }
                              className={inputClass}
                            >
                              {DEAL_STAGES.map((st) => (
                                <option key={st.id} value={st.id}>
                                  {st.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </>
                      )}

                      {selectedNode.type === 'action_schedule_followup' && (
                        <>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                              Delay (Hours)
                            </label>
                            <input
                              type="number"
                              min={1}
                              value={selectedNode.config.delay_hours ?? 24}
                              onChange={(e) =>
                                updateNodeConfig(selectedNode.id, {
                                  delay_hours: Number(e.target.value) || 24,
                                })
                              }
                              className={`${inputClass} font-mono`}
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                              Follow-Up Message
                            </label>
                            <textarea
                              rows={4}
                              value={selectedNode.config.followup_message || ''}
                              onChange={(e) =>
                                updateNodeConfig(selectedNode.id, {
                                  followup_message: e.target.value,
                                })
                              }
                              className={inputClass}
                            />
                          </div>
                        </>
                      )}

                      {selectedNode.type === 'action_assign_agent' && (
                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                            Assign To Staff Member
                          </label>
                          <select
                            value={selectedNode.config.agent_id || ''}
                            onChange={(e) =>
                              updateNodeConfig(selectedNode.id, { agent_id: e.target.value })
                            }
                            className={inputClass}
                          >
                            <option value="">First Available Admin</option>
                            {profiles.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.full_name} ({p.role})
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {selectedNode.type === 'trigger_new_contact' && (
                        <>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                              Trigger Source Filter
                            </label>
                            <select
                              value={selectedNode.config.source_filter || 'any'}
                              onChange={(e) =>
                                updateNodeConfig(selectedNode.id, {
                                  source_filter: e.target.value as 'any' | 'import' | 'manual' | 'whatsapp',
                                })
                              }
                              className={inputClass}
                            >
                              <option value="any">Any New Contact (Added or Imported)</option>
                              <option value="import">Bulk Imported Contacts Only</option>
                              <option value="manual">Manually Added Contacts Only</option>
                              <option value="whatsapp">Inbound WhatsApp Only</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                              Optional Category Filter (leave blank for all)
                            </label>
                            <input
                              type="text"
                              value={selectedNode.config.category_filter || ''}
                              onChange={(e) =>
                                updateNodeConfig(selectedNode.id, { category_filter: e.target.value })
                              }
                              placeholder="e.g. Pharmacy, Restaurant, Real Estate"
                              className={inputClass}
                            />
                          </div>
                        </>
                      )}

                      {selectedNode.type === 'condition_has_email' && (
                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                            Required Contact Field
                          </label>
                          <select
                            value={selectedNode.config.require_field || 'either'}
                            onChange={(e) =>
                              updateNodeConfig(selectedNode.id, {
                                require_field: e.target.value as 'email' | 'company' | 'either',
                              })
                            }
                            className={inputClass}
                          >
                            <option value="either">Has Email OR Company</option>
                            <option value="email">Has Email Address</option>
                            <option value="company">Has Company Name</option>
                          </select>
                        </div>
                      )}

                      {selectedNode.type === 'action_delay' && (
                        <>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                              Wait Duration (seconds, max 60)
                            </label>
                            <input
                              type="number"
                              min={1}
                              max={60}
                              value={selectedNode.config.delay_seconds ?? 5}
                              onChange={(e) =>
                                updateNodeConfig(selectedNode.id, {
                                  delay_seconds: Math.min(60, Math.max(1, Number(e.target.value) || 5)),
                                })
                              }
                              className={inputClass}
                            />
                          </div>
                          <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={selectedNode.config.random_jitter !== false}
                              onChange={(e) =>
                                updateNodeConfig(selectedNode.id, { random_jitter: e.target.checked })
                              }
                              className="w-3.5 h-3.5 accent-emerald-600 rounded"
                            />
                            <span>Add +0-3s random human jitter (anti-ban)</span>
                          </label>
                        </>
                      )}

                      {selectedNode.type === 'action_send_voice' && (
                        <>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                              Select Voice Note from Voice &amp; Media Library
                            </label>
                            <select
                              value={selectedNode.config.media_file_id || ''}
                              onChange={(e) =>
                                updateNodeConfig(selectedNode.id, { media_file_id: e.target.value })
                              }
                              className={inputClass}
                            >
                              <option value="">Auto-pick Latest Uploaded Audio</option>
                              {mediaFiles
                                .filter((m) => m.mime_type.startsWith('audio/'))
                                .map((m) => (
                                  <option key={m.id} value={m.id}>
                                    {m.title || m.file_name}
                                  </option>
                                ))}
                            </select>
                            {mediaFiles.filter((m) => m.mime_type.startsWith('audio/')).length === 0 && (
                              <p className="mt-1 text-[10px] text-amber-600 dark:text-amber-400">
                                Upload an audio/voice file in the &quot;Voice &amp; Media&quot; tab first.
                              </p>
                            )}
                          </div>
                          <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={selectedNode.config.as_voice_note !== false}
                              onChange={(e) =>
                                updateNodeConfig(selectedNode.id, { as_voice_note: e.target.checked })
                              }
                              className="w-3.5 h-3.5 accent-emerald-600 rounded"
                            />
                            <span>Send as WhatsApp Voice Note (PTT Mic Bubble)</span>
                          </label>
                        </>
                      )}

                      {selectedNode.type === 'action_send_media' && (
                        <>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                              Select Image / Video / Document from Media Library
                            </label>
                            <select
                              value={selectedNode.config.media_file_id || ''}
                              onChange={(e) =>
                                updateNodeConfig(selectedNode.id, { media_file_id: e.target.value })
                              }
                              className={inputClass}
                            >
                              <option value="">Select a media file...</option>
                              {mediaFiles.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.title || m.file_name} ({m.mime_type.split('/')[0]})
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                              Caption (supports {'{{name}}'}, {'{{category}}'})
                            </label>
                            <textarea
                              rows={3}
                              value={selectedNode.config.media_caption || ''}
                              onChange={(e) =>
                                updateNodeConfig(selectedNode.id, { media_caption: e.target.value })
                              }
                              placeholder="Hi {{name}}, check out our portfolio!"
                              className={inputClass}
                            />
                          </div>
                        </>
                      )}

                      {selectedNode.type === 'action_add_note' && (
                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                            Note / Tag to Append
                          </label>
                          <input
                            type="text"
                            value={selectedNode.config.note_text || ''}
                            onChange={(e) =>
                              updateNodeConfig(selectedNode.id, { note_text: e.target.value })
                            }
                            placeholder="e.g. Sent intro + voice note via workflow"
                            className={inputClass}
                          />
                        </div>
                      )}

                      {selectedNode.type === 'action_toggle_ai' && (
                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                            Chat AI Auto-Reply State
                          </label>
                          <select
                            value={selectedNode.config.ai_enabled === false ? 'pause' : 'enable'}
                            onChange={(e) =>
                              updateNodeConfig(selectedNode.id, { ai_enabled: e.target.value === 'enable' })
                            }
                            className={inputClass}
                          >
                            <option value="enable">Enable AI Auto-Reply on Chat</option>
                            <option value="pause">Pause AI Auto-Reply (Human Handover)</option>
                          </select>
                        </div>
                      )}

                      {selectedNode.type === 'action_http_webhook' && (
                        <>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                              Webhook Endpoint URL
                            </label>
                            <input
                              type="url"
                              value={selectedNode.config.webhook_url || ''}
                              onChange={(e) =>
                                updateNodeConfig(selectedNode.id, { webhook_url: e.target.value })
                              }
                              placeholder="Enter webhook endpoint URL"
                              className={`${inputClass} font-mono`}
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                              HTTP Method
                            </label>
                            <select
                              value={selectedNode.config.webhook_method || 'POST'}
                              onChange={(e) =>
                                updateNodeConfig(selectedNode.id, {
                                  webhook_method: e.target.value as 'POST' | 'PUT',
                                })
                              }
                              className={inputClass}
                            >
                              <option value="POST">POST (JSON)</option>
                              <option value="PUT">PUT (JSON)</option>
                            </select>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}

              {drawerMode === 'simulator' && (
                <div className="space-y-4">
                  <form onSubmit={handleRunSimulation} className="space-y-3">
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                          Customer Name
                        </label>
                        <input
                          type="text"
                          value={simName}
                          onChange={(e) => setSimName(e.target.value)}
                          className={inputClass}
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                          Phone (E.164)
                        </label>
                        <input
                          type="text"
                          value={simPhone}
                          onChange={(e) => setSimPhone(e.target.value)}
                          className={`${inputClass} font-mono`}
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                        Simulated Inbound Message
                      </label>
                      <textarea
                        rows={3}
                        value={simMessage}
                        onChange={(e) => setSimMessage(e.target.value)}
                        className={inputClass}
                      />
                    </div>
                    <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={simDryRun}
                        onChange={(e) => setSimDryRun(e.target.checked)}
                        className="w-3.5 h-3.5 accent-emerald-600 rounded"
                      />
                      <span>Dry Run (preview without sending live WhatsApp)</span>
                    </label>
                    <button
                      type="submit"
                      disabled={simRunning || !draft}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-medium transition-colors"
                    >
                      {simRunning ? <Spinner className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                      <span>{simRunning ? 'Executing Flow...' : 'Run Workflow Test'}</span>
                    </button>
                  </form>

                  {lastSimRun && (
                    <div className="pt-4 border-t border-slate-200/80 dark:border-slate-800/80 space-y-3 text-xs">
                      <div className="flex items-center justify-between">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                            lastSimRun.status === 'completed'
                              ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                              : lastSimRun.status === 'stopped_condition'
                                ? 'bg-amber-500/12 text-amber-700 dark:text-amber-400'
                                : 'bg-red-500/12 text-red-700 dark:text-red-400'
                          }`}
                        >
                          {lastSimRun.status === 'completed'
                            ? 'Completed'
                            : lastSimRun.status === 'stopped_condition'
                              ? 'Stopped at Condition'
                              : 'Failed'}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">
                          {lastSimRun.duration_ms}ms
                        </span>
                      </div>

                      {lastSimRun.replied_text && (
                        <div className="p-3 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-900/60">
                          <div className="text-[10px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 mb-1">
                            Generated WhatsApp Reply
                          </div>
                          <p className="text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap leading-relaxed">
                            {lastSimRun.replied_text}
                          </p>
                        </div>
                      )}

                      <div className="space-y-1.5">
                        {(Array.isArray(lastSimRun.steps) ? lastSimRun.steps : []).map((s) => (
                          <div
                            key={s.node_id}
                            className="p-2.5 rounded-lg border border-slate-200/70 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/40"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium text-slate-900 dark:text-slate-100">
                                {s.node_label}
                              </span>
                              <span className="font-mono text-[10px] text-slate-400">
                                {s.status} · {s.duration_ms}ms
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                              {s.detail}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {drawerMode === 'logs' && (
                <div className="space-y-2.5">
                  {runs.length === 0 ? (
                    <div className="text-xs text-slate-500 dark:text-slate-400 py-8 text-center">
                      No workflow executions recorded yet.
                    </div>
                  ) : (
                    runs.slice(0, 25).map((run) => (
                      <div
                        key={run.id}
                        className="p-3 rounded-xl border border-slate-200/80 dark:border-slate-800 space-y-1 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {run.workflow_name}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
                              run.status === 'completed'
                                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                                : run.status === 'stopped_condition'
                                  ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
                                  : 'bg-red-500/10 text-red-700 dark:text-red-400'
                            }`}
                          >
                            {run.status}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {run.contact_name} ({run.contact_phone}) · {run.trigger_source}
                        </div>
                        <div className="text-[11px] text-slate-600 dark:text-slate-300 line-clamp-2">
                          “{run.input_message}”
                        </div>
                        <div className="text-[10px] font-mono text-slate-400 flex items-center justify-between pt-1">
                          <span>{new Date(run.started_at).toLocaleString()}</span>
                          <span>{run.duration_ms}ms</span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

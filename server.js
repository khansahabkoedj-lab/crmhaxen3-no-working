// server.ts
import crypto6 from "node:crypto";
import dns from "node:dns/promises";
import fs10 from "node:fs";
import net from "node:net";
import path10 from "node:path";
import dotenv from "dotenv";
import express from "express";
import multer from "multer";
import { z } from "zod";

// server/xlsxParser.ts
import zlib from "node:zlib";
function decodeXmlEntities(str) {
  return str.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)));
}
function readZipEntries(buf) {
  const entries = /* @__PURE__ */ new Map();
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 101010256) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid XLSX archive format.");
  }
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let offset = buf.readUInt32LE(eocdOffset + 16);
  for (let i = 0; i < totalEntries && offset + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(offset) !== 33639248) break;
    const compression = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const uncompressedSize = buf.readUInt32LE(offset + 24);
    const fileNameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);
    const fileName = buf.toString("utf8", offset + 46, offset + 46 + fileNameLen);
    offset += 46 + fileNameLen + extraLen + commentLen;
    if (fileName !== "xl/sharedStrings.xml" && !fileName.startsWith("xl/worksheets/sheet1.xml")) {
      continue;
    }
    if (uncompressedSize > 25 * 1024 * 1024) {
      throw new Error("Spreadsheet XML exceeds maximum safe size.");
    }
    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 67324752) {
      continue;
    }
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compressedData = buf.subarray(dataStart, dataStart + compressedSize);
    const inflated = compression === 0 ? compressedData : compression === 8 ? zlib.inflateRawSync(compressedData) : null;
    if (inflated) entries.set(fileName, inflated);
  }
  return entries;
}
function colRefToIndex(ref) {
  const letters = ref.replace(/\d+/g, "").toUpperCase();
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}
function parseCsvText(csvText) {
  const lines = csvText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];
  const splitCsvLine = (line) => {
    const out = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === "," && !inQuotes) {
        out.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };
  const headers = splitCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const cells = splitCsvLine(line);
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h || `col_${idx}`] = cells[idx] ?? "";
    });
    return obj;
  });
}
function parseXlsxBuffer(buf) {
  const entries = readZipEntries(buf);
  const sharedStringsXml = entries.get("xl/sharedStrings.xml")?.toString("utf8") || "";
  const sheetXml = entries.get("xl/worksheets/sheet1.xml")?.toString("utf8") || "";
  if (!sheetXml) return [];
  const sharedStrings = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let siMatch;
  while ((siMatch = siRegex.exec(sharedStringsXml)) !== null) {
    const parts = [];
    const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tMatch;
    while ((tMatch = tRegex.exec(siMatch[1])) !== null) {
      parts.push(decodeXmlEntities(tMatch[1]));
    }
    sharedStrings.push(parts.join(""));
  }
  const rows = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch;
  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    const rowCells = [];
    const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cellMatch;
    while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
      const attrs = cellMatch[1];
      const inner = cellMatch[2];
      const refMatch = /r="([A-Z]+\d+)"/i.exec(attrs);
      const typeMatch = /t="([^"]+)"/.exec(attrs);
      const colIdx = refMatch ? colRefToIndex(refMatch[1]) : rowCells.length;
      const cellType = typeMatch ? typeMatch[1] : "";
      let val = "";
      if (cellType === "inlineStr") {
        const tMatch = /<t\b[^>]*>([\s\S]*?)<\/t>/.exec(inner);
        val = tMatch ? decodeXmlEntities(tMatch[1]) : "";
      } else {
        const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
        const raw = vMatch ? decodeXmlEntities(vMatch[1]) : "";
        val = cellType === "s" ? sharedStrings[Number(raw)] ?? "" : raw;
      }
      rowCells[colIdx] = val.trim();
    }
    if (rowCells.some((c) => Boolean(c))) rows.push(rowCells);
  }
  if (rows.length < 2) return [];
  const headers = rows[0];
  return rows.slice(1).map((r) => {
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h || `col_${idx}`] = r[idx] ?? "";
    });
    return obj;
  });
}

// server/aiProvider.ts
import { GoogleGenAI } from "@google/genai";

// server/automationStore.ts
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// src/types/crm.ts
var LEAD_CLASSIFICATIONS = [
  "Interested",
  "Not Interested",
  "Wants Website",
  "Wants Mobile App",
  "Wants Software",
  "Wants Pricing",
  "Wants More Information",
  "Meeting Requested",
  "No Response",
  "Opted Out",
  "Needs Human Support"
];
var DEAL_STAGES = [
  { id: "new_lead", label: "New Lead", probability: 15 },
  { id: "qualified", label: "Qualified", probability: 35 },
  { id: "proposal_sent", label: "Proposal Sent", probability: 60 },
  { id: "negotiation", label: "Negotiation", probability: 80 },
  { id: "won", label: "Won", probability: 100 },
  { id: "lost", label: "Lost", probability: 0 }
];

// server/automationStore.ts
var DATA_DIR = path.resolve(process.cwd(), ".data");
var STORE_PATH = path.resolve(DATA_DIR, "haxen-crm-extensions.json");
function nowIso() {
  return (/* @__PURE__ */ new Date()).toISOString();
}
function getStageProbability(stage) {
  const found = DEAL_STAGES.find((s) => s.id === stage);
  return found ? found.probability : 20;
}
function createDefaultStore() {
  const ts = nowIso();
  return {
    aiPersonality: {
      preset: "consultative_closer",
      persona_name: "HAXEN Solutions Advisor",
      company_name: "HAXEN",
      response_length: "concise",
      use_emojis: false,
      auto_create_deal_on_interest: true,
      ask_qualifying_questions: true,
      greeting_style: "Warm, confident, and direct",
      updated_at: ts
    },
    aiProvider: {
      provider: "gemini",
      provider_label: "Google Gemini",
      base_url: "",
      api_key: "",
      model: "gemini-4-hydrogen",
      temperature: 0.4,
      custom_headers: {},
      updated_at: ts
    },
    workflows: [
      {
        id: "wf_website_inquiry",
        name: "Website Inquiry Auto-Responder & Deal Qualifier",
        description: "Triggers when a WhatsApp customer asks for a website, landing page, or online store. Classifies lead, creates a pipeline deal, replies immediately, and schedules a 24h follow-up.",
        is_active: true,
        stop_on_match: true,
        executions_count: 0,
        last_executed_at: null,
        created_at: ts,
        updated_at: ts,
        nodes: [
          {
            id: "n_web_trigger",
            category: "trigger",
            type: "trigger_keyword",
            label: "WhatsApp Keyword Trigger",
            description: "Matches website, landing page, portfolio, or ecommerce messages",
            config: {
              keywords: ["website", "web site", "landing page", "ecommerce", "store", "portfolio", "site"],
              match_mode: "any"
            }
          },
          {
            id: "n_web_classify",
            category: "action",
            type: "action_classify_contact",
            label: "Tag as Website Lead",
            description: "Updates contact classification and service interest in CRM",
            config: {
              lead_classification: "Wants Website",
              service_interest: "Website Development",
              lead_status: "qualified"
            }
          },
          {
            id: "n_web_deal",
            category: "action",
            type: "action_create_deal",
            label: "Create Website Deal",
            description: "Automatically adds opportunity to Sales Pipeline",
            config: {
              deal_title_template: "{{name}} \u2014 Website Project",
              deal_value: 85e3,
              deal_currency: "PKR",
              deal_stage: "qualified"
            }
          },
          {
            id: "n_web_reply",
            category: "action",
            type: "action_send_whatsapp",
            label: "Send Website Response",
            description: "Replies with tailored discovery questions on WhatsApp",
            config: {
              message_template: "Hi {{name}}, thanks for reaching out to HAXEN! We design fast, mobile-first custom websites built for conversions. Could you share your business type and whether you need a business site, portfolio, or e-commerce store?"
            }
          },
          {
            id: "n_web_followup",
            category: "action",
            type: "action_schedule_followup",
            label: "Schedule 24h Follow-Up",
            description: "Queues a polite follow-up if the lead does not reply",
            config: {
              delay_hours: 24,
              followup_message: "Hi {{name}}, just checking in regarding your website project. Would you like us to share a quick demo or rough timeline?"
            }
          }
        ]
      },
      {
        id: "wf_webapp_software",
        name: "Web App & Custom Software Router",
        description: "Triggers when a customer asks about a web app, SaaS platform, CRM, dashboard, or custom software. Classifies lead, opens a pipeline deal, and drafts an intelligent AI reply.",
        is_active: true,
        stop_on_match: true,
        executions_count: 0,
        last_executed_at: null,
        created_at: ts,
        updated_at: ts,
        nodes: [
          {
            id: "n_app_trigger",
            category: "trigger",
            type: "trigger_keyword",
            label: "Web App / Software Trigger",
            description: "Matches web app, SaaS, dashboard, portal, CRM, or automation",
            config: {
              keywords: ["web app", "webapp", "saas", "software", "crm", "dashboard", "portal", "automation", "system"],
              match_mode: "any"
            }
          },
          {
            id: "n_app_classify",
            category: "action",
            type: "action_classify_contact",
            label: "Tag as Software Lead",
            description: "Sets CRM lead classification to Wants Software",
            config: {
              lead_classification: "Wants Software",
              service_interest: "Web Applications",
              lead_status: "qualified"
            }
          },
          {
            id: "n_app_deal",
            category: "action",
            type: "action_create_deal",
            label: "Create Web App Deal",
            description: "Adds high-value software opportunity to Sales Pipeline",
            config: {
              deal_title_template: "{{name}} \u2014 Web App / Software",
              deal_value: 18e4,
              deal_currency: "PKR",
              deal_stage: "qualified"
            }
          },
          {
            id: "n_app_ai",
            category: "action",
            type: "action_ai_reply",
            label: "AI Technical Discovery Reply",
            description: "Uses Gemini AI to answer and ask 2 sharp scoping questions",
            config: {
              ai_prompt: "The customer is asking about a web application or custom software. Acknowledge their exact need, briefly confirm HAXEN builds full-stack web apps and automation systems, and ask 2 short questions about their core features and timeline.",
              fallback_message: "Hi {{name}}, thanks for messaging HAXEN! We specialize in custom web applications, dashboards, and business automation. What are the 2-3 main features you need in your system?"
            }
          }
        ]
      },
      {
        id: "wf_mobile_app",
        name: "Mobile App Development Qualifier",
        description: "Triggers on Android, iOS, Flutter, or mobile app inquiries. Qualifies the lead, creates a pipeline opportunity, and responds instantly.",
        is_active: true,
        stop_on_match: true,
        executions_count: 0,
        last_executed_at: null,
        created_at: ts,
        updated_at: ts,
        nodes: [
          {
            id: "n_mob_trigger",
            category: "trigger",
            type: "trigger_keyword",
            label: "Mobile App Keyword Trigger",
            description: "Matches mobile app, android, ios, flutter, or play store",
            config: {
              keywords: ["mobile app", "android", "ios", "flutter", "iphone app", "play store"],
              match_mode: "any"
            }
          },
          {
            id: "n_mob_classify",
            category: "action",
            type: "action_classify_contact",
            label: "Tag as Mobile App Lead",
            description: "Updates contact to Wants Mobile App",
            config: {
              lead_classification: "Wants Mobile App",
              service_interest: "Mobile App Development",
              lead_status: "qualified"
            }
          },
          {
            id: "n_mob_deal",
            category: "action",
            type: "action_create_deal",
            label: "Create Mobile App Deal",
            description: "Adds Mobile App deal to Pipeline",
            config: {
              deal_title_template: "{{name}} \u2014 Mobile App",
              deal_value: 22e4,
              deal_currency: "PKR",
              deal_stage: "qualified"
            }
          },
          {
            id: "n_mob_reply",
            category: "action",
            type: "action_send_whatsapp",
            label: "Send Mobile App Reply",
            description: "Sends instant mobile app qualification message",
            config: {
              message_template: "Hi {{name}}, great to hear from you! We build high-performance Android & iOS mobile apps at HAXEN. Are you targeting Android, iOS, or both, and do you have a rough feature list ready?"
            }
          }
        ]
      },
      {
        id: "wf_general_welcome",
        name: "General Greeting & Smart AI Triage",
        description: "Fallback automation for greetings (Hi, Hello, Salam) or general messages that do not match a specific service keyword.",
        is_active: false,
        stop_on_match: false,
        executions_count: 0,
        last_executed_at: null,
        created_at: ts,
        updated_at: ts,
        nodes: [
          {
            id: "n_gen_trigger",
            category: "trigger",
            type: "trigger_whatsapp_message",
            label: "Any Inbound WhatsApp Message",
            description: "Runs on any incoming customer message",
            config: {}
          },
          {
            id: "n_gen_cond",
            category: "condition",
            type: "condition_consent",
            label: "Verify Opted-In Consent",
            description: "Ensures contact has not opted out",
            config: {
              required_consent: "opted_in"
            }
          },
          {
            id: "n_gen_ai",
            category: "action",
            type: "action_ai_reply",
            label: "Smart AI Triage Reply",
            description: "Greets customer and identifies whether they need a Website, Web App, or Mobile App",
            config: {
              ai_prompt: "Greet the customer warmly on behalf of HAXEN and politely ask how we can help\u2014whether they are looking for a Website, Web Application, Mobile App, or Business Automation.",
              fallback_message: "Assalam-o-Alaikum {{name}}! Welcome to HAXEN. How can we help you today\u2014are you looking for a Website, Web App, Mobile App, or Custom Software?"
            }
          }
        ]
      }
    ],
    workflowRuns: [],
    deals: [],
    templates: [
      {
        id: "tpl_greeting",
        title: "Warm Business Greeting",
        category: "Greeting",
        shortcut: "/hi",
        body: "Assalam-o-Alaikum {{name}}! Thanks for contacting HAXEN. How can we help you today\u2014are you looking for a Website, Web App, Mobile App, or Automation system?",
        usage_count: 0,
        created_at: ts,
        updated_at: ts
      },
      {
        id: "tpl_website",
        title: "Website Discovery Questions",
        category: "Website",
        shortcut: "/website",
        body: "Hi {{name}}, we build fast, modern custom websites tailored to your brand. To share the best recommendation, could you tell us: 1) Your business niche, 2) Approximate pages/features needed, and 3) Your target launch timeline?",
        usage_count: 0,
        created_at: ts,
        updated_at: ts
      },
      {
        id: "tpl_webapp",
        title: "Web App / SaaS Scoping",
        category: "Web App",
        shortcut: "/webapp",
        body: "Hi {{name}}, we develop full-stack web applications, CRMs, and custom dashboards. Could you share the core workflow you want to automate and how many users or staff members will use the system?",
        usage_count: 0,
        created_at: ts,
        updated_at: ts
      },
      {
        id: "tpl_mobile",
        title: "Mobile App Discovery",
        category: "Mobile App",
        shortcut: "/mobile",
        body: "Hi {{name}}, we build cross-platform Android & iOS mobile apps. Are you planning to launch on Play Store, App Store, or both, and do you already have designs or a feature list?",
        usage_count: 0,
        created_at: ts,
        updated_at: ts
      },
      {
        id: "tpl_pricing",
        title: "Pricing & Consultation Call",
        category: "Pricing",
        shortcut: "/price",
        body: "Hi {{name}}, pricing depends on exact features and integrations so you never overpay for what you do not need. Share 3-4 key requirements here\u2014or let us know a quick 10-minute slot\u2014and we will send a clear breakdown.",
        usage_count: 0,
        created_at: ts,
        updated_at: ts
      },
      {
        id: "tpl_followup",
        title: "Polite 24h Follow-Up",
        category: "Follow-Up",
        shortcut: "/followup",
        body: "Hi {{name}}, just following up on your {{service}} inquiry. Would you like us to prepare a quick visual preview or timeline estimate for you?",
        usage_count: 0,
        created_at: ts,
        updated_at: ts
      }
    ]
  };
}
var AutomationStore = class {
  constructor() {
    this.data = this.load();
  }
  load() {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      if (fs.existsSync(STORE_PATH)) {
        const raw = fs.readFileSync(STORE_PATH, "utf8");
        const parsed = JSON.parse(raw);
        const defaults = createDefaultStore();
        return {
          workflows: Array.isArray(parsed.workflows) ? parsed.workflows : defaults.workflows,
          workflowRuns: Array.isArray(parsed.workflowRuns) ? parsed.workflowRuns : [],
          deals: Array.isArray(parsed.deals) ? parsed.deals : [],
          templates: Array.isArray(parsed.templates) ? parsed.templates : defaults.templates,
          aiPersonality: parsed.aiPersonality ? { ...defaults.aiPersonality, ...parsed.aiPersonality } : defaults.aiPersonality,
          aiProvider: parsed.aiProvider ? { ...defaults.aiProvider, ...parsed.aiProvider } : defaults.aiProvider
        };
      }
    } catch {
    }
    const fresh = createDefaultStore();
    this.save(fresh);
    return fresh;
  }
  save(nextData) {
    const target = nextData || this.data;
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      const tmp = `${STORE_PATH}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(target, null, 2), "utf8");
      fs.renameSync(tmp, STORE_PATH);
    } catch {
    }
  }
  // --- Workflows ---
  getWorkflows() {
    return this.data.workflows;
  }
  getWorkflowById(id) {
    return this.data.workflows.find((w) => w.id === id);
  }
  createWorkflow(input) {
    const ts = nowIso();
    const wf = {
      ...input,
      id: `wf_${crypto.randomBytes(6).toString("hex")}`,
      executions_count: 0,
      last_executed_at: null,
      created_at: ts,
      updated_at: ts
    };
    this.data.workflows.unshift(wf);
    this.save();
    return wf;
  }
  updateWorkflow(id, patch) {
    const idx = this.data.workflows.findIndex((w) => w.id === id);
    if (idx === -1) return null;
    this.data.workflows[idx] = {
      ...this.data.workflows[idx],
      ...patch,
      id,
      updated_at: nowIso()
    };
    this.save();
    return this.data.workflows[idx];
  }
  deleteWorkflow(id) {
    const before = this.data.workflows.length;
    this.data.workflows = this.data.workflows.filter((w) => w.id !== id);
    if (this.data.workflows.length !== before) {
      this.save();
      return true;
    }
    return false;
  }
  recordWorkflowRun(run) {
    this.data.workflowRuns.unshift(run);
    if (this.data.workflowRuns.length > 100) {
      this.data.workflowRuns = this.data.workflowRuns.slice(0, 100);
    }
    const wf = this.data.workflows.find((w) => w.id === run.workflow_id);
    if (wf && run.status === "completed") {
      wf.executions_count = (wf.executions_count || 0) + 1;
      wf.last_executed_at = run.started_at;
    }
    this.save();
  }
  getWorkflowRuns(workflowId) {
    if (!workflowId) return this.data.workflowRuns;
    return this.data.workflowRuns.filter((r) => r.workflow_id === workflowId);
  }
  // --- Sales Pipeline Deals ---
  getDeals() {
    return this.data.deals;
  }
  createDeal(input) {
    const ts = nowIso();
    const deal = {
      ...input,
      id: `deal_${crypto.randomBytes(6).toString("hex")}`,
      probability: input.probability ?? getStageProbability(input.stage),
      created_at: ts,
      updated_at: ts
    };
    this.data.deals.unshift(deal);
    this.save();
    return deal;
  }
  updateDeal(id, patch) {
    const idx = this.data.deals.findIndex((d) => d.id === id);
    if (idx === -1) return null;
    const current = this.data.deals[idx];
    const nextStage = patch.stage ?? current.stage;
    const nextProb = patch.probability !== void 0 ? patch.probability : patch.stage && patch.stage !== current.stage ? getStageProbability(nextStage) : current.probability;
    this.data.deals[idx] = {
      ...current,
      ...patch,
      id,
      stage: nextStage,
      probability: nextProb,
      updated_at: nowIso()
    };
    this.save();
    return this.data.deals[idx];
  }
  deleteDeal(id) {
    const before = this.data.deals.length;
    this.data.deals = this.data.deals.filter((d) => d.id !== id);
    if (this.data.deals.length !== before) {
      this.save();
      return true;
    }
    return false;
  }
  // --- Quick Reply Templates ---
  getTemplates() {
    return this.data.templates;
  }
  createTemplate(input) {
    const ts = nowIso();
    const tpl = {
      ...input,
      id: `tpl_${crypto.randomBytes(6).toString("hex")}`,
      usage_count: 0,
      created_at: ts,
      updated_at: ts
    };
    this.data.templates.unshift(tpl);
    this.save();
    return tpl;
  }
  updateTemplate(id, patch) {
    const idx = this.data.templates.findIndex((t) => t.id === id);
    if (idx === -1) return null;
    this.data.templates[idx] = {
      ...this.data.templates[idx],
      ...patch,
      id,
      updated_at: nowIso()
    };
    this.save();
    return this.data.templates[idx];
  }
  deleteTemplate(id) {
    const before = this.data.templates.length;
    this.data.templates = this.data.templates.filter((t) => t.id !== id);
    if (this.data.templates.length !== before) {
      this.save();
      return true;
    }
    return false;
  }
  // --- AI Personality ---
  getAIPersonality() {
    return this.data.aiPersonality;
  }
  updateAIPersonality(patch) {
    this.data.aiPersonality = {
      ...this.data.aiPersonality,
      ...patch,
      updated_at: nowIso()
    };
    this.save();
    return this.data.aiPersonality;
  }
  // --- AI Provider & Multi-Provider Failover Pool ---
  normalizeProviderEntries(p) {
    if (Array.isArray(p.providers) && p.providers.length > 0) {
      return p.providers.map((entry, idx) => ({
        id: entry.id || `prov_${idx + 1}`,
        provider: entry.provider || "gemini",
        provider_label: entry.provider_label || entry.provider || "AI Provider",
        base_url: entry.base_url || "",
        api_key: entry.api_key || "",
        models: Array.isArray(entry.models) ? entry.models.map((m) => String(m).trim()).filter(Boolean) : [],
        enabled: entry.enabled !== false,
        temperature: typeof entry.temperature === "number" ? entry.temperature : 0.4,
        custom_headers: entry.custom_headers || {}
      }));
    }
    return [
      {
        id: "prov_primary",
        provider: p.provider || "gemini",
        provider_label: p.provider_label || "Google Gemini",
        base_url: p.base_url || "",
        api_key: p.api_key || "",
        models: p.model ? [p.model] : ["gemini-2.5-flash", "gemini-2.0-flash"],
        enabled: true,
        temperature: typeof p.temperature === "number" ? p.temperature : 0.4,
        custom_headers: p.custom_headers || {}
      }
    ];
  }
  getAIProviderEntries() {
    return this.normalizeProviderEntries(this.data.aiProvider);
  }
  getAIProviderConfig() {
    const entries = this.normalizeProviderEntries(this.data.aiProvider);
    return {
      ...this.data.aiProvider,
      providers: entries
    };
  }
  getAIProviderPublic() {
    const p = this.data.aiProvider;
    const entries = this.normalizeProviderEntries(p);
    const primary = entries.find((e) => e.enabled) || entries[0];
    const effectiveKey = primary.api_key || (primary.provider === "gemini" ? process.env.GEMINI_API_KEY || "" : "");
    const publicEntries = entries.map((e) => {
      const effKey = e.api_key || (e.provider === "gemini" ? process.env.GEMINI_API_KEY || "" : "");
      return {
        id: e.id,
        provider: e.provider,
        provider_label: e.provider_label,
        base_url: e.base_url,
        has_api_key: Boolean(effKey),
        api_key_last4: effKey.length >= 4 ? effKey.slice(-4) : "",
        models: e.models,
        enabled: e.enabled,
        temperature: e.temperature,
        custom_headers: e.custom_headers || {}
      };
    });
    return {
      provider: primary.provider,
      provider_label: primary.provider_label,
      base_url: primary.base_url,
      has_api_key: Boolean(effectiveKey),
      api_key_last4: effectiveKey.length >= 4 ? effectiveKey.slice(-4) : "",
      model: primary.models[0] || p.model || "gemini-2.5-flash",
      temperature: primary.temperature,
      custom_headers: primary.custom_headers || {},
      providers: publicEntries,
      updated_at: p.updated_at
    };
  }
  updateAIProviderConfig(patch) {
    const current = this.data.aiProvider;
    const existingEntries = this.normalizeProviderEntries(current);
    let nextEntries = existingEntries;
    if (Array.isArray(patch.providers) && patch.providers.length > 0) {
      const existingById = new Map(existingEntries.map((e) => [e.id, e]));
      nextEntries = patch.providers.map((item, idx) => {
        const id = (item.id || "").trim() || `prov_${crypto.randomBytes(4).toString("hex")}`;
        const prev = existingById.get(id);
        const rawKey = item.api_key;
        const nextKey = rawKey !== void 0 && rawKey.trim() !== "" ? rawKey === "__CLEAR__" ? "" : rawKey.trim() : prev?.api_key || "";
        const models = Array.isArray(item.models) ? Array.from(new Set(item.models.map((m) => String(m).trim()).filter(Boolean))) : prev?.models || [];
        return {
          id,
          provider: item.provider || prev?.provider || "gemini",
          provider_label: (item.provider_label || prev?.provider_label || `Provider ${idx + 1}`).trim(),
          base_url: (item.base_url ?? prev?.base_url ?? "").trim(),
          api_key: nextKey,
          models: models.length > 0 ? models : ["gemini-2.5-flash"],
          enabled: item.enabled !== void 0 ? item.enabled : prev ? prev.enabled : true,
          temperature: typeof item.temperature === "number" ? item.temperature : prev?.temperature ?? 0.4,
          custom_headers: item.custom_headers ?? prev?.custom_headers ?? {}
        };
      });
    } else {
      const primary = existingEntries[0];
      const nextKey = patch.api_key !== void 0 && patch.api_key.trim() !== "" ? patch.api_key === "__CLEAR__" ? "" : patch.api_key.trim() : primary.api_key;
      const updatedPrimary = {
        ...primary,
        provider: patch.provider ?? primary.provider,
        provider_label: patch.provider_label ?? primary.provider_label,
        base_url: patch.base_url ?? primary.base_url,
        api_key: nextKey,
        models: patch.model ? [patch.model.trim(), ...primary.models.filter((m) => m !== patch.model?.trim())] : primary.models,
        temperature: patch.temperature ?? primary.temperature,
        custom_headers: patch.custom_headers ?? primary.custom_headers
      };
      nextEntries = [updatedPrimary, ...existingEntries.slice(1)];
    }
    const activePrimary = nextEntries.find((e) => e.enabled) || nextEntries[0];
    this.data.aiProvider = {
      ...current,
      provider: activePrimary.provider,
      provider_label: activePrimary.provider_label,
      base_url: activePrimary.base_url,
      api_key: activePrimary.api_key,
      model: activePrimary.models[0] || current.model,
      temperature: activePrimary.temperature,
      custom_headers: activePrimary.custom_headers || {},
      providers: nextEntries,
      updated_at: nowIso()
    };
    this.save();
    return this.getAIProviderPublic();
  }
};
var automationStore = new AutomationStore();

// server/aiProvider.ts
function getDefaultBaseUrl(provider) {
  switch (provider) {
    case "openrouter":
      return ["https:", "", "openrouter.ai", "api", "v1"].join("/");
    case "openai":
      return ["https:", "", "api.openai.com", "v1"].join("/");
    case "groq":
      return ["https:", "", "api.groq.com", "openai", "v1"].join("/");
    case "together":
      return ["https:", "", "api.together.xyz", "v1"].join("/");
    default:
      return "";
  }
}
function buildFailoverChain(options) {
  const entries = automationStore.getAIProviderEntries();
  const filtered = options?.onlyProviderId ? entries.filter((e) => e.id === options.onlyProviderId) : entries.filter((e) => e.enabled);
  const candidates = [];
  for (const entry of filtered) {
    const apiKey = entry.api_key || (entry.provider === "gemini" ? process.env.GEMINI_API_KEY || "" : "");
    const baseUrl = (entry.base_url || getDefaultBaseUrl(entry.provider)).replace(/\/+$/, "");
    const label = entry.provider_label || entry.provider;
    if (entry.provider !== "custom" && !apiKey) continue;
    if (entry.provider !== "gemini" && !baseUrl) continue;
    const rawModels = Array.isArray(entry.models) && entry.models.length > 0 ? entry.models : entry.provider === "gemini" ? [options?.overrideGeminiModel || "gemini-2.5-flash"] : ["openai/gpt-4o-mini"];
    for (const rawModel of rawModels) {
      const model = String(rawModel || "").trim();
      if (!model) continue;
      candidates.push({
        providerId: entry.id,
        provider: entry.provider,
        providerLabel: label,
        apiKey,
        baseUrl,
        model,
        temperature: typeof entry.temperature === "number" ? entry.temperature : 0.4,
        customHeaders: entry.custom_headers
      });
    }
  }
  return candidates;
}
function stripJsonFences(raw) {
  let text = raw.trim();
  if (text.startsWith("```")) {
    text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  }
  const firstBrace = text.indexOf("{");
  const lastBrace = text.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return text.slice(firstBrace, lastBrace + 1);
  }
  return text;
}
function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms / 1e3}s`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}
async function callOpenAICompatible(params) {
  if (!params.baseUrl) {
    throw new Error("Custom AI Provider Base URL is required.");
  }
  if (!params.apiKey && params.provider !== "custom") {
    throw new Error(`API key is not configured for provider "${params.provider}".`);
  }
  const endpoint = params.baseUrl.endsWith("/chat/completions") ? params.baseUrl : `${params.baseUrl}/chat/completions`;
  const headers = {
    "Content-Type": "application/json",
    ...params.customHeaders || {}
  };
  if (params.apiKey) {
    headers["Authorization"] = `Bearer ${params.apiKey}`;
  }
  if (params.provider === "openrouter") {
    headers["X-Title"] = headers["X-Title"] || "HAXEN CRM";
  }
  const body = {
    model: params.model,
    temperature: params.temperature ?? 0.4,
    messages: [
      { role: "system", content: params.systemInstruction },
      { role: "user", content: params.prompt }
    ]
  };
  if (params.jsonMode) {
    body.response_format = { type: "json_object" };
  }
  const fetchWithTimeout = async (payload) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2e4);
    try {
      return await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal
      });
    } finally {
      clearTimeout(timer);
    }
  };
  let res = await fetchWithTimeout(body);
  if (!res.ok && params.jsonMode && (res.status === 400 || res.status === 422)) {
    delete body.response_format;
    res = await fetchWithTimeout(body);
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status}: ${errText.slice(0, 180) || res.statusText}`);
  }
  const data = await res.json();
  if (data.error?.message) {
    throw new Error(data.error.message);
  }
  const content = data.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new Error("Returned an empty completion.");
  }
  return content;
}
async function runSingleCandidateJSON(cand, params) {
  if (cand.provider === "gemini") {
    const ai = new GoogleGenAI({
      apiKey: cand.apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } }
    });
    const interaction = await withTimeout(
      ai.interactions.create({
        model: cand.model,
        input: params.prompt,
        system_instruction: params.systemInstruction,
        store: false,
        response_format: params.geminiSchema ? {
          type: "text",
          mime_type: "application/json",
          schema: params.geminiSchema
        } : void 0
      }),
      2e4,
      `Gemini (${cand.model})`
    );
    const raw2 = interaction.output_text?.trim();
    if (!raw2) throw new Error("Gemini returned an empty response.");
    return JSON.parse(stripJsonFences(raw2));
  }
  const raw = await callOpenAICompatible({
    baseUrl: cand.baseUrl,
    apiKey: cand.apiKey,
    model: cand.model,
    systemInstruction: `${params.systemInstruction}

IMPORTANT: Return ONLY valid JSON matching the requested schema. No markdown fences, no commentary.`,
    prompt: params.prompt,
    temperature: cand.temperature,
    jsonMode: true,
    customHeaders: cand.customHeaders,
    provider: cand.provider
  });
  return JSON.parse(stripJsonFences(raw));
}
async function runSingleCandidateText(cand, params) {
  if (cand.provider === "gemini") {
    const ai = new GoogleGenAI({
      apiKey: cand.apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } }
    });
    const interaction = await withTimeout(
      ai.interactions.create({
        model: cand.model,
        input: params.prompt,
        system_instruction: params.systemInstruction,
        store: false
      }),
      2e4,
      `Gemini (${cand.model})`
    );
    const text = interaction.output_text?.trim();
    if (!text) throw new Error("Gemini returned an empty text response.");
    return text;
  }
  return callOpenAICompatible({
    baseUrl: cand.baseUrl,
    apiKey: cand.apiKey,
    model: cand.model,
    systemInstruction: params.systemInstruction,
    prompt: params.prompt,
    temperature: cand.temperature,
    jsonMode: false,
    customHeaders: cand.customHeaders,
    provider: cand.provider
  });
}
async function generateStructuredJSON(params) {
  const chain = buildFailoverChain({ overrideGeminiModel: params.overrideGeminiModel });
  if (chain.length === 0) {
    throw new Error(
      "No enabled AI provider with an API key is configured. Add at least one provider & API key in AI Agent settings."
    );
  }
  const failures = [];
  for (const cand of chain) {
    try {
      const data = await runSingleCandidateJSON(cand, params);
      return {
        data,
        provider: cand.providerLabel,
        model: cand.model,
        failover_attempts: failures
      };
    } catch (err) {
      const reason = err instanceof Error ? err.message : "Unknown error";
      failures.push(`${cand.providerLabel} [${cand.model}]: ${reason}`);
      console.warn(`[AI Failover] ${cand.providerLabel} (${cand.model}) failed -> trying next:`, reason);
    }
  }
  throw new Error(`All configured AI providers/models failed:
${failures.join(" | ")}`);
}
async function generatePlainText(params) {
  const chain = buildFailoverChain({
    onlyProviderId: params.onlyProviderId,
    overrideGeminiModel: params.overrideGeminiModel
  });
  if (chain.length === 0) {
    throw new Error(
      "No enabled AI provider with an API key is configured. Add at least one provider & API key in AI Agent settings."
    );
  }
  const failures = [];
  for (const cand of chain) {
    try {
      const text = await runSingleCandidateText(cand, params);
      return {
        text,
        provider: cand.providerLabel,
        model: cand.model,
        failover_attempts: failures
      };
    } catch (err) {
      const reason = err instanceof Error ? err.message : "Unknown error";
      failures.push(`${cand.providerLabel} [${cand.model}]: ${reason}`);
      console.warn(`[AI Failover] ${cand.providerLabel} (${cand.model}) failed -> trying next:`, reason);
    }
  }
  throw new Error(`All configured AI providers/models failed:
${failures.join(" | ")}`);
}
async function testAIProviderConnection(providerId) {
  const start = Date.now();
  const res = await generatePlainText({
    onlyProviderId: providerId,
    systemInstruction: "You are HAXEN CRM diagnostic responder. Reply in 1 short sentence confirming connection is live.",
    prompt: "Ping from HAXEN CRM. Confirm you are online."
  });
  return {
    ok: true,
    provider: res.provider,
    model: res.model,
    latency_ms: Date.now() - start,
    reply: res.text,
    failover_attempts: res.failover_attempts
  };
}

// server/smartContactParser.ts
var ARABIC_URDU_DIGITS = {
  "\u0660": "0",
  "\u0661": "1",
  "\u0662": "2",
  "\u0663": "3",
  "\u0664": "4",
  "\u0665": "5",
  "\u0666": "6",
  "\u0667": "7",
  "\u0668": "8",
  "\u0669": "9",
  "\u06F0": "0",
  "\u06F1": "1",
  "\u06F2": "2",
  "\u06F3": "3",
  "\u06F4": "4",
  "\u06F5": "5",
  "\u06F6": "6",
  "\u06F7": "7",
  "\u06F8": "8",
  "\u06F9": "9"
};
function normalizeDigits(input) {
  return String(input || "").replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, "").replace(/[٠-٩۰-۹]/g, (ch) => ARABIC_URDU_DIGITS[ch] ?? ch);
}
function normalizeSmartPhone(rawInput, defaultCountryCode = "92") {
  const cleaned = normalizeDigits(rawInput).trim();
  if (!cleaned) return { e164: "", valid: false };
  const cc = defaultCountryCode.replace(/\D/g, "");
  const hasPlus = cleaned.startsWith("+");
  let digits = cleaned.replace(/\D/g, "");
  if (!digits) return { e164: cleaned, valid: false };
  if (!hasPlus && digits.startsWith("00") && digits.length >= 10) {
    digits = digits.slice(2);
    const e1642 = `+${digits}`;
    return { e164: e1642, valid: /^\+[1-9]\d{7,14}$/.test(e1642) };
  }
  if (hasPlus) {
    if (cc && digits.startsWith(`${cc}0`) && digits.length >= cc.length + 10) {
      digits = cc + digits.slice(cc.length + 1);
    }
    const e1642 = `+${digits}`;
    return { e164: e1642, valid: /^\+[1-9]\d{7,14}$/.test(e1642) };
  }
  if (cc === "92") {
    if (/^03\d{9}$/.test(digits)) {
      return { e164: `+92${digits.slice(1)}`, valid: true };
    }
    if (/^3\d{9}$/.test(digits)) {
      return { e164: `+92${digits}`, valid: true };
    }
    if (/^9203\d{9}$/.test(digits)) {
      return { e164: `+92${digits.slice(3)}`, valid: true };
    }
    if (/^923\d{9}$/.test(digits)) {
      return { e164: `+${digits}`, valid: true };
    }
    if (/^0[2-9]\d{7,9}$/.test(digits)) {
      return { e164: `+92${digits.slice(1)}`, valid: true };
    }
  } else if (cc) {
    if (digits.startsWith("0") && digits.length >= 8 && digits.length <= 11) {
      const e1642 = `+${cc}${digits.slice(1)}`;
      return { e164: e1642, valid: /^\+[1-9]\d{7,14}$/.test(e1642) };
    }
    if (!digits.startsWith(cc) && digits.length >= 7 && digits.length <= 10) {
      const e1642 = `+${cc}${digits}`;
      return { e164: e1642, valid: /^\+[1-9]\d{7,14}$/.test(e1642) };
    }
  }
  const e164 = `+${digits}`;
  return { e164, valid: /^\+[1-9]\d{7,14}$/.test(e164) };
}
function normalizeConsentValue(raw) {
  const val = String(raw || "").trim().toLowerCase();
  if (["opted_out", "optout", "opt_out", "unsubscribe", "unsubscribed", "no", "stop"].includes(val)) {
    return "opted_out";
  }
  if (["pending", "unverified", "unknown"].includes(val)) {
    return "pending";
  }
  return "opted_in";
}
var CATEGORY_RULES = [
  { category: "Pharmacy & Medical", pattern: /\b(pharmacy|pharmacies|medical|chemist|medicine|dawakhana|clinic|hospital|doctor|dr\.?|dental|dentist|lab|laboratory|diagnostic|health|healthcare|medicos|surgical|optical|eye care)\b/i },
  { category: "Restaurant & Food", pattern: /\b(restaurant|restaurants|cafe|coffee|hotel|bakery|bakers|pizza|burger|biryani|fast\s*food|catering|sweets|halwai|dhaba|food|kitchen|grill|bbq|shawarma|ice\s*cream|juice)\b/i },
  { category: "Real Estate & Property", pattern: /\b(real\s*estate|property|properties|builders|developers|estate|housing|plots|construction|architect|interior|tiles|marble|sanitary|hardware|cement|steel|paint|furnish)\b/i },
  { category: "E-Commerce & Store", pattern: /\b(e-?commerce|online\s*store|shopify|woocommerce|daraz|amazon|dropship|storefront)\b/i },
  { category: "Mobile App Development", pattern: /\b(mobile\s*app|android\s*app|ios\s*app|flutter|react\s*native|apk|app\s*dev)\b/i },
  { category: "Website Development", pattern: /\b(website|web\s*dev|web\s*design|landing\s*page|portfolio|wordpress|domain|web\s*site|web\s*app)\b/i },
  { category: "Custom Software & CRM", pattern: /\b(software|erp|pos|crm|billing\s*system|management\s*system|saas|inventory\s*system|portal|dashboard)\b/i },
  { category: "Business Automation & AI", pattern: /\b(automation|whatsapp\s*bot|chatbot|ai\s*agent|n8n|workflow|auto\s*reply)\b/i },
  { category: "Digital Marketing & Media", pattern: /\b(marketing|seo|social\s*media|smma|facebook\s*ads|meta\s*ads|branding|agency|studio|graphics|video\s*edit|photography|media)\b/i },
  { category: "Education & Academy", pattern: /\b(school|college|academy|university|institute|tuition|coaching|montessori|campus|education|training)\b/i },
  { category: "Retail & Fashion", pattern: /\b(garments|boutique|fashion|cloth|clothes|fabric|textile|tailor|shoes|footwear|jewelry|jewellers|cosmetics|mart|superstore|grocery|kiryana|electronics|mobile\s*shop|mobiles|computer|laptop|traders|enterprises|collection)\b/i },
  { category: "Automotive & Travel", pattern: /\b(motors|car\s*showroom|showroom|auto|autos|garage|workshop|tyres|tires|rent\s*a\s*car|travel|tours|tourism|cargo|logistics|transport|delivery|courier)\b/i },
  { category: "Salon, Beauty & Fitness", pattern: /\b(salon|saloon|parlour|parlor|spa|beauty|makeup|barber|gym|fitness|crossfit)\b/i },
  { category: "Guest House & Hospitality", pattern: /\b(guest\s*house|resort|motel|lodge|hostel|inn|marquee|banquet|marriage\s*hall|event\s*hall)\b/i },
  { category: "Finance & Legal", pattern: /\b(accountant|tax|lawyer|advocate|law\s*firm|consultant|consultancy|insurance|bank|finance|solar|energy)\b/i }
];
function detectCategoryFromText(text, fallback = "General Lead") {
  const s = String(text || "").trim();
  if (!s) return fallback;
  for (const rule of CATEGORY_RULES) {
    if (rule.pattern.test(s)) {
      return rule.category;
    }
  }
  return fallback;
}
var EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
var PHONE_REGEX = /(?:\+|00)?\d[\d\s().-]{6,18}\d/g;
function extractPhoneCandidates(text) {
  const normalized = normalizeDigits(text);
  const matches = normalized.match(PHONE_REGEX) || [];
  const results = [];
  for (const m of matches) {
    const digitsOnly = m.replace(/\D/g, "");
    if (digitsOnly.length < 8 || digitsOnly.length > 15) continue;
    if (/^(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/.test(digitsOnly)) continue;
    if (/^\d{4}[-/]\d{2}[-/]\d{2}$/.test(m.trim())) continue;
    if (/^\d{2}[-/]\d{2}[-/]\d{4}$/.test(m.trim())) continue;
    results.push(m.trim());
  }
  return results;
}
function cleanNameCandidate(raw) {
  return raw.replace(/^[\d#.)\-\s*•●▪︎–—]+/, "").replace(/^(?:name|client|customer|contact|owner|person|business|shop|lead)\s*[:=\-]\s*/i, "").replace(/\b(?:phone|ph|mob|mobile|tel|whatsapp|wa|cell|num|number|contact|call)\s*[:=\-]?\s*$/i, "").replace(/[|,:;\-–—]+$/g, "").replace(/^[|,:;\-–—]+/g, "").replace(/\s{2,}/g, " ").trim();
}
function isLikelySectionHeading(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 60) return null;
  if (extractPhoneCandidates(trimmed).length > 0) return null;
  if (EMAIL_REGEX.test(trimmed)) return null;
  const explicitMatch = trimmed.match(/^(?:={2,}|#{1,4}|-{2,}|\*{2,}|\[)\s*([^=\-#*\[\]]{2,45}?)\s*(?:={2,}|-{2,}|\*{2,}|\])?$/) || trimmed.match(/^(?:category|type|industry|niche|service|list)\s*[:=\-]\s*(.{2,45})$/i);
  if (explicitMatch) {
    const label = explicitMatch[1].replace(/[:\-]+$/, "").trim();
    if (label.length >= 2) return label;
  }
  if (trimmed.endsWith(":") && trimmed.length <= 38 && trimmed.split(/\s+/).length <= 4) {
    const label = trimmed.slice(0, -1).trim();
    if (!/^(name|phone|number|whatsapp|email|company|address|notes|city|contact)$/i.test(label)) {
      return label;
    }
  }
  return null;
}
function parseVCardText(text) {
  const cards = text.split(/BEGIN:VCARD/i).slice(1);
  const out = [];
  for (const card of cards) {
    const fnMatch = card.match(/^FN(?:;[^:]*)?:(.+)$/im);
    const nMatch = card.match(/^N(?:;[^:]*)?:([^;\r\n]*);([^;\r\n]*)/im);
    const telMatches = Array.from(card.matchAll(/^TEL(?:;[^:]*)?:(.+)$/gim)).map((m) => m[1].trim());
    const emailMatch = card.match(/^EMAIL(?:;[^:]*)?:(.+)$/im);
    const orgMatch = card.match(/^ORG(?:;[^:]*)?:(.+)$/im);
    const noteMatch = card.match(/^NOTE(?:;[^:]*)?:(.+)$/im);
    const catMatch = card.match(/^CATEGORIES(?:;[^:]*)?:(.+)$/im);
    const name = (fnMatch?.[1] || (nMatch ? `${nMatch[2]} ${nMatch[1]}`.trim() : "") || orgMatch?.[1] || "").trim();
    const company = (orgMatch?.[1] || "").replace(/;+$/, "").trim();
    const email = (emailMatch?.[1] || "").trim();
    const notes = (noteMatch?.[1] || "").trim();
    const category = catMatch?.[1]?.split(",")[0]?.trim() || detectCategoryFromText(`${name} ${company} ${notes}`, "General Lead");
    for (const tel of telMatches) {
      if (!tel) continue;
      out.push({
        full_name: name || tel,
        phone_raw: tel,
        email,
        company,
        category,
        notes,
        confidence: 95,
        source: "structured"
      });
    }
  }
  return out;
}
function parseJsonContacts(text) {
  const trimmed = text.trim();
  if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.contacts) ? parsed.contacts : Array.isArray(parsed?.rows) ? parsed.rows : Array.isArray(parsed?.data) ? parsed.data : [];
    if (list.length === 0) return null;
    return parseTabularRecordsSmart(list);
  } catch {
    return null;
  }
}
function parseTabularRecordsSmart(records, defaultCategory = "General Lead") {
  const out = [];
  for (const row of records) {
    const entries = Object.entries(row).map(([k, v]) => ({
      key: k.trim().toLowerCase().replace(/[^a-z0-9]/g, ""),
      rawKey: k.trim(),
      val: String(v ?? "").trim()
    }));
    const nonEmpty = entries.filter((e) => e.val.length > 0);
    if (nonEmpty.length === 0) continue;
    const byKey = (keys) => nonEmpty.find((e) => keys.includes(e.key))?.val || "";
    let phoneRaw = byKey([
      "whatsappnumber",
      "whatsapp",
      "phone",
      "phonenumber",
      "mobile",
      "mobilenumber",
      "number",
      "contactnumber",
      "tel",
      "cell",
      "phonee164"
    ]);
    if (!phoneRaw) {
      for (const e of nonEmpty) {
        const candidates = extractPhoneCandidates(e.val);
        if (candidates.length > 0) {
          phoneRaw = candidates[0];
          break;
        }
      }
    }
    if (!phoneRaw) continue;
    let email = byKey(["email", "emailaddress", "mail"]);
    if (!email) {
      for (const e of nonEmpty) {
        const m = e.val.match(EMAIL_REGEX);
        if (m) {
          email = m[0];
          break;
        }
      }
    }
    let fullName = byKey([
      "customername",
      "fullname",
      "name",
      "clientname",
      "client",
      "contactname",
      "contact",
      "leadname",
      "businessname",
      "shopname",
      "title"
    ]);
    const company = byKey(["company", "companyname", "organization", "business", "shop", "brand", "store"]);
    let category = byKey([
      "category",
      "serviceinterest",
      "service",
      "interest",
      "industry",
      "niche",
      "type",
      "businesstype",
      "segment",
      "tag",
      "tags"
    ]);
    const consentRaw = byKey(["consentstatus", "consent", "optin", "status"]);
    const notesParts = [];
    const directNotes = byKey(["customnotes", "notes", "note", "remarks", "comment", "comments", "address", "location", "city", "details"]);
    if (directNotes) notesParts.push(directNotes);
    if (!fullName) {
      const candidate = nonEmpty.find(
        (e) => e.val !== phoneRaw && e.val !== email && e.val !== category && e.val !== consentRaw && extractPhoneCandidates(e.val).length === 0 && !EMAIL_REGEX.test(e.val)
      );
      if (candidate) fullName = cleanNameCandidate(candidate.val);
    }
    if (!category) {
      category = detectCategoryFromText(
        `${fullName} ${company} ${notesParts.join(" ")}`,
        defaultCategory
      );
    }
    out.push({
      full_name: fullName || company || phoneRaw,
      phone_raw: phoneRaw,
      email,
      company: company === fullName ? "" : company,
      category,
      consent_status: normalizeConsentValue(consentRaw),
      notes: notesParts.join(" | ").trim(),
      confidence: 92,
      source: "structured"
    });
  }
  return out;
}
function extractContactsHeuristically(rawText, defaultCategory = "General Lead") {
  const normalizedText = normalizeDigits(rawText).trim();
  if (!normalizedText) return [];
  if (/BEGIN:VCARD/i.test(normalizedText)) {
    const vcards = parseVCardText(normalizedText);
    if (vcards.length > 0) return vcards;
  }
  const jsonContacts = parseJsonContacts(normalizedText);
  if (jsonContacts && jsonContacts.length > 0) {
    return jsonContacts;
  }
  const lines = normalizedText.split(/\r?\n/);
  const results = [];
  let activeSectionCategory = null;
  let pendingNameLine = null;
  let pendingCompany = null;
  let pendingEmail = null;
  let pendingCategory = null;
  let pendingNotes = [];
  const flushPendingReset = () => {
    pendingNameLine = null;
    pendingCompany = null;
    pendingEmail = null;
    pendingCategory = null;
    pendingNotes = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i].trim();
    if (!rawLine) {
      flushPendingReset();
      continue;
    }
    const heading = isLikelySectionHeading(rawLine);
    if (heading) {
      activeSectionCategory = heading;
      flushPendingReset();
      continue;
    }
    const phonesInLine = extractPhoneCandidates(rawLine);
    if (phonesInLine.length === 0) {
      const emailMatch2 = rawLine.match(EMAIL_REGEX);
      if (emailMatch2) {
        if (results.length > 0 && i > 0 && lines[i - 1].trim() !== "" && !results[results.length - 1].email) {
          results[results.length - 1].email = emailMatch2[0];
        } else {
          pendingEmail = emailMatch2[0];
        }
        continue;
      }
      const kvMatch = rawLine.match(/^([a-zA-Z\s]{2,20})\s*[:=\-]\s*(.+)$/);
      if (kvMatch) {
        const key = kvMatch[1].trim().toLowerCase();
        const val = kvMatch[2].trim();
        if (/^(name|client|customer|owner|contact|lead)$/.test(key)) {
          pendingNameLine = cleanNameCandidate(val);
          continue;
        }
        if (/^(company|business|shop|brand|org|organization)$/.test(key)) {
          if (results.length > 0 && i > 0 && lines[i - 1].trim() !== "" && !pendingNameLine && !results[results.length - 1].company) {
            results[results.length - 1].company = val;
          } else {
            pendingCompany = val;
          }
          continue;
        }
        if (/^(category|service|interest|type|niche|industry)$/.test(key)) {
          if (results.length > 0 && i > 0 && lines[i - 1].trim() !== "" && !pendingNameLine) {
            results[results.length - 1].category = val;
          } else {
            pendingCategory = val;
          }
          continue;
        }
        if (/^(address|city|location|notes|note|details|remarks|budget)$/.test(key)) {
          if (results.length > 0 && i > 0 && lines[i - 1].trim() !== "" && !pendingNameLine) {
            results[results.length - 1].notes = [results[results.length - 1].notes, `${kvMatch[1].trim()}: ${val}`].filter(Boolean).join(" | ");
          } else {
            pendingNotes.push(`${kvMatch[1].trim()}: ${val}`);
          }
          continue;
        }
      }
      const nextLine = (lines[i + 1] || "").trim();
      const nextHasPhone = nextLine ? extractPhoneCandidates(nextLine).length > 0 : false;
      if (nextHasPhone || !pendingNameLine) {
        pendingNameLine = cleanNameCandidate(rawLine);
      } else {
        const inferredCat = detectCategoryFromText(rawLine, "");
        if (inferredCat && !pendingCategory) {
          pendingCategory = inferredCat;
        } else {
          pendingNotes.push(rawLine);
        }
      }
      continue;
    }
    const emailMatch = rawLine.match(EMAIL_REGEX);
    const lineEmail = emailMatch ? emailMatch[0] : pendingEmail || "";
    const delimiterSplit = rawLine.split(/\t|\s*\|\s*|\s*;\s*|\s+[-–—]\s+|,\s*/).map((s) => s.trim()).filter(Boolean);
    const primaryPhone = phonesInLine[0];
    let fullName = "";
    let company = pendingCompany || "";
    let category = pendingCategory || "";
    const extraNotes = [...pendingNotes];
    if (delimiterSplit.length >= 2) {
      const textSegments = [];
      for (const seg of delimiterSplit) {
        if (extractPhoneCandidates(seg).length > 0) {
          const stripped = cleanNameCandidate(seg.replace(PHONE_REGEX, "").trim());
          if (stripped.length >= 2 && !/^(ph|phone|mob|mobile|tel|wa|whatsapp|cell|num|number)$/i.test(stripped)) {
            textSegments.push(stripped);
          }
          continue;
        }
        if (EMAIL_REGEX.test(seg)) continue;
        const cleaned = cleanNameCandidate(seg);
        if (cleaned) textSegments.push(cleaned);
      }
      if (textSegments.length >= 1) {
        fullName = textSegments[0];
      }
      if (textSegments.length >= 2) {
        const second = textSegments[1];
        const catCheck = detectCategoryFromText(second, "");
        const looksLikeAddress = /\b(road|rd\.?|street|st\.?|chowk|town|colony|block|phase|sector|bazar|bazaar|market|plaza|near|opp\.?|opposite|ryk|rahim\s*yar\s*khan|lahore|karachi|islamabad|rawalpindi|multan|bahawalpur|sadiqabad|khanpur|faisalabad|peshawar|quetta|dubai|riyadh)\b/i.test(
          second
        );
        if (catCheck) {
          category = category || (second.length <= 32 ? second : catCheck);
        } else if (looksLikeAddress) {
          extraNotes.push(second);
        } else if (textSegments.length === 2 && !activeSectionCategory) {
          category = category || second;
        } else if (textSegments.length === 2 && activeSectionCategory) {
          extraNotes.push(second);
        } else {
          company = company || second;
        }
      }
      if (textSegments.length >= 3) {
        const third = textSegments[2];
        if (!category) {
          category = third;
        } else {
          extraNotes.push(third);
        }
        for (let k = 3; k < textSegments.length; k++) {
          extraNotes.push(textSegments[k]);
        }
      }
    } else {
      let remainder = rawLine.replace(PHONE_REGEX, " ");
      if (lineEmail) remainder = remainder.replace(lineEmail, " ");
      const cleanedRemainder = cleanNameCandidate(remainder);
      if (cleanedRemainder.length >= 2) {
        const parenMatch = cleanedRemainder.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
        if (parenMatch) {
          fullName = cleanNameCandidate(parenMatch[1]);
          const inner = parenMatch[2].trim();
          const catCheck = detectCategoryFromText(inner, "");
          if (catCheck) {
            category = category || inner;
          } else {
            extraNotes.push(inner);
          }
        } else {
          fullName = cleanedRemainder;
        }
      }
    }
    if ((!fullName || fullName.length < 2) && pendingNameLine) {
      fullName = pendingNameLine;
    }
    const combinedContext = `${fullName} ${company} ${extraNotes.join(" ")}`;
    const finalCategory = category || activeSectionCategory || detectCategoryFromText(combinedContext, defaultCategory);
    if (phonesInLine.length > 1) {
      extraNotes.push(`Alt phone: ${phonesInLine.slice(1).join(", ")}`);
    }
    results.push({
      full_name: fullName || company || primaryPhone,
      phone_raw: primaryPhone,
      email: lineEmail,
      company: company === fullName ? "" : company,
      category: finalCategory,
      consent_status: "opted_in",
      notes: extraNotes.filter(Boolean).join(" | ").trim(),
      confidence: fullName && fullName !== primaryPhone ? 84 : 68,
      source: "heuristic"
    });
    flushPendingReset();
  }
  return results;
}
function splitTextIntoChunks(rawText, maxChars = 4200) {
  if (rawText.length <= maxChars) return [rawText];
  const lines = rawText.split(/\r?\n/);
  const chunks = [];
  let current = [];
  let currentLen = 0;
  for (const line of lines) {
    if (currentLen + line.length + 1 > maxChars && current.length > 0) {
      chunks.push(current.join("\n"));
      current = [];
      currentLen = 0;
    }
    current.push(line);
    currentLen += line.length + 1;
  }
  if (current.length > 0) {
    chunks.push(current.join("\n"));
  }
  return chunks.slice(0, 8);
}
var AI_CONTACT_SCHEMA = {
  type: "object",
  properties: {
    contacts: {
      type: "array",
      items: {
        type: "object",
        properties: {
          full_name: { type: "string" },
          phone: { type: "string" },
          category: { type: "string" },
          company: { type: "string" },
          email: { type: "string" },
          notes: { type: "string" },
          confidence: { type: "number" }
        },
        required: ["full_name", "phone", "category"]
      }
    }
  },
  required: ["contacts"]
};
async function runAIExtractionOnText(rawText, defaultCountryCode, defaultCategory) {
  const chunks = splitTextIntoChunks(rawText, 4200);
  const allContacts = [];
  let providerUsed = "";
  let modelUsed = "";
  const systemInstruction = `You are an elite CRM Contact & Lead Extraction Engine for HAXEN CRM.
Your job is to parse ANY raw, messy, unstructured, or structured text (WhatsApp lists, lead dumps, notes, paragraphs, multi-line blocks, tables, mixed English/Urdu/Roman Urdu) and accurately extract EVERY contact/lead.

STRICT RULES:
1. ACCURATE PAIRING: Carefully match each phone number to its exact client/person/business name. Never mix up a name from one entry with a phone number from another entry.
2. PHONE: Extract the exact phone number string into "phone" (e.g. "0300-1234567", "+923211234567", "+14155550191"). Default country code if missing is +${defaultCountryCode || "92"}.
3. FULL NAME: Put the clean person name or primary business/client name in "full_name" (strip numbering like "1.", labels like "Name:", emojis, or trailing punctuation).
4. CATEGORY: Automatically detect and assign a clean, consistent "category" for every contact (e.g. "Pharmacy & Medical", "Restaurant & Food", "Real Estate & Property", "Website Development", "Mobile App Development", "E-Commerce & Store", "Custom Software & CRM", "Retail & Fashion", "Education & Academy", "Automotive & Travel", "Salon, Beauty & Fitness", "Digital Marketing & Media", or the exact section/category heading present in the text). If none is obvious, use "${defaultCategory}".
5. COMPANY: If both a person name and a business/shop name exist, put person in "full_name" and business in "company". If only a business name exists, put it in "full_name" and leave "company" empty.
6. EMAIL & NOTES: Put any email in "email". Put city, address, requirements, budget, alternate phone, or extra context in "notes".
7. CONFIDENCE: Integer 50-100 representing extraction certainty.
8. Extract ALL contacts in the text without skipping any. Return ONLY valid JSON: { "contacts": [ ... ] }.`;
  for (let i = 0; i < chunks.length; i += 2) {
    const batch = chunks.slice(i, i + 2);
    const settled = await Promise.all(
      batch.map(
        (chunk, idx) => generateStructuredJSON({
          systemInstruction,
          prompt: `Extract all contacts from this text (part ${i + idx + 1}/${chunks.length}):

"""
${chunk}
"""`,
          geminiSchema: AI_CONTACT_SCHEMA
        })
      )
    );
    for (const res of settled) {
      if (!providerUsed) {
        providerUsed = res.provider;
        modelUsed = res.model;
      }
      const list = Array.isArray(res.data?.contacts) ? res.data.contacts : [];
      for (const item of list) {
        const phoneRaw = String(item.phone || "").trim();
        if (!phoneRaw) continue;
        const fullName = cleanNameCandidate(String(item.full_name || "").trim());
        const company = String(item.company || "").trim();
        const email = String(item.email || "").trim();
        const notes = String(item.notes || "").trim();
        const category = String(item.category || "").trim() || detectCategoryFromText(`${fullName} ${company} ${notes}`, defaultCategory);
        const confidence = typeof item.confidence === "number" && Number.isFinite(item.confidence) ? Math.min(100, Math.max(40, Math.round(item.confidence))) : 94;
        allContacts.push({
          full_name: fullName || company || phoneRaw,
          phone_raw: phoneRaw,
          email,
          company: company === fullName ? "" : company,
          category,
          consent_status: "opted_in",
          notes,
          confidence,
          source: "ai"
        });
      }
    }
  }
  return {
    contacts: allContacts,
    provider: providerUsed,
    model: modelUsed,
    chunksProcessed: chunks.length
  };
}
function finalizePreviewRows(extracted, defaultCountryCode, defaultCategory, existingPhones) {
  const seenInBatch = /* @__PURE__ */ new Set();
  const rows = [];
  extracted.forEach((item, idx) => {
    const { e164, valid } = normalizeSmartPhone(item.phone_raw, defaultCountryCode);
    const inCrm = valid && existingPhones.has(e164);
    const inFile = valid && !inCrm && seenInBatch.has(e164);
    const isDup = inCrm || inFile;
    if (valid) seenInBatch.add(e164);
    const category = item.category?.trim() || detectCategoryFromText(`${item.full_name} ${item.company} ${item.notes}`, defaultCategory);
    rows.push({
      row_index: idx + 1,
      full_name: item.full_name?.trim() || e164 || item.phone_raw,
      phone_raw: item.phone_raw,
      phone_e164: e164,
      email: item.email?.trim() || "",
      company: item.company?.trim() || "",
      service_interest: category,
      consent_status: item.consent_status || "opted_in",
      notes: item.notes?.trim() || "",
      is_valid_e164: valid,
      is_duplicate: isDup,
      duplicate_source: inCrm ? "existing_crm" : inFile ? "in_file" : null,
      approved: valid && !isDup,
      error: !valid ? "Invalid phone number (edit inline to fix)" : inCrm ? "Already in CRM (check to update)" : inFile ? "Duplicate in file" : null,
      confidence: item.confidence,
      extraction_source: item.source
    });
  });
  return rows;
}
async function smartParseRawText(rawText, options = {}) {
  const defaultCountryCode = options.defaultCountryCode ?? "92";
  const defaultCategory = options.defaultCategory?.trim() || "General Lead";
  const useAI = options.useAI !== false;
  const existingPhones = options.existingPhones ?? /* @__PURE__ */ new Set();
  const heuristicContacts = extractContactsHeuristically(rawText, defaultCategory);
  let finalExtracted = heuristicContacts;
  let engine = "heuristic";
  let providerUsed = null;
  let modelUsed = null;
  let aiFallbackReason = null;
  let chunksProcessed = 1;
  const isAlreadyStructured = heuristicContacts.length > 0 && heuristicContacts.every((c) => c.source === "structured");
  if (isAlreadyStructured) {
    engine = "structured";
  } else if (useAI && rawText.trim().length > 0) {
    try {
      const aiRes = await runAIExtractionOnText(rawText, defaultCountryCode, defaultCategory);
      providerUsed = aiRes.provider;
      modelUsed = aiRes.model;
      chunksProcessed = aiRes.chunksProcessed;
      if (aiRes.contacts.length > 0) {
        const aiPhones = new Set(
          aiRes.contacts.map((c) => normalizeSmartPhone(c.phone_raw, defaultCountryCode).e164)
        );
        const recovered = heuristicContacts.filter((hc) => {
          const norm = normalizeSmartPhone(hc.phone_raw, defaultCountryCode);
          return norm.valid && !aiPhones.has(norm.e164);
        });
        finalExtracted = [...aiRes.contacts, ...recovered];
        engine = recovered.length > 0 ? "hybrid" : "ai";
      } else {
        aiFallbackReason = "AI returned 0 contacts; used Smart Local Engine.";
      }
    } catch (err) {
      aiFallbackReason = err instanceof Error ? err.message : "AI extraction failed; used Smart Local Engine.";
      console.warn("[SmartContactParser] AI fallback to heuristic:", aiFallbackReason);
    }
  }
  const rows = finalizePreviewRows(finalExtracted, defaultCountryCode, defaultCategory, existingPhones);
  const detectedCategories = Array.from(
    new Set(rows.map((r) => r.service_interest).filter(Boolean))
  ).sort();
  return {
    rows,
    meta: {
      engine,
      provider_used: providerUsed,
      model_used: modelUsed,
      ai_fallback_reason: aiFallbackReason,
      detected_categories: detectedCategories,
      default_country_code: defaultCountryCode,
      chunks_processed: chunksProcessed
    }
  };
}
async function smartParseTabularRows(records, options = {}) {
  const defaultCountryCode = options.defaultCountryCode ?? "92";
  const defaultCategory = options.defaultCategory?.trim() || "General Lead";
  const existingPhones = options.existingPhones ?? /* @__PURE__ */ new Set();
  const extracted = parseTabularRecordsSmart(records, defaultCategory);
  if (extracted.length === 0 && records.length > 0) {
    const flattened = records.map((r) => Object.values(r).map((v) => String(v ?? "").trim()).filter(Boolean).join(" | ")).filter(Boolean).join("\n");
    if (flattened) {
      return smartParseRawText(flattened, options);
    }
  }
  const rows = finalizePreviewRows(extracted, defaultCountryCode, defaultCategory, existingPhones);
  const detectedCategories = Array.from(
    new Set(rows.map((r) => r.service_interest).filter(Boolean))
  ).sort();
  return {
    rows,
    meta: {
      engine: "structured",
      provider_used: null,
      model_used: null,
      ai_fallback_reason: null,
      detected_categories: detectedCategories,
      default_country_code: defaultCountryCode,
      chunks_processed: 1
    }
  };
}

// server/zipExport.ts
import fs2 from "node:fs";
import path2 from "node:path";
import zlib2 from "node:zlib";
var ALLOWED_ROOT_FILES = [
  ".env.example",
  ".gitignore",
  "bun.lock",
  "index.html",
  "metadata.json",
  "package.json",
  "server.ts",
  "tsconfig.json",
  "vite.config.ts"
];
var ALLOWED_DIRS = ["src", "server", "supabase"];
var BLOCKED_SEGMENTS = /* @__PURE__ */ new Set(["node_modules", ".git", ".data", "dist"]);
function makeCrc32Table() {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
}
var CRC_TABLE = makeCrc32Table();
function crc32(buf) {
  let c = 4294967295;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 255] ^ c >>> 8;
  }
  return (c ^ 4294967295) >>> 0;
}
function isSafeRelativeFile(relPath) {
  const parts = relPath.split("/");
  if (parts.some((p) => BLOCKED_SEGMENTS.has(p))) return false;
  const base = parts[parts.length - 1];
  if (base.startsWith(".env") && base !== ".env.example") return false;
  if (base.endsWith(".zip") || base.endsWith(".pem") || base.endsWith(".key")) return false;
  return true;
}
function collectFiles(rootDir) {
  const files = [];
  for (const name of ALLOWED_ROOT_FILES) {
    const abs = path2.join(rootDir, name);
    if (fs2.existsSync(abs) && fs2.statSync(abs).isFile() && isSafeRelativeFile(name)) {
      files.push({ abs, rel: name });
    }
  }
  const walk = (dirRel) => {
    const dirAbs = path2.join(rootDir, dirRel);
    if (!fs2.existsSync(dirAbs) || !fs2.statSync(dirAbs).isDirectory()) return;
    const entries = fs2.readdirSync(dirAbs, { withFileTypes: true }).sort(
      (a, b) => a.name.localeCompare(b.name)
    );
    for (const entry of entries) {
      if (BLOCKED_SEGMENTS.has(entry.name)) continue;
      const rel = `${dirRel}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(rel);
      } else if (entry.isFile() && isSafeRelativeFile(rel)) {
        files.push({ abs: path2.join(rootDir, rel), rel });
      }
    }
  };
  for (const dir of ALLOWED_DIRS) {
    walk(dir);
  }
  return files;
}
function buildProjectZipBuffer(rootDir = process.cwd()) {
  const files = collectFiles(rootDir);
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const modTime = 12 << 11 | 0 << 5 | 0;
  const modDate = 2026 - 1980 << 9 | 12 << 5 | 18;
  for (const file of files) {
    const data = fs2.readFileSync(file.abs);
    const compressed = zlib2.deflateRawSync(data, { level: 6 });
    const checksum = crc32(data);
    const nameBuf = Buffer.from(`relaypulse-crm/${file.rel}`, "utf8");
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(67324752, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(2048, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(modTime, 10);
    localHeader.writeUInt16LE(modDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, nameBuf, compressed);
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(33639248, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(2048, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(modTime, 12);
    centralHeader.writeUInt16LE(modDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }
  const centralSize = centralParts.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(101010256, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return {
    buffer: Buffer.concat([...localParts, ...centralParts, eocd]),
    fileCount: files.length
  };
}

// server/crypto.ts
import crypto2 from "node:crypto";
import fs3 from "node:fs";
import path3 from "node:path";
function loadOrCreatePersistentSecret() {
  try {
    const dir = path3.resolve(process.cwd(), ".data");
    const file = path3.resolve(dir, "session-secret.key");
    if (fs3.existsSync(file)) {
      const existing = fs3.readFileSync(file, "utf8").trim();
      if (existing.length >= 32) return existing;
    }
    fs3.mkdirSync(dir, { recursive: true });
    const generated = crypto2.randomBytes(32).toString("hex");
    fs3.writeFileSync(file, generated, "utf8");
    return generated;
  } catch {
    return crypto2.randomBytes(32).toString("hex");
  }
}
var PERSISTENT_SECRET = loadOrCreatePersistentSecret();
function getSessionSecret() {
  return process.env.SESSION_SECRET || process.env.CREDENTIAL_ENCRYPTION_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || PERSISTENT_SECRET;
}
function getEncryptionKey() {
  const raw = process.env.CREDENTIAL_ENCRYPTION_KEY || process.env.SESSION_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || PERSISTENT_SECRET;
  return crypto2.createHash("sha256").update(`relaypulse-aes:${raw}`).digest();
}
function hashPassword(password) {
  const salt = crypto2.randomBytes(16).toString("hex");
  const derived = crypto2.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}
function verifyPassword(password, storedHash) {
  const [salt, keyHex] = storedHash.split(":");
  if (!salt || !keyHex) return false;
  const derived = crypto2.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, "hex");
  if (derived.length !== keyBuf.length) return false;
  return crypto2.timingSafeEqual(derived, keyBuf);
}
function encryptSecret(plaintext) {
  if (!plaintext) return "";
  const iv = crypto2.randomBytes(12);
  const cipher = crypto2.createCipheriv("aes-256-gcm", getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}
function decryptSecret(ciphertext) {
  if (!ciphertext) return "";
  const parts = ciphertext.split(":");
  if (parts.length !== 3) return "";
  try {
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = crypto2.createDecipheriv(
      "aes-256-gcm",
      getEncryptionKey(),
      Buffer.from(ivHex, "hex")
    );
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, "hex")),
      decipher.final()
    ]);
    return decrypted.toString("utf8");
  } catch {
    return "";
  }
}
function signSessionToken(payload) {
  const fullPayload = {
    ...payload,
    exp: Date.now() + 1e3 * 60 * 60 * 24 * 365
    // 365 days persistent session
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload), "utf8").toString("base64url");
  const sig = crypto2.createHmac("sha256", getSessionSecret()).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}
function verifySessionToken(token) {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto2.createHmac("sha256", getSessionSecret()).update(encoded).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto2.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const decoded = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!decoded.exp || decoded.exp < Date.now()) return null;
    return decoded;
  } catch {
    return null;
  }
}

// server/gemini.ts
var PERSONALITY_PROMPTS = {
  consultative_closer: "Act as a sharp Consultative Sales Closer: build trust quickly, uncover the exact project goal and budget/timeline, and gently guide the lead toward a concrete next step.",
  friendly_advisor: "Act as a Friendly Tech Advisor: explain options simply without jargon, sound approachable and helpful, and recommend the cleanest solution.",
  executive_director: "Act as an Executive Agency Director: polished, strategic, high-authority, concise, focused on ROI, scalability, and business outcomes.",
  bilingual_closer: "Act as a Bilingual Pakistani Urdu & English Sales Closer: mirror the customer language naturally (English, Urdu, or Roman Urdu) with respectful, confident warmth.",
  concise_support: "Act as a Concise Support Specialist: ultra-clear, polite, zero fluff, directly answering the question in 1-2 short sentences."
};
async function analyzeAndReplyToCustomerMessage(params) {
  const { agentSettings, contact, incomingText, history } = params;
  const personality = automationStore.getAIPersonality();
  const personaDirective = PERSONALITY_PROMPTS[personality.preset] || PERSONALITY_PROMPTS.consultative_closer;
  const formattedHistory = history.slice(-10).map((m) => `${m.direction === "inbound" ? "Customer" : "Assistant"}: ${m.body}`).join("\n");
  const lengthRule = personality.response_length === "detailed" ? "3-5 clear sentences with helpful specifics" : personality.response_length === "balanced" ? "2-4 crisp sentences" : "1-3 short, punchy WhatsApp sentences";
  const systemInstruction = `You are ${personality.persona_name} representing ${personality.company_name}, an intelligent, honest, human-like WhatsApp Customer Support & CRM Automation Agent.
Personality Mode: ${personaDirective}
Greeting & Tone Style: ${personality.greeting_style || "Warm, confident, and direct"}.
Emoji Usage: ${personality.use_emojis ? "Use at most 1 tasteful emoji when natural." : "Do not use emojis."}
Qualification Behavior: ${personality.ask_qualifying_questions ? "Ask 1 natural, focused question to understand their exact requirement when needed." : "Answer directly without extra questions unless needed."}
Target Services Offered: ${agentSettings.target_services.join(", ")}.
Response Language: ${agentSettings.response_language || "Auto-detect"} (mirror the customer's exact language: English, Urdu, or Roman Urdu).

Administrator Custom Instructions:
${agentSettings.custom_instructions || "Be helpful, concise, and professional."}

Pricing & Service Information Provided by Administrator:
${agentSettings.pricing_guidelines || "Do not quote specific prices unless explicitly provided above; gather their core requirement first and offer to connect them with our team."}

STRICT SCOPED-ONLY, ANTI-REPEAT & AUTO-STOP GUARDRAILS:
1. Never fabricate testimonials, prices, timelines, guarantees, or business achievements.
2. NEVER REPEAT YOUR INTRO OR WELCOME GREETING: Look closely at Recent Conversation History. If the Assistant has ALREADY messaged or introduced itself before, NEVER say "I am ${personality.persona_name}", "I am HAXEN", "How can I help you?", or repeat any welcome/greeting message again! Continue naturally from the exact last message, or stay silent if no reply is needed.
3. STRICT SCOPE ONLY (NO RANDOM REPLIES): ONLY reply if the customer's message is genuinely about the Target Services Offered or directly answers an open question from the Assistant (or is an opt-out request).
4. SILENT ON ACKNOWLEDGMENTS, CLOSINGS & PERSONAL CHATS: If the customer sends a short closing/acknowledgment ("ok", "ok sir", "theek", "theek hai", "hmm", "shukriya", "thanks", "Allah hafiz", "bye", emojis/stickers) OR casual personal chat unrelated to services, DO NOT REPLY! Set is_relevant_to_services=false, confidence_score=10, reply_text="", and should_stop_ai_after_reply=true so the AI stays 100% silent.
5. CONTEXT-AWARE YES / NO HANDLING: If the customer sends a short "yes", "no", "haan", or "nahi", check the LAST Assistant message in Recent Conversation History:
   - If the last Assistant message asked a clear yes/no question, answer specifically based on that question (NEVER send an intro or "How can I help you?").
   - If the customer is saying "no" / "nahi" / "nahi banwani" (not interested), set classification="Not Interested", is_relevant_to_services=false, should_stop_ai_after_reply=true, and reply_text="" (do NOT push or re-introduce yourself).
   - If the last Assistant message did NOT ask a question, set reply_text="" and should_stop_ai_after_reply=true.
6. CONFIDENCE CHECK (confidence_score 0-100): Only set confidence_score >= 65 and write a reply_text when you clearly understand the business inquiry and can give a fresh, non-repetitive, relevant answer. If unsure, set confidence_score below 65, reply_text="", and should_stop_ai_after_reply=true.
7. KNOW WHEN TO STOP (should_stop_ai_after_reply): Set should_stop_ai_after_reply=true when:
   - The customer is Not Interested or declines the service, OR
   - You have gathered the customer's main requirement and informed them the team will follow up, OR
   - The customer sends any closing acknowledgment, OR
   - The query needs human approval, custom pricing/negotiation, or escalation (also set requires_human_escalation=true).
8. If the customer asks to opt out, stop, unsubscribe, or says "STOP", set is_opt_out=true, should_stop_ai_after_reply=true, classification="Opted Out", and provide a polite brief confirmation.
9. Classification MUST be strictly one of: ${LEAD_CLASSIFICATIONS.join(", ")}.
10. Keep WhatsApp replies natural, polite, and ${lengthRule}.`;
  const prompt = `Customer Profile:
- Name: ${contact.full_name}
- Company: ${contact.company || "N/A"}
- Prior Service Interest: ${contact.service_interest}
- Prior Classification: ${contact.lead_classification}

Recent Conversation History:
${formattedHistory || "(No prior messages)"}

New Incoming Customer Message:
"${incomingText}"

Return JSON with keys: classification, is_relevant_to_services, is_opt_out, requires_human_escalation, confidence_score, should_stop_ai_after_reply, reply_text, detected_service_interest, reasoning.`;
  const res = await generateStructuredJSON({
    systemInstruction,
    prompt,
    overrideGeminiModel: agentSettings.model_name,
    geminiSchema: {
      type: "object",
      properties: {
        classification: {
          type: "string",
          enum: [...LEAD_CLASSIFICATIONS]
        },
        is_relevant_to_services: { type: "boolean" },
        is_opt_out: { type: "boolean" },
        requires_human_escalation: { type: "boolean" },
        confidence_score: { type: "number" },
        should_stop_ai_after_reply: { type: "boolean" },
        reply_text: { type: "string" },
        detected_service_interest: { type: "string" },
        reasoning: { type: "string" }
      },
      required: [
        "classification",
        "is_relevant_to_services",
        "is_opt_out",
        "requires_human_escalation",
        "confidence_score",
        "should_stop_ai_after_reply",
        "reply_text",
        "detected_service_interest",
        "reasoning"
      ]
    }
  });
  return res.data;
}
async function generateCampaignDrafts(params) {
  const contactList = params.contacts.slice(0, 50).map((c) => ({
    id: c.id,
    name: c.full_name,
    company: c.company,
    service_interest: c.service_interest,
    notes: c.notes
  }));
  const systemInstruction = `You are a Meta WhatsApp Business Cloud API Campaign Strategist.
Follow administrator instructions strictly. Never invent unauthorized discounts, guarantees, or fake claims.
Language: ${params.agentSettings.response_language || "English"}.
Messages must be respectful, opt-in compliant, concise for WhatsApp, and personalized using each contact's real name and service interest.
${params.customMessageTemplate ? `Base message template provided by admin to adapt: "${params.customMessageTemplate}"` : ""}
${params.aiInstructions ? `Additional AI Instructions: ${params.aiInstructions}` : ""}`;
  const prompt = `Administrator Campaign Prompt: "${params.naturalLanguagePrompt}"
Objective: ${params.objective}
Target Audience: ${params.targetAudience}

Contacts to draft personalized messages for:
${JSON.stringify(contactList, null, 2)}

Return a JSON object with recommended_message_type ("text" or "template"), campaign_summary, compliance_notes, and personalized drafts array for every contact id listed above.`;
  const res = await generateStructuredJSON({
    systemInstruction,
    prompt,
    overrideGeminiModel: params.agentSettings.model_name,
    geminiSchema: {
      type: "object",
      properties: {
        recommended_message_type: { type: "string", enum: ["text", "template"] },
        campaign_summary: { type: "string" },
        compliance_notes: { type: "string" },
        drafts: {
          type: "array",
          items: {
            type: "object",
            properties: {
              contact_id: { type: "string" },
              message: { type: "string" }
            },
            required: ["contact_id", "message"]
          }
        }
      },
      required: ["recommended_message_type", "campaign_summary", "compliance_notes", "drafts"]
    }
  });
  return res.data;
}
async function generateSuggestedReply(params) {
  const historyText = params.history.slice(-8).map((m) => `${m.direction === "inbound" ? "Customer" : "Agent"}: ${m.body}`).join("\n");
  const res = await generatePlainText({
    overrideGeminiModel: params.agentSettings.model_name,
    systemInstruction: `You are drafting a WhatsApp reply for an administrator. Follow pricing guidelines strictly: ${params.agentSettings.pricing_guidelines || "Do not fabricate pricing."}. Never make unauthorized promises. Output plain reply text only.`,
    prompt: `Contact: ${params.contact.full_name} (${params.contact.service_interest})
Admin Hint: ${params.adminHint || "Helpful follow-up"}

Conversation:
${historyText}

Write a single concise WhatsApp reply in ${params.agentSettings.response_language || "English"}.`
  });
  return res.text;
}

// server/aiCommander.ts
import fs8 from "node:fs";
import path8 from "node:path";

// server/db.ts
import crypto3 from "node:crypto";
import fs4 from "node:fs";
import path4 from "node:path";
import { createClient } from "@supabase/supabase-js";
var UPLOADS_DIR = path4.resolve(process.cwd(), ".data", "uploads");
var DATA_DIR2 = path4.resolve(process.cwd(), ".data");
var STORE_PATH2 = path4.join(DATA_DIR2, "crm-store.json");
var WA_PROFILES_PATH = path4.join(DATA_DIR2, "wa-profiles.json");
function ensureDirs() {
  if (!fs4.existsSync(DATA_DIR2)) fs4.mkdirSync(DATA_DIR2, { recursive: true });
  if (!fs4.existsSync(UPLOADS_DIR)) fs4.mkdirSync(UPLOADS_DIR, { recursive: true });
}
function getSupabaseUrl() {
  return (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
}
function getSupabasePublishableKey() {
  return (process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || "").trim();
}
function isSupabaseConfigured() {
  return Boolean(
    getSupabaseUrl() && (getSupabasePublishableKey() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim())
  );
}
function isSupabaseAdminConfigured() {
  return Boolean(getSupabaseUrl() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim());
}
var supabaseAdminClient = null;
function getSupabaseAdmin() {
  if (!isSupabaseAdminConfigured()) return null;
  if (!supabaseAdminClient) {
    supabaseAdminClient = createClient(
      getSupabaseUrl(),
      process.env.SUPABASE_SERVICE_ROLE_KEY.trim(),
      { auth: { persistSession: false, autoRefreshToken: false } }
    );
  }
  return supabaseAdminClient;
}
function getSupabaseAuthClient() {
  const url = getSupabaseUrl();
  const key = getSupabasePublishableKey() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || "";
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
}
async function checkSupabaseConnection() {
  const url = getSupabaseUrl();
  const pubKey = getSupabasePublishableKey();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!url || !pubKey && !serviceKey) {
    return {
      supabase_url: "",
      url_configured: Boolean(url),
      publishable_key_configured: Boolean(pubKey),
      service_role_configured: Boolean(serviceKey),
      supabase_connected: false,
      schema_ready: false,
      status_message: "Supabase URL and key are not configured."
    };
  }
  try {
    const client = createClient(url, serviceKey || pubKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { error } = await client.from("contacts").select("id").limit(1);
    if (!error) {
      return {
        supabase_url: url,
        url_configured: true,
        publishable_key_configured: Boolean(pubKey),
        service_role_configured: Boolean(serviceKey),
        supabase_connected: true,
        schema_ready: true,
        status_message: serviceKey ? "Connected to Supabase PostgreSQL, Auth, and Storage." : "Reachable via publishable key. Add SUPABASE_SERVICE_ROLE_KEY in Secrets for full backend sync."
      };
    }
    const missingTable = error.code === "42P01" || error.message.includes("schema cache") || error.message.includes("does not exist");
    if (missingTable) {
      return {
        supabase_url: url,
        url_configured: true,
        publishable_key_configured: Boolean(pubKey),
        service_role_configured: Boolean(serviceKey),
        supabase_connected: true,
        schema_ready: false,
        status_message: "Supabase project reached, but CRM tables are missing. Run 001_initial_schema.sql in Supabase SQL Editor."
      };
    }
    if (error.code === "42501" || error.message.toLowerCase().includes("permission") || error.message.toLowerCase().includes("rls")) {
      return {
        supabase_url: url,
        url_configured: true,
        publishable_key_configured: Boolean(pubKey),
        service_role_configured: Boolean(serviceKey),
        supabase_connected: true,
        schema_ready: true,
        status_message: "Supabase schema ready (RLS active). Add SUPABASE_SERVICE_ROLE_KEY in Secrets for server-side writes."
      };
    }
    return {
      supabase_url: url,
      url_configured: true,
      publishable_key_configured: Boolean(pubKey),
      service_role_configured: Boolean(serviceKey),
      supabase_connected: false,
      schema_ready: false,
      status_message: error.message
    };
  } catch (err) {
    return {
      supabase_url: url,
      url_configured: true,
      publishable_key_configured: Boolean(pubKey),
      service_role_configured: Boolean(serviceKey),
      supabase_connected: false,
      schema_ready: false,
      status_message: err instanceof Error ? err.message : "Unable to reach Supabase."
    };
  }
}
function nowIso2() {
  return (/* @__PURE__ */ new Date()).toISOString();
}
function defaultAIAgentSettings() {
  return {
    is_active: true,
    is_paused: false,
    auto_reply_enabled: true,
    model_name: "gemini-4-hydrogen",
    response_language: "English",
    target_services: [
      "Website Development",
      "Mobile App Development",
      "Custom Software Development",
      "Web Applications",
      "Business Automation"
    ],
    custom_instructions: "Greet customers warmly, qualify whether they need a website, mobile application, custom software, web application, or business automation, ask concise clarifying questions about timeline and goals, and escalate complex enterprise scoping to a human specialist.",
    pricing_guidelines: "Share only verified pricing ranges provided by the administrator. If a client requests a custom quote, ask for their core feature requirements and offer to book a scoping call with our engineering team.",
    daily_message_limit: 250,
    rate_limit_per_minute: 20,
    follow_up_enabled: true,
    follow_up_interval_hours: 24,
    max_follow_up_attempts: 3,
    escalate_complex_queries: true,
    updated_at: nowIso2()
  };
}
function defaultWhatsAppSettings() {
  const defaultVerifyToken = process.env.META_WEBHOOK_VERIFY_TOKEN || crypto3.randomBytes(16).toString("hex");
  const envAccessToken = process.env.META_ACCESS_TOKEN || "";
  const envAppSecret = process.env.META_APP_SECRET || "";
  const appUrl = (process.env.APP_URL || "").replace(/\/$/, "");
  return {
    id: crypto3.randomUUID(),
    encrypted_access_token: envAccessToken ? encryptSecret(envAccessToken) : "",
    token_last4: envAccessToken ? envAccessToken.slice(-4) : "",
    phone_number_id: process.env.META_PHONE_NUMBER_ID || "",
    waba_id: process.env.META_WABA_ID || "",
    app_id: process.env.META_APP_ID || "",
    encrypted_app_secret: envAppSecret ? encryptSecret(envAppSecret) : "",
    app_secret_last4: envAppSecret ? envAppSecret.slice(-4) : "",
    webhook_verify_token: defaultVerifyToken,
    webhook_callback_url: appUrl ? `${appUrl}/api/webhooks/whatsapp` : "/api/webhooks/whatsapp",
    connected_phone_number: null,
    verified_name: null,
    connection_status: "disconnected",
    last_verified_at: null,
    last_error: null,
    updated_at: nowIso2()
  };
}
function createInitialLocalState() {
  return {
    admin_credential: null,
    profiles: [
      {
        id: "agent-director-1",
        email: "operations@relaypulse.io",
        full_name: "Elena Vance",
        role: "admin",
        avatar_url: "/src/assets/images/avatar_admin_director_1797607383669.jpg",
        is_active: true,
        created_at: nowIso2()
      },
      {
        id: "agent-specialist-2",
        email: "solutions@relaypulse.io",
        full_name: "Clara Sterling",
        role: "agent",
        avatar_url: "/src/assets/images/avatar_support_specialist_1797607383150.jpg",
        is_active: true,
        created_at: nowIso2()
      }
    ],
    whatsapp_settings: defaultWhatsAppSettings(),
    ai_agent_settings: defaultAIAgentSettings(),
    contacts: [],
    campaigns: [],
    campaign_contacts: [],
    conversations: [],
    messages: [],
    media_files: [],
    ai_instructions: [],
    follow_ups: [],
    activity_logs: [],
    webhook_event_keys: []
  };
}
var CRMRepository = class {
  constructor() {
    this.taskContactIdsCache = /* @__PURE__ */ new Map();
    this.readCache = /* @__PURE__ */ new Map();
    this.waProfiles = {};
    this.presenceMap = /* @__PURE__ */ new Map();
    ensureDirs();
    if (fs4.existsSync(STORE_PATH2)) {
      try {
        this.localState = JSON.parse(fs4.readFileSync(STORE_PATH2, "utf8"));
      } catch {
        this.localState = createInitialLocalState();
      }
    } else {
      this.localState = createInitialLocalState();
    }
    if (fs4.existsSync(WA_PROFILES_PATH)) {
      try {
        this.waProfiles = JSON.parse(fs4.readFileSync(WA_PROFILES_PATH, "utf8"));
      } catch {
        this.waProfiles = {};
      }
    }
  }
  normalizePhoneKey(phone) {
    const digits = String(phone || "").replace(/\D/g, "");
    return digits ? `+${digits}` : phone;
  }
  saveWaProfiles() {
    try {
      ensureDirs();
      const tmp = `${WA_PROFILES_PATH}.tmp`;
      fs4.writeFileSync(tmp, JSON.stringify(this.waProfiles, null, 2), "utf8");
      fs4.renameSync(tmp, WA_PROFILES_PATH);
    } catch {
    }
  }
  getContactWhatsAppProfile(phoneE164) {
    return this.waProfiles[this.normalizePhoneKey(phoneE164)];
  }
  async setContactWhatsAppProfile(phoneE164, patch) {
    const key = this.normalizePhoneKey(phoneE164);
    const current = this.waProfiles[key] || {};
    const next = {
      ...current,
      ...patch.avatar_url !== void 0 ? { avatar_url: patch.avatar_url } : {},
      ...patch.whatsapp_about !== void 0 ? { whatsapp_about: patch.whatsapp_about } : {},
      ...patch.whatsapp_name !== void 0 ? { whatsapp_name: patch.whatsapp_name } : {},
      last_fetched_at: patch.last_fetched_at ?? nowIso2()
    };
    this.waProfiles[key] = next;
    this.saveWaProfiles();
    this.invalidateCache("conversations");
    const cleanName = patch.whatsapp_name?.trim();
    if (cleanName && !/^[+\d\s()-]+$/.test(cleanName)) {
      try {
        const sb = this.sb;
        if (sb) {
          const { data: existing } = await sb.from("contacts").select("id,full_name").eq("phone_e164", key).maybeSingle();
          if (existing && (!existing.full_name || /^[+\d\s()-]+$/.test(existing.full_name))) {
            await sb.from("contacts").update({ full_name: cleanName }).eq("id", existing.id);
          }
        } else {
          const c = this.localState.contacts.find((x) => this.normalizePhoneKey(x.phone_e164) === key);
          if (c && (!c.full_name || /^[+\d\s()-]+$/.test(c.full_name))) {
            c.full_name = cleanName;
            this.saveLocal();
          }
        }
      } catch {
      }
    }
  }
  setContactPresence(phoneE164, status, lastSeenAt) {
    const key = this.normalizePhoneKey(phoneE164);
    const prev = this.presenceMap.get(key);
    this.presenceMap.set(key, {
      status,
      last_seen_at: lastSeenAt ?? prev?.last_seen_at ?? (status === "unavailable" ? nowIso2() : null),
      updated_at: Date.now()
    });
    this.invalidateCache("conversations");
  }
  enrichContact(contact) {
    const key = this.normalizePhoneKey(contact.phone_e164);
    const meta = this.waProfiles[key];
    const pres = this.presenceMap.get(key);
    let liveStatus = pres?.status ?? null;
    if (pres && (pres.status === "composing" || pres.status === "recording") && Date.now() - pres.updated_at > 25e3) {
      liveStatus = "available";
    }
    const resolvedName = contact.full_name && !/^[+\d\s()-]+$/.test(contact.full_name) ? contact.full_name : meta?.whatsapp_name || contact.full_name || contact.phone_e164;
    return {
      ...contact,
      full_name: resolvedName,
      email: contact.email || "",
      company: contact.company || "",
      notes: contact.notes || "",
      avatar_url: meta?.avatar_url ?? contact.avatar_url ?? null,
      whatsapp_about: meta?.whatsapp_about ?? contact.whatsapp_about ?? null,
      whatsapp_name: meta?.whatsapp_name ?? contact.whatsapp_name ?? null,
      presence_status: liveStatus,
      last_seen_at: pres?.last_seen_at ?? contact.last_seen_at ?? null
    };
  }
  getCached(key) {
    const hit = this.readCache.get(key);
    if (!hit) return void 0;
    if (Date.now() > hit.expiresAt) {
      this.readCache.delete(key);
      return void 0;
    }
    return hit.value;
  }
  setCached(key, value, ttlMs) {
    this.readCache.set(key, { value, expiresAt: Date.now() + ttlMs });
    return value;
  }
  invalidateCache(...prefixes) {
    for (const key of this.readCache.keys()) {
      if (prefixes.some((p) => key === p || key.startsWith(p))) {
        this.readCache.delete(key);
      }
    }
  }
  saveLocal() {
    ensureDirs();
    const tmp = `${STORE_PATH2}.tmp`;
    fs4.writeFileSync(tmp, JSON.stringify(this.localState, null, 2), "utf8");
    fs4.renameSync(tmp, STORE_PATH2);
  }
  get sb() {
    return getSupabaseAdmin();
  }
  // --- Auth & Profiles ---
  async getAuthStatus() {
    const hasEnv = Boolean(process.env.ADMIN_PASSCODE?.trim());
    const sb = this.sb;
    const supaConfigured = isSupabaseConfigured();
    if (sb) {
      try {
        const { data: profiles } = await sb.from("profiles").select("email,role").eq("role", "admin").limit(1);
        if (profiles && profiles.length > 0) {
          return {
            configured: true,
            usesEnvPasscode: hasEnv,
            authProvider: "supabase",
            supabaseConnected: true,
            serviceRoleConfigured: true,
            adminEmail: profiles[0].email
          };
        }
        const { data: usersData } = await sb.auth.admin.listUsers({ page: 1, perPage: 1 });
        if (usersData?.users && usersData.users.length > 0) {
          return {
            configured: true,
            usesEnvPasscode: hasEnv,
            authProvider: "supabase",
            supabaseConnected: true,
            serviceRoleConfigured: true,
            adminEmail: usersData.users[0].email || null
          };
        }
        return {
          configured: hasEnv,
          usesEnvPasscode: hasEnv,
          authProvider: "supabase",
          supabaseConnected: true,
          serviceRoleConfigured: true,
          adminEmail: null
        };
      } catch {
        return {
          configured: hasEnv,
          usesEnvPasscode: hasEnv,
          authProvider: "supabase",
          supabaseConnected: true,
          serviceRoleConfigured: true,
          adminEmail: null
        };
      }
    }
    return {
      configured: hasEnv || Boolean(this.localState.admin_credential),
      usesEnvPasscode: hasEnv,
      authProvider: supaConfigured ? "supabase" : "local",
      supabaseConnected: supaConfigured,
      serviceRoleConfigured: false,
      adminEmail: this.localState.admin_credential?.email ?? null
    };
  }
  async claimAdmin(email, fullName, password) {
    const cleanEmail = email.trim().toLowerCase();
    const cleanName = fullName.trim() || "Administrator";
    const sb = this.sb;
    if (sb) {
      const { data: existingUsers } = await sb.auth.admin.listUsers({ page: 1, perPage: 5 });
      if (existingUsers?.users && existingUsers.users.length > 0) {
        throw new Error("An administrator account already exists in Supabase Auth. Please sign in.");
      }
      const { data: created, error } = await sb.auth.admin.createUser({
        email: cleanEmail,
        password,
        email_confirm: true,
        user_metadata: { full_name: cleanName }
      });
      if (error || !created.user) {
        throw new Error(error?.message || "Failed to create Supabase administrator user.");
      }
      const profile = {
        id: created.user.id,
        email: cleanEmail,
        full_name: cleanName,
        role: "admin",
        avatar_url: "/src/assets/images/avatar_admin_director_1797607383669.jpg",
        is_active: true,
        created_at: nowIso2()
      };
      const { error: profErr } = await sb.from("profiles").upsert({
        id: profile.id,
        email: profile.email,
        full_name: profile.full_name,
        role: profile.role,
        avatar_url: profile.avatar_url,
        is_active: true
      });
      if (profErr) {
        throw new Error(`Created auth user, but profile insert failed: ${profErr.message}`);
      }
      const authClient = getSupabaseAuthClient();
      let accessToken;
      if (authClient) {
        const { data: signInData } = await authClient.auth.signInWithPassword({
          email: cleanEmail,
          password
        });
        accessToken = signInData?.session?.access_token;
      }
      await this.logActivity({
        actor_name: cleanName,
        action: "Created Supabase administrator account",
        entity_type: "auth",
        severity: "success"
      });
      return { user: profile, supabaseAccessToken: accessToken };
    }
    if (process.env.ADMIN_PASSCODE?.trim()) {
      throw new Error("Admin passcode is managed via environment configuration.");
    }
    if (this.localState.admin_credential) {
      throw new Error("Admin account has already been claimed.");
    }
    this.localState.admin_credential = {
      email: cleanEmail,
      full_name: cleanName,
      password_hash: hashPassword(password),
      role: "admin",
      created_at: nowIso2()
    };
    const existing = this.localState.profiles.find((p) => p.role === "admin");
    if (existing) {
      existing.email = cleanEmail;
      existing.full_name = cleanName;
    }
    this.saveLocal();
    return { user: this.localState.profiles[0] };
  }
  async verifyAdminLogin(email, password) {
    const cleanEmail = email.trim().toLowerCase();
    const envPasscode = process.env.ADMIN_PASSCODE?.trim();
    const authClient = getSupabaseAuthClient();
    if (authClient) {
      const { data, error } = await authClient.auth.signInWithPassword({
        email: cleanEmail,
        password
      });
      if (!error && data.user && data.session) {
        const sb = this.sb;
        let profile = {
          id: data.user.id,
          email: data.user.email || cleanEmail,
          full_name: String(data.user.user_metadata?.full_name || "") || (data.user.email ? data.user.email.split("@")[0] : "Administrator"),
          role: "admin",
          avatar_url: "/src/assets/images/avatar_admin_director_1797607383669.jpg",
          is_active: true,
          created_at: data.user.created_at || nowIso2()
        };
        if (sb) {
          const { data: existingProf } = await sb.from("profiles").select("*").eq("id", data.user.id).maybeSingle();
          if (existingProf) {
            if (!existingProf.is_active) return null;
            profile = existingProf;
          } else {
            await sb.from("profiles").upsert({
              id: profile.id,
              email: profile.email,
              full_name: profile.full_name,
              role: "admin",
              avatar_url: profile.avatar_url,
              is_active: true
            });
          }
        }
        return { user: profile, supabaseAccessToken: data.session.access_token };
      }
    }
    if (envPasscode) {
      const a = Buffer.from(password);
      const b = Buffer.from(envPasscode);
      if (a.length === b.length && crypto3.timingSafeEqual(a, b)) {
        const profiles = await this.getProfiles();
        const admin = profiles.find((p) => p.role === "admin") || profiles[0] || {
          id: "env-admin",
          email: cleanEmail || "admin@relaypulse.io",
          full_name: "Administrator",
          role: "admin",
          is_active: true,
          created_at: nowIso2()
        };
        return { user: { ...admin, email: cleanEmail || admin.email } };
      }
      return null;
    }
    if (isSupabaseConfigured()) {
      return null;
    }
    const cred = this.localState.admin_credential;
    if (!cred) return null;
    if (cleanEmail !== cred.email) return null;
    if (!verifyPassword(password, cred.password_hash)) return null;
    const found = this.localState.profiles.find((p) => p.email === cred.email) || {
      id: "admin-1",
      email: cred.email,
      full_name: cred.full_name,
      role: "admin",
      is_active: true,
      created_at: cred.created_at
    };
    return { user: found };
  }
  async verifySupabaseBearerToken(token) {
    const authClient = getSupabaseAuthClient();
    if (!authClient) return null;
    const { data, error } = await authClient.auth.getUser(token);
    if (error || !data.user) return null;
    const sb = this.sb;
    if (sb) {
      const { data: prof } = await sb.from("profiles").select("*").eq("id", data.user.id).maybeSingle();
      if (prof) {
        if (!prof.is_active) return null;
        return prof;
      }
    }
    return {
      id: data.user.id,
      email: data.user.email || "",
      full_name: String(data.user.user_metadata?.full_name || "") || (data.user.email ? data.user.email.split("@")[0] : "Administrator"),
      role: "admin",
      is_active: true,
      created_at: data.user.created_at || nowIso2()
    };
  }
  async getProfiles() {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from("profiles").select("*").order("created_at", { ascending: true });
      return data || [];
    }
    return this.localState.profiles;
  }
  async addStaffProfile(input) {
    const cleanEmail = input.email.trim().toLowerCase();
    const cleanName = input.full_name.trim();
    const sb = this.sb;
    if (sb) {
      const tempPass = input.password || crypto3.randomBytes(16).toString("hex");
      const { data: created, error } = await sb.auth.admin.createUser({
        email: cleanEmail,
        password: tempPass,
        email_confirm: true,
        user_metadata: { full_name: cleanName }
      });
      if (error || !created.user) {
        throw new Error(error?.message || "Failed to create Supabase user.");
      }
      const { data: prof, error: profErr } = await sb.from("profiles").upsert({
        id: created.user.id,
        email: cleanEmail,
        full_name: cleanName,
        role: input.role,
        avatar_url: "/src/assets/images/avatar_support_specialist_1797607383150.jpg",
        is_active: true
      }).select().single();
      if (profErr) throw new Error(profErr.message);
      return prof;
    }
    const profile = {
      id: crypto3.randomUUID(),
      email: cleanEmail,
      full_name: cleanName,
      role: input.role,
      avatar_url: "/src/assets/images/avatar_support_specialist_1797607383150.jpg",
      is_active: true,
      created_at: nowIso2()
    };
    this.localState.profiles.push(profile);
    this.saveLocal();
    return profile;
  }
  // --- Activity Logs ---
  async logActivity(params) {
    const entry = {
      id: crypto3.randomUUID(),
      actor_name: params.actor_name,
      action: params.action,
      entity_type: params.entity_type,
      entity_id: params.entity_id ?? null,
      severity: params.severity ?? "info",
      details: params.details ?? {},
      created_at: nowIso2()
    };
    const sb = this.sb;
    if (sb) {
      await sb.from("activity_logs").insert({
        id: entry.id,
        actor_name: entry.actor_name,
        action: entry.action,
        entity_type: entry.entity_type,
        entity_id: entry.entity_id,
        severity: entry.severity,
        details: entry.details
      });
      return entry;
    }
    this.localState.activity_logs.unshift(entry);
    if (this.localState.activity_logs.length > 500) {
      this.localState.activity_logs = this.localState.activity_logs.slice(0, 500);
    }
    this.saveLocal();
    return entry;
  }
  async getActivityLogs() {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from("activity_logs").select("*").order("created_at", { ascending: false }).limit(100);
      return data || [];
    }
    return this.localState.activity_logs;
  }
  // --- WhatsApp Settings ---
  async getInternalWhatsAppSettings() {
    const sb = this.sb;
    if (sb) {
      const { data, error } = await sb.from("whatsapp_settings").select("*").order("created_at", { ascending: true }).limit(1).maybeSingle();
      if (error) {
        throw new Error(`Unable to read WhatsApp settings from Supabase: ${error.message}`);
      }
      if (data) return data;
      const initial = defaultWhatsAppSettings();
      const { data: inserted, error: insError } = await sb.from("whatsapp_settings").insert({
        id: initial.id,
        encrypted_access_token: initial.encrypted_access_token,
        token_last4: initial.token_last4,
        phone_number_id: initial.phone_number_id,
        waba_id: initial.waba_id,
        app_id: initial.app_id,
        encrypted_app_secret: initial.encrypted_app_secret,
        app_secret_last4: initial.app_secret_last4,
        webhook_verify_token: initial.webhook_verify_token,
        webhook_callback_url: initial.webhook_callback_url,
        connection_status: initial.connection_status
      }).select().single();
      if (insError) {
        throw new Error(`Unable to initialize WhatsApp settings in Supabase: ${insError.message}`);
      }
      return inserted;
    }
    return this.localState.whatsapp_settings;
  }
  async getWhatsAppSettingsPublic(reqBaseUrl) {
    const s = await this.getInternalWhatsAppSettings();
    const baseUrl = (process.env.APP_URL || reqBaseUrl || "").replace(/\/$/, "");
    const callbackUrl = baseUrl ? `${baseUrl}/api/webhooks/whatsapp` : s.webhook_callback_url;
    const decryptedToken = decryptSecret(s.encrypted_access_token) || process.env.META_ACCESS_TOKEN || "";
    const decryptedSecret = decryptSecret(s.encrypted_app_secret) || process.env.META_APP_SECRET || "";
    return {
      id: s.id,
      has_access_token: Boolean(decryptedToken),
      token_last4: decryptedToken ? s.token_last4 || decryptedToken.slice(-4) : "",
      phone_number_id: s.phone_number_id || "",
      waba_id: s.waba_id || "",
      app_id: s.app_id || "",
      has_app_secret: Boolean(decryptedSecret),
      app_secret_last4: decryptedSecret ? s.app_secret_last4 || decryptedSecret.slice(-4) : "",
      webhook_verify_token: s.webhook_verify_token || "",
      webhook_callback_url: callbackUrl,
      connected_phone_number: s.connected_phone_number,
      verified_name: s.verified_name,
      connection_status: s.connection_status,
      last_verified_at: s.last_verified_at,
      last_error: s.last_error,
      updated_at: s.updated_at
    };
  }
  async getDecryptedMetaCredentials() {
    const s = await this.getInternalWhatsAppSettings();
    return {
      accessToken: decryptSecret(s.encrypted_access_token) || process.env.META_ACCESS_TOKEN || "",
      phoneNumberId: s.phone_number_id || process.env.META_PHONE_NUMBER_ID || "",
      wabaId: s.waba_id || process.env.META_WABA_ID || "",
      appId: s.app_id || process.env.META_APP_ID || "",
      appSecret: decryptSecret(s.encrypted_app_secret) || process.env.META_APP_SECRET || "",
      webhookVerifyToken: s.webhook_verify_token || process.env.META_WEBHOOK_VERIFY_TOKEN || ""
    };
  }
  async updateWhatsAppSettings(patch) {
    const current = await this.getInternalWhatsAppSettings();
    const updates = {};
    if (patch.access_token?.trim()) {
      const clean = patch.access_token.trim();
      updates.encrypted_access_token = encryptSecret(clean);
      updates.token_last4 = clean.slice(-4);
    }
    if (patch.app_secret?.trim()) {
      const clean = patch.app_secret.trim();
      updates.encrypted_app_secret = encryptSecret(clean);
      updates.app_secret_last4 = clean.slice(-4);
    }
    if (patch.phone_number_id !== void 0) updates.phone_number_id = patch.phone_number_id.trim();
    if (patch.waba_id !== void 0) updates.waba_id = patch.waba_id.trim();
    if (patch.app_id !== void 0) updates.app_id = patch.app_id.trim();
    if (patch.webhook_verify_token !== void 0)
      updates.webhook_verify_token = patch.webhook_verify_token.trim();
    if (patch.webhook_callback_url !== void 0)
      updates.webhook_callback_url = patch.webhook_callback_url.trim();
    if (patch.connected_phone_number !== void 0)
      updates.connected_phone_number = patch.connected_phone_number;
    if (patch.verified_name !== void 0) updates.verified_name = patch.verified_name;
    if (patch.connection_status !== void 0) updates.connection_status = patch.connection_status;
    if (patch.last_verified_at !== void 0) updates.last_verified_at = patch.last_verified_at;
    if (patch.last_error !== void 0) updates.last_error = patch.last_error;
    const sb = this.sb;
    if (sb) {
      const { error } = await sb.from("whatsapp_settings").update(updates).eq("id", current.id);
      if (error) {
        throw new Error(`Failed to save WhatsApp settings in Supabase: ${error.message}`);
      }
      return;
    }
    Object.assign(this.localState.whatsapp_settings, updates, { updated_at: nowIso2() });
    this.saveLocal();
  }
  // --- AI Agent Settings ---
  async getAIAgentSettings() {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from("ai_agent_settings").select("*").limit(1).maybeSingle();
      if (data) return data;
      const initial = defaultAIAgentSettings();
      const { data: inserted } = await sb.from("ai_agent_settings").insert({
        is_active: initial.is_active,
        is_paused: initial.is_paused,
        auto_reply_enabled: initial.auto_reply_enabled,
        model_name: initial.model_name,
        response_language: initial.response_language,
        target_services: initial.target_services,
        custom_instructions: initial.custom_instructions,
        pricing_guidelines: initial.pricing_guidelines,
        daily_message_limit: initial.daily_message_limit,
        rate_limit_per_minute: initial.rate_limit_per_minute,
        follow_up_enabled: initial.follow_up_enabled,
        follow_up_interval_hours: initial.follow_up_interval_hours,
        max_follow_up_attempts: initial.max_follow_up_attempts,
        escalate_complex_queries: initial.escalate_complex_queries
      }).select().single();
      return inserted || initial;
    }
    return this.localState.ai_agent_settings;
  }
  async updateAIAgentSettings(patch) {
    const sb = this.sb;
    if (sb) {
      const { data: row } = await sb.from("ai_agent_settings").select("id").limit(1).maybeSingle();
      const allowed = {
        is_active: patch.is_active,
        is_paused: patch.is_paused,
        auto_reply_enabled: patch.auto_reply_enabled,
        model_name: patch.model_name,
        response_language: patch.response_language,
        target_services: patch.target_services,
        custom_instructions: patch.custom_instructions,
        pricing_guidelines: patch.pricing_guidelines,
        daily_message_limit: patch.daily_message_limit,
        rate_limit_per_minute: patch.rate_limit_per_minute,
        follow_up_enabled: patch.follow_up_enabled,
        follow_up_interval_hours: patch.follow_up_interval_hours,
        max_follow_up_attempts: patch.max_follow_up_attempts,
        escalate_complex_queries: patch.escalate_complex_queries
      };
      const cleanPatch = Object.fromEntries(
        Object.entries(allowed).filter(([, v]) => v !== void 0)
      );
      if (row?.id) {
        const { data: updated, error } = await sb.from("ai_agent_settings").update(cleanPatch).eq("id", row.id).select().single();
        if (error) throw new Error(error.message);
        return updated;
      }
      const initial = { ...defaultAIAgentSettings(), ...cleanPatch };
      const { data: inserted } = await sb.from("ai_agent_settings").insert(initial).select().single();
      return inserted || initial;
    }
    this.localState.ai_agent_settings = {
      ...this.localState.ai_agent_settings,
      ...patch,
      updated_at: nowIso2()
    };
    this.saveLocal();
    return this.localState.ai_agent_settings;
  }
  // --- Contacts ---
  async getContacts() {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from("contacts").select("*").order("updated_at", { ascending: false });
      return (data || []).map((c) => this.enrichContact(c));
    }
    return [...this.localState.contacts].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).map((c) => this.enrichContact(c));
  }
  async getContactById(id) {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from("contacts").select("*").eq("id", id).maybeSingle();
      return data ? this.enrichContact(data) : void 0;
    }
    const found = this.localState.contacts.find((c) => c.id === id);
    return found ? this.enrichContact(found) : void 0;
  }
  async upsertContact(input) {
    const sb = this.sb;
    if (sb) {
      const { data: existing2 } = await sb.from("contacts").select("*").eq("phone_e164", input.phone_e164).maybeSingle();
      if (existing2) {
        const updateFields = {
          full_name: input.full_name || existing2.full_name
        };
        if (input.email !== void 0) updateFields.email = input.email;
        if (input.company !== void 0) updateFields.company = input.company;
        if (input.service_interest) updateFields.service_interest = input.service_interest;
        if (input.consent_status) updateFields.consent_status = input.consent_status;
        if (input.notes !== void 0) updateFields.notes = input.notes;
        if (input.lead_classification) updateFields.lead_classification = input.lead_classification;
        const { data: updated, error: error2 } = await sb.from("contacts").update(updateFields).eq("id", existing2.id).select().single();
        if (error2) throw new Error(error2.message);
        await this.ensureConversation(existing2.id);
        return { contact: updated, created: false };
      }
      const { data: inserted, error } = await sb.from("contacts").insert({
        full_name: input.full_name || input.phone_e164,
        phone_e164: input.phone_e164,
        email: input.email || "",
        company: input.company || "",
        service_interest: input.service_interest || "General Inquiry",
        consent_status: input.consent_status || "pending",
        lead_classification: input.lead_classification || "No Response",
        lead_status: input.consent_status === "opted_out" ? "opted_out" : "new",
        follow_up_status: "none",
        follow_up_attempts: 0,
        notes: input.notes || "",
        source: input.source || "manual"
      }).select().single();
      if (error) throw new Error(error.message);
      await sb.from("contact_consents").insert({
        contact_id: inserted.id,
        status: inserted.consent_status,
        channel: "whatsapp",
        source: input.source || "manual"
      });
      await this.ensureConversation(inserted.id);
      return { contact: inserted, created: true };
    }
    const existing = this.localState.contacts.find((c) => c.phone_e164 === input.phone_e164);
    const ts = nowIso2();
    if (existing) {
      existing.full_name = input.full_name || existing.full_name;
      if (input.email !== void 0) existing.email = input.email;
      if (input.company !== void 0) existing.company = input.company;
      if (input.service_interest) existing.service_interest = input.service_interest;
      if (input.consent_status) existing.consent_status = input.consent_status;
      if (input.notes !== void 0) existing.notes = input.notes;
      if (input.lead_classification) existing.lead_classification = input.lead_classification;
      existing.updated_at = ts;
      this.saveLocal();
      return { contact: existing, created: false };
    }
    const createdContact = {
      id: crypto3.randomUUID(),
      full_name: input.full_name || input.phone_e164,
      phone_e164: input.phone_e164,
      email: input.email || "",
      company: input.company || "",
      service_interest: input.service_interest || "General Inquiry",
      consent_status: input.consent_status || "pending",
      lead_classification: input.lead_classification || "No Response",
      lead_status: input.consent_status === "opted_out" ? "opted_out" : "new",
      follow_up_status: "none",
      follow_up_attempts: 0,
      last_message_text: null,
      last_message_at: null,
      last_reply_text: null,
      last_reply_at: null,
      last_customer_inbound_at: null,
      assigned_agent_id: null,
      ai_paused: false,
      notes: input.notes || "",
      source: input.source || "manual",
      campaign_name: null,
      created_at: ts,
      updated_at: ts
    };
    this.localState.contacts.push(createdContact);
    await this.ensureConversation(createdContact.id);
    this.saveLocal();
    return { contact: createdContact, created: true };
  }
  async updateContact(id, patch) {
    this.invalidateCache("conversations");
    const clean = { ...patch };
    delete clean.campaign_name;
    delete clean.id;
    delete clean.avatar_url;
    delete clean.whatsapp_about;
    delete clean.whatsapp_name;
    delete clean.presence_status;
    delete clean.last_seen_at;
    if (patch.consent_status === "opted_out") {
      clean.lead_classification = "Opted Out";
      clean.lead_status = "opted_out";
      clean.follow_up_status = "stopped";
      await this.cancelPendingFollowUps(id, "skipped_opted_out");
    }
    const sb = this.sb;
    if (sb) {
      const { data, error } = await sb.from("contacts").update(clean).eq("id", id).select().maybeSingle();
      if (error) throw new Error(error.message);
      if (patch.consent_status && data) {
        await sb.from("contact_consents").insert({
          contact_id: id,
          status: patch.consent_status,
          channel: "whatsapp",
          source: "crm_update"
        });
      }
      return data || null;
    }
    const c = this.localState.contacts.find((x) => x.id === id);
    if (!c) return null;
    Object.assign(c, clean, { updated_at: nowIso2() });
    this.saveLocal();
    return c;
  }
  async deleteContact(id) {
    const sb = this.sb;
    if (sb) {
      const { error } = await sb.from("contacts").delete().eq("id", id);
      return !error;
    }
    const idx = this.localState.contacts.findIndex((c) => c.id === id);
    if (idx === -1) return false;
    this.localState.contacts.splice(idx, 1);
    this.localState.conversations = this.localState.conversations.filter((conv) => conv.contact_id !== id);
    this.localState.messages = this.localState.messages.filter((m) => m.contact_id !== id);
    this.localState.follow_ups = this.localState.follow_ups.filter((f) => f.contact_id !== id);
    this.saveLocal();
    return true;
  }
  // --- Conversations & Messages ---
  async ensureConversation(contactId) {
    const sb = this.sb;
    if (sb) {
      const { data: existing } = await sb.from("conversations").select("*").eq("contact_id", contactId).maybeSingle();
      if (existing) return existing;
      const { data: inserted, error } = await sb.from("conversations").insert({ contact_id: contactId, status: "open", ai_enabled: true }).select().single();
      if (error) throw new Error(error.message);
      return inserted;
    }
    let conv = this.localState.conversations.find((c) => c.contact_id === contactId);
    if (!conv) {
      conv = {
        id: crypto3.randomUUID(),
        contact_id: contactId,
        status: "open",
        ai_enabled: true,
        assigned_agent_id: null,
        unread_count: 0,
        last_message_preview: null,
        last_message_at: null,
        window_expires_at: null,
        updated_at: nowIso2()
      };
      this.localState.conversations.push(conv);
      this.saveLocal();
    }
    return conv;
  }
  async getConversationsWithDetails() {
    const cached = this.getCached("conversations");
    if (cached) return cached;
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from("conversations").select("*, contacts(*)").order("last_message_at", { ascending: false, nullsFirst: false });
      const rows = (data || []).filter((row) => Boolean(row.contacts)).map((row) => {
        const { contacts, ...conv } = row;
        return {
          ...conv,
          contact: this.enrichContact(contacts)
        };
      });
      return this.setCached("conversations", rows, 4e3);
    }
    const localRows = this.localState.conversations.map((conv) => {
      const contact = this.localState.contacts.find((c) => c.id === conv.contact_id);
      if (!contact) return null;
      return { ...conv, contact: this.enrichContact(contact) };
    }).filter((x) => x !== null).sort((a, b) => (b.last_message_at || b.updated_at).localeCompare(a.last_message_at || a.updated_at));
    return this.setCached("conversations", localRows, 4e3);
  }
  async getConversationByIdWithContact(conversationId) {
    const cached = this.getCached("conversations");
    if (cached) {
      const hit = cached.find((c) => c.id === conversationId);
      if (hit) return hit;
    }
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from("conversations").select("*, contacts(*)").eq("id", conversationId).maybeSingle();
      if (!data) return null;
      const row = data;
      if (!row.contacts) return null;
      const { contacts, ...conv2 } = row;
      return { ...conv2, contact: this.enrichContact(contacts) };
    }
    const conv = this.localState.conversations.find((c) => c.id === conversationId);
    if (!conv) return null;
    const contact = this.localState.contacts.find((c) => c.id === conv.contact_id);
    if (!contact) return null;
    return { ...conv, contact: this.enrichContact(contact) };
  }
  async updateConversation(conversationId, patch) {
    this.invalidateCache("conversations", "dashboard_metrics");
    const sb = this.sb;
    if (sb) {
      const { data: updated } = await sb.from("conversations").update(patch).eq("id", conversationId).select().maybeSingle();
      if (updated) {
        const sideUpdates = [];
        if (patch.ai_enabled !== void 0) {
          sideUpdates.push(
            sb.from("contacts").update({ ai_paused: !patch.ai_enabled }).eq("id", updated.contact_id)
          );
        }
        if (patch.assigned_agent_id !== void 0) {
          sideUpdates.push(
            sb.from("contacts").update({ assigned_agent_id: patch.assigned_agent_id }).eq("id", updated.contact_id)
          );
        }
        if (sideUpdates.length > 0) await Promise.all(sideUpdates);
      }
      return updated || null;
    }
    const conv = this.localState.conversations.find((c) => c.id === conversationId);
    if (!conv) return null;
    Object.assign(conv, patch, { updated_at: nowIso2() });
    const contact = this.localState.contacts.find((c) => c.id === conv.contact_id);
    if (contact) {
      if (patch.ai_enabled !== void 0) contact.ai_paused = !patch.ai_enabled;
      if (patch.assigned_agent_id !== void 0) contact.assigned_agent_id = patch.assigned_agent_id;
    }
    this.saveLocal();
    return conv;
  }
  async getMessagesForConversation(conversationId) {
    const cacheKey = `messages:${conversationId}`;
    const cached = this.getCached(cacheKey);
    if (cached) return cached;
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from("messages").select("*").eq("conversation_id", conversationId).order("created_at", { ascending: true });
      return this.setCached(cacheKey, data || [], 3e3);
    }
    const localMsgs = this.localState.messages.filter((m) => m.conversation_id === conversationId).sort((a, b) => a.created_at.localeCompare(b.created_at));
    return this.setCached(cacheKey, localMsgs, 3e3);
  }
  async hasMessageByMetaId(metaMessageId) {
    if (!metaMessageId) return false;
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from("messages").select("id").eq("meta_message_id", metaMessageId).limit(1).maybeSingle();
      return Boolean(data?.id);
    }
    return this.localState.messages.some((m) => m.meta_message_id === metaMessageId);
  }
  async markConversationRead(conversationId) {
    this.invalidateCache("conversations");
    const sb = this.sb;
    if (sb) {
      await sb.from("conversations").update({ unread_count: 0 }).eq("id", conversationId);
      return;
    }
    const conv = this.localState.conversations.find((c) => c.id === conversationId);
    if (conv && conv.unread_count !== 0) {
      conv.unread_count = 0;
      this.saveLocal();
    }
  }
  async getContactMessageCounts() {
    const cacheKey = "contact_message_counts";
    const cached = this.getCached(cacheKey);
    if (cached) return cached;
    const counts = {};
    const tally = (contactId, direction) => {
      if (!contactId) return;
      if (!counts[contactId]) counts[contactId] = { outbound: 0, inbound: 0, total: 0 };
      counts[contactId].total += 1;
      if (direction === "outbound") counts[contactId].outbound += 1;
      else counts[contactId].inbound += 1;
    };
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from("messages").select("contact_id, direction");
      for (const row of data || []) {
        tally(row.contact_id, row.direction);
      }
      return this.setCached(cacheKey, counts, 3e3);
    }
    for (const m of this.localState.messages) {
      tally(m.contact_id, m.direction);
    }
    return this.setCached(cacheKey, counts, 3e3);
  }
  async addMessage(input) {
    this.invalidateCache("conversations", `messages:${input.conversation_id}`, "dashboard_metrics", "contact_message_counts");
    const sb = this.sb;
    const ts = input.created_at || nowIso2();
    if (sb) {
      const { data: msg2, error } = await sb.from("messages").insert({
        conversation_id: input.conversation_id,
        contact_id: input.contact_id,
        campaign_id: input.campaign_id,
        meta_message_id: input.meta_message_id,
        direction: input.direction,
        sender_type: input.sender_type,
        message_type: input.message_type,
        body: input.body,
        media_file_id: input.media_file_id,
        media_url: input.media_url,
        meta_media_id: input.meta_media_id,
        delivery_status: input.delivery_status,
        error_reason: input.error_reason,
        classification: input.classification,
        ai_model_used: input.ai_model_used,
        ...input.created_at ? { created_at: input.created_at } : {}
      }).select().single();
      if (error) throw new Error(error.message);
      void (async () => {
        try {
          const [{ data: conv2 }, contact2] = await Promise.all([
            sb.from("conversations").select("unread_count,last_message_at").eq("id", input.conversation_id).maybeSingle(),
            this.getContactById(input.contact_id)
          ]);
          const isNewer2 = !conv2?.last_message_at || new Date(msg2.created_at).getTime() >= new Date(conv2.last_message_at).getTime();
          const convUpdate = {};
          if (isNewer2) {
            convUpdate.last_message_preview = input.body || `[${input.message_type}]`;
            convUpdate.last_message_at = msg2.created_at;
          }
          if (input.direction === "inbound" && !input.skip_unread_increment) {
            convUpdate.unread_count = (conv2?.unread_count || 0) + 1;
            convUpdate.window_expires_at = new Date(Date.now() + 24 * 60 * 60 * 1e3).toISOString();
          }
          const tasks = [];
          if (Object.keys(convUpdate).length > 0) {
            tasks.push(sb.from("conversations").update(convUpdate).eq("id", input.conversation_id));
          }
          if (contact2) {
            if (input.direction === "outbound") {
              tasks.push(
                sb.from("contacts").update({
                  last_message_text: input.body,
                  last_message_at: msg2.created_at,
                  ...contact2.lead_status === "new" ? { lead_status: "contacted" } : {}
                }).eq("id", contact2.id)
              );
            } else {
              tasks.push(
                sb.from("contacts").update({
                  last_reply_text: input.body,
                  last_reply_at: msg2.created_at,
                  last_customer_inbound_at: msg2.created_at,
                  ...contact2.lead_status === "new" || contact2.lead_status === "contacted" ? { lead_status: "engaged" } : {}
                }).eq("id", contact2.id)
              );
            }
          }
          await Promise.all(tasks);
          this.invalidateCache("conversations", "dashboard_metrics");
        } catch {
        }
      })();
      return msg2;
    }
    const { skip_unread_increment, ...msgFields } = input;
    const msg = { ...msgFields, id: crypto3.randomUUID(), created_at: ts };
    this.localState.messages.push(msg);
    const conv = await this.ensureConversation(input.contact_id);
    const isNewer = !conv.last_message_at || ts >= conv.last_message_at;
    if (isNewer) {
      conv.last_message_preview = input.body || `[${input.message_type}]`;
      conv.last_message_at = ts;
    }
    conv.updated_at = nowIso2();
    if (input.direction === "inbound" && !skip_unread_increment) {
      conv.unread_count += 1;
      conv.window_expires_at = new Date(Date.now() + 24 * 60 * 60 * 1e3).toISOString();
    }
    const contact = this.localState.contacts.find((c) => c.id === input.contact_id);
    if (contact) {
      if (input.direction === "outbound") {
        contact.last_message_text = input.body;
        contact.last_message_at = ts;
        if (contact.lead_status === "new") contact.lead_status = "contacted";
      } else {
        contact.last_reply_text = input.body;
        contact.last_reply_at = ts;
        contact.last_customer_inbound_at = ts;
        if (contact.lead_status === "new" || contact.lead_status === "contacted") {
          contact.lead_status = "engaged";
        }
      }
      contact.updated_at = ts;
    }
    this.saveLocal();
    return msg;
  }
  async updateMessageClassification(messageId, classification) {
    const sb = this.sb;
    if (sb) {
      await sb.from("messages").update({ classification }).eq("id", messageId);
      return;
    }
    const msg = this.localState.messages.find((m) => m.id === messageId);
    if (msg) {
      msg.classification = classification;
      this.saveLocal();
    }
  }
  async updateMessageStatusByMetaId(metaMessageId, status, errorReason) {
    if (!metaMessageId) return;
    const rank = { queued: 0, sent: 1, delivered: 2, read: 3, failed: 4, received: 1 };
    this.invalidateCache("messages:", "conversations", "dashboard_metrics");
    const sb = this.sb;
    if (sb) {
      const { data: existing } = await sb.from("messages").select("id,delivery_status").eq("meta_message_id", metaMessageId).maybeSingle();
      if (existing && status !== "failed" && (rank[existing.delivery_status] ?? 0) >= (rank[status] ?? 0)) {
        return;
      }
      await sb.from("messages").update({ delivery_status: status, ...errorReason ? { error_reason: errorReason } : {} }).eq("meta_message_id", metaMessageId);
      if (["sent", "delivered", "read", "failed"].includes(status)) {
        await sb.from("campaign_contacts").update({ send_status: status, ...errorReason ? { error_message: errorReason } : {} }).eq("meta_message_id", metaMessageId);
      }
      return;
    }
    const msg = this.localState.messages.find((m) => m.meta_message_id === metaMessageId);
    if (msg) {
      if (status === "failed" || (rank[status] ?? 0) > (rank[msg.delivery_status] ?? 0)) {
        msg.delivery_status = status;
      }
      if (errorReason) msg.error_reason = errorReason;
    }
    const cc = this.localState.campaign_contacts.find((item) => item.meta_message_id === metaMessageId);
    if (cc && (status === "sent" || status === "delivered" || status === "read" || status === "failed")) {
      cc.send_status = status;
      if (errorReason) cc.error_message = errorReason;
      this.recomputeLocalCampaignCounters(cc.campaign_id);
    }
    this.saveLocal();
  }
  // --- Media Files ---
  async getMediaFiles() {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from("media_files").select("*").order("created_at", { ascending: false });
      return data || [];
    }
    return [...this.localState.media_files].sort((a, b) => b.created_at.localeCompare(a.created_at));
  }
  async getMediaFileById(id) {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from("media_files").select("*").eq("id", id).maybeSingle();
      return data || void 0;
    }
    return this.localState.media_files.find((m) => m.id === id);
  }
  async addMediaFile(file) {
    const sb = this.sb;
    if (sb) {
      const { data, error } = await sb.from("media_files").insert(file).select().single();
      if (error) throw new Error(error.message);
      return data;
    }
    const record = { ...file, id: crypto3.randomUUID(), created_at: nowIso2() };
    this.localState.media_files.unshift(record);
    this.saveLocal();
    return record;
  }
  async updateMediaFile(id, patch) {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from("media_files").update(patch).eq("id", id).select().maybeSingle();
      return data || null;
    }
    const m = this.localState.media_files.find((x) => x.id === id);
    if (!m) return null;
    Object.assign(m, patch);
    this.saveLocal();
    return m;
  }
  // --- Campaigns ---
  async getCampaigns() {
    const sb = this.sb;
    if (sb) {
      const [{ data: camps }, { data: ccs }] = await Promise.all([
        sb.from("campaigns").select("*").order("created_at", { ascending: false }),
        sb.from("campaign_contacts").select("campaign_id,send_status")
      ]);
      const items = ccs || [];
      return (camps || []).map((c) => {
        const rows = items.filter((x) => x.campaign_id === c.id);
        return {
          ...c,
          contacts_count: rows.length,
          sent_count: rows.filter((r) => ["sent", "delivered", "read"].includes(r.send_status)).length,
          delivered_count: rows.filter((r) => ["delivered", "read"].includes(r.send_status)).length,
          failed_count: rows.filter((r) => r.send_status === "failed").length
        };
      });
    }
    return [...this.localState.campaigns].sort((a, b) => b.created_at.localeCompare(a.created_at));
  }
  async getCampaignById(id) {
    const list = await this.getCampaigns();
    return list.find((c) => c.id === id);
  }
  async getCampaignContacts(campaignId) {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from("campaign_contacts").select("*, contacts(full_name, phone_e164)").eq("campaign_id", campaignId);
      return (data || []).map((row) => ({
        ...row,
        contact_name: row.contacts?.full_name || "Contact",
        contact_phone: row.contacts?.phone_e164 || ""
      }));
    }
    return this.localState.campaign_contacts.filter((cc) => cc.campaign_id === campaignId);
  }
  async createCampaign(input, contactDrafts) {
    const ts = nowIso2();
    const sb = this.sb;
    if (sb) {
      const { data: camp, error } = await sb.from("campaigns").insert({
        name: input.name,
        description: input.description,
        objective: input.objective,
        natural_language_prompt: input.natural_language_prompt,
        target_audience: input.target_audience,
        message_type: input.message_type,
        custom_message_template: input.custom_message_template,
        media_file_id: input.media_file_id,
        template_name: input.template_name,
        template_language: input.template_language,
        ai_instructions: input.ai_instructions,
        max_contacts: input.max_contacts,
        daily_limit: input.daily_limit,
        follow_up_enabled: input.follow_up_enabled,
        follow_up_interval_hours: input.follow_up_interval_hours,
        max_follow_ups: input.max_follow_ups,
        scheduled_at: input.scheduled_at,
        approval_status: input.approval_status,
        approved_at: input.approval_status === "approved" ? ts : null,
        execution_status: input.execution_status
      }).select().single();
      if (error) throw new Error(error.message);
      const contacts = await this.getContacts();
      const rows = contactDrafts.map((d) => {
        const c = contacts.find((x) => x.id === d.contact_id);
        if (!c) return null;
        return {
          campaign_id: camp.id,
          contact_id: c.id,
          generated_message: d.generated_message,
          send_status: c.consent_status === "opted_in" ? "pending" : "skipped_no_consent",
          error_message: c.consent_status === "opted_in" ? null : "Contact has not opted in"
        };
      }).filter((x) => x !== null);
      if (rows.length > 0) {
        await sb.from("campaign_contacts").insert(rows);
      }
      return {
        ...camp,
        contacts_count: rows.length,
        sent_count: 0,
        delivered_count: 0,
        failed_count: 0
      };
    }
    const campaign = {
      ...input,
      id: crypto3.randomUUID(),
      approved_at: input.approval_status === "approved" ? ts : null,
      contacts_count: contactDrafts.length,
      sent_count: 0,
      delivered_count: 0,
      failed_count: 0,
      created_at: ts,
      updated_at: ts
    };
    this.localState.campaigns.unshift(campaign);
    for (const draft of contactDrafts) {
      const contact = this.localState.contacts.find((c) => c.id === draft.contact_id);
      if (!contact) continue;
      this.localState.campaign_contacts.push({
        id: crypto3.randomUUID(),
        campaign_id: campaign.id,
        contact_id: contact.id,
        contact_name: contact.full_name,
        contact_phone: contact.phone_e164,
        generated_message: draft.generated_message,
        send_status: contact.consent_status === "opted_in" ? "pending" : "skipped_no_consent",
        meta_message_id: null,
        error_message: contact.consent_status === "opted_in" ? null : "Contact has not opted in",
        sent_at: null
      });
    }
    this.saveLocal();
    return campaign;
  }
  async updateCampaign(id, patch) {
    const clean = { ...patch };
    delete clean.contacts_count;
    delete clean.sent_count;
    delete clean.delivered_count;
    delete clean.failed_count;
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from("campaigns").update(clean).eq("id", id).select().maybeSingle();
      if (!data) return null;
      return await this.getCampaignById(id) || data;
    }
    const c = this.localState.campaigns.find((x) => x.id === id);
    if (!c) return null;
    Object.assign(c, clean, { updated_at: nowIso2() });
    this.saveLocal();
    return c;
  }
  async updateCampaignContact(id, patch) {
    const clean = { ...patch };
    delete clean.contact_name;
    delete clean.contact_phone;
    const sb = this.sb;
    if (sb) {
      await sb.from("campaign_contacts").update(clean).eq("id", id);
      return;
    }
    const cc = this.localState.campaign_contacts.find((x) => x.id === id);
    if (!cc) return;
    Object.assign(cc, clean);
    this.recomputeLocalCampaignCounters(cc.campaign_id);
    this.saveLocal();
  }
  async recomputeCampaignCounters(campaignId) {
    if (this.sb) return;
    this.recomputeLocalCampaignCounters(campaignId);
    this.saveLocal();
  }
  async recordUploadedFile(input) {
    const sb = this.sb;
    if (!sb) return;
    await sb.from("uploaded_files").insert({
      file_name: input.file_name,
      file_type: input.file_type,
      storage_path: input.storage_path || null,
      source_url: input.source_url || null,
      total_rows: input.total_rows,
      valid_rows: input.valid_rows,
      duplicate_rows: input.duplicate_rows,
      invalid_rows: input.invalid_rows
    });
  }
  recomputeLocalCampaignCounters(campaignId) {
    const campaign = this.localState.campaigns.find((c) => c.id === campaignId);
    if (!campaign) return;
    const items = this.localState.campaign_contacts.filter((cc) => cc.campaign_id === campaignId);
    campaign.contacts_count = items.length;
    campaign.sent_count = items.filter((i) => ["sent", "delivered", "read"].includes(i.send_status)).length;
    campaign.delivered_count = items.filter((i) => ["delivered", "read"].includes(i.send_status)).length;
    campaign.failed_count = items.filter((i) => i.send_status === "failed").length;
    campaign.updated_at = nowIso2();
  }
  // --- AI Instructions / Tasks ---
  async getTasks() {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from("ai_instructions").select("*").order("created_at", { ascending: false });
      return (data || []).map((t) => ({
        ...t,
        contact_ids: this.taskContactIdsCache.get(t.id) || []
      }));
    }
    return [...this.localState.ai_instructions].sort((a, b) => b.created_at.localeCompare(a.created_at));
  }
  async createTask(input) {
    const sb = this.sb;
    if (sb) {
      const { contact_ids, ...dbPayload } = input;
      const { data, error } = await sb.from("ai_instructions").insert(dbPayload).select().single();
      if (error) throw new Error(error.message);
      this.taskContactIdsCache.set(data.id, contact_ids || []);
      return { ...data, contact_ids: contact_ids || [] };
    }
    const ts = nowIso2();
    const task = { ...input, id: crypto3.randomUUID(), created_at: ts, updated_at: ts };
    this.localState.ai_instructions.unshift(task);
    this.saveLocal();
    return task;
  }
  async updateTask(id, patch) {
    const sb = this.sb;
    if (sb) {
      const clean = { ...patch };
      delete clean.contact_ids;
      const { data } = await sb.from("ai_instructions").update(clean).eq("id", id).select().maybeSingle();
      if (!data) return null;
      return {
        ...data,
        contact_ids: this.taskContactIdsCache.get(id) || []
      };
    }
    const t = this.localState.ai_instructions.find((x) => x.id === id);
    if (!t) return null;
    Object.assign(t, patch, { updated_at: nowIso2() });
    this.saveLocal();
    return t;
  }
  // --- Follow-Ups ---
  async getFollowUps() {
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from("follow_ups").select("*, contacts(full_name, phone_e164)").order("scheduled_for", { ascending: true });
      return (data || []).map((row) => ({
        ...row,
        contact_name: row.contacts?.full_name || "Contact",
        contact_phone: row.contacts?.phone_e164 || ""
      }));
    }
    return [...this.localState.follow_ups].sort((a, b) => a.scheduled_for.localeCompare(b.scheduled_for));
  }
  async scheduleFollowUp(input) {
    if (input.contact.consent_status === "opted_out" || input.contact.lead_classification === "Not Interested") {
      return null;
    }
    if (input.attempt_number > input.max_attempts) return null;
    const scheduledFor = new Date(Date.now() + input.delay_hours * 60 * 60 * 1e3).toISOString();
    const lastInbound = input.contact.last_customer_inbound_at ? new Date(input.contact.last_customer_inbound_at).getTime() : 0;
    const withinWindow = Date.now() + input.delay_hours * 60 * 60 * 1e3 - lastInbound < 24 * 60 * 60 * 1e3;
    const sb = this.sb;
    if (sb) {
      const { data, error } = await sb.from("follow_ups").insert({
        contact_id: input.contact.id,
        campaign_id: input.campaign_id,
        attempt_number: input.attempt_number,
        max_attempts: input.max_attempts,
        scheduled_for: scheduledFor,
        message_preview: input.message_preview,
        status: "scheduled",
        requires_template: !withinWindow
      }).select().single();
      if (error) throw new Error(error.message);
      await sb.from("contacts").update({ follow_up_status: "scheduled" }).eq("id", input.contact.id);
      return {
        ...data,
        contact_name: input.contact.full_name,
        contact_phone: input.contact.phone_e164
      };
    }
    const job = {
      id: crypto3.randomUUID(),
      contact_id: input.contact.id,
      contact_name: input.contact.full_name,
      contact_phone: input.contact.phone_e164,
      campaign_id: input.campaign_id,
      attempt_number: input.attempt_number,
      max_attempts: input.max_attempts,
      scheduled_for: scheduledFor,
      message_preview: input.message_preview,
      status: "scheduled",
      requires_template: !withinWindow,
      error_message: null,
      sent_at: null,
      created_at: nowIso2()
    };
    this.localState.follow_ups.push(job);
    input.contact.follow_up_status = "scheduled";
    this.saveLocal();
    return job;
  }
  async updateFollowUp(id, patch) {
    const clean = { ...patch };
    delete clean.contact_name;
    delete clean.contact_phone;
    const sb = this.sb;
    if (sb) {
      const { data } = await sb.from("follow_ups").update(clean).eq("id", id).select().maybeSingle();
      return data || null;
    }
    const f = this.localState.follow_ups.find((x) => x.id === id);
    if (!f) return null;
    Object.assign(f, clean);
    this.saveLocal();
    return f;
  }
  async cancelPendingFollowUps(contactId, reasonStatus = "cancelled") {
    const sb = this.sb;
    if (sb) {
      await sb.from("follow_ups").update({ status: reasonStatus }).eq("contact_id", contactId).eq("status", "scheduled");
      return;
    }
    for (const f of this.localState.follow_ups) {
      if (f.contact_id === contactId && f.status === "scheduled") f.status = reasonStatus;
    }
    this.saveLocal();
  }
  // --- Webhook Deduplication ---
  async markWebhookEventProcessed(eventKey, eventType = "webhook", payload = {}) {
    const sb = this.sb;
    if (sb) {
      const { error } = await sb.from("webhook_events").insert({
        event_key: eventKey,
        event_type: eventType,
        signature_valid: true,
        payload,
        processed: true,
        processed_at: nowIso2()
      });
      return !error;
    }
    if (this.localState.webhook_event_keys.includes(eventKey)) return false;
    this.localState.webhook_event_keys.push(eventKey);
    if (this.localState.webhook_event_keys.length > 5e3) {
      this.localState.webhook_event_keys = this.localState.webhook_event_keys.slice(-2500);
    }
    this.saveLocal();
    return true;
  }
  // --- Dashboard Metrics ---
  async getDashboardMetrics(rangeDays) {
    const cacheKey = `dashboard_metrics:${rangeDays ?? "all"}`;
    const cached = this.getCached(cacheKey);
    if (cached) return cached;
    const cutoff = rangeDays ? Date.now() - rangeDays * 24 * 60 * 60 * 1e3 : 0;
    const sb = this.sb;
    const [allContacts, allMessages] = await Promise.all([
      this.getContacts(),
      sb ? sb.from("messages").select("direction,delivery_status,created_at").then(({ data }) => data || []) : Promise.resolve(this.localState.messages)
    ]);
    const contacts = allContacts.filter((c) => !cutoff || new Date(c.created_at).getTime() >= cutoff);
    const messages = allMessages.filter((m) => !cutoff || new Date(m.created_at).getTime() >= cutoff);
    const outbound = messages.filter((m) => m.direction === "outbound");
    const inbound = messages.filter((m) => m.direction === "inbound");
    const classificationCounts = /* @__PURE__ */ new Map();
    for (const cat of LEAD_CLASSIFICATIONS) classificationCounts.set(cat, 0);
    for (const c of contacts) {
      classificationCounts.set(
        c.lead_classification,
        (classificationCounts.get(c.lead_classification) ?? 0) + 1
      );
    }
    const days = rangeDays && rangeDays <= 14 ? rangeDays : 7;
    const daily_series = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.now() - i * 24 * 60 * 60 * 1e3);
      const dateStr = d.toISOString().slice(0, 10);
      const dayMessages = messages.filter((m) => m.created_at.startsWith(dateStr));
      daily_series.push({
        date: dateStr,
        sent: dayMessages.filter((m) => m.direction === "outbound").length,
        delivered: dayMessages.filter(
          (m) => m.direction === "outbound" && (m.delivery_status === "delivered" || m.delivery_status === "read")
        ).length,
        replies: dayMessages.filter((m) => m.direction === "inbound").length
      });
    }
    return this.setCached(
      cacheKey,
      {
        total_contacts: contacts.length,
        total_messages_sent: outbound.length,
        successfully_delivered: outbound.filter(
          (m) => m.delivery_status === "delivered" || m.delivery_status === "read"
        ).length,
        failed_messages: outbound.filter((m) => m.delivery_status === "failed").length,
        total_replies: inbound.length,
        interested_customers: contacts.filter(
          (c) => [
            "Interested",
            "Wants Website",
            "Wants Mobile App",
            "Wants Software",
            "Wants Pricing",
            "Meeting Requested"
          ].includes(c.lead_classification)
        ).length,
        not_interested_customers: contacts.filter((c) => c.lead_classification === "Not Interested").length,
        website_leads: contacts.filter(
          (c) => c.lead_classification === "Wants Website" || c.service_interest.toLowerCase().includes("website") || c.service_interest.toLowerCase().includes("web app")
        ).length,
        app_development_leads: contacts.filter(
          (c) => c.lead_classification === "Wants Mobile App" || c.service_interest.toLowerCase().includes("mobile")
        ).length,
        software_development_leads: contacts.filter(
          (c) => c.lead_classification === "Wants Software" || c.service_interest.toLowerCase().includes("software")
        ).length,
        no_response: contacts.filter((c) => c.lead_classification === "No Response").length,
        opted_out_contacts: contacts.filter(
          (c) => c.consent_status === "opted_out" || c.lead_classification === "Opted Out"
        ).length,
        classification_breakdown: LEAD_CLASSIFICATIONS.map((category) => ({
          category,
          count: classificationCounts.get(category) ?? 0
        })),
        daily_series
      },
      15e3
    );
  }
};
var crmStore = new CRMRepository();

// server/whatsapp.ts
import crypto4 from "node:crypto";
import fs6 from "node:fs";
import path6 from "node:path";
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  useMultiFileAuthState
} from "@whiskeysockets/baileys";
import pino from "pino";
import QRCode from "qrcode";

// server/waSessionSync.ts
import fs5 from "node:fs";
import path5 from "node:path";
var BUCKET_NAME = "wa-auth-session";
var SNAPSHOT_KEY = "wa_session_snapshot.json";
var bucketReady = false;
var backupTimer = null;
var backupInFlight = false;
async function ensurePrivateBucket() {
  const sb = getSupabaseAdmin();
  if (!sb) return false;
  if (bucketReady) return true;
  try {
    const { data: buckets } = await sb.storage.listBuckets();
    if (Array.isArray(buckets) && buckets.some((b) => b.name === BUCKET_NAME)) {
      bucketReady = true;
      return true;
    }
    const { error } = await sb.storage.createBucket(BUCKET_NAME, {
      public: false,
      fileSizeLimit: 10 * 1024 * 1024
      // 10 MB
    });
    if (!error || /already exists/i.test(error.message || "")) {
      bucketReady = true;
      return true;
    }
  } catch {
  }
  return false;
}
async function restoreWhatsAppSessionFromCloud(authDir, peersFile) {
  const sb = getSupabaseAdmin();
  if (!sb) return { restored: false, filesCount: 0 };
  const localCredsPath = path5.join(authDir, "creds.json");
  if (fs5.existsSync(localCredsPath)) {
    return { restored: false, filesCount: 0 };
  }
  try {
    const ok = await ensurePrivateBucket();
    if (!ok) return { restored: false, filesCount: 0 };
    const { data, error } = await sb.storage.from(BUCKET_NAME).download(SNAPSHOT_KEY);
    if (error || !data) {
      return { restored: false, filesCount: 0 };
    }
    const text = await data.text();
    const snapshot = JSON.parse(text);
    if (!snapshot || typeof snapshot.auth_files !== "object" || !snapshot.auth_files["creds.json"]) {
      return { restored: false, filesCount: 0 };
    }
    if (!fs5.existsSync(authDir)) fs5.mkdirSync(authDir, { recursive: true });
    let filesCount = 0;
    for (const [name, content] of Object.entries(snapshot.auth_files)) {
      const safeName = path5.basename(name);
      if (!safeName || !safeName.endsWith(".json") || typeof content !== "string") continue;
      fs5.writeFileSync(path5.join(authDir, safeName), content, "utf8");
      filesCount++;
    }
    if (snapshot.known_peers_json && !fs5.existsSync(peersFile)) {
      const dir = path5.dirname(peersFile);
      if (!fs5.existsSync(dir)) fs5.mkdirSync(dir, { recursive: true });
      fs5.writeFileSync(peersFile, snapshot.known_peers_json, "utf8");
    }
    return { restored: filesCount > 0, filesCount };
  } catch {
    return { restored: false, filesCount: 0 };
  }
}
async function performCloudBackupNow(authDir, peersFile) {
  if (backupInFlight) return;
  const sb = getSupabaseAdmin();
  if (!sb) return;
  if (!fs5.existsSync(path5.join(authDir, "creds.json"))) return;
  backupInFlight = true;
  try {
    const ok = await ensurePrivateBucket();
    if (!ok) return;
    const authFiles = {};
    const entries = fs5.readdirSync(authDir);
    for (const file of entries) {
      if (!file.endsWith(".json")) continue;
      const fullPath = path5.join(authDir, file);
      try {
        const stat = fs5.statSync(fullPath);
        if (stat.isFile() && stat.size < 512 * 1024) {
          authFiles[file] = fs5.readFileSync(fullPath, "utf8");
        }
      } catch {
      }
    }
    if (!authFiles["creds.json"]) return;
    let knownPeersJson = null;
    if (fs5.existsSync(peersFile)) {
      try {
        const stat = fs5.statSync(peersFile);
        if (stat.size < 2 * 1024 * 1024) {
          knownPeersJson = fs5.readFileSync(peersFile, "utf8");
        }
      } catch {
      }
    }
    const payload = {
      version: 1,
      updated_at: (/* @__PURE__ */ new Date()).toISOString(),
      auth_files: authFiles,
      known_peers_json: knownPeersJson
    };
    const buf = Buffer.from(JSON.stringify(payload), "utf8");
    await sb.storage.from(BUCKET_NAME).upload(SNAPSHOT_KEY, buf, {
      contentType: "application/json",
      upsert: true
    });
  } catch {
  } finally {
    backupInFlight = false;
  }
}
function scheduleWhatsAppSessionCloudBackup(authDir, peersFile) {
  if (!getSupabaseAdmin()) return;
  if (backupTimer) clearTimeout(backupTimer);
  backupTimer = setTimeout(() => {
    backupTimer = null;
    void performCloudBackupNow(authDir, peersFile);
  }, 4e3);
}
async function clearWhatsAppSessionCloudBackup() {
  if (backupTimer) {
    clearTimeout(backupTimer);
    backupTimer = null;
  }
  const sb = getSupabaseAdmin();
  if (!sb) return;
  try {
    await sb.storage.from(BUCKET_NAME).remove([SNAPSHOT_KEY]);
  } catch {
  }
}

// server/whatsapp.ts
var AUTH_DIR = path6.resolve(process.cwd(), "auth_info");
var WA_PEERS_FILE = path6.resolve(process.cwd(), "data", "wa_known_peers.json");
var silentLogger = pino({ level: "silent" });
var sock = null;
var initializing = false;
var reconnectTimer = null;
var inboundHandler = null;
var statusUpdateHandler = null;
var contactProfileHandler = null;
var presenceUpdateHandler = null;
var manualDisconnect = false;
var unreadInboundKeys = /* @__PURE__ */ new Map();
var profileFetchTimestamps = /* @__PURE__ */ new Map();
var waKnownPeers = /* @__PURE__ */ new Map();
var lidToPhone = /* @__PURE__ */ new Map();
var peersFlushTimer = null;
var lastAuthDirScanMs = 0;
function normalizeDigitsForLookup(raw) {
  const d = String(raw || "").replace(/\D/g, "");
  if (!d) return [];
  const candidates = [d];
  if (d.length === 11 && d.startsWith("03")) {
    candidates.push(`92${d.slice(1)}`);
  } else if (d.length === 10 && d.startsWith("3")) {
    candidates.push(`92${d}`);
  } else if (d.length === 12 && d.startsWith("923")) {
    candidates.push(`0${d.slice(2)}`);
  }
  return candidates;
}
function syncWaKnownPeersFromAuthDir(force = false) {
  const now = Date.now();
  if (!force && now - lastAuthDirScanMs < 1e4) {
    return waKnownPeers.size;
  }
  lastAuthDirScanMs = now;
  try {
    if (!fs6.existsSync(AUTH_DIR)) return waKnownPeers.size;
    const entries = fs6.readdirSync(AUTH_DIR);
    let added = 0;
    for (const name of entries) {
      if (!name.endsWith(".json")) continue;
      const lidForward = /^lid-mapping-(\d{7,15})\.json$/.exec(name);
      if (lidForward) {
        const phoneDigits = lidForward[1];
        if (!waKnownPeers.has(phoneDigits)) added++;
        recordWaKnownPeer(phoneDigits, { inContacts: true, hasChat: true });
        try {
          const val = JSON.parse(fs6.readFileSync(path6.join(AUTH_DIR, name), "utf8"));
          if (typeof val === "string" && /^\d{7,20}$/.test(val)) {
            lidToPhone.set(val, phoneDigits);
          }
        } catch {
        }
        continue;
      }
      const lidReverse = /^lid-mapping-(\d+)_reverse\.json$/.exec(name);
      if (lidReverse) {
        const lidDigits = lidReverse[1];
        try {
          const val = JSON.parse(fs6.readFileSync(path6.join(AUTH_DIR, name), "utf8"));
          const phoneDigits = typeof val === "string" ? val.replace(/\D/g, "") : "";
          if (phoneDigits.length >= 7 && phoneDigits.length <= 15) {
            lidToPhone.set(lidDigits, phoneDigits);
            if (!waKnownPeers.has(phoneDigits)) added++;
            recordWaKnownPeer(phoneDigits, { hasChat: true });
          }
        } catch {
        }
        continue;
      }
      const deviceMatch = /^device-list-(\d{7,15})\.json$/.exec(name);
      if (deviceMatch) {
        const phoneDigits = deviceMatch[1];
        if (!waKnownPeers.has(phoneDigits)) added++;
        recordWaKnownPeer(phoneDigits, { hasChat: true });
        continue;
      }
      const sessionMatch = /^session-(\d{7,15})(?:[._-].*)?\.json$/.exec(name);
      if (sessionMatch) {
        const phoneDigits = sessionMatch[1];
        if (!waKnownPeers.has(phoneDigits)) added++;
        recordWaKnownPeer(phoneDigits, { hasChat: true, hasMessages: true });
      }
    }
    if (added > 0) {
      scheduleWaPeersFlush();
    }
  } catch {
  }
  return waKnownPeers.size;
}
function loadWaKnownPeers() {
  try {
    if (fs6.existsSync(WA_PEERS_FILE)) {
      const raw = JSON.parse(fs6.readFileSync(WA_PEERS_FILE, "utf8"));
      if (Array.isArray(raw)) {
        for (const item of raw) {
          if (item && typeof item.digits === "string" && item.digits.length >= 7) {
            waKnownPeers.set(item.digits, item);
          }
        }
      }
    }
  } catch {
  }
  syncWaKnownPeersFromAuthDir(true);
}
function scheduleWaPeersFlush() {
  if (peersFlushTimer) return;
  peersFlushTimer = setTimeout(() => {
    peersFlushTimer = null;
    try {
      const dir = path6.dirname(WA_PEERS_FILE);
      if (!fs6.existsSync(dir)) fs6.mkdirSync(dir, { recursive: true });
      fs6.writeFileSync(WA_PEERS_FILE, JSON.stringify(Array.from(waKnownPeers.values())), "utf8");
      scheduleWhatsAppSessionCloudBackup(AUTH_DIR, WA_PEERS_FILE);
    } catch {
    }
  }, 1500);
}
function recordWaKnownPeer(digits, patch) {
  if (!digits || digits.length < 7 || digits.length > 15) return;
  const prev = waKnownPeers.get(digits);
  const next = {
    digits,
    phoneE164: `+${digits}`,
    whatsappName: patch.whatsappName && patch.whatsappName.trim() || prev?.whatsappName || null,
    inContacts: Boolean(prev?.inContacts || patch.inContacts),
    hasChat: Boolean(prev?.hasChat || patch.hasChat),
    hasMessages: Boolean(prev?.hasMessages || patch.hasMessages),
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  const changed = !prev || prev.whatsappName !== next.whatsappName || prev.inContacts !== next.inContacts || prev.hasChat !== next.hasChat || prev.hasMessages !== next.hasMessages;
  if (changed) {
    waKnownPeers.set(digits, next);
    scheduleWaPeersFlush();
  }
}
loadWaKnownPeers();
function getWhatsAppPeerInfo(phoneRaw) {
  syncWaKnownPeersFromAuthDir(false);
  const candidates = normalizeDigitsForLookup(phoneRaw);
  if (candidates.length === 0) {
    return { in_wa_account: false, wa_has_chat: false, wa_has_messages: false, wa_saved_name: null };
  }
  let peer;
  for (const c of candidates) {
    peer = waKnownPeers.get(c);
    if (peer) break;
  }
  if (!peer) {
    return { in_wa_account: false, wa_has_chat: false, wa_has_messages: false, wa_saved_name: null };
  }
  return {
    in_wa_account: Boolean(peer.inContacts || peer.hasChat || peer.hasMessages),
    wa_has_chat: Boolean(peer.hasChat || peer.hasMessages),
    wa_has_messages: Boolean(peer.hasMessages),
    wa_saved_name: peer.whatsappName || null
  };
}
async function checkNumbersOnWhatsApp(phones) {
  syncWaKnownPeersFromAuthDir(true);
  const out = {};
  const uniqueDigits = [];
  const digitToOriginals = /* @__PURE__ */ new Map();
  for (const raw of phones) {
    const digits = String(raw || "").replace(/\D/g, "");
    if (!digits || digits.length < 7) continue;
    if (!digitToOriginals.has(digits)) {
      digitToOriginals.set(digits, []);
      uniqueDigits.push(digits);
    }
    digitToOriginals.get(digits).push(raw);
    const peer = getWhatsAppPeerInfo(digits);
    out[raw] = {
      ...peer,
      registered_on_wa: peer.in_wa_account ? true : null
    };
  }
  if (sock && stateSnapshot.status === "open" && typeof sock.onWhatsApp === "function" && uniqueDigits.length > 0) {
    const toQuery = uniqueDigits.slice(0, 150);
    for (let i = 0; i < toQuery.length; i += 25) {
      const chunk = toQuery.slice(i, i + 25);
      try {
        const results = await sock.onWhatsApp(...chunk.map((d) => `${d}@s.whatsapp.net`));
        const foundMap = /* @__PURE__ */ new Map();
        for (const item of results || []) {
          const d = extractPhoneFromJid(item?.jid);
          if (d) foundMap.set(d, Boolean(item?.exists));
        }
        for (const d of chunk) {
          const exists = foundMap.has(d) ? foundMap.get(d) : false;
          const originals = digitToOriginals.get(d) || [];
          for (const raw of originals) {
            if (out[raw]) {
              out[raw].registered_on_wa = out[raw].in_wa_account ? true : exists;
            }
          }
        }
      } catch {
      }
    }
  }
  return out;
}
var stateSnapshot = {
  status: "disconnected",
  connected: false,
  qrDataUrl: null,
  pairingCode: null,
  phoneNumber: null,
  userName: null,
  lastError: null,
  updatedAt: (/* @__PURE__ */ new Date()).toISOString()
};
function touchState(patch) {
  Object.assign(stateSnapshot, patch, {
    connected: (patch.status ?? stateSnapshot.status) === "open",
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  });
}
function setInboundMessageHandler(handler) {
  inboundHandler = handler;
}
function setMessageStatusHandler(handler) {
  statusUpdateHandler = handler;
}
function setContactProfileHandler(handler) {
  contactProfileHandler = handler;
}
function setPresenceUpdateHandler(handler) {
  presenceUpdateHandler = handler;
}
function getWhatsAppSessionStatus() {
  return { ...stateSnapshot };
}
function isWhatsAppConnected() {
  return stateSnapshot.status === "open" && Boolean(sock);
}
function formatWhatsAppJid(phoneRaw) {
  const digits = String(phoneRaw || "").replace(/\D/g, "");
  return `${digits}@s.whatsapp.net`;
}
function clearAuthDirectory() {
  try {
    if (fs6.existsSync(AUTH_DIR)) {
      fs6.rmSync(AUTH_DIR, { recursive: true, force: true });
    }
  } catch {
  }
  void clearWhatsAppSessionCloudBackup();
}
function scheduleReconnect(delayMs = 2500) {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (!manualDisconnect) {
      void initWhatsAppEngine();
    }
  }, delayMs);
}
function extractPhoneFromJid(jid) {
  if (!jid) return null;
  if (jid.endsWith("@g.us") || jid.endsWith("@newsletter") || jid === "status@broadcast") {
    return null;
  }
  const base = jid.split("@")[0] || "";
  const clean = base.split(":")[0] || "";
  const digits = clean.replace(/\D/g, "");
  if (jid.endsWith("@lid")) {
    const mapped = lidToPhone.get(digits);
    if (mapped) return mapped;
    try {
      const revPath = path6.join(AUTH_DIR, `lid-mapping-${digits}_reverse.json`);
      if (fs6.existsSync(revPath)) {
        const val = JSON.parse(fs6.readFileSync(revPath, "utf8"));
        const phoneDigits = typeof val === "string" ? val.replace(/\D/g, "") : "";
        if (phoneDigits.length >= 7 && phoneDigits.length <= 15) {
          lidToPhone.set(digits, phoneDigits);
          return phoneDigits;
        }
      }
    } catch {
    }
    return null;
  }
  return digits.length >= 7 && digits.length <= 15 ? digits : null;
}
function resolvePhoneFromJid(jid, altJid, phoneNumber) {
  if (phoneNumber) {
    const pd = String(phoneNumber).replace(/\D/g, "");
    if (pd.length >= 7 && pd.length <= 15) return pd;
  }
  if (jid && jid.endsWith("@s.whatsapp.net")) {
    const d = extractPhoneFromJid(jid);
    if (d) return d;
  }
  if (altJid) {
    const d = extractPhoneFromJid(altJid);
    if (d) return d;
  }
  return extractPhoneFromJid(jid);
}
function unwrapMessageContent(rawMsg) {
  if (!rawMsg) return null;
  let m = rawMsg;
  if (m.ephemeralMessage?.message) m = m.ephemeralMessage.message;
  if (m.viewOnceMessage?.message) m = m.viewOnceMessage.message;
  if (m.viewOnceMessageV2?.message) m = m.viewOnceMessageV2.message;
  if (m.viewOnceMessageV2Extension?.message) m = m.viewOnceMessageV2Extension.message;
  if (m.documentWithCaptionMessage?.message) m = m.documentWithCaptionMessage.message;
  return m;
}
function extractTimestampIso(msg) {
  const rawTs = msg.messageTimestamp;
  if (typeof rawTs === "number" && rawTs > 0) {
    return new Date(rawTs * 1e3).toISOString();
  }
  if (rawTs && typeof rawTs === "object" && "toNumber" in rawTs && typeof rawTs.toNumber === "function") {
    const num = rawTs.toNumber();
    if (num > 0) return new Date(num * 1e3).toISOString();
  }
  if (typeof rawTs === "string" && /^\d+$/.test(rawTs)) {
    return new Date(Number(rawTs) * 1e3).toISOString();
  }
  return (/* @__PURE__ */ new Date()).toISOString();
}
function extensionFromMime(mime, fallback = ".bin") {
  const clean = (mime || "").split(";")[0].trim().toLowerCase();
  const map = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "video/mp4": ".mp4",
    "video/3gpp": ".3gp",
    "audio/ogg": ".ogg",
    "audio/mpeg": ".mp3",
    "audio/mp4": ".m4a",
    "audio/aac": ".aac",
    "application/pdf": ".pdf",
    "application/msword": ".doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.ms-excel": ".xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "application/zip": ".zip",
    "text/plain": ".txt"
  };
  return map[clean] || fallback;
}
function mapBaileysAckStatus(statusNum) {
  if (statusNum === void 0 || statusNum === null) return null;
  if (statusNum === 0) return "failed";
  if (statusNum === 1) return "queued";
  if (statusNum === 2) return "sent";
  if (statusNum === 3) return "delivered";
  if (statusNum >= 4) return "read";
  return null;
}
async function processRawBaileysMessage(msg, isHistorySync) {
  if (!inboundHandler || !msg.message) return;
  const remoteJid = msg.key.remoteJid || "";
  if (!remoteJid || remoteJid === "status@broadcast" || remoteJid.endsWith("@g.us") || remoteJid.endsWith("@newsletter")) {
    return;
  }
  const altJid = msg.key.remoteJidAlt;
  const peerDigits = resolvePhoneFromJid(remoteJid, altJid);
  if (!peerDigits) return;
  recordWaKnownPeer(peerDigits, {
    whatsappName: !msg.key.fromMe ? msg.pushName || void 0 : void 0,
    hasChat: true,
    hasMessages: true
  });
  const m = unwrapMessageContent(msg.message);
  if (!m) return;
  if (m.protocolMessage || m.senderKeyDistributionMessage) {
    if (!m.conversation && !m.extendedTextMessage && !m.imageMessage && !m.videoMessage && !m.audioMessage && !m.documentMessage) {
      return;
    }
  }
  const fromMe = Boolean(msg.key.fromMe);
  const messageType = m.audioMessage ? "audio" : m.imageMessage ? "image" : m.videoMessage ? "video" : m.documentMessage ? "document" : "text";
  let textBody = m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.videoMessage?.caption || m.documentMessage?.caption || m.buttonsResponseMessage?.selectedDisplayText || m.listResponseMessage?.title || "";
  if (!textBody.trim()) {
    if (m.audioMessage) textBody = "[Voice Message]";
    else if (m.imageMessage) textBody = "[Image]";
    else if (m.videoMessage) textBody = "[Video]";
    else if (m.documentMessage) {
      textBody = `[Document: ${m.documentMessage.fileName || "File"}]`;
    } else if (m.stickerMessage) {
      textBody = "[Sticker]";
    } else if (m.locationMessage) {
      textBody = "[Location Shared]";
    } else if (m.contactMessage) {
      textBody = `[Contact: ${m.contactMessage.displayName || "Shared Contact"}]`;
    } else {
      return;
    }
  }
  let mediaUrl = null;
  if (messageType !== "text" && !isHistorySync) {
    try {
      const buffer = await downloadMediaMessage(
        msg,
        "buffer",
        {},
        { logger: silentLogger, reuploadRequest: sock ? sock.updateMediaMessage : async (x) => x }
      );
      if (buffer && buffer.length > 0) {
        if (!fs6.existsSync(UPLOADS_DIR)) fs6.mkdirSync(UPLOADS_DIR, { recursive: true });
        const mime = m.imageMessage?.mimetype || m.videoMessage?.mimetype || m.audioMessage?.mimetype || m.documentMessage?.mimetype || "";
        const origDocName = m.documentMessage?.fileName || "";
        const ext = origDocName ? path6.extname(origDocName).replace(/[^a-zA-Z0-9.]/g, "") || extensionFromMime(mime) : extensionFromMime(mime);
        const savedName = `in_${Date.now()}_${crypto4.randomBytes(4).toString("hex")}${ext}`;
        fs6.writeFileSync(path6.join(UPLOADS_DIR, savedName), buffer);
        mediaUrl = `/api/uploads/${savedName}`;
      }
    } catch {
    }
  }
  if (!fromMe && msg.key.id) {
    const existing = unreadInboundKeys.get(peerDigits) || [];
    if (!existing.some((k) => k.id === msg.key.id)) {
      existing.push(msg.key);
      if (existing.length > 30) existing.shift();
      unreadInboundKeys.set(peerDigits, existing);
    }
  }
  if (!isHistorySync) {
    void maybeAutoSyncContactProfile(`+${peerDigits}`, !fromMe ? msg.pushName || void 0 : void 0);
  }
  try {
    await inboundHandler({
      metaMessageId: msg.key.id || `wa_${Date.now()}_${crypto4.randomBytes(3).toString("hex")}`,
      fromPhoneRaw: peerDigits,
      profileName: !fromMe ? msg.pushName || void 0 : void 0,
      messageType,
      textBody: textBody.trim(),
      mediaUrl,
      fromMe,
      isHistorySync,
      timestampIso: extractTimestampIso(msg)
    });
  } catch {
  }
}
async function maybeAutoSyncContactProfile(phoneE164, pushName) {
  const digits = phoneE164.replace(/\D/g, "");
  if (!digits) return;
  const lastFetched = profileFetchTimestamps.get(digits) || 0;
  if (pushName && contactProfileHandler) {
    void contactProfileHandler({ phoneE164: `+${digits}`, whatsappName: pushName }).catch(() => {
    });
  }
  if (Date.now() - lastFetched < 3 * 60 * 60 * 1e3) return;
  profileFetchTimestamps.set(digits, Date.now());
  await fetchWhatsAppContactProfile(`+${digits}`, pushName);
}
async function fetchWhatsAppContactProfile(phoneE164, knownName) {
  const digits = String(phoneE164 || "").replace(/\D/g, "");
  if (!digits) return { ok: false, avatarUrl: null, about: null, whatsappName: knownName || null };
  const normalizedPhone = `+${digits}`;
  if (!sock || stateSnapshot.status !== "open") {
    return { ok: false, avatarUrl: null, about: null, whatsappName: knownName || null };
  }
  const jid = `${digits}@s.whatsapp.net`;
  let avatarUrl = null;
  let about = null;
  try {
    let remoteDpUrl;
    try {
      remoteDpUrl = await sock.profilePictureUrl(jid, "image");
    } catch {
      try {
        remoteDpUrl = await sock.profilePictureUrl(jid, "preview");
      } catch {
        remoteDpUrl = void 0;
      }
    }
    if (remoteDpUrl) {
      try {
        const resp = await fetch(remoteDpUrl, { signal: AbortSignal.timeout(8e3) });
        if (resp.ok) {
          const buf = Buffer.from(await resp.arrayBuffer());
          if (buf.length > 0) {
            if (!fs6.existsSync(UPLOADS_DIR)) fs6.mkdirSync(UPLOADS_DIR, { recursive: true });
            const dpFile = `dp_${digits}.jpg`;
            fs6.writeFileSync(path6.join(UPLOADS_DIR, dpFile), buf);
            avatarUrl = `/api/uploads/${dpFile}?v=${Date.now()}`;
          }
        }
      } catch {
        avatarUrl = remoteDpUrl;
      }
    }
  } catch {
  }
  try {
    const statusRes = await sock.fetchStatus(jid);
    if (Array.isArray(statusRes) && statusRes.length > 0) {
      const first = statusRes[0];
      if (typeof first?.status === "string") {
        about = first.status;
      } else if (first?.status && typeof first.status === "object" && typeof first.status.status === "string") {
        about = first.status.status;
      }
    } else if (statusRes && typeof statusRes === "object" && "status" in statusRes) {
      const s = statusRes.status;
      if (typeof s === "string") about = s;
    }
  } catch {
  }
  profileFetchTimestamps.set(digits, Date.now());
  if (contactProfileHandler) {
    await contactProfileHandler({
      phoneE164: normalizedPhone,
      ...knownName ? { whatsappName: knownName } : {},
      ...avatarUrl !== null ? { avatarUrl } : {},
      ...about !== null ? { about } : {}
    }).catch(() => {
    });
  }
  return {
    ok: true,
    avatarUrl,
    about,
    whatsappName: knownName || null
  };
}
async function markWhatsAppChatRead(phoneE164) {
  if (!sock || stateSnapshot.status !== "open") return false;
  const digits = String(phoneE164 || "").replace(/\D/g, "");
  if (!digits) return false;
  const keys = unreadInboundKeys.get(digits);
  if (!keys || keys.length === 0) return false;
  try {
    await sock.readMessages(keys);
    unreadInboundKeys.delete(digits);
    return true;
  } catch {
    return false;
  }
}
async function subscribeToContactPresence(phoneE164) {
  if (!sock || stateSnapshot.status !== "open") return;
  const jid = formatWhatsAppJid(phoneE164);
  if (!jid.replace("@s.whatsapp.net", "")) return;
  try {
    await sock.presenceSubscribe(jid);
  } catch {
  }
}
async function sendWhatsAppTyping(phoneE164, composing) {
  if (!sock || stateSnapshot.status !== "open") return;
  const jid = formatWhatsAppJid(phoneE164);
  if (!jid.replace("@s.whatsapp.net", "")) return;
  try {
    await sock.sendPresenceUpdate(composing ? "composing" : "paused", jid);
  } catch {
  }
}
async function initWhatsAppEngine() {
  if (initializing) return getWhatsAppSessionStatus();
  initializing = true;
  manualDisconnect = false;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  try {
    touchState({ status: "connecting", lastError: null });
    const restored = await restoreWhatsAppSessionFromCloud(AUTH_DIR, WA_PEERS_FILE);
    if (restored.restored) {
      loadWaKnownPeers();
    }
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    let version;
    try {
      const latest = await fetchLatestBaileysVersion();
      version = latest.version;
    } catch {
    }
    const socket = makeWASocket({
      ...version ? { version } : {},
      auth: state,
      browser: Browsers.ubuntu("Chrome"),
      logger: silentLogger,
      printQRInTerminal: false,
      markOnlineOnConnect: true,
      syncFullHistory: true
    });
    sock = socket;
    socket.ev.on("creds.update", async () => {
      await saveCreds();
      scheduleWhatsAppSessionCloudBackup(AUTH_DIR, WA_PEERS_FILE);
    });
    socket.ev.on("connection.update", async (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        try {
          const dataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 2 });
          touchState({
            status: "qr",
            qrDataUrl: dataUrl,
            lastError: null
          });
        } catch (err) {
          touchState({
            lastError: err instanceof Error ? err.message : "Failed to render QR code."
          });
        }
      }
      if (connection === "open") {
        const userDigits = extractPhoneFromJid(socket.user?.id);
        touchState({
          status: "open",
          qrDataUrl: null,
          pairingCode: null,
          phoneNumber: userDigits ? `+${userDigits}` : null,
          userName: socket.user?.name || "WhatsApp Linked Device",
          lastError: null
        });
        syncWaKnownPeersFromAuthDir(true);
        scheduleWhatsAppSessionCloudBackup(AUTH_DIR, WA_PEERS_FILE);
      }
      if (connection === "close") {
        const errObj = lastDisconnect?.error;
        const statusCode = errObj?.output?.statusCode;
        const isLoggedOut = statusCode === DisconnectReason.loggedOut || statusCode === 401;
        sock = null;
        if (manualDisconnect) {
          touchState({
            status: "disconnected",
            qrDataUrl: null,
            pairingCode: null,
            phoneNumber: null,
            userName: null
          });
          return;
        }
        if (isLoggedOut) {
          clearAuthDirectory();
          touchState({
            status: "connecting",
            qrDataUrl: null,
            pairingCode: null,
            phoneNumber: null,
            userName: null,
            lastError: "WhatsApp session logged out (401). Generating fresh QR code..."
          });
          scheduleReconnect(1200);
        } else {
          touchState({
            status: "connecting",
            lastError: errObj?.message || `Connection closed (${statusCode ?? "network"}). Reconnecting...`
          });
          scheduleReconnect(3e3);
        }
      }
    });
    socket.ev.on("messages.upsert", async ({ messages, type }) => {
      if (!inboundHandler) return;
      const isHistorySync = type !== "notify";
      for (const msg of messages) {
        await processRawBaileysMessage(msg, isHistorySync);
      }
    });
    socket.ev.on("messaging-history.set", async ({ contacts, chats, messages }) => {
      if (Array.isArray(contacts)) {
        for (const c of contacts) {
          const cExtra = c;
          const digits = resolvePhoneFromJid(cExtra.id, cExtra.jid, cExtra.phoneNumber);
          const name = cExtra.name || cExtra.notify || cExtra.verifiedName;
          if (digits) {
            recordWaKnownPeer(digits, { whatsappName: name || void 0, inContacts: true });
          }
          if (contactProfileHandler && digits && name) {
            void contactProfileHandler({
              phoneE164: `+${digits}`,
              whatsappName: name
            }).catch(() => {
            });
          }
        }
      }
      if (Array.isArray(chats)) {
        for (const ch of chats) {
          if (ch.id && !ch.id.endsWith("@g.us") && !ch.id.endsWith("@newsletter")) {
            const chExtra = ch;
            const digits = resolvePhoneFromJid(chExtra.id, chExtra.pnJid);
            if (digits) {
              recordWaKnownPeer(digits, {
                whatsappName: chExtra.name || void 0,
                hasChat: true
              });
            }
          }
        }
      }
      if (Array.isArray(messages) && messages.length > 0) {
        for (const m of messages) {
          const rJid = m.key?.remoteJid || "";
          if (!rJid || rJid === "status@broadcast" || rJid.endsWith("@g.us") || rJid.endsWith("@newsletter")) continue;
          const altJid = m.key.remoteJidAlt;
          const d = resolvePhoneFromJid(rJid, altJid);
          if (d) {
            recordWaKnownPeer(d, {
              whatsappName: !m.key?.fromMe ? m.pushName || void 0 : void 0,
              hasChat: true,
              hasMessages: true
            });
          }
        }
      }
      if (inboundHandler && Array.isArray(messages) && messages.length > 0) {
        const cutoffMs = Date.now() - 14 * 24 * 60 * 60 * 1e3;
        const recent = messages.filter((m) => {
          const iso = extractTimestampIso(m);
          return new Date(iso).getTime() >= cutoffMs;
        }).sort((a, b) => extractTimestampIso(a).localeCompare(extractTimestampIso(b))).slice(-150);
        for (const msg of recent) {
          await processRawBaileysMessage(msg, true);
        }
      }
    });
    socket.ev.on("messages.update", async (updates) => {
      if (!statusUpdateHandler) return;
      for (const item of updates) {
        const msgId = item.key?.id;
        const mapped = mapBaileysAckStatus(item.update?.status);
        if (msgId && mapped) {
          await statusUpdateHandler(msgId, mapped).catch(() => {
          });
        }
      }
    });
    socket.ev.on("message-receipt.update", async (receipts) => {
      if (!statusUpdateHandler) return;
      for (const item of receipts) {
        const msgId = item.key?.id;
        if (!msgId) continue;
        const rec = item.receipt;
        const mapped = rec?.readTimestamp || rec?.playedTimestamp ? "read" : rec?.receiptTimestamp ? "delivered" : null;
        if (mapped) {
          await statusUpdateHandler(msgId, mapped).catch(() => {
          });
        }
      }
    });
    const syncContactsList = (list) => {
      for (const c of list) {
        const digits = resolvePhoneFromJid(c.id, c.jid, c.phoneNumber);
        const name = c.name || c.notify || c.verifiedName;
        if (digits) {
          recordWaKnownPeer(digits, { whatsappName: name || void 0, inContacts: true });
        }
        if (contactProfileHandler && digits && name) {
          void contactProfileHandler({
            phoneE164: `+${digits}`,
            whatsappName: name
          }).catch(() => {
          });
        }
      }
    };
    socket.ev.on("contacts.upsert", syncContactsList);
    socket.ev.on("contacts.update", syncContactsList);
    socket.ev.on("chats.upsert", (chats) => {
      for (const ch of chats || []) {
        if (ch.id && !ch.id.endsWith("@g.us") && !ch.id.endsWith("@newsletter")) {
          const chExtra = ch;
          const digits = resolvePhoneFromJid(chExtra.id, chExtra.pnJid);
          if (digits) {
            recordWaKnownPeer(digits, {
              whatsappName: chExtra.name || void 0,
              hasChat: true
            });
          }
        }
      }
    });
    socket.ev.on("presence.update", ({ id, presences }) => {
      if (!presenceUpdateHandler || !presences) return;
      const digits = extractPhoneFromJid(id);
      if (!digits) return;
      const firstEntry = Object.values(presences)[0];
      if (!firstEntry) return;
      const raw = firstEntry.lastKnownPresence;
      const status = raw === "composing" ? "composing" : raw === "recording" ? "recording" : raw === "available" ? "available" : "unavailable";
      const lastSeenAt = typeof firstEntry.lastSeen === "number" && firstEntry.lastSeen > 0 ? new Date(firstEntry.lastSeen * 1e3).toISOString() : null;
      presenceUpdateHandler({
        phoneE164: `+${digits}`,
        status,
        lastSeenAt
      });
    });
  } catch (err) {
    touchState({
      status: "disconnected",
      lastError: err instanceof Error ? err.message : "Failed to initialize WhatsApp socket."
    });
  } finally {
    initializing = false;
  }
  return getWhatsAppSessionStatus();
}
async function resetWhatsAppSession() {
  manualDisconnect = false;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (sock) {
    try {
      sock.end(new Error("Session reset requested"));
    } catch {
    }
    sock = null;
  }
  clearAuthDirectory();
  touchState({
    status: "connecting",
    qrDataUrl: null,
    pairingCode: null,
    phoneNumber: null,
    userName: null,
    lastError: null
  });
  return initWhatsAppEngine();
}
async function disconnectWhatsAppSession() {
  manualDisconnect = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (sock) {
    try {
      if (stateSnapshot.status === "open") {
        await sock.logout();
      } else {
        sock.end(new Error("Disconnected by admin"));
      }
    } catch {
    }
    sock = null;
  }
  clearAuthDirectory();
  touchState({
    status: "disconnected",
    qrDataUrl: null,
    pairingCode: null,
    phoneNumber: null,
    userName: null,
    lastError: null
  });
  return getWhatsAppSessionStatus();
}
async function requestWhatsAppPairingCode(phoneRaw) {
  const digits = String(phoneRaw || "").replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) {
    return {
      ok: false,
      error: 'Enter a valid international phone number without "+" (e.g., 923001234567).'
    };
  }
  if (stateSnapshot.status === "open") {
    return {
      ok: false,
      error: "WhatsApp is already linked. Click Reset QR / Unlink first to pair a different number."
    };
  }
  try {
    if (!sock) {
      await resetWhatsAppSession();
      await new Promise((r) => setTimeout(r, 1500));
    }
    if (!sock) {
      return { ok: false, error: "WhatsApp socket is not ready yet. Please try again." };
    }
    const rawCode = await sock.requestPairingCode(digits);
    const formatted = rawCode && rawCode.length === 8 ? `${rawCode.slice(0, 4)}-${rawCode.slice(4)}` : rawCode;
    touchState({ pairingCode: formatted, lastError: null });
    return { ok: true, pairingCode: formatted };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to request pairing code.";
    touchState({ lastError: message });
    return { ok: false, error: message };
  }
}
async function sendWhatsAppTextMessage(params) {
  if (!sock || stateSnapshot.status !== "open") {
    return {
      ok: false,
      error: "WhatsApp device is not linked. Scan the QR code or enter the pairing code in WhatsApp Link."
    };
  }
  const jid = formatWhatsAppJid(params.toE164);
  if (!jid.replace("@s.whatsapp.net", "")) {
    return { ok: false, error: "Invalid recipient phone number." };
  }
  try {
    const sent = await sock.sendMessage(jid, { text: params.body });
    return {
      ok: true,
      meta_message_id: sent?.key?.id || `wa_${Date.now()}`
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Failed to send WhatsApp text message."
    };
  }
}
async function sendWhatsAppAudioMessage(params) {
  if (!sock || stateSnapshot.status !== "open") {
    return {
      ok: false,
      error: "WhatsApp device is not linked. Scan the QR code in WhatsApp Link first."
    };
  }
  const jid = formatWhatsAppJid(params.toE164);
  if (!jid.replace("@s.whatsapp.net", "")) {
    return { ok: false, error: "Invalid recipient phone number." };
  }
  try {
    const sent = await sock.sendMessage(jid, {
      audio: params.buffer,
      mimetype: params.mimetype || "audio/mp4",
      ptt: params.ptt ?? true
    });
    return {
      ok: true,
      meta_message_id: sent?.key?.id || `wa_audio_${Date.now()}`
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Failed to send WhatsApp voice note."
    };
  }
}
async function sendWhatsAppMediaMessage(params) {
  if (!sock || stateSnapshot.status !== "open") {
    return {
      ok: false,
      error: "WhatsApp device is not linked. Scan the QR code in WhatsApp Link first."
    };
  }
  const jid = formatWhatsAppJid(params.toE164);
  if (!jid.replace("@s.whatsapp.net", "")) {
    return { ok: false, error: "Invalid recipient phone number." };
  }
  try {
    let sent;
    if (params.mediaType === "image") {
      sent = await sock.sendMessage(jid, {
        image: params.buffer,
        mimetype: params.mimetype || "image/jpeg",
        caption: params.caption || void 0
      });
    } else if (params.mediaType === "video") {
      sent = await sock.sendMessage(jid, {
        video: params.buffer,
        mimetype: params.mimetype || "video/mp4",
        caption: params.caption || void 0
      });
    } else if (params.mediaType === "audio") {
      sent = await sock.sendMessage(jid, {
        audio: params.buffer,
        mimetype: params.mimetype || "audio/mpeg",
        ptt: true
      });
    } else {
      sent = await sock.sendMessage(jid, {
        document: params.buffer,
        mimetype: params.mimetype || "application/octet-stream",
        fileName: params.fileName || "document",
        caption: params.caption || void 0
      });
    }
    return {
      ok: true,
      meta_message_id: sent?.key?.id || `wa_media_${Date.now()}`
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : `Failed to send WhatsApp ${params.mediaType}.`
    };
  }
}

// server/workflowEngine.ts
import crypto5 from "node:crypto";
import fs7 from "node:fs";
import path7 from "node:path";
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function interpolateTemplate(template, vars) {
  return String(template || "").replace(/\{\{\s*name\s*\}\}/gi, vars.name || "there").replace(/\{\{\s*phone\s*\}\}/gi, vars.phone || "").replace(/\{\{\s*service\s*\}\}/gi, vars.service || "digital solutions").replace(/\{\{\s*category\s*\}\}/gi, vars.service || "digital solutions").replace(/\{\{\s*company\s*\}\}/gi, vars.company || "").replace(/\{\{\s*notes\s*\}\}/gi, vars.notes || "").replace(/\{\{\s*message\s*\}\}/gi, vars.message || "");
}
function resolveMediaBuffer(media) {
  const candidates = [
    media.storage_path,
    media.storage_path ? path7.join(UPLOADS_DIR, path7.basename(media.storage_path)) : "",
    media.file_name ? path7.join(UPLOADS_DIR, media.file_name) : ""
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs7.existsSync(p)) {
      return fs7.readFileSync(p);
    }
  }
  return null;
}
function detectMediaKind(mimeType) {
  const m = String(mimeType || "").toLowerCase();
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  return "document";
}
function matchesKeywords(text, keywords = [], mode = "any") {
  const cleanKeywords = keywords.map((k) => k.trim()).filter(Boolean);
  if (cleanKeywords.length === 0) return { matched: true };
  const lower = text.toLowerCase();
  if (mode === "exact") {
    const hit2 = cleanKeywords.find((k) => lower.trim() === k.toLowerCase());
    return { matched: Boolean(hit2), matchedTerm: hit2 };
  }
  if (mode === "all") {
    const allHit = cleanKeywords.every((k) => lower.includes(k.toLowerCase()));
    return { matched: allHit, matchedTerm: allHit ? cleanKeywords.join(", ") : void 0 };
  }
  if (mode === "regex") {
    for (const pattern of cleanKeywords) {
      try {
        const re = new RegExp(pattern, "i");
        if (re.test(text)) return { matched: true, matchedTerm: pattern };
      } catch {
      }
    }
    return { matched: false };
  }
  const hit = cleanKeywords.find((k) => lower.includes(k.toLowerCase()));
  return { matched: Boolean(hit), matchedTerm: hit };
}
async function executeSingleWorkflow(params) {
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();
  const { workflow, contact, incomingText, triggerSource, dryRun = false } = params;
  if (!dryRun && triggerSource !== "whatsapp_inbound" && getWhatsAppPeerInfo(contact.phone_e164).in_wa_account) {
    const blockedRun = {
      id: `run_${crypto5.randomBytes(6).toString("hex")}`,
      workflow_id: workflow.id,
      workflow_name: workflow.name,
      trigger_source: triggerSource,
      contact_name: contact.full_name,
      contact_phone: contact.phone_e164,
      input_message: incomingText || `[${triggerSource}]`,
      status: "stopped_condition",
      replied_text: null,
      steps: [
        {
          node_id: "wa_existing_guard",
          node_label: "Existing WhatsApp Protection",
          node_type: workflow.nodes[0]?.type || "trigger_new_contact",
          status: "skipped",
          detail: "Blocked: Contact is already on your WhatsApp account \u2014 automated message prevented.",
          duration_ms: 0
        }
      ],
      started_at: startedAt,
      duration_ms: Date.now() - startedMs
    };
    automationStore.recordWorkflowRun(blockedRun);
    return { run: blockedRun, matched: false, repliedText: null };
  }
  let conversation = params.conversation;
  if (!dryRun && !conversation && contact.id && contact.id !== "sim_contact") {
    conversation = await crmStore.ensureConversation(contact.id);
  }
  const steps = [];
  let repliedText = null;
  let stopped = false;
  let failed = false;
  const vars = {
    name: contact.full_name,
    phone: contact.phone_e164,
    service: contact.service_interest || "Website / App Development",
    company: contact.company || "",
    notes: contact.notes || "",
    message: incomingText
  };
  for (const node of workflow.nodes) {
    const nodeStart = Date.now();
    try {
      const outcome = await runNode({
        node,
        contact,
        conversation,
        incomingText,
        triggerSource,
        vars,
        dryRun
      });
      steps.push({
        node_id: node.id,
        node_label: node.label,
        node_type: node.type,
        status: outcome.passed ? "passed" : "skipped",
        detail: outcome.detail,
        duration_ms: Date.now() - nodeStart
      });
      if (outcome.repliedText) {
        repliedText = outcome.repliedText;
      }
      if (!outcome.passed) {
        stopped = true;
        break;
      }
    } catch (err) {
      failed = true;
      steps.push({
        node_id: node.id,
        node_label: node.label,
        node_type: node.type,
        status: "failed",
        detail: err instanceof Error ? err.message : "Node execution failed",
        duration_ms: Date.now() - nodeStart
      });
      break;
    }
  }
  const run = {
    id: `run_${crypto5.randomBytes(6).toString("hex")}`,
    workflow_id: workflow.id,
    workflow_name: workflow.name,
    trigger_source: triggerSource,
    contact_name: contact.full_name,
    contact_phone: contact.phone_e164,
    input_message: incomingText || `[${triggerSource}]`,
    status: failed ? "failed" : stopped ? "stopped_condition" : "completed",
    replied_text: repliedText,
    steps,
    started_at: startedAt,
    duration_ms: Date.now() - startedMs
  };
  automationStore.recordWorkflowRun(run);
  if (!dryRun && !stopped && !failed) {
    await crmStore.logActivity({
      actor_name: "Workflow Engine",
      action: `Executed workflow "${workflow.name}" for ${contact.full_name} (${triggerSource})`,
      entity_type: "workflow",
      entity_id: workflow.id,
      severity: "success",
      details: { replied: Boolean(repliedText), steps: steps.length, trigger: triggerSource }
    });
  }
  return {
    run,
    matched: !stopped && !failed,
    repliedText
  };
}
async function runNode(ctx) {
  const { node, contact, conversation, incomingText, triggerSource, vars, dryRun } = ctx;
  const cfg = node.config || {};
  switch (node.type) {
    case "trigger_whatsapp_message":
      return {
        passed: Boolean(incomingText.trim()),
        detail: `Triggered on inbound message (${incomingText.slice(0, 60)}${incomingText.length > 60 ? "..." : ""})`
      };
    case "trigger_keyword":
    case "condition_keyword": {
      const res = matchesKeywords(incomingText, cfg.keywords, cfg.match_mode || "any");
      return {
        passed: res.matched,
        detail: res.matched ? `Matched keyword "${res.matchedTerm || "any"}"` : `No keyword matched (${(cfg.keywords || []).join(", ")})`
      };
    }
    case "trigger_new_contact": {
      const srcFilter = cfg.source_filter || "any";
      if (srcFilter !== "any" && triggerSource !== "test_simulator" && triggerSource !== "bulk_run" && triggerSource !== "ai_commander") {
        if (srcFilter === "import" && triggerSource !== "contact_import" && contact.source !== "import") {
          return { passed: false, detail: `Skipped: source "${contact.source}" is not import` };
        }
        if (srcFilter === "manual" && triggerSource !== "contact_added" && contact.source !== "manual") {
          return { passed: false, detail: `Skipped: source "${contact.source}" is not manual` };
        }
        if (srcFilter === "whatsapp" && triggerSource !== "whatsapp_inbound") {
          return { passed: false, detail: `Skipped: trigger "${triggerSource}" is not WhatsApp inbound` };
        }
      }
      const catFilter = String(cfg.category_filter || "").trim().toLowerCase();
      if (catFilter && !contact.service_interest.toLowerCase().includes(catFilter)) {
        return {
          passed: false,
          detail: `Skipped: category "${contact.service_interest}" does not match "${cfg.category_filter}"`
        };
      }
      return {
        passed: true,
        detail: `New contact trigger matched for ${contact.full_name} (${contact.service_interest})`
      };
    }
    case "condition_service": {
      const expected = (cfg.service_match || "").trim().toLowerCase();
      if (!expected) return { passed: true, detail: "No category/service filter set; continuing" };
      const hit = contact.service_interest.toLowerCase().includes(expected) || incomingText.toLowerCase().includes(expected);
      return {
        passed: hit,
        detail: hit ? `Category/Service matches "${cfg.service_match}"` : `Category "${contact.service_interest}" did not match "${cfg.service_match}"`
      };
    }
    case "condition_consent": {
      const required = cfg.required_consent || "opted_in";
      const ok = contact.consent_status === required;
      return {
        passed: ok,
        detail: ok ? `Consent verified (${contact.consent_status})` : `Stopped: consent is "${contact.consent_status}" (required "${required}")`
      };
    }
    case "condition_has_email": {
      const field = cfg.require_field || "either";
      const hasEmail = Boolean(contact.email?.trim());
      const hasCompany = Boolean(contact.company?.trim());
      const ok = field === "email" ? hasEmail : field === "company" ? hasCompany : hasEmail || hasCompany;
      return {
        passed: ok,
        detail: ok ? `Verified contact has ${field} info` : `Stopped: contact missing ${field} info`
      };
    }
    case "action_delay": {
      const baseSec = Math.min(60, Math.max(1, Number(cfg.delay_seconds || 5)));
      const jitter = cfg.random_jitter ? Math.floor(Math.random() * 4) : 0;
      const totalSec = baseSec + jitter;
      if (dryRun) {
        return {
          passed: true,
          detail: `[Simulated] Wait ${totalSec}s${cfg.random_jitter ? " (with human jitter)" : ""}`
        };
      }
      await sleep(totalSec * 1e3);
      return {
        passed: true,
        detail: `Waited ${totalSec}s before next action`
      };
    }
    case "action_classify_contact": {
      if (!dryRun) {
        await crmStore.updateContact(contact.id, {
          ...cfg.lead_classification ? { lead_classification: cfg.lead_classification } : {},
          ...cfg.service_interest ? { service_interest: cfg.service_interest } : {},
          ...cfg.lead_status ? { lead_status: cfg.lead_status } : {}
        });
      }
      if (cfg.service_interest) {
        vars.service = cfg.service_interest;
      }
      return {
        passed: true,
        detail: `${dryRun ? "[Simulated] " : ""}Updated contact -> ${cfg.lead_classification || contact.lead_classification} (${cfg.service_interest || contact.service_interest})`
      };
    }
    case "action_add_note": {
      const noteText = interpolateTemplate(cfg.note_text || "Auto-tagged by workflow", vars).trim();
      if (!dryRun && noteText) {
        const merged = [contact.notes, noteText].filter(Boolean).join(" | ");
        await crmStore.updateContact(contact.id, { notes: merged });
        contact.notes = merged;
        vars.notes = merged;
      }
      return {
        passed: true,
        detail: `${dryRun ? "[Simulated] " : ""}Added note: "${noteText.slice(0, 80)}"`
      };
    }
    case "action_toggle_ai": {
      const enableAi = cfg.ai_enabled !== false;
      if (!dryRun) {
        await crmStore.updateContact(contact.id, { ai_paused: !enableAi });
        if (conversation) {
          await crmStore.updateConversation(conversation.id, { ai_enabled: enableAi });
        }
      }
      return {
        passed: true,
        detail: `${dryRun ? "[Simulated] " : ""}${enableAi ? "Enabled" : "Paused"} AI auto-reply on chat`
      };
    }
    case "action_create_deal": {
      const title = interpolateTemplate(
        cfg.deal_title_template || "{{name}} \u2014 {{service}}",
        vars
      );
      const value = Number(cfg.deal_value || 0);
      const currency = cfg.deal_currency || "PKR";
      const stage = cfg.deal_stage || "qualified";
      if (!dryRun) {
        const existing = automationStore.getDeals().find(
          (d) => d.contact_phone === contact.phone_e164 && d.title.toLowerCase() === title.toLowerCase() && d.stage !== "won" && d.stage !== "lost"
        );
        if (!existing) {
          automationStore.createDeal({
            title,
            contact_id: contact.id,
            contact_name: contact.full_name,
            contact_phone: contact.phone_e164,
            company: contact.company || "",
            service_type: vars.service,
            value,
            currency,
            stage,
            expected_close_date: null,
            source: "workflow",
            notes: `Auto-created via workflow (${triggerSource})${incomingText ? `: "${incomingText.slice(0, 140)}"` : ""}`
          });
        }
      }
      return {
        passed: true,
        detail: `${dryRun ? "[Simulated] " : ""}Created deal "${title}" (${currency} ${value.toLocaleString()} \xB7 ${stage})`
      };
    }
    case "action_send_whatsapp": {
      const body = interpolateTemplate(
        cfg.message_template || "Hi {{name}}, thanks for connecting with HAXEN!",
        vars
      );
      if (dryRun) {
        return {
          passed: true,
          detail: `[Simulated Text] "${body}"`,
          repliedText: body
        };
      }
      if (isWhatsAppConnected()) {
        await sendWhatsAppTyping(contact.phone_e164, true).catch(() => {
        });
        await sleep(700);
        const sendRes = await sendWhatsAppTextMessage({
          toE164: contact.phone_e164,
          body
        });
        await sendWhatsAppTyping(contact.phone_e164, false).catch(() => {
        });
        if (conversation) {
          await crmStore.addMessage({
            conversation_id: conversation.id,
            contact_id: contact.id,
            campaign_id: null,
            meta_message_id: sendRes.meta_message_id || null,
            direction: "outbound",
            sender_type: "ai_agent",
            message_type: "text",
            body,
            media_file_id: null,
            media_url: null,
            meta_media_id: null,
            delivery_status: sendRes.ok ? "sent" : "failed",
            error_reason: sendRes.error || null,
            classification: null,
            ai_model_used: "workflow-engine"
          });
        }
        return {
          passed: true,
          detail: sendRes.ok ? "Sent WhatsApp text message via linked device" : `WhatsApp send failed (${sendRes.error || "error"}) \u2014 logged in inbox`,
          repliedText: body
        };
      }
      if (conversation) {
        await crmStore.addMessage({
          conversation_id: conversation.id,
          contact_id: contact.id,
          campaign_id: null,
          meta_message_id: null,
          direction: "outbound",
          sender_type: "ai_agent",
          message_type: "text",
          body,
          media_file_id: null,
          media_url: null,
          meta_media_id: null,
          delivery_status: "queued",
          error_reason: "WhatsApp device not linked yet",
          classification: null,
          ai_model_used: "workflow-engine"
        });
      }
      return {
        passed: true,
        detail: "Queued message in inbox (link WhatsApp QR code to dispatch live)",
        repliedText: body
      };
    }
    case "action_send_voice": {
      const mediaId = String(cfg.media_file_id || "").trim();
      let media;
      if (mediaId) {
        media = await crmStore.getMediaFileById(mediaId);
      } else {
        const allMedia = await crmStore.getMediaFiles();
        media = allMedia.find((m) => m.mime_type.startsWith("audio/"));
      }
      if (!media) {
        return {
          passed: false,
          detail: "No voice/audio file found in Voice & Media Library. Upload an audio file first."
        };
      }
      if (dryRun) {
        return {
          passed: true,
          detail: `[Simulated Voice Note] "${media.title || media.file_name}"`,
          repliedText: `[Voice Note: ${media.title || media.file_name}]`
        };
      }
      const buffer = resolveMediaBuffer(media);
      if (!buffer) {
        return {
          passed: false,
          detail: `Audio file "${media.file_name}" not found on disk.`
        };
      }
      if (isWhatsAppConnected()) {
        const sendRes = await sendWhatsAppAudioMessage({
          toE164: contact.phone_e164,
          buffer,
          mimetype: media.mime_type || "audio/mp4",
          ptt: cfg.as_voice_note !== false
        });
        if (conversation) {
          await crmStore.addMessage({
            conversation_id: conversation.id,
            contact_id: contact.id,
            campaign_id: null,
            meta_message_id: sendRes.meta_message_id || null,
            direction: "outbound",
            sender_type: "ai_agent",
            message_type: "audio",
            body: media.title || media.file_name,
            media_file_id: media.id,
            media_url: media.public_url,
            meta_media_id: null,
            delivery_status: sendRes.ok ? "sent" : "failed",
            error_reason: sendRes.error || null,
            classification: null,
            ai_model_used: "workflow-voice"
          });
        }
        return {
          passed: true,
          detail: sendRes.ok ? `Sent WhatsApp voice note "${media.title || media.file_name}"` : `Voice note failed (${sendRes.error || "error"})`,
          repliedText: `[Voice Note: ${media.title || media.file_name}]`
        };
      }
      return {
        passed: true,
        detail: `WhatsApp not connected \u2014 skipped live voice dispatch ("${media.title || media.file_name}")`
      };
    }
    case "action_send_media": {
      const mediaId = String(cfg.media_file_id || "").trim();
      const media = mediaId ? await crmStore.getMediaFileById(mediaId) : (await crmStore.getMediaFiles())[0];
      if (!media) {
        return {
          passed: false,
          detail: "No media file selected. Upload a file in Voice & Media Library first."
        };
      }
      const caption = interpolateTemplate(cfg.media_caption || "", vars).trim();
      const mediaType = detectMediaKind(media.mime_type);
      if (dryRun) {
        return {
          passed: true,
          detail: `[Simulated ${mediaType.toUpperCase()}] "${media.title || media.file_name}"${caption ? ` \u2014 "${caption}"` : ""}`,
          repliedText: caption || `[${mediaType}: ${media.title || media.file_name}]`
        };
      }
      const buffer = resolveMediaBuffer(media);
      if (!buffer) {
        return { passed: false, detail: `Media file "${media.file_name}" not found on disk.` };
      }
      if (isWhatsAppConnected()) {
        const sendRes = await sendWhatsAppMediaMessage({
          toE164: contact.phone_e164,
          mediaType,
          buffer,
          mimetype: media.mime_type,
          fileName: media.file_name,
          caption: caption || void 0
        });
        if (conversation) {
          await crmStore.addMessage({
            conversation_id: conversation.id,
            contact_id: contact.id,
            campaign_id: null,
            meta_message_id: sendRes.meta_message_id || null,
            direction: "outbound",
            sender_type: "ai_agent",
            message_type: mediaType,
            body: caption || media.title || media.file_name,
            media_file_id: media.id,
            media_url: media.public_url,
            meta_media_id: null,
            delivery_status: sendRes.ok ? "sent" : "failed",
            error_reason: sendRes.error || null,
            classification: null,
            ai_model_used: "workflow-media"
          });
        }
        return {
          passed: true,
          detail: sendRes.ok ? `Sent WhatsApp ${mediaType} "${media.title || media.file_name}"` : `Media send failed (${sendRes.error || "error"})`,
          repliedText: caption || `[${mediaType}: ${media.title || media.file_name}]`
        };
      }
      return {
        passed: true,
        detail: `WhatsApp not connected \u2014 skipped live ${mediaType} dispatch`
      };
    }
    case "action_ai_reply": {
      let reply = interpolateTemplate(
        cfg.fallback_message || "Hi {{name}}, thanks for connecting with HAXEN! How can we help you today?",
        vars
      );
      let usedAi = false;
      try {
        const baseSettings = await crmStore.getAIAgentSettings();
        const isOutboundIntro = !incomingText.trim() || ["contact_added", "contact_import", "bulk_run"].includes(triggerSource);
        if (isOutboundIntro) {
          const res = await generatePlainText({
            systemInstruction: `You are HAXEN Solutions Consultant writing a short, warm, personalized WhatsApp intro message.
Language: ${baseSettings.response_language || "Natural Roman Urdu & English"}.
Keep it concise (2-3 sentences max), human, polite, and non-spammy. Return ONLY the WhatsApp message text.`,
            prompt: `Contact Name: ${contact.full_name}
Category/Service: ${contact.service_interest}
Company: ${contact.company || "N/A"}
Notes: ${contact.notes || "N/A"}
Directive: ${cfg.ai_prompt || "Introduce HAXEN web/app/automation services tailored to their business category and ask if they would like a quick demo."}`
          });
          if (res.text?.trim()) {
            reply = res.text.trim();
            usedAi = true;
          }
        } else {
          const customPrompt = cfg.ai_prompt ? `${baseSettings.custom_instructions}

Workflow-Specific Directive:
${cfg.ai_prompt}` : baseSettings.custom_instructions;
          const history = conversation ? await crmStore.getMessagesForConversation(conversation.id) : [];
          const analysis = await analyzeAndReplyToCustomerMessage({
            agentSettings: { ...baseSettings, custom_instructions: customPrompt },
            contact,
            incomingText,
            history
          });
          if (analysis.reply_text?.trim()) {
            reply = analysis.reply_text.trim();
            usedAi = true;
          }
        }
      } catch {
      }
      if (dryRun) {
        return {
          passed: true,
          detail: `${usedAi ? "[AI Generated]" : "[Fallback Template]"} "${reply}"`,
          repliedText: reply
        };
      }
      if (isWhatsAppConnected()) {
        await sendWhatsAppTyping(contact.phone_e164, true).catch(() => {
        });
        await sleep(700);
        const sendRes = await sendWhatsAppTextMessage({
          toE164: contact.phone_e164,
          body: reply
        });
        await sendWhatsAppTyping(contact.phone_e164, false).catch(() => {
        });
        if (conversation) {
          await crmStore.addMessage({
            conversation_id: conversation.id,
            contact_id: contact.id,
            campaign_id: null,
            meta_message_id: sendRes.meta_message_id || null,
            direction: "outbound",
            sender_type: "ai_agent",
            message_type: "text",
            body: reply,
            media_file_id: null,
            media_url: null,
            meta_media_id: null,
            delivery_status: sendRes.ok ? "sent" : "failed",
            error_reason: sendRes.error || null,
            classification: null,
            ai_model_used: usedAi ? "ai-workflow" : "workflow-fallback"
          });
        }
      }
      return {
        passed: true,
        detail: `${usedAi ? "Sent AI personalized message" : "Sent fallback workflow message"}`,
        repliedText: reply
      };
    }
    case "action_schedule_followup": {
      const delayHours = Math.max(1, Number(cfg.delay_hours || 24));
      const msg = interpolateTemplate(
        cfg.followup_message || "Hi {{name}}, just checking in regarding {{service}}.",
        vars
      );
      if (!dryRun) {
        await crmStore.scheduleFollowUp({
          contact,
          campaign_id: null,
          attempt_number: 1,
          max_attempts: 3,
          delay_hours: delayHours,
          message_preview: msg
        });
      }
      return {
        passed: true,
        detail: `${dryRun ? "[Simulated] " : ""}Scheduled follow-up in ${delayHours}h`
      };
    }
    case "action_assign_agent": {
      const agentId = cfg.agent_id || null;
      if (!dryRun && conversation && agentId) {
        await crmStore.updateConversation(conversation.id, {
          assigned_agent_id: agentId,
          status: "pending_human"
        });
      }
      return {
        passed: true,
        detail: agentId ? `${dryRun ? "[Simulated] " : ""}Assigned conversation to agent (${agentId})` : "No agent selected; skipped assignment"
      };
    }
    case "action_http_webhook": {
      const url = (cfg.webhook_url || "").trim();
      if (!url) {
        return { passed: true, detail: "No webhook URL configured; skipped" };
      }
      if (dryRun) {
        return { passed: true, detail: `[Simulated] Would POST JSON payload to ${url}` };
      }
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new Error("Webhook URL must use http or https.");
      }
      const resp = await fetch(url, {
        method: cfg.webhook_method || "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: "haxen_crm.workflow",
          trigger_source: triggerSource,
          contact: {
            id: contact.id,
            name: contact.full_name,
            phone: contact.phone_e164,
            service_interest: vars.service,
            classification: contact.lead_classification
          },
          message: incomingText,
          timestamp: (/* @__PURE__ */ new Date()).toISOString()
        })
      });
      return {
        passed: resp.ok,
        detail: `Webhook ${cfg.webhook_method || "POST"} ${url} -> HTTP ${resp.status}`
      };
    }
    default:
      return { passed: true, detail: "Step completed" };
  }
}
async function runMatchingInboundWorkflows(params) {
  if (!params.conversation.ai_enabled || params.contact.ai_paused || params.contact.lead_classification === "Not Interested" || params.contact.lead_classification === "Opted Out" || params.contact.lead_status === "closed" || params.contact.lead_status === "opted_out") {
    return { matchedCount: 0, handledReply: false };
  }
  const activeWorkflows = automationStore.getWorkflows().filter((w) => w.is_active && w.nodes.length > 0 && w.nodes[0].type !== "trigger_new_contact");
  let matchedCount = 0;
  let handledReply = false;
  let replyText;
  for (const workflow of activeWorkflows) {
    const res = await executeSingleWorkflow({
      workflow,
      contact: params.contact,
      conversation: params.conversation,
      incomingText: params.incomingText,
      triggerSource: "whatsapp_inbound",
      dryRun: false
    });
    if (res.matched) {
      matchedCount++;
      if (res.repliedText) {
        handledReply = true;
        replyText = res.repliedText;
      }
      if (workflow.stop_on_match) {
        break;
      }
    }
  }
  return { matchedCount, handledReply, replyText };
}
function triggerNewContactWorkflows(contacts, triggerSource, staggerSeconds = 6) {
  const activeNewContactFlows = automationStore.getWorkflows().filter(
    (w) => w.is_active && Array.isArray(w.nodes) && w.nodes.length > 0 && w.nodes[0].type === "trigger_new_contact"
  );
  syncWaKnownPeersFromAuthDir(true);
  const eligibleContacts = contacts.filter(
    (c) => c.consent_status !== "opted_out" && !getWhatsAppPeerInfo(c.phone_e164).in_wa_account
  );
  if (activeNewContactFlows.length === 0 || eligibleContacts.length === 0) {
    return { workflowsFound: activeNewContactFlows.length, contactsQueued: 0 };
  }
  void (async () => {
    for (let i = 0; i < eligibleContacts.length; i++) {
      const contact = eligibleContacts[i];
      if (i > 0) {
        const delayMs = (staggerSeconds + Math.floor(Math.random() * 4)) * 1e3;
        await sleep(delayMs);
      }
      const conv = await crmStore.ensureConversation(contact.id);
      for (const wf of activeNewContactFlows) {
        try {
          const res = await executeSingleWorkflow({
            workflow: wf,
            contact,
            conversation: conv,
            incomingText: "",
            triggerSource,
            dryRun: false
          });
          if (res.matched && wf.stop_on_match) break;
        } catch (err) {
          console.error(`[Workflow NewContact] Failed "${wf.name}" for ${contact.phone_e164}:`, err);
        }
      }
    }
  })();
  return {
    workflowsFound: activeNewContactFlows.length,
    contactsQueued: eligibleContacts.length
  };
}
function runWorkflowForContacts(params) {
  syncWaKnownPeersFromAuthDir(true);
  let skippedExistingWhatsApp = 0;
  const eligible = params.contacts.filter((c) => {
    if (c.consent_status === "opted_out") return false;
    if (getWhatsAppPeerInfo(c.phone_e164).in_wa_account) {
      skippedExistingWhatsApp++;
      return false;
    }
    return true;
  });
  const stagger = Math.max(2, Math.min(60, Number(params.staggerSeconds ?? 6)));
  if (eligible.length === 0) return { queued: 0, skippedExistingWhatsApp };
  void (async () => {
    for (let i = 0; i < eligible.length; i++) {
      const contact = eligible[i];
      if (i > 0) {
        const delayMs = (stagger + Math.floor(Math.random() * 4)) * 1e3;
        await sleep(delayMs);
      }
      try {
        const conv = await crmStore.ensureConversation(contact.id);
        await executeSingleWorkflow({
          workflow: params.workflow,
          contact,
          conversation: conv,
          incomingText: "",
          triggerSource: params.triggerSource,
          dryRun: false
        });
      } catch (err) {
        console.error(`[Workflow BulkRun] Failed "${params.workflow.name}" for ${contact.phone_e164}:`, err);
      }
    }
  })();
  return { queued: eligible.length, skippedExistingWhatsApp };
}

// server/aiCommander.ts
function autoLayoutNodes(nodes) {
  return nodes.map((n, idx) => ({
    ...n,
    id: n.id || `node_${Date.now()}_${idx}`,
    position: n.position ?? { x: 80 + idx * 336, y: 170 }
  }));
}
function sanitizeWorkflowNodes(rawNodes) {
  if (!Array.isArray(rawNodes)) return [];
  const validTypes = /* @__PURE__ */ new Set([
    "trigger_whatsapp_message",
    "trigger_keyword",
    "trigger_new_contact",
    "condition_keyword",
    "condition_service",
    "condition_consent",
    "condition_has_email",
    "action_delay",
    "action_send_whatsapp",
    "action_send_voice",
    "action_send_media",
    "action_ai_reply",
    "action_classify_contact",
    "action_add_note",
    "action_toggle_ai",
    "action_create_deal",
    "action_schedule_followup",
    "action_assign_agent",
    "action_http_webhook"
  ]);
  const parsed = [];
  for (let i = 0; i < rawNodes.length; i++) {
    const item = rawNodes[i];
    const type = String(item?.type || "");
    if (!validTypes.has(type)) continue;
    const category = type.startsWith("trigger_") ? "trigger" : type.startsWith("condition_") ? "condition" : "action";
    parsed.push({
      id: typeof item.id === "string" && item.id ? item.id : `node_${Date.now()}_${i}`,
      category,
      type,
      label: typeof item.label === "string" && item.label ? item.label : type.replace(/_/g, " "),
      description: typeof item.description === "string" ? item.description : "",
      position: { x: 80 + parsed.length * 336, y: 170 },
      config: item.config && typeof item.config === "object" ? item.config : {}
    });
  }
  return autoLayoutNodes(parsed);
}
function resolveMediaBuffer2(media) {
  const candidates = [
    media.storage_path,
    media.storage_path ? path8.join(UPLOADS_DIR, path8.basename(media.storage_path)) : "",
    media.file_name ? path8.join(UPLOADS_DIR, media.file_name) : ""
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs8.existsSync(p)) return fs8.readFileSync(p);
  }
  return null;
}
function findBestContact(contacts, query) {
  const raw = String(query || "").trim();
  if (!raw) return void 0;
  const lower = raw.toLowerCase();
  const digits = raw.replace(/\D/g, "");
  const norm = normalizeSmartPhone(raw, "92");
  const exact = contacts.find(
    (c) => c.id === raw || norm.valid && c.phone_e164 === norm.e164 || digits.length >= 7 && c.phone_e164.replace(/\D/g, "").endsWith(digits.slice(-9))
  );
  if (exact) return exact;
  const exactName = contacts.find((c) => c.full_name.toLowerCase() === lower);
  if (exactName) return exactName;
  return contacts.find(
    (c) => c.full_name.toLowerCase().includes(lower) || c.company.toLowerCase().includes(lower) || lower.includes(c.full_name.toLowerCase())
  );
}
function findBestMedia(mediaFiles, query, preferAudio = false) {
  const pool = preferAudio ? mediaFiles.filter((m) => m.mime_type.startsWith("audio/")) : mediaFiles;
  const searchPool = pool.length > 0 ? pool : mediaFiles;
  if (searchPool.length === 0) return void 0;
  const q = String(query || "").trim().toLowerCase();
  if (!q) return searchPool[0];
  return searchPool.find(
    (m) => m.id === query || m.title.toLowerCase().includes(q) || m.file_name.toLowerCase().includes(q)
  ) || searchPool[0];
}
async function dispatchDirectTextToContact(contact, messageText) {
  const conv = await crmStore.ensureConversation(contact.id);
  const sendRes = await sendWhatsAppTextMessage({
    toE164: contact.phone_e164,
    body: messageText
  });
  await crmStore.addMessage({
    conversation_id: conv.id,
    contact_id: contact.id,
    campaign_id: null,
    meta_message_id: sendRes.meta_message_id || null,
    direction: "outbound",
    sender_type: "human_admin",
    message_type: "text",
    body: messageText,
    media_file_id: null,
    media_url: null,
    meta_media_id: null,
    delivery_status: sendRes.ok ? "sent" : "failed",
    error_reason: sendRes.error || null,
    classification: null,
    ai_model_used: "ai-commander"
  });
  return sendRes;
}
async function generateWorkflowWithAI(instruction) {
  const mediaFiles = await crmStore.getMediaFiles();
  const audioHint = mediaFiles.filter((m) => m.mime_type.startsWith("audio/")).slice(0, 5).map((m) => `${m.id}: ${m.title || m.file_name}`).join(", ");
  const systemInstruction = `You are HAXEN CRM's n8n-style Visual Workflow Architect.
Generate a complete, practical WhatsApp automation workflow as JSON.
Allowed node types ONLY:
- Triggers (put 1 first): trigger_whatsapp_message, trigger_keyword, trigger_new_contact
- Conditions (optional): condition_keyword, condition_service, condition_consent, condition_has_email
- Actions: action_delay, action_send_whatsapp, action_send_voice, action_send_media, action_ai_reply, action_classify_contact, action_add_note, action_toggle_ai, action_create_deal, action_schedule_followup, action_assign_agent, action_http_webhook

Available Audio/Voice files in library: ${audioHint || "none uploaded yet (leave media_file_id empty to auto-pick latest audio)"}

Config fields per type:
- trigger_new_contact: { category_filter?: string, source_filter?: "any" | "import" | "manual" | "whatsapp" }
- trigger_keyword / condition_keyword: { keywords: string[], match_mode: "any" | "all" | "exact" }
- condition_service: { service_match: string }
- condition_consent: { required_consent: "opted_in" | "pending" | "opted_out" }
- condition_has_email: { require_field: "email" | "company" | "either" }
- action_delay: { delay_seconds: number, random_jitter?: boolean }
- action_send_whatsapp: { message_template: string } (may use {{name}}, {{phone}}, {{service}}, {{category}}, {{company}}, {{notes}}, {{message}})
- action_send_voice: { media_file_id?: string, as_voice_note?: boolean }
- action_send_media: { media_file_id?: string, media_caption?: string }
- action_ai_reply: { ai_prompt: string, fallback_message: string }
- action_classify_contact: { lead_classification: "Interested" | "Wants Website" | "Wants Mobile App" | "Wants Software" | "Wants Pricing" | "Wants More Information" | "Meeting Requested" | "Needs Human Support", service_interest: string, lead_status: "new" | "contacted" | "engaged" | "qualified" | "converted" }
- action_add_note: { note_text: string }
- action_toggle_ai: { ai_enabled: boolean }
- action_create_deal: { deal_title_template: string, deal_value: number, deal_currency: "PKR" | "USD", deal_stage: "new_lead" | "qualified" | "proposal_sent" | "negotiation" }
- action_schedule_followup: { delay_hours: number, followup_message: string }
- action_http_webhook: { webhook_url: string, webhook_method: "POST" | "PUT" }

Return JSON: { "name": string, "description": string, "is_active": true, "stop_on_match": true, "nodes": [...] }.`;
  try {
    const res = await generateStructuredJSON({
      systemInstruction,
      prompt: `Build a complete n8n-style WhatsApp workflow for this request:
"${instruction}"`
    });
    const nodes = sanitizeWorkflowNodes(res.data.nodes);
    if (nodes.length === 0) {
      throw new Error("AI returned no valid workflow nodes.");
    }
    const created = automationStore.createWorkflow({
      name: res.data.name || "AI Generated Workflow",
      description: res.data.description || instruction,
      is_active: res.data.is_active ?? true,
      stop_on_match: res.data.stop_on_match ?? true,
      nodes
    });
    return { workflow: created, provider: res.provider, model: res.model };
  } catch {
    const lower = instruction.toLowerCase();
    const isNewContact = /new\s*contact|import|auto\s*outreach|bulk|voice/.test(lower);
    if (isNewContact) {
      const wantsVoice = /voice|audio|ptt/.test(lower);
      const nodes = [
        {
          id: `n_trig_${Date.now()}`,
          category: "trigger",
          type: "trigger_new_contact",
          label: "New Contact / Import",
          description: "Fires automatically whenever contacts are added or imported",
          config: { source_filter: "any", category_filter: "" }
        },
        {
          id: `n_delay_${Date.now() + 1}`,
          category: "action",
          type: "action_delay",
          label: "Smart Delay (5s)",
          description: "Human-like pacing before sending",
          config: { delay_seconds: 5, random_jitter: true }
        },
        {
          id: `n_msg_${Date.now() + 2}`,
          category: "action",
          type: "action_send_whatsapp",
          label: "Send Welcome Text",
          description: "Personalized intro message",
          config: {
            message_template: "Assalam-o-Alaikum {{name}}! Main HAXEN se baat kar raha hoon. Hum {{category}} businesses ke liye modern Websites, Apps aur WhatsApp Automation banate hain. Kya main aapko quick demo share karoon?"
          }
        }
      ];
      if (wantsVoice) {
        nodes.push({
          id: `n_voice_${Date.now() + 3}`,
          category: "action",
          type: "action_send_voice",
          label: "Send Voice Note",
          description: "Sends your uploaded voice note as WhatsApp PTT",
          config: { media_file_id: mediaFiles.find((m) => m.mime_type.startsWith("audio/"))?.id || "", as_voice_note: true }
        });
      }
      const created2 = automationStore.createWorkflow({
        name: wantsVoice ? "New Import Auto Text + Voice Outreach" : "New Contact Auto Welcome Flow",
        description: instruction,
        is_active: true,
        stop_on_match: false,
        nodes: autoLayoutNodes(nodes)
      });
      return { workflow: created2, provider: "local-architect", model: "deterministic-fallback" };
    }
    const isMobile = /mobile|android|ios|flutter|app/.test(lower) && !/web\s*app/.test(lower);
    const isWebApp = /web\s*app|saas|dashboard|crm|software|portal/.test(lower);
    const keywords = isMobile ? ["mobile app", "android", "ios", "flutter"] : isWebApp ? ["web app", "saas", "dashboard", "software", "system"] : ["website", "web site", "landing page", "ecommerce", "store"];
    const service = isMobile ? "Mobile App Development" : isWebApp ? "Web Applications" : "Website Development";
    const classification = isMobile ? "Wants Mobile App" : isWebApp ? "Wants Software" : "Wants Website";
    const created = automationStore.createWorkflow({
      name: isMobile ? "AI Flow \u2014 Mobile App Automation" : isWebApp ? "AI Flow \u2014 Web App & Software Automation" : "AI Flow \u2014 Website Inquiry Automation",
      description: instruction,
      is_active: true,
      stop_on_match: true,
      nodes: autoLayoutNodes([
        {
          id: `n_trig_${Date.now()}`,
          category: "trigger",
          type: "trigger_keyword",
          label: "Keyword Trigger",
          description: `Triggers on ${service} keywords`,
          config: { keywords, match_mode: "any" }
        },
        {
          id: `n_cls_${Date.now() + 1}`,
          category: "action",
          type: "action_classify_contact",
          label: `Classify: ${classification}`,
          description: "Updates contact interest & stage",
          config: { lead_classification: classification, service_interest: service, lead_status: "qualified" }
        },
        {
          id: `n_deal_${Date.now() + 2}`,
          category: "action",
          type: "action_create_deal",
          label: "Create Pipeline Deal",
          description: "Adds qualified deal to Sales Pipeline",
          config: {
            deal_title_template: `{{name}} \u2014 ${service}`,
            deal_value: isMobile ? 22e4 : isWebApp ? 18e4 : 85e3,
            deal_currency: "PKR",
            deal_stage: "qualified"
          }
        },
        {
          id: `n_ai_${Date.now() + 3}`,
          category: "action",
          type: "action_ai_reply",
          label: "AI Smart WhatsApp Reply",
          description: "Qualifies scope, budget, and timeline",
          config: {
            ai_prompt: `Customer asked about ${service}. Respond warmly for HAXEN and ask 2 brief qualifying questions about scope and timeline.`,
            fallback_message: `Hi {{name}}, thanks for contacting HAXEN regarding ${service}! Could you share your main requirements and target timeline?`
          }
        },
        {
          id: `n_fu_${Date.now() + 4}`,
          category: "action",
          type: "action_schedule_followup",
          label: "24h Auto Follow-Up",
          description: "Follows up automatically if no reply",
          config: {
            delay_hours: 24,
            followup_message: `Hi {{name}}, following up on your ${service} inquiry. Would you like a quick demo or estimate?`
          }
        }
      ])
    });
    return { workflow: created, provider: "local-architect", model: "deterministic-fallback" };
  }
}
async function runAICommander(params) {
  const [contacts, mediaFiles, aiSettings, metrics] = await Promise.all([
    crmStore.getContacts(),
    crmStore.getMediaFiles(),
    crmStore.getAIAgentSettings(),
    crmStore.getDashboardMetrics()
  ]);
  const workflows = automationStore.getWorkflows();
  const deals = automationStore.getDeals();
  const templates = automationStore.getTemplates();
  const personality = automationStore.getAIPersonality();
  const waConnected = isWhatsAppConnected();
  const msgCounts = await crmStore.getContactMessageCounts();
  const isUnmessaged = (c) => {
    const counts = msgCounts[c.id] || { outbound: 0, inbound: 0, total: 0 };
    return counts.outbound === 0 && !c.last_message_at;
  };
  const unmessagedCount = contacts.filter((c) => c.consent_status !== "opted_out" && isUnmessaged(c)).length;
  const categories = Array.from(new Set(contacts.map((c) => c.service_interest).filter(Boolean)));
  const crmSnapshot = {
    whatsapp_connected: waConnected,
    total_contacts: contacts.length,
    unmessaged_contacts_count: unmessagedCount,
    categories,
    contacts_directory: contacts.slice(0, 45).map((c) => ({
      id: c.id,
      name: c.full_name,
      phone: c.phone_e164,
      category: c.service_interest,
      company: c.company,
      classification: c.lead_classification,
      never_messaged: isUnmessaged(c)
    })),
    media_library: mediaFiles.slice(0, 20).map((m) => ({
      id: m.id,
      title: m.title,
      file_name: m.file_name,
      mime_type: m.mime_type
    })),
    total_workflows: workflows.length,
    workflows: workflows.map((w) => ({
      id: w.id,
      name: w.name,
      is_active: w.is_active,
      trigger: w.nodes[0]?.type || "none"
    })),
    total_deals: deals.length,
    recent_deals: deals.slice(0, 8).map((d) => ({
      id: d.id,
      title: d.title,
      stage: d.stage,
      value: d.value,
      currency: d.currency
    })),
    total_templates: templates.length,
    ai_agent_active: aiSettings.is_active && !aiSettings.is_paused,
    ai_personality: personality.preset,
    total_replies: metrics.total_replies
  };
  const historyBlock = (params.history || []).slice(-6).map((m) => `${m.role === "user" ? "Admin" : "HAXEN AI"}: ${m.content}`).join("\n");
  const systemInstruction = `You are HAXEN CRM AI Commander \u2014 an autonomous executive operator with FULL live control over WhatsApp messaging, Contacts, Workflows, Voice/Media, Deals, and AI settings.
ALWAYS execute the user's request by including the exact action object(s) in "actions". Never pretend you did something without returning the corresponding action!
Respond in the same language the user writes in (Roman Urdu, Urdu, or English).

Live CRM Snapshot:
${JSON.stringify(crmSnapshot, null, 2)}

Supported action objects you can include in "actions":
1. { "type": "send_whatsapp_message", "payload": { "contact_name_or_phone": string, "message": string } }
   -> Sends a real WhatsApp text message immediately to a contact by name, company, or phone number (even a brand-new phone number like 03001234567).
2. { "type": "send_voice_note", "payload": { "contact_name_or_phone": string, "media_title_or_id"?: string } }
   -> Sends a real WhatsApp Voice Note (PTT) from the Voice & Media Library to the contact.
3. { "type": "send_media", "payload": { "contact_name_or_phone": string, "media_title_or_id"?: string, "caption"?: string } }
   -> Sends an image, video, or document from Media Library to the contact.
4. { "type": "bulk_send_message", "payload": { "category"?: string, "only_never_messaged"?: boolean, "limit"?: number, "message"?: string, "media_title_or_id"?: string, "send_voice"?: boolean, "stagger_seconds"?: number } }
   -> Sends text and/or voice note to ALL opted-in contacts (or filtered by category, or ONLY never-messaged contacts when only_never_messaged=true) with safe anti-ban staggering. Supports {{name}} and {{category}} variables.
5. { "type": "run_workflow", "payload": { "workflow_name_or_id": string, "contact_name_or_phone"?: string, "category"?: string, "only_never_messaged"?: boolean, "limit"?: number, "stagger_seconds"?: number } }
   -> Runs an existing workflow right now on a specific contact, a category, only unmessaged contacts, or all opted-in contacts.
6. { "type": "create_workflow", "payload": { "name": string, "description": string, "is_active": boolean, "stop_on_match": boolean, "nodes": [WorkflowNode...] } }
   Allowed node types: trigger_whatsapp_message, trigger_keyword, trigger_new_contact, condition_keyword, condition_service, condition_consent, condition_has_email, action_delay, action_send_whatsapp, action_send_voice, action_send_media, action_ai_reply, action_classify_contact, action_add_note, action_toggle_ai, action_create_deal, action_schedule_followup, action_assign_agent, action_http_webhook.
7. { "type": "toggle_workflow", "payload": { "name_or_id": string, "is_active": boolean } }
8. { "type": "delete_workflow", "payload": { "name_or_id": string } }
9. { "type": "create_contact", "payload": { "full_name": string, "phone_e164": string, "company"?: string, "service_interest"?: string, "notes"?: string } }
10. { "type": "update_contact", "payload": { "contact_name_or_phone": string, "full_name"?: string, "service_interest"?: string, "lead_classification"?: string, "notes"?: string } }
11. { "type": "delete_contact", "payload": { "contact_name_or_phone": string } }
12. { "type": "create_deal", "payload": { "title": string, "contact_name": string, "contact_phone": string, "company"?: string, "service_type"?: string, "value": number, "currency": "PKR" | "USD", "stage": "new_lead" | "qualified" | "proposal_sent" | "negotiation" | "won" | "lost", "notes"?: string } }
13. { "type": "update_deal_stage", "payload": { "title_or_id": string, "stage": "new_lead" | "qualified" | "proposal_sent" | "negotiation" | "won" | "lost" } }
14. { "type": "create_template", "payload": { "title": string, "category": "Greeting" | "Website" | "Web App" | "Mobile App" | "Pricing" | "Follow-Up" | "General", "shortcut": string, "body": string } }
15. { "type": "update_ai_personality", "payload": { "preset": "consultative_closer" | "friendly_advisor" | "executive_director" | "bilingual_closer" | "concise_support", "persona_name"?: string, "company_name"?: string, "use_emojis"?: boolean } }
16. { "type": "update_ai_settings", "payload": { "is_active"?: boolean, "is_paused"?: boolean, "auto_reply_enabled"?: boolean } }
17. { "type": "navigate", "payload": { "section": "dashboard" | "workflows" | "pipeline" | "conversations" | "contacts" | "campaigns" | "templates" | "ai-agent" | "whatsapp" | "voice-media" | "analytics" | "settings" } }

Return STRICT JSON:
{
  "reply": "Short, clear confirmation or answer for the admin",
  "actions": [ ... ]
}`;
  const prompt = `${historyBlock ? `Recent Chat:
${historyBlock}

` : ""}Admin Command:
"${params.prompt}"`;
  let plan;
  let providerUsed = "local";
  let modelUsed = "fallback";
  try {
    const aiRes = await generateStructuredJSON({
      systemInstruction,
      prompt
    });
    plan = aiRes.data;
    providerUsed = aiRes.provider;
    modelUsed = aiRes.model;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "AI provider unavailable";
    const directSendMatch = params.prompt.match(
      /(?:send|bhejo|message|msg)\s+(?:to\s+)?(\+?\d[\d\s-]{8,16})[\s:,-]+(.+)/i
    );
    if (directSendMatch) {
      const norm = normalizeSmartPhone(directSendMatch[1], "92");
      const msgBody = directSendMatch[2].trim();
      if (norm.valid && msgBody) {
        const up = await crmStore.upsertContact({
          full_name: norm.e164,
          phone_e164: norm.e164,
          consent_status: "opted_in",
          source: "ai_commander"
        });
        const sendRes = await dispatchDirectTextToContact(up.contact, msgBody);
        return {
          reply: sendRes.ok ? `WhatsApp message sent to ${norm.e164}.` : `Could not send WhatsApp message: ${sendRes.error}`,
          actions: [
            {
              type: "send_whatsapp_message",
              status: sendRes.ok ? "executed" : "failed",
              summary: sendRes.ok ? `Sent message to ${norm.e164}` : `Failed: ${sendRes.error || "WhatsApp not linked"}`,
              entity_id: up.contact.id,
              navigate_to: "conversations"
            }
          ],
          provider_used: "local-commander",
          model_used: "direct-dispatch"
        };
      }
    }
    if (/workflow|n8n|automation|flow/i.test(params.prompt)) {
      const built = await generateWorkflowWithAI(params.prompt);
      return {
        reply: `Built and activated workflow "${built.workflow.name}" (${built.workflow.nodes.length} nodes).`,
        actions: [
          {
            type: "create_workflow",
            status: "executed",
            summary: `Created workflow "${built.workflow.name}" (${built.workflow.nodes.length} nodes)`,
            entity_id: built.workflow.id,
            navigate_to: "workflows"
          }
        ],
        provider_used: built.provider,
        model_used: built.model
      };
    }
    return {
      reply: `Could not reach the configured AI Provider (${errMsg}). Live CRM snapshot: ${crmSnapshot.total_contacts} contacts, ${workflows.filter((w) => w.is_active).length}/${workflows.length} active workflows, ${deals.length} deals, WhatsApp ${waConnected ? "Connected" : "Disconnected"}.`,
      actions: [],
      provider_used: "error",
      model_used: "none"
    };
  }
  const executedActions = [];
  for (const act of plan.actions || []) {
    const p = act.payload || {};
    try {
      switch (act.type) {
        case "send_whatsapp_message": {
          const targetQuery = String(p.contact_name_or_phone || p.phone || p.contact || "").trim();
          const msgBody = String(p.message || p.body || p.text || "").trim();
          if (!targetQuery || !msgBody) {
            throw new Error("Both recipient (name/phone) and message text are required.");
          }
          let contact = findBestContact(contacts, targetQuery);
          if (!contact) {
            const norm = normalizeSmartPhone(targetQuery, "92");
            if (!norm.valid) {
              throw new Error(`Contact "${targetQuery}" not found in CRM and is not a valid phone number.`);
            }
            const up = await crmStore.upsertContact({
              full_name: norm.e164,
              phone_e164: norm.e164,
              consent_status: "opted_in",
              source: "ai_commander"
            });
            contact = up.contact;
          }
          const sendRes = await dispatchDirectTextToContact(contact, msgBody);
          if (!sendRes.ok) {
            throw new Error(sendRes.error || "WhatsApp send failed (check WhatsApp Link connection).");
          }
          executedActions.push({
            type: act.type,
            status: "executed",
            summary: `Sent WhatsApp message to ${contact.full_name} (${contact.phone_e164})`,
            entity_id: contact.id,
            navigate_to: "conversations"
          });
          break;
        }
        case "send_voice_note": {
          const targetQuery = String(p.contact_name_or_phone || p.phone || p.contact || "").trim();
          let contact = findBestContact(contacts, targetQuery);
          if (!contact) {
            const norm = normalizeSmartPhone(targetQuery, "92");
            if (!norm.valid) throw new Error(`Contact "${targetQuery}" not found.`);
            const up = await crmStore.upsertContact({
              full_name: norm.e164,
              phone_e164: norm.e164,
              consent_status: "opted_in",
              source: "ai_commander"
            });
            contact = up.contact;
          }
          const media = findBestMedia(mediaFiles, String(p.media_title_or_id || ""), true);
          if (!media) throw new Error("No voice/audio file found in Voice & Media Library.");
          const buf = resolveMediaBuffer2(media);
          if (!buf) throw new Error(`Audio file "${media.file_name}" not found on disk.`);
          const sendRes = await sendWhatsAppAudioMessage({
            toE164: contact.phone_e164,
            buffer: buf,
            mimetype: media.mime_type || "audio/mp4",
            ptt: true
          });
          if (!sendRes.ok) throw new Error(sendRes.error || "Voice note send failed.");
          const conv = await crmStore.ensureConversation(contact.id);
          await crmStore.addMessage({
            conversation_id: conv.id,
            contact_id: contact.id,
            campaign_id: null,
            meta_message_id: sendRes.meta_message_id || null,
            direction: "outbound",
            sender_type: "human_admin",
            message_type: "audio",
            body: media.title || media.file_name,
            media_file_id: media.id,
            media_url: media.public_url,
            meta_media_id: null,
            delivery_status: "sent",
            error_reason: null,
            classification: null,
            ai_model_used: "ai-commander"
          });
          executedActions.push({
            type: act.type,
            status: "executed",
            summary: `Sent voice note "${media.title || media.file_name}" to ${contact.full_name}`,
            entity_id: contact.id,
            navigate_to: "conversations"
          });
          break;
        }
        case "send_media": {
          const targetQuery = String(p.contact_name_or_phone || p.phone || p.contact || "").trim();
          const contact = findBestContact(contacts, targetQuery);
          if (!contact) throw new Error(`Contact "${targetQuery}" not found.`);
          const media = findBestMedia(mediaFiles, String(p.media_title_or_id || ""), false);
          if (!media) throw new Error("No media file found in Voice & Media Library.");
          const buf = resolveMediaBuffer2(media);
          if (!buf) throw new Error(`Media file "${media.file_name}" not found on disk.`);
          const kind = media.mime_type.startsWith("image/") ? "image" : media.mime_type.startsWith("video/") ? "video" : media.mime_type.startsWith("audio/") ? "audio" : "document";
          const caption = String(p.caption || "").trim();
          const sendRes = await sendWhatsAppMediaMessage({
            toE164: contact.phone_e164,
            mediaType: kind,
            buffer: buf,
            mimetype: media.mime_type,
            fileName: media.file_name,
            caption: caption || void 0
          });
          if (!sendRes.ok) throw new Error(sendRes.error || "Media send failed.");
          const conv = await crmStore.ensureConversation(contact.id);
          await crmStore.addMessage({
            conversation_id: conv.id,
            contact_id: contact.id,
            campaign_id: null,
            meta_message_id: sendRes.meta_message_id || null,
            direction: "outbound",
            sender_type: "human_admin",
            message_type: kind,
            body: caption || media.title || media.file_name,
            media_file_id: media.id,
            media_url: media.public_url,
            meta_media_id: null,
            delivery_status: "sent",
            error_reason: null,
            classification: null,
            ai_model_used: "ai-commander"
          });
          executedActions.push({
            type: act.type,
            status: "executed",
            summary: `Sent ${kind} "${media.title || media.file_name}" to ${contact.full_name}`,
            entity_id: contact.id,
            navigate_to: "conversations"
          });
          break;
        }
        case "bulk_send_message": {
          const catFilter = String(p.category || "").trim().toLowerCase();
          const onlyNeverMessaged = Boolean(p.only_never_messaged);
          const skipExistingWa = p.include_existing_whatsapp !== true;
          const limit = Number(p.limit || 0);
          const msgTemplate = String(p.message || "").trim();
          const wantsVoice = Boolean(p.send_voice || p.media_title_or_id);
          const stagger = Math.max(3, Math.min(30, Number(p.stagger_seconds ?? 6)));
          let targets = contacts.filter(
            (c) => c.consent_status !== "opted_out" && (!skipExistingWa || !getWhatsAppPeerInfo(c.phone_e164).in_wa_account) && (!catFilter || c.service_interest.toLowerCase().includes(catFilter)) && (!onlyNeverMessaged || isUnmessaged(c))
          );
          if (limit > 0 && targets.length > limit) targets = targets.slice(0, limit);
          if (targets.length === 0) {
            throw new Error(
              `No opted-in${onlyNeverMessaged ? " unmessaged" : ""} contacts found${catFilter ? ` in category "${p.category}"` : ""}.`
            );
          }
          const voiceMedia = wantsVoice ? findBestMedia(mediaFiles, String(p.media_title_or_id || ""), true) : void 0;
          const voiceBuf = voiceMedia ? resolveMediaBuffer2(voiceMedia) : null;
          if (!msgTemplate && !voiceBuf) {
            throw new Error("Provide a message text or upload a voice note in Media Library.");
          }
          if (!isWhatsAppConnected()) {
            throw new Error("WhatsApp is not linked. Connect WhatsApp QR code first.");
          }
          void (async () => {
            for (let i = 0; i < targets.length; i++) {
              const c = targets[i];
              if (i > 0) {
                await new Promise((r) => setTimeout(r, (stagger + Math.floor(Math.random() * 4)) * 1e3));
              }
              if (msgTemplate) {
                const body = msgTemplate.replace(/\{\{\s*name\s*\}\}/gi, c.full_name).replace(/\{\{\s*category\s*\}\}/gi, c.service_interest).replace(/\{\{\s*service\s*\}\}/gi, c.service_interest).replace(/\{\{\s*company\s*\}\}/gi, c.company || "");
                await dispatchDirectTextToContact(c, body).catch(() => {
                });
              }
              if (voiceMedia && voiceBuf) {
                const res = await sendWhatsAppAudioMessage({
                  toE164: c.phone_e164,
                  buffer: voiceBuf,
                  mimetype: voiceMedia.mime_type || "audio/mp4",
                  ptt: true
                }).catch(() => ({ ok: false, meta_message_id: void 0 }));
                if (res.ok) {
                  const conv = await crmStore.ensureConversation(c.id);
                  await crmStore.addMessage({
                    conversation_id: conv.id,
                    contact_id: c.id,
                    campaign_id: null,
                    meta_message_id: res.meta_message_id || null,
                    direction: "outbound",
                    sender_type: "human_admin",
                    message_type: "audio",
                    body: voiceMedia.title || voiceMedia.file_name,
                    media_file_id: voiceMedia.id,
                    media_url: voiceMedia.public_url,
                    meta_media_id: null,
                    delivery_status: "sent",
                    error_reason: null,
                    classification: null,
                    ai_model_used: "ai-commander-bulk"
                  });
                }
              }
            }
          })();
          executedActions.push({
            type: act.type,
            status: "executed",
            summary: `Queued staggered outreach to ${targets.length} contacts${catFilter ? ` (${p.category})` : ""} (~${stagger}s gap)`,
            navigate_to: "conversations"
          });
          break;
        }
        case "run_workflow": {
          const wfQuery = String(p.workflow_name_or_id || "").trim().toLowerCase();
          const wf = workflows.find(
            (w) => w.id === p.workflow_name_or_id || w.name.toLowerCase().includes(wfQuery)
          );
          if (!wf) throw new Error(`Workflow "${p.workflow_name_or_id}" not found.`);
          const onlyNeverMessaged = Boolean(p.only_never_messaged);
          const skipExistingWa = p.include_existing_whatsapp !== true;
          const limit = Number(p.limit || 0);
          let targets = [];
          if (p.contact_name_or_phone) {
            const single = findBestContact(contacts, String(p.contact_name_or_phone));
            if (!single) throw new Error(`Contact "${p.contact_name_or_phone}" not found.`);
            targets = [single];
          } else if (p.category) {
            const cat = String(p.category).toLowerCase();
            targets = contacts.filter(
              (c) => c.consent_status !== "opted_out" && (!skipExistingWa || !getWhatsAppPeerInfo(c.phone_e164).in_wa_account) && c.service_interest.toLowerCase().includes(cat) && (!onlyNeverMessaged || isUnmessaged(c))
            );
          } else {
            targets = contacts.filter(
              (c) => c.consent_status !== "opted_out" && (!skipExistingWa || !getWhatsAppPeerInfo(c.phone_e164).in_wa_account) && (!onlyNeverMessaged || isUnmessaged(c))
            );
          }
          if (limit > 0 && targets.length > limit) targets = targets.slice(0, limit);
          if (targets.length === 0) throw new Error("No eligible contacts found to run workflow on.");
          const res = runWorkflowForContacts({
            workflow: wf,
            contacts: targets,
            triggerSource: "ai_commander",
            staggerSeconds: Number(p.stagger_seconds ?? 6)
          });
          executedActions.push({
            type: act.type,
            status: "executed",
            summary: `Started workflow "${wf.name}" for ${res.queued} contact(s)`,
            entity_id: wf.id,
            navigate_to: "workflows"
          });
          break;
        }
        case "create_workflow": {
          const nodes = sanitizeWorkflowNodes(p.nodes);
          const wf = automationStore.createWorkflow({
            name: String(p.name || "AI Created Workflow"),
            description: String(p.description || ""),
            is_active: p.is_active !== void 0 ? Boolean(p.is_active) : true,
            stop_on_match: p.stop_on_match !== void 0 ? Boolean(p.stop_on_match) : true,
            nodes: nodes.length > 0 ? nodes : (await generateWorkflowWithAI(String(p.name || params.prompt))).workflow.nodes
          });
          await crmStore.logActivity({
            actor_name: `${params.actorName} (AI Commander)`,
            action: `Created workflow "${wf.name}"`,
            entity_type: "workflow",
            entity_id: wf.id,
            severity: "success"
          });
          executedActions.push({
            type: act.type,
            status: "executed",
            summary: `Created workflow "${wf.name}" (${wf.nodes.length} nodes)`,
            entity_id: wf.id,
            navigate_to: "workflows"
          });
          break;
        }
        case "toggle_workflow": {
          const query = String(p.name_or_id || "").toLowerCase();
          const target = automationStore.getWorkflows().find((w) => w.id === query || w.name.toLowerCase().includes(query));
          if (!target) throw new Error(`Workflow "${p.name_or_id}" not found`);
          const updated = automationStore.updateWorkflow(target.id, {
            is_active: Boolean(p.is_active)
          });
          executedActions.push({
            type: act.type,
            status: "executed",
            summary: `${updated?.is_active ? "Activated" : "Paused"} workflow "${target.name}"`,
            entity_id: target.id,
            navigate_to: "workflows"
          });
          break;
        }
        case "delete_workflow": {
          const query = String(p.name_or_id || "").toLowerCase();
          const target = automationStore.getWorkflows().find((w) => w.id === query || w.name.toLowerCase().includes(query));
          if (!target) throw new Error(`Workflow "${p.name_or_id}" not found`);
          automationStore.deleteWorkflow(target.id);
          executedActions.push({
            type: act.type,
            status: "executed",
            summary: `Deleted workflow "${target.name}"`,
            navigate_to: "workflows"
          });
          break;
        }
        case "create_deal": {
          const deal = automationStore.createDeal({
            title: String(p.title || "New AI Deal"),
            contact_id: null,
            contact_name: String(p.contact_name || "Prospect"),
            contact_phone: String(p.contact_phone || ""),
            company: String(p.company || ""),
            service_type: String(p.service_type || "Website Development"),
            value: Number(p.value) || 0,
            currency: String(p.currency || "PKR"),
            stage: String(p.stage || "qualified"),
            expected_close_date: null,
            source: "workflow",
            notes: String(p.notes || "Created via AI Commander")
          });
          executedActions.push({
            type: act.type,
            status: "executed",
            summary: `Created deal "${deal.title}" (${deal.currency} ${deal.value.toLocaleString()})`,
            entity_id: deal.id,
            navigate_to: "pipeline"
          });
          break;
        }
        case "update_deal_stage": {
          const query = String(p.title_or_id || "").toLowerCase();
          const target = automationStore.getDeals().find((d) => d.id === query || d.title.toLowerCase().includes(query));
          if (!target) throw new Error(`Deal "${p.title_or_id}" not found`);
          const updated = automationStore.updateDeal(target.id, {
            stage: String(p.stage || "qualified")
          });
          executedActions.push({
            type: act.type,
            status: "executed",
            summary: `Moved deal "${target.title}" to ${updated?.stage}`,
            entity_id: target.id,
            navigate_to: "pipeline"
          });
          break;
        }
        case "create_template": {
          const tpl = automationStore.createTemplate({
            title: String(p.title || "New Quick Reply"),
            category: String(p.category || "General"),
            shortcut: String(p.shortcut || "/reply"),
            body: String(p.body || "")
          });
          executedActions.push({
            type: act.type,
            status: "executed",
            summary: `Created template "${tpl.title}" (${tpl.shortcut})`,
            entity_id: tpl.id,
            navigate_to: "templates"
          });
          break;
        }
        case "create_contact": {
          const rawPhone = String(p.phone_e164 || p.phone || "").trim();
          const norm = normalizeSmartPhone(rawPhone, "92");
          if (!norm.valid) throw new Error(`Invalid phone number "${rawPhone}"`);
          const res = await crmStore.upsertContact({
            full_name: String(p.full_name || "New Contact"),
            phone_e164: norm.e164,
            company: String(p.company || ""),
            service_interest: String(p.service_interest || "Website Development"),
            notes: String(p.notes || "Added by AI Commander"),
            consent_status: "opted_in",
            source: "ai_commander"
          });
          executedActions.push({
            type: act.type,
            status: "executed",
            summary: `Saved contact "${res.contact.full_name}" (${res.contact.phone_e164})`,
            entity_id: res.contact.id,
            navigate_to: "contacts"
          });
          break;
        }
        case "update_contact": {
          const target = findBestContact(contacts, String(p.contact_name_or_phone || ""));
          if (!target) throw new Error(`Contact "${p.contact_name_or_phone}" not found.`);
          await crmStore.updateContact(target.id, {
            ...p.full_name ? { full_name: String(p.full_name) } : {},
            ...p.service_interest ? { service_interest: String(p.service_interest) } : {},
            ...p.lead_classification ? { lead_classification: String(p.lead_classification) } : {},
            ...p.notes ? { notes: String(p.notes) } : {}
          });
          executedActions.push({
            type: act.type,
            status: "executed",
            summary: `Updated contact "${target.full_name}"`,
            entity_id: target.id,
            navigate_to: "contacts"
          });
          break;
        }
        case "delete_contact": {
          const target = findBestContact(contacts, String(p.contact_name_or_phone || ""));
          if (!target) throw new Error(`Contact "${p.contact_name_or_phone}" not found.`);
          await crmStore.deleteContact(target.id);
          executedActions.push({
            type: act.type,
            status: "executed",
            summary: `Deleted contact "${target.full_name}"`,
            navigate_to: "contacts"
          });
          break;
        }
        case "update_ai_personality": {
          const updated = automationStore.updateAIPersonality({
            ...p.preset ? { preset: String(p.preset) } : {},
            ...p.persona_name ? { persona_name: String(p.persona_name) } : {},
            ...p.company_name ? { company_name: String(p.company_name) } : {},
            ...p.use_emojis !== void 0 ? { use_emojis: Boolean(p.use_emojis) } : {}
          });
          executedActions.push({
            type: act.type,
            status: "executed",
            summary: `Updated AI personality -> ${updated.preset} (${updated.persona_name})`,
            navigate_to: "ai-agent"
          });
          break;
        }
        case "update_ai_settings": {
          await crmStore.updateAIAgentSettings({
            ...p.is_active !== void 0 ? { is_active: Boolean(p.is_active) } : {},
            ...p.is_paused !== void 0 ? { is_paused: Boolean(p.is_paused) } : {},
            ...p.auto_reply_enabled !== void 0 ? { auto_reply_enabled: Boolean(p.auto_reply_enabled) } : {}
          });
          executedActions.push({
            type: act.type,
            status: "executed",
            summary: "Updated AI Agent runtime settings",
            navigate_to: "ai-agent"
          });
          break;
        }
        case "navigate": {
          const section = String(p.section || "dashboard");
          executedActions.push({
            type: act.type,
            status: "executed",
            summary: `Navigate to ${section}`,
            navigate_to: section
          });
          break;
        }
        default:
          break;
      }
    } catch (actErr) {
      executedActions.push({
        type: act.type,
        status: "failed",
        summary: actErr instanceof Error ? actErr.message : `Failed to run ${act.type}`
      });
    }
  }
  return {
    reply: plan.reply || "Command executed.",
    actions: executedActions,
    provider_used: providerUsed,
    model_used: modelUsed
  };
}

// server/worker.ts
import fs9 from "node:fs";
import path9 from "node:path";
function readLocalMediaBuffer(storagePath) {
  const full = path9.resolve(UPLOADS_DIR, path9.basename(storagePath));
  return fs9.existsSync(full) ? fs9.readFileSync(full) : null;
}
function buildFollowUpText(contactName, attempt, serviceInterest) {
  if (attempt === 1) {
    return `Hi ${contactName}, just checking in gently regarding our message on ${serviceInterest || "digital solutions"}. Would you like to share a few details or explore options?`;
  }
  if (attempt === 2) {
    return `Hello ${contactName}, following up briefly to see if you are currently interested in ${serviceInterest || "website, mobile app, or software development"}. Happy to answer any questions.`;
  }
  return `Hi ${contactName}, sending one final polite check-in. If now is not the right time, no worries at all\u2014feel free to reply STOP anytime if you prefer not to hear from us.`;
}
async function executeCampaignRun(campaignId, actorName) {
  const campaign = await crmStore.getCampaignById(campaignId);
  if (!campaign) throw new Error("Campaign not found.");
  if (campaign.approval_status !== "approved") {
    throw new Error("Campaign must be approved by an administrator before launching.");
  }
  if (!isWhatsAppConnected()) {
    throw new Error("WhatsApp is not linked. Scan the QR code or use Pairing Code in WhatsApp Link first.");
  }
  const agentSettings = await crmStore.getAIAgentSettings();
  const items = await crmStore.getCampaignContacts(campaign.id);
  const mediaFile = campaign.media_file_id ? await crmStore.getMediaFileById(campaign.media_file_id) : void 0;
  await crmStore.updateCampaign(campaign.id, { execution_status: "running" });
  syncWaKnownPeersFromAuthDir(true);
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  const limit = Math.min(campaign.max_contacts, agentSettings.daily_message_limit);
  for (const item of items) {
    if (sent >= limit) break;
    if (item.send_status !== "pending" && item.send_status !== "queued") continue;
    const contact = await crmStore.getContactById(item.contact_id);
    if (!contact || contact.consent_status !== "opted_in") {
      await crmStore.updateCampaignContact(item.id, {
        send_status: "skipped_no_consent",
        error_message: "Opted-in consent required by WhatsApp messaging policy."
      });
      skipped++;
      continue;
    }
    if (getWhatsAppPeerInfo(contact.phone_e164).in_wa_account) {
      await crmStore.updateCampaignContact(item.id, {
        send_status: "skipped_no_consent",
        error_message: "Blocked: Already on your WhatsApp account \u2014 automated campaign message skipped."
      });
      skipped++;
      continue;
    }
    const conv = await crmStore.ensureConversation(contact.id);
    let result;
    if (campaign.message_type === "voice" && mediaFile) {
      const buffer = readLocalMediaBuffer(mediaFile.storage_path);
      if (!buffer) {
        result = { ok: false, error: "Voice note file missing from storage." };
      } else {
        result = await sendWhatsAppAudioMessage({
          toE164: contact.phone_e164,
          buffer,
          mimetype: mediaFile.mime_type || "audio/mp4",
          ptt: true
        });
      }
    } else {
      result = await sendWhatsAppTextMessage({
        toE164: contact.phone_e164,
        body: item.generated_message
      });
    }
    if (result.ok) {
      sent++;
      await crmStore.updateCampaignContact(item.id, {
        send_status: "sent",
        meta_message_id: result.meta_message_id || null,
        sent_at: (/* @__PURE__ */ new Date()).toISOString()
      });
      await crmStore.updateContact(contact.id, { campaign_name: campaign.name });
      await crmStore.addMessage({
        conversation_id: conv.id,
        contact_id: contact.id,
        campaign_id: campaign.id,
        meta_message_id: result.meta_message_id || null,
        direction: "outbound",
        sender_type: "ai_agent",
        message_type: campaign.message_type === "voice" ? "audio" : campaign.message_type === "template" ? "template" : "text",
        body: campaign.message_type === "voice" ? `[Voice Message: ${mediaFile?.title || "Audio"}]` : item.generated_message,
        media_file_id: mediaFile?.id || null,
        media_url: mediaFile?.public_url || null,
        meta_media_id: mediaFile?.meta_media_id || null,
        delivery_status: "sent",
        error_reason: null,
        classification: null,
        ai_model_used: agentSettings.model_name
      });
      if (campaign.follow_up_enabled && agentSettings.follow_up_enabled) {
        await crmStore.scheduleFollowUp({
          contact,
          campaign_id: campaign.id,
          attempt_number: 1,
          max_attempts: Math.min(campaign.max_follow_ups, agentSettings.max_follow_up_attempts),
          delay_hours: campaign.follow_up_interval_hours || agentSettings.follow_up_interval_hours,
          message_preview: buildFollowUpText(contact.full_name, 1, contact.service_interest)
        });
      }
    } else {
      failed++;
      await crmStore.updateCampaignContact(item.id, {
        send_status: "failed",
        error_message: result.error || "Failed to send message via Meta Cloud API."
      });
      await crmStore.addMessage({
        conversation_id: conv.id,
        contact_id: contact.id,
        campaign_id: campaign.id,
        meta_message_id: null,
        direction: "outbound",
        sender_type: "ai_agent",
        message_type: "text",
        body: item.generated_message,
        media_file_id: null,
        media_url: null,
        meta_media_id: null,
        delivery_status: "failed",
        error_reason: result.error || "Send failed",
        classification: null,
        ai_model_used: agentSettings.model_name
      });
    }
  }
  await crmStore.recomputeCampaignCounters(campaign.id);
  await crmStore.updateCampaign(campaign.id, { execution_status: "completed" });
  await crmStore.logActivity({
    actor_name: actorName,
    action: `Executed campaign "${campaign.name}" (${sent} sent, ${failed} failed, ${skipped} skipped)`,
    entity_type: "campaign",
    entity_id: campaign.id,
    severity: failed > 0 && sent === 0 ? "error" : "success"
  });
  return { sent, failed, skipped };
}
async function processInboundWhatsAppMessage(params) {
  const phoneE164 = params.fromPhoneRaw.startsWith("+") ? params.fromPhoneRaw : `+${params.fromPhoneRaw}`;
  if (params.metaMessageId && await crmStore.hasMessageByMetaId(params.metaMessageId)) {
    return {
      contact_id: "",
      classification: "No Response",
      auto_replied: false
    };
  }
  const { contact } = await crmStore.upsertContact({
    full_name: params.profileName || phoneE164,
    phone_e164: phoneE164,
    consent_status: "opted_in",
    source: "whatsapp_inbound"
  });
  const conv = await crmStore.ensureConversation(contact.id);
  const normalizedMsgType = params.messageType === "audio" || params.messageType === "image" || params.messageType === "video" || params.messageType === "document" ? params.messageType : "text";
  if (params.fromMe) {
    await crmStore.addMessage({
      conversation_id: conv.id,
      contact_id: contact.id,
      campaign_id: null,
      meta_message_id: params.metaMessageId,
      direction: "outbound",
      sender_type: "human_admin",
      message_type: normalizedMsgType,
      body: params.textBody,
      media_file_id: null,
      media_url: params.mediaUrl || null,
      meta_media_id: null,
      delivery_status: "sent",
      error_reason: null,
      classification: null,
      ai_model_used: null,
      created_at: params.timestampIso,
      skip_unread_increment: true
    });
    if (!params.isHistorySync && conv.ai_enabled) {
      await crmStore.updateConversation(conv.id, { ai_enabled: false });
    }
    return {
      contact_id: contact.id,
      classification: contact.lead_classification,
      auto_replied: false
    };
  }
  if (!params.isHistorySync) {
    await crmStore.cancelPendingFollowUps(contact.id, "cancelled");
    await crmStore.updateContact(contact.id, { follow_up_status: "completed" });
  }
  const isOldHistory = Boolean(params.isHistorySync) && Boolean(params.timestampIso) && Date.now() - new Date(params.timestampIso).getTime() > 24 * 60 * 60 * 1e3;
  const inboundMsg = await crmStore.addMessage({
    conversation_id: conv.id,
    contact_id: contact.id,
    campaign_id: null,
    meta_message_id: params.metaMessageId,
    direction: "inbound",
    sender_type: "customer",
    message_type: normalizedMsgType,
    body: params.textBody,
    media_file_id: null,
    media_url: params.mediaUrl || null,
    meta_media_id: null,
    delivery_status: "received",
    error_reason: null,
    classification: null,
    ai_model_used: null,
    created_at: params.timestampIso,
    skip_unread_increment: isOldHistory
  });
  if (params.isHistorySync) {
    return {
      contact_id: contact.id,
      classification: contact.lead_classification,
      auto_replied: false
    };
  }
  if (!conv.ai_enabled || contact.ai_paused || contact.lead_classification === "Not Interested" || contact.lead_classification === "Opted Out" || contact.lead_status === "closed" || contact.lead_status === "opted_out") {
    return {
      contact_id: contact.id,
      classification: contact.lead_classification,
      auto_replied: false
    };
  }
  const history = await crmStore.getMessagesForConversation(conv.id);
  const priorOutbound = history.filter((m) => m.direction === "outbound");
  const lastOutbound = priorOutbound.length > 0 ? priorOutbound[priorOutbound.length - 1] : null;
  const normalizedInbound = String(params.textBody || "").trim().toLowerCase().replace(/[!.,?।؟]+$/g, "").replace(/\s+/g, " ");
  const isPureAckOrClosing = /^(ok+|okay+|ok\s*sir|okay\s*sir|ok\s*ji|ok\s*g|ok\s*bhai|ok\s*bro|ok\s*thanks?|k+|g|ji|jee|theek|theek\s*hai|theek\s*h|theek\s*sir|thik|thik\s*hai|sahi|sahi\s*hai|acha|achha|accha|hm+|hmm+|shukriya|thanks?|thank\s*you|thx|ty|jazak\s*allah|allah\s*hafiz|khuda\s*hafiz|bye|done|alright|fine|good|nice|great|cool|np|no\s*problem|welcome|ٹھیک|ٹھیک\s*ہے|اوکے|اوکے\s*سر|شکریہ|جی|اللہ\s*حافظ)$/.test(
    normalizedInbound
  ) || /^[\p{Emoji}\p{Emoji_Presentation}\s]+$/u.test(params.textBody.trim());
  if (isPureAckOrClosing) {
    await crmStore.logActivity({
      actor_name: "AI Agent",
      action: `Stayed silent on closing/ack message from ${contact.full_name} ("${params.textBody.slice(0, 40)}")`,
      entity_type: "conversation",
      entity_id: conv.id,
      severity: "info"
    });
    return {
      contact_id: contact.id,
      classification: contact.lead_classification,
      auto_replied: false
    };
  }
  const isExplicitNotInterested = /\b(not interested|no thanks|no need|don't need|dont need|do not need|nahi chahiye|nhi chahiye|nahi banwani|nhi banwani|nahi banwana|nhi banwana|website nahi|abhi nahi chahiye|filhal nahi|mujhe nahi chahiye)\b|نہیں\s*چاہیے|نہیں\s*بنوانی/.test(
    normalizedInbound
  );
  const isStandaloneNoWithoutQuestion = /^(no|nope|nah|nahi|nhi|na|نہیں)$/.test(normalizedInbound) && (!lastOutbound || !String(lastOutbound.body || "").includes("?"));
  if (isExplicitNotInterested || isStandaloneNoWithoutQuestion) {
    await Promise.all([
      crmStore.updateContact(contact.id, {
        lead_classification: "Not Interested",
        lead_status: "closed",
        follow_up_status: "stopped",
        ai_paused: true
      }),
      crmStore.updateConversation(conv.id, {
        ai_enabled: false
      }),
      crmStore.logActivity({
        actor_name: "AI Agent",
        action: `Paused AI & stayed silent for ${contact.full_name} (Not Interested: "${params.textBody.slice(0, 40)}")`,
        entity_type: "conversation",
        entity_id: conv.id,
        severity: "info"
      })
    ]);
    return {
      contact_id: contact.id,
      classification: "Not Interested",
      auto_replied: false
    };
  }
  try {
    const wfResult = await runMatchingInboundWorkflows({
      contact,
      conversation: conv,
      incomingText: params.textBody
    });
    if (wfResult.handledReply) {
      const refreshedContact = await crmStore.getContactById(contact.id) || contact;
      return {
        contact_id: contact.id,
        classification: refreshedContact.lead_classification,
        auto_replied: true,
        reply_text: wfResult.replyText
      };
    }
  } catch {
  }
  const agentSettings = await crmStore.getAIAgentSettings();
  let consecutiveAiTurns = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    if (msg.sender_type === "human_admin") break;
    if (msg.sender_type === "ai_agent") consecutiveAiTurns++;
  }
  const maxAiTurnsReached = consecutiveAiTurns >= 5;
  let classification = contact.lead_classification;
  let autoReplied = false;
  let replyText;
  try {
    const analysis = await analyzeAndReplyToCustomerMessage({
      agentSettings,
      contact,
      incomingText: params.textBody,
      history
    });
    classification = analysis.classification;
    await crmStore.updateMessageClassification(inboundMsg.id, analysis.classification);
    const isNotInterested = analysis.classification === "Not Interested";
    if (analysis.is_opt_out || analysis.classification === "Opted Out") {
      await crmStore.updateContact(contact.id, {
        consent_status: "opted_out",
        lead_classification: "Opted Out",
        lead_status: "opted_out",
        follow_up_status: "stopped",
        ai_paused: true
      });
    } else if (isNotInterested) {
      await crmStore.updateContact(contact.id, {
        lead_classification: "Not Interested",
        lead_status: "closed",
        follow_up_status: "stopped",
        ai_paused: true
      });
    } else {
      await crmStore.updateContact(contact.id, {
        lead_classification: analysis.classification,
        service_interest: analysis.detected_service_interest || contact.service_interest,
        lead_status: analysis.requires_human_escalation ? "qualified" : "engaged"
      });
    }
    const confidence = typeof analysis.confidence_score === "number" ? analysis.confidence_score : 70;
    const aiUnderstands = confidence >= 65 && (analysis.is_relevant_to_services || analysis.is_opt_out);
    const cleanReply = (analysis.reply_text || "").trim();
    const normReply = cleanReply.toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, " ").trim();
    const recentOutboundNorms = priorOutbound.slice(-5).map((m) => String(m.body || "").toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, " ").trim()).filter(Boolean);
    const isExactOrNearDuplicate = Boolean(normReply) && recentOutboundNorms.some((prev) => {
      if (prev === normReply) return true;
      const aWords = new Set(normReply.split(" ").filter((w) => w.length > 2));
      const bWords = new Set(prev.split(" ").filter((w) => w.length > 2));
      if (aWords.size < 3 || bWords.size < 3) return false;
      let overlap = 0;
      for (const w of aWords) if (bWords.has(w)) overlap++;
      return overlap / Math.max(aWords.size, bWords.size) >= 0.8;
    });
    const isRepeatedGenericIntro = priorOutbound.length > 0 && (/\b(i am|i'm|this is|my name is)\b.{0,40}\b(haxen|assistant|ai|agent|bot)\b/i.test(cleanReply) && /\b(how can i help|how may i help|kaise madad|kya madad|assist you today)\b/i.test(cleanReply) || /^(hi|hello|hey|salam|assalam)[^.?!]{0,55}(how can i help|how may i help|assist you today)/i.test(cleanReply));
    const blockedAsRepeat = isExactOrNearDuplicate || isRepeatedGenericIntro;
    const shouldStopAi = Boolean(analysis.should_stop_ai_after_reply) || analysis.requires_human_escalation || analysis.is_opt_out || isNotInterested || blockedAsRepeat || !aiUnderstands || maxAiTurnsReached;
    const canAutoReply = agentSettings.is_active && !agentSettings.is_paused && agentSettings.auto_reply_enabled && conv.ai_enabled && !contact.ai_paused && !isNotInterested && !blockedAsRepeat && !maxAiTurnsReached && aiUnderstands && Boolean(cleanReply);
    if (canAutoReply) {
      replyText = cleanReply;
      if (isWhatsAppConnected()) {
        await sendWhatsAppTyping(contact.phone_e164, true);
        const sendRes = await sendWhatsAppTextMessage({
          toE164: contact.phone_e164,
          body: cleanReply
        });
        void sendWhatsAppTyping(contact.phone_e164, false);
        await crmStore.addMessage({
          conversation_id: conv.id,
          contact_id: contact.id,
          campaign_id: null,
          meta_message_id: sendRes.meta_message_id || null,
          direction: "outbound",
          sender_type: "ai_agent",
          message_type: "text",
          body: cleanReply,
          media_file_id: null,
          media_url: null,
          meta_media_id: null,
          delivery_status: sendRes.ok ? "sent" : "failed",
          error_reason: sendRes.error || null,
          classification: analysis.classification,
          ai_model_used: agentSettings.model_name
        });
        autoReplied = sendRes.ok;
      }
    }
    const postTasks = [
      crmStore.logActivity({
        actor_name: "AI Agent",
        action: shouldStopAi ? `Handed off ${contact.full_name} to human (${classification}, confidence ${confidence}%)` : `Classified reply from ${contact.full_name} as "${classification}"`,
        entity_type: "conversation",
        entity_id: conv.id,
        severity: "info",
        details: {
          auto_replied: autoReplied,
          escalated: analysis.requires_human_escalation,
          confidence_score: confidence,
          ai_stopped: shouldStopAi,
          max_turns_reached: maxAiTurnsReached
        }
      })
    ];
    if (shouldStopAi) {
      postTasks.push(
        crmStore.updateConversation(conv.id, {
          status: "pending_human",
          ai_enabled: false
        })
      );
    }
    await Promise.all(postTasks);
    return {
      contact_id: contact.id,
      classification,
      auto_replied: autoReplied,
      reply_text: replyText
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "AI processing error";
    await crmStore.logActivity({
      actor_name: "AI Agent",
      action: `Failed to process inbound message from ${contact.full_name}`,
      entity_type: "conversation",
      entity_id: conv.id,
      severity: "error",
      details: { error: msg }
    });
    return {
      contact_id: contact.id,
      classification,
      auto_replied: false,
      error: msg
    };
  }
}
async function runDueFollowUpsAndSchedules() {
  const now = Date.now();
  const agentSettings = await crmStore.getAIAgentSettings();
  let followUpsProcessed = 0;
  let campaignsTriggered = 0;
  const campaigns = await crmStore.getCampaigns();
  for (const camp of campaigns) {
    if (camp.approval_status === "approved" && camp.execution_status === "scheduled" && camp.scheduled_at && new Date(camp.scheduled_at).getTime() <= now) {
      try {
        await executeCampaignRun(camp.id, "Scheduler");
        campaignsTriggered++;
      } catch (err) {
        await crmStore.logActivity({
          actor_name: "Scheduler",
          action: `Scheduled campaign "${camp.name}" failed`,
          entity_type: "campaign",
          entity_id: camp.id,
          severity: "error",
          details: { error: err instanceof Error ? err.message : "Unknown error" }
        });
      }
    }
  }
  if (!agentSettings.is_active || agentSettings.is_paused || !agentSettings.follow_up_enabled) {
    return { followUpsProcessed, campaignsTriggered };
  }
  if (!isWhatsAppConnected()) {
    return { followUpsProcessed, campaignsTriggered };
  }
  syncWaKnownPeersFromAuthDir(false);
  const followUps = await crmStore.getFollowUps();
  for (const job of followUps) {
    if (job.status !== "scheduled") continue;
    if (new Date(job.scheduled_for).getTime() > now) continue;
    const contact = await crmStore.getContactById(job.contact_id);
    if (!contact || contact.consent_status !== "opted_in" || contact.lead_classification === "Not Interested" || getWhatsAppPeerInfo(contact.phone_e164).in_wa_account) {
      await crmStore.updateFollowUp(job.id, { status: "skipped_opted_out" });
      continue;
    }
    const res = await sendWhatsAppTextMessage({
      toE164: contact.phone_e164,
      body: job.message_preview
    });
    if (res.ok) {
      followUpsProcessed++;
      await crmStore.updateFollowUp(job.id, { status: "sent", sent_at: (/* @__PURE__ */ new Date()).toISOString() });
      await crmStore.updateContact(contact.id, {
        follow_up_attempts: contact.follow_up_attempts + 1,
        follow_up_status: job.attempt_number >= job.max_attempts ? "completed" : "in_progress"
      });
      const conv = await crmStore.ensureConversation(contact.id);
      await crmStore.addMessage({
        conversation_id: conv.id,
        contact_id: contact.id,
        campaign_id: job.campaign_id,
        meta_message_id: res.meta_message_id || null,
        direction: "outbound",
        sender_type: "system_followup",
        message_type: "text",
        body: job.message_preview,
        media_file_id: null,
        media_url: null,
        meta_media_id: null,
        delivery_status: "sent",
        error_reason: null,
        classification: null,
        ai_model_used: agentSettings.model_name
      });
      if (job.attempt_number < job.max_attempts) {
        await crmStore.scheduleFollowUp({
          contact,
          campaign_id: job.campaign_id,
          attempt_number: job.attempt_number + 1,
          max_attempts: job.max_attempts,
          delay_hours: agentSettings.follow_up_interval_hours,
          message_preview: buildFollowUpText(
            contact.full_name,
            job.attempt_number + 1,
            contact.service_interest
          )
        });
      }
    } else {
      await crmStore.updateFollowUp(job.id, {
        status: "failed",
        error_message: res.error || "Failed to dispatch follow-up."
      });
    }
  }
  return { followUpsProcessed, campaignsTriggered };
}
var workerTimer = null;
function startBackgroundWorker() {
  if (workerTimer) return;
  workerTimer = setInterval(() => {
    void runDueFollowUpsAndSchedules().catch(() => {
    });
  }, 60 * 1e3);
}

// server.ts
dotenv.config({ path: ".env.local" });
dotenv.config();
var app = express();
app.set("trust proxy", 1);
app.use(
  express.json({
    limit: "10mb",
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    }
  })
);
app.use(express.urlencoded({ extended: true }));
function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}
var rateBuckets = /* @__PURE__ */ new Map();
function rateLimit(maxPerMinute) {
  return (req, res, next) => {
    const key = `${req.ip}:${req.path}`;
    const now = Date.now();
    const bucket = rateBuckets.get(key);
    if (!bucket || bucket.resetAt < now) {
      rateBuckets.set(key, { count: 1, resetAt: now + 6e4 });
      return next();
    }
    if (bucket.count >= maxPerMinute) {
      return res.status(429).json({ error: "Too many requests. Please wait a moment." });
    }
    bucket.count++;
    return next();
  };
}
async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "Authentication required." });
    }
    const token = authHeader.slice(7).trim();
    const session = verifySessionToken(token);
    if (session) {
      req.authUser = session;
      return next();
    }
    const supaProfile = await crmStore.verifySupabaseBearerToken(token);
    if (supaProfile) {
      req.authUser = {
        email: supaProfile.email,
        name: supaProfile.full_name,
        role: supaProfile.role,
        exp: Date.now() + 36e5
      };
      return next();
    }
    return res.status(401).json({ error: "Invalid or expired session." });
  } catch {
    return res.status(401).json({ error: "Invalid or expired session." });
  }
}
async function readMediaBuffer(storagePath) {
  const safeName = path10.basename(storagePath);
  const diskPath = path10.resolve(UPLOADS_DIR, safeName);
  if (diskPath.startsWith(UPLOADS_DIR + path10.sep) && fs10.existsSync(diskPath)) {
    return fs10.readFileSync(diskPath);
  }
  const sb = getSupabaseAdmin();
  if (sb) {
    const { data, error } = await sb.storage.from("voice-media").download(safeName);
    if (!error && data) {
      return Buffer.from(await data.arrayBuffer());
    }
  }
  return null;
}
var uploadMemory = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 16 * 1024 * 1024 }
});
function normalizeE164(raw) {
  const trimmed = String(raw || "").trim();
  const cleaned = trimmed.replace(/[\s\-().]/g, "");
  const withPlus = cleaned.startsWith("+") ? cleaned : cleaned.startsWith("00") ? `+${cleaned.slice(2)}` : `+${cleaned}`;
  const valid = /^\+[1-9]\d{6,14}$/.test(withPlus);
  return { e164: withPlus, valid };
}
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const parts = ip.split(".").map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === "::1" || lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80")) {
      return true;
    }
  }
  return false;
}
async function assertSafeExternalUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Only HTTP and HTTPS contact file URLs are supported.");
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("Localhost and internal network URLs are blocked.");
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error("Private IP addresses are blocked.");
    return parsed;
  }
  const resolved = await dns.lookup(host, { all: true });
  for (const addr of resolved) {
    if (isPrivateIp(addr.address)) {
      throw new Error("URL resolves to a restricted private network address.");
    }
  }
  return parsed;
}
app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    supabase: isSupabaseConfigured(),
    service_role: isSupabaseAdminConfigured()
  });
});
app.get("/api/status", (_req, res) => {
  res.json(getWhatsAppSessionStatus());
});
app.post(
  "/api/reset-qr",
  requireAuth,
  asyncHandler(async (req, res) => {
    const status = await resetWhatsAppSession();
    await crmStore.logActivity({
      actor_name: req.authUser.name,
      action: "Reset WhatsApp session and generated fresh QR code",
      entity_type: "whatsapp_session",
      severity: "info"
    });
    res.json(status);
  })
);
app.post(
  "/api/whatsapp/pairing-code",
  requireAuth,
  asyncHandler(async (req, res) => {
    const phone = String(req.body?.phone || "").trim();
    const result = await requestWhatsAppPairingCode(phone);
    if (!result.ok) return res.status(400).json(result);
    await crmStore.logActivity({
      actor_name: req.authUser.name,
      action: `Requested WhatsApp 8-digit pairing code for ${phone}`,
      entity_type: "whatsapp_session",
      severity: "info"
    });
    return res.json(result);
  })
);
app.post(
  "/api/whatsapp/disconnect",
  requireAuth,
  asyncHandler(async (req, res) => {
    const status = await disconnectWhatsAppSession();
    await crmStore.logActivity({
      actor_name: req.authUser.name,
      action: "Disconnected WhatsApp linked device",
      entity_type: "whatsapp_session",
      severity: "warning"
    });
    res.json(status);
  })
);
app.get(
  "/api/auth/status",
  asyncHandler(async (_req, res) => {
    const status = await crmStore.getAuthStatus();
    res.json(status);
  })
);
app.post(
  "/api/auth/setup",
  rateLimit(15),
  asyncHandler(async (req, res) => {
    const schema = z.object({
      email: z.string().email(),
      full_name: z.string().min(2).max(80),
      password: z.string().min(8).max(128)
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Provide a valid email, full name, and password (8+ chars)." });
    }
    try {
      const { user } = await crmStore.claimAdmin(
        parsed.data.email,
        parsed.data.full_name,
        parsed.data.password
      );
      const token = signSessionToken({
        email: user.email,
        name: user.full_name,
        role: "admin"
      });
      return res.json({ token, user });
    } catch (err) {
      return res.status(409).json({ error: err instanceof Error ? err.message : "Setup conflict." });
    }
  })
);
app.post(
  "/api/auth/login",
  rateLimit(20),
  asyncHandler(async (req, res) => {
    const schema = z.object({
      email: z.string().min(1),
      password: z.string().min(1)
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Email and password are required." });
    }
    const result = await crmStore.verifyAdminLogin(parsed.data.email, parsed.data.password);
    if (!result) {
      return res.status(401).json({ error: "Invalid email or password." });
    }
    const token = signSessionToken({
      email: result.user.email,
      name: result.user.full_name,
      role: result.user.role
    });
    return res.json({ token, user: result.user });
  })
);
app.get("/api/auth/me", requireAuth, (req, res) => {
  const u = req.authUser;
  return res.json({
    user: {
      id: u.email,
      email: u.email,
      full_name: u.name,
      role: u.role,
      is_active: true,
      created_at: (/* @__PURE__ */ new Date()).toISOString()
    }
  });
});
app.get(
  "/api/dashboard/metrics",
  requireAuth,
  asyncHandler(async (req, res) => {
    const daysParam = Number(req.query.days || 0);
    const rangeDays = Number.isFinite(daysParam) && daysParam > 0 ? daysParam : void 0;
    res.json(await crmStore.getDashboardMetrics(rangeDays));
  })
);
app.get(
  "/api/whatsapp/settings",
  requireAuth,
  asyncHandler(async (_req, res) => {
    const s = getWhatsAppSessionStatus();
    res.json({
      has_access_token: false,
      token_last4: "",
      has_app_secret: false,
      app_secret_last4: "",
      phone_number_id: s.phoneNumber || "",
      waba_id: "",
      app_id: "",
      webhook_verify_token: "",
      webhook_callback_url: "",
      connection_status: s.connected ? "connected" : s.lastError ? "error" : "disconnected",
      connected_phone_number: s.phoneNumber,
      verified_name: s.userName,
      last_verified_at: s.connected ? s.updatedAt : null,
      last_error: s.lastError,
      updated_at: s.updatedAt
    });
  })
);
app.post(
  "/api/whatsapp/test-message",
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      to_phone: z.string().min(6),
      message: z.string().min(1).max(1e3)
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Valid phone number and message required." });
    const { e164, valid } = normalizeE164(parsed.data.to_phone);
    if (!valid) return res.status(400).json({ error: "Phone number must be valid international E.164 format." });
    const result = await sendWhatsAppTextMessage({
      toE164: e164,
      body: parsed.data.message
    });
    await crmStore.logActivity({
      actor_name: req.authUser.name,
      action: result.ok ? `Sent test WhatsApp message to ${e164}` : `Test message to ${e164} failed`,
      entity_type: "whatsapp",
      severity: result.ok ? "success" : "error",
      details: { meta_message_id: result.meta_message_id, error: result.error }
    });
    if (!result.ok) return res.status(400).json(result);
    return res.json(result);
  })
);
app.get(
  "/api/ai/settings",
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(await crmStore.getAIAgentSettings());
  })
);
app.put(
  "/api/ai/settings",
  requireAuth,
  asyncHandler(async (req, res) => {
    const updated = await crmStore.updateAIAgentSettings(req.body);
    await crmStore.logActivity({
      actor_name: req.authUser.name,
      action: `Updated AI Agent configuration (Active: ${updated.is_active}, Paused: ${updated.is_paused})`,
      entity_type: "ai_agent",
      severity: "info"
    });
    res.json(updated);
  })
);
app.post(
  "/api/ai/test-reply",
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      customer_name: z.string().default("Test Customer"),
      service_interest: z.string().default("Website Development"),
      incoming_message: z.string().min(1)
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Incoming message text is required." });
    try {
      const agentSettings = await crmStore.getAIAgentSettings();
      const dummyContact = {
        id: "sandbox",
        full_name: parsed.data.customer_name,
        phone_e164: "+10000000000",
        email: "",
        company: "",
        service_interest: parsed.data.service_interest,
        consent_status: "opted_in",
        lead_classification: "No Response",
        lead_status: "new",
        follow_up_status: "none",
        follow_up_attempts: 0,
        last_message_text: null,
        last_message_at: null,
        last_reply_text: null,
        last_reply_at: null,
        last_customer_inbound_at: null,
        assigned_agent_id: null,
        ai_paused: false,
        notes: "",
        source: "sandbox",
        created_at: (/* @__PURE__ */ new Date()).toISOString(),
        updated_at: (/* @__PURE__ */ new Date()).toISOString()
      };
      const result = await analyzeAndReplyToCustomerMessage({
        agentSettings,
        contact: dummyContact,
        incomingText: parsed.data.incoming_message,
        history: []
      });
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: err instanceof Error ? err.message : "Gemini test failed." });
    }
  })
);
app.post(
  "/api/ai/suggest-reply",
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      conversation_id: z.string().min(1),
      hint: z.string().optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Conversation ID is required." });
    const convs = await crmStore.getConversationsWithDetails();
    const conv = convs.find((c) => c.id === parsed.data.conversation_id);
    if (!conv) return res.status(404).json({ error: "Conversation not found." });
    try {
      const [history, agentSettings] = await Promise.all([
        crmStore.getMessagesForConversation(conv.id),
        crmStore.getAIAgentSettings()
      ]);
      const suggestion = await generateSuggestedReply({
        agentSettings,
        contact: conv.contact,
        history,
        adminHint: parsed.data.hint
      });
      return res.json({ suggestion });
    } catch (err) {
      return res.status(500).json({ error: err instanceof Error ? err.message : "Failed to draft reply." });
    }
  })
);
app.get(
  "/api/contacts",
  requireAuth,
  asyncHandler(async (_req, res) => {
    const [contacts, msgCounts] = await Promise.all([
      crmStore.getContacts(),
      crmStore.getContactMessageCounts()
    ]);
    const enriched = contacts.map((c) => {
      const counts = msgCounts[c.id] || { outbound: 0, inbound: 0, total: 0 };
      const waPeer = getWhatsAppPeerInfo(c.phone_e164);
      return {
        ...c,
        outbound_message_count: counts.outbound,
        inbound_message_count: counts.inbound,
        total_message_count: counts.total,
        never_messaged: counts.outbound === 0 && !c.last_message_at,
        in_wa_account: waPeer.in_wa_account,
        wa_has_chat: waPeer.wa_has_chat,
        wa_has_messages: waPeer.wa_has_messages,
        wa_saved_name: waPeer.wa_saved_name || c.whatsapp_name || null
      };
    });
    res.json(enriched);
  })
);
app.post(
  "/api/contacts/check-whatsapp",
  requireAuth,
  asyncHandler(async (req, res) => {
    const rawPhone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
    const rawPhones = Array.isArray(req.body?.phones) ? req.body.phones : [];
    const list = rawPhone ? [rawPhone] : rawPhones;
    if (list.length === 0) {
      return res.status(400).json({ error: "Provide phone or phones array." });
    }
    const defaultCc = String(req.body?.default_country_code ?? "92").replace(/\D/g, "") || "92";
    const [allContacts, msgCounts] = await Promise.all([
      crmStore.getContacts(),
      crmStore.getContactMessageCounts()
    ]);
    const byPhone = new Map(allContacts.map((c) => [c.phone_e164, c]));
    const normalizedList = list.map((p) => ({ raw: p, ...normalizeSmartPhone(p, defaultCc) }));
    const validE164s = normalizedList.filter((x) => x.valid).map((x) => x.e164);
    const waChecks = validE164s.length > 0 ? await checkNumbersOnWhatsApp(validE164s) : {};
    const results = normalizedList.map((item) => {
      const existing = item.valid ? byPhone.get(item.e164) || null : null;
      const counts = existing ? msgCounts[existing.id] || { outbound: 0, inbound: 0, total: 0 } : null;
      const wa = item.valid ? waChecks[item.e164] || {
        ...getWhatsAppPeerInfo(item.e164),
        registered_on_wa: null
      } : {
        in_wa_account: false,
        wa_has_chat: false,
        wa_has_messages: false,
        wa_saved_name: null,
        registered_on_wa: null
      };
      return {
        phone_raw: item.raw,
        phone_e164: item.e164,
        valid: item.valid,
        already_in_crm: Boolean(existing),
        crm_contact_name: existing?.full_name || null,
        crm_messaged: Boolean(existing && ((counts?.outbound || 0) > 0 || existing.last_message_at)),
        whatsapp_connected: isWhatsAppConnected(),
        ...wa
      };
    });
    return res.json(rawPhone ? results[0] : { results });
  })
);
app.post(
  "/api/contacts/bulk-send",
  requireAuth,
  asyncHandler(async (req, res) => {
    if (!isWhatsAppConnected()) {
      return res.status(400).json({ error: "WhatsApp is not connected. Please link WhatsApp first." });
    }
    const messageText = String(req.body?.message_text || "").trim();
    const voiceMediaId = String(req.body?.voice_media_id || "").trim();
    const attachmentMediaId = String(req.body?.attachment_media_id || "").trim();
    const attachmentCaption = String(req.body?.attachment_caption || "").trim();
    const contactIds = Array.isArray(req.body?.contact_ids) ? req.body.contact_ids : [];
    const onlyNeverMessaged = Boolean(req.body?.only_never_messaged);
    const skipExistingWhatsApp = req.body?.skip_existing_whatsapp !== false;
    const category = String(req.body?.category || "").trim().toLowerCase();
    const limit = Number(req.body?.limit || 0);
    const staggerSeconds = Math.max(3, Math.min(60, Number(req.body?.stagger_seconds ?? 6)));
    if (!messageText && !voiceMediaId && !attachmentMediaId) {
      return res.status(400).json({ error: "Provide a text message, a voice note, or a media file to send." });
    }
    syncWaKnownPeersFromAuthDir(true);
    const [allContacts, msgCounts] = await Promise.all([
      crmStore.getContacts(),
      crmStore.getContactMessageCounts()
    ]);
    let skippedOnWhatsApp = 0;
    let targets = allContacts.filter((c) => {
      if (c.consent_status === "opted_out") return false;
      if (contactIds.length > 0 && !contactIds.includes(c.id)) return false;
      if (category && category !== "all" && !c.service_interest.toLowerCase().includes(category)) return false;
      if (skipExistingWhatsApp && getWhatsAppPeerInfo(c.phone_e164).in_wa_account) {
        skippedOnWhatsApp++;
        return false;
      }
      if (onlyNeverMessaged) {
        const counts = msgCounts[c.id] || { outbound: 0, inbound: 0, total: 0 };
        if (counts.outbound > 0 || Boolean(c.last_message_at)) return false;
      }
      return true;
    });
    if (limit > 0 && targets.length > limit) {
      targets = targets.slice(0, limit);
    }
    if (targets.length === 0) {
      return res.status(400).json({
        error: skippedOnWhatsApp > 0 ? `No eligible contacts left \u2014 ${skippedOnWhatsApp} contact(s) were skipped because they are already on your WhatsApp.` : "No eligible contacts matched your selection."
      });
    }
    const voiceFile = voiceMediaId ? await crmStore.getMediaFileById(voiceMediaId) : null;
    const attachFile = attachmentMediaId ? await crmStore.getMediaFileById(attachmentMediaId) : null;
    if (voiceMediaId && !voiceFile) {
      return res.status(404).json({ error: "Selected voice note was not found in Media Library." });
    }
    if (attachmentMediaId && !attachFile) {
      return res.status(404).json({ error: "Selected media file was not found in Media Library." });
    }
    const renderTemplate = (tpl, c) => tpl.replace(/\{\{\s*name\s*\}\}/gi, c.full_name || "there").replace(/\{\{\s*company\s*\}\}/gi, c.company || "").replace(/\{\{\s*service\s*\}\}/gi, c.service_interest || "").replace(/\{\{\s*phone\s*\}\}/gi, c.phone_e164 || "").trim();
    const actorName = req.authUser.name;
    void (async () => {
      for (let i = 0; i < targets.length; i++) {
        const c = targets[i];
        if (i > 0) {
          const jitterMs = Math.floor(Math.random() * 3e3);
          await new Promise((r) => setTimeout(r, staggerSeconds * 1e3 + jitterMs));
        }
        try {
          const conv = await crmStore.ensureConversation(c.id);
          if (messageText) {
            const body = renderTemplate(messageText, c);
            await sendWhatsAppTyping(c.phone_e164, true).catch(() => {
            });
            await new Promise((r) => setTimeout(r, 900));
            const sent = await sendWhatsAppTextMessage({ toE164: c.phone_e164, body });
            await sendWhatsAppTyping(c.phone_e164, false).catch(() => {
            });
            await crmStore.addMessage({
              conversation_id: conv.id,
              contact_id: c.id,
              campaign_id: null,
              meta_message_id: sent.meta_message_id || null,
              direction: "outbound",
              sender_type: "human_admin",
              message_type: "text",
              body,
              media_file_id: null,
              media_url: null,
              meta_media_id: null,
              delivery_status: sent.ok ? "sent" : "failed",
              error_reason: sent.ok ? null : sent.error || "Failed to send",
              classification: null,
              ai_model_used: "bulk-broadcast"
            });
          }
          if (voiceFile) {
            const diskPath = path10.join(UPLOADS_DIR, voiceFile.file_name);
            if (fs10.existsSync(diskPath)) {
              const buffer = fs10.readFileSync(diskPath);
              const sent = await sendWhatsAppAudioMessage({
                toE164: c.phone_e164,
                buffer,
                mimetype: voiceFile.mime_type || "audio/mp4",
                ptt: true
              });
              await crmStore.addMessage({
                conversation_id: conv.id,
                contact_id: c.id,
                campaign_id: null,
                meta_message_id: sent.meta_message_id || null,
                direction: "outbound",
                sender_type: "human_admin",
                message_type: "audio",
                body: `[Voice Note: ${voiceFile.title}]`,
                media_file_id: voiceFile.id,
                media_url: voiceFile.public_url,
                meta_media_id: null,
                delivery_status: sent.ok ? "sent" : "failed",
                error_reason: sent.ok ? null : sent.error || "Failed to send voice note",
                classification: null,
                ai_model_used: "bulk-broadcast"
              });
            }
          }
          if (attachFile) {
            const diskPath = path10.join(UPLOADS_DIR, attachFile.file_name);
            if (fs10.existsSync(diskPath)) {
              const buffer = fs10.readFileSync(diskPath);
              const caption = attachmentCaption ? renderTemplate(attachmentCaption, c) : "";
              const mType = attachFile.mime_type.startsWith("image/") ? "image" : attachFile.mime_type.startsWith("video/") ? "video" : attachFile.mime_type.startsWith("audio/") ? "audio" : "document";
              const sent = await sendWhatsAppMediaMessage({
                toE164: c.phone_e164,
                mediaType: mType,
                buffer,
                mimetype: attachFile.mime_type || "application/octet-stream",
                fileName: attachFile.file_name,
                caption: caption || void 0
              });
              await crmStore.addMessage({
                conversation_id: conv.id,
                contact_id: c.id,
                campaign_id: null,
                meta_message_id: sent.meta_message_id || null,
                direction: "outbound",
                sender_type: "human_admin",
                message_type: mType,
                body: caption || `[${mType.toUpperCase()}: ${attachFile.title}]`,
                media_file_id: attachFile.id,
                media_url: attachFile.public_url,
                meta_media_id: null,
                delivery_status: sent.ok ? "sent" : "failed",
                error_reason: sent.ok ? null : sent.error || "Failed to send media",
                classification: null,
                ai_model_used: "bulk-broadcast"
              });
            }
          }
        } catch {
        }
      }
      await crmStore.logActivity({
        actor_name: actorName,
        action: `Completed bulk broadcast to ${targets.length} contact(s)`,
        entity_type: "contact_broadcast",
        severity: "success"
      });
    })();
    await crmStore.logActivity({
      actor_name: actorName,
      action: `Started bulk WhatsApp broadcast to ${targets.length} contact(s)${onlyNeverMessaged ? " (unmessaged only)" : ""} (~${staggerSeconds}s gap)`,
      entity_type: "contact_broadcast",
      severity: "info"
    });
    return res.json({
      ok: true,
      queued: targets.length,
      stagger_seconds: staggerSeconds
    });
  })
);
app.post(
  "/api/contacts",
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      full_name: z.string().min(1),
      phone: z.string().min(6),
      email: z.string().optional(),
      company: z.string().optional(),
      service_interest: z.string().optional(),
      consent_status: z.enum(["opted_in", "pending", "opted_out"]).default("opted_in"),
      notes: z.string().optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Valid name and phone number required." });
    const { e164, valid } = normalizeSmartPhone(parsed.data.phone, "92");
    if (!valid) {
      return res.status(400).json({
        error: "Invalid phone number (use 03xx-xxxxxxx or +923xxxxxxxxx)."
      });
    }
    const waCheckMap = await checkNumbersOnWhatsApp([e164]);
    const waCheck = waCheckMap[e164] || {
      ...getWhatsAppPeerInfo(e164),
      registered_on_wa: null
    };
    if (waCheck.in_wa_account && req.body?.force_add_existing_whatsapp !== true) {
      return res.status(409).json({
        error: `Ye number pehle se aap ke WhatsApp par maujood hai${waCheck.wa_saved_name ? ` (${waCheck.wa_saved_name})` : ""} \u2014 is liye list mein add nahi kiya gaya aur na hi koi message bheja gaya.`,
        already_on_whatsapp: true,
        whatsapp_check: waCheck
      });
    }
    const { contact, created } = await crmStore.upsertContact({
      full_name: parsed.data.full_name,
      phone_e164: e164,
      email: parsed.data.email,
      company: parsed.data.company,
      service_interest: parsed.data.service_interest,
      consent_status: parsed.data.consent_status,
      notes: parsed.data.notes,
      source: "manual"
    });
    let workflowTrigger = { workflowsFound: 0, contactsQueued: 0 };
    if (created) {
      workflowTrigger = triggerNewContactWorkflows([contact], "contact_added");
    }
    await crmStore.logActivity({
      actor_name: req.authUser.name,
      action: `${created ? "Added" : "Updated"} contact ${contact.full_name} (${contact.phone_e164})${waCheck.in_wa_account ? " [Already on WhatsApp]" : ""}`,
      entity_type: "contact",
      entity_id: contact.id,
      severity: "info"
    });
    res.json({
      contact: {
        ...contact,
        in_wa_account: waCheck.in_wa_account,
        wa_has_chat: waCheck.wa_has_chat,
        wa_has_messages: waCheck.wa_has_messages,
        wa_saved_name: waCheck.wa_saved_name
      },
      created,
      workflows_triggered: workflowTrigger.workflowsFound,
      whatsapp_check: waCheck
    });
  })
);
app.patch(
  "/api/contacts/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    const updated = await crmStore.updateContact(String(req.params.id), req.body);
    if (!updated) return res.status(404).json({ error: "Contact not found." });
    res.json(updated);
  })
);
app.post(
  "/api/contacts/:id/sync-profile",
  requireAuth,
  asyncHandler(async (req, res) => {
    const contact = await crmStore.getContactById(String(req.params.id));
    if (!contact) return res.status(404).json({ error: "Contact not found." });
    if (!isWhatsAppConnected()) {
      return res.status(400).json({ error: "WhatsApp is not linked yet." });
    }
    const syncRes = await fetchWhatsAppContactProfile(contact.phone_e164);
    void subscribeToContactPresence(contact.phone_e164);
    const refreshed = await crmStore.getContactById(contact.id) || contact;
    return res.json({ ok: syncRes.ok, contact: refreshed });
  })
);
app.delete(
  "/api/contacts/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    const ok = await crmStore.deleteContact(String(req.params.id));
    if (!ok) return res.status(404).json({ error: "Contact not found." });
    res.json({ ok: true });
  })
);
async function parseSpreadsheetBuffer(buf, ext) {
  if (ext === ".csv") {
    return parseCsvText(buf.toString("utf8"));
  }
  return parseXlsxBuffer(buf);
}
app.post(
  "/api/contacts/parse",
  requireAuth,
  uploadMemory.single("file"),
  asyncHandler(async (req, res) => {
    try {
      let fileName = "manual-entry";
      let fileType = "manual";
      let storagePath;
      let sourceUrl;
      const rawUseAi = req.body?.use_ai;
      const useAI = rawUseAi === void 0 ? true : String(rawUseAi) !== "false";
      const defaultCountryCode = String(req.body?.default_country_code ?? "92").replace(/\D/g, "");
      const defaultCategory = String(req.body?.default_category || "").trim() || "General Lead";
      const allContacts = await crmStore.getContacts();
      const existingPhones = new Set(allContacts.map((c) => c.phone_e164));
      const parseOpts = {
        useAI,
        defaultCountryCode,
        defaultCategory,
        existingPhones
      };
      let parsedResult;
      if (req.file) {
        const ext = path10.extname(req.file.originalname).toLowerCase();
        fileName = req.file.originalname;
        fileType = ext.replace(".", "") || "file";
        const sb = getSupabaseAdmin();
        if (sb) {
          const safeKey = `${crypto6.randomUUID()}${ext.replace(/[^a-zA-Z0-9.]/g, "")}`;
          const { error: upErr } = await sb.storage.from("contact-imports").upload(safeKey, req.file.buffer, {
            contentType: req.file.mimetype || "application/octet-stream",
            upsert: true
          });
          if (!upErr) storagePath = safeKey;
        }
        if ([".txt", ".md", ".log", ".vcf", ".json"].includes(ext) || !ext) {
          const text = req.file.buffer.toString("utf8");
          parsedResult = await smartParseRawText(text, parseOpts);
        } else if (ext === ".tsv") {
          const text = req.file.buffer.toString("utf8");
          const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
          if (lines.length >= 2) {
            const headers = lines[0].split("	").map((h) => h.trim());
            const records = lines.slice(1).map((line) => {
              const cells = line.split("	");
              const obj = {};
              headers.forEach((h, i) => {
                obj[h || `col_${i}`] = (cells[i] || "").trim();
              });
              return obj;
            });
            parsedResult = await smartParseTabularRows(records, parseOpts);
          } else {
            parsedResult = await smartParseRawText(text, parseOpts);
          }
        } else if (ext === ".csv") {
          const text = req.file.buffer.toString("utf8");
          const csvRows = parseCsvText(text);
          parsedResult = await smartParseTabularRows(csvRows, parseOpts);
        } else {
          const xlsxRows = await parseSpreadsheetBuffer(req.file.buffer, ext);
          parsedResult = await smartParseTabularRows(xlsxRows, parseOpts);
        }
      } else if (req.body.file_url) {
        const url = await assertSafeExternalUrl(String(req.body.file_url));
        sourceUrl = url.toString();
        fileName = path10.basename(url.pathname) || "remote-import.csv";
        const resp = await fetch(sourceUrl, { signal: AbortSignal.timeout(12e3) });
        if (!resp.ok) return res.status(400).json({ error: `Unable to fetch URL (HTTP ${resp.status}).` });
        const buf = Buffer.from(await resp.arrayBuffer());
        const urlExt = path10.extname(url.pathname).toLowerCase() || ".csv";
        fileType = urlExt.replace(".", "") || "csv";
        if ([".txt", ".vcf", ".json", ".md"].includes(urlExt)) {
          parsedResult = await smartParseRawText(buf.toString("utf8"), parseOpts);
        } else {
          const rows = await parseSpreadsheetBuffer(buf, urlExt);
          parsedResult = await smartParseTabularRows(rows, parseOpts);
        }
      } else if (req.body.manual_lines) {
        const rawText = String(req.body.manual_lines);
        parsedResult = await smartParseRawText(rawText, parseOpts);
      } else {
        return res.status(400).json({ error: "Upload a file, paste any text/contacts, or provide a valid URL." });
      }
      const validPhones = parsedResult.rows.filter((r) => r.is_valid_e164 && r.phone_e164).map((r) => r.phone_e164);
      const [msgCounts, waCheckMap] = await Promise.all([
        crmStore.getContactMessageCounts(),
        validPhones.length > 0 ? checkNumbersOnWhatsApp(validPhones) : Promise.resolve({})
      ]);
      const crmByPhone = new Map(allContacts.map((c) => [c.phone_e164, c]));
      const preview = parsedResult.rows.map((r) => {
        const wa = r.is_valid_e164 && r.phone_e164 ? waCheckMap[r.phone_e164] : void 0;
        const existingCrm = r.is_valid_e164 && r.phone_e164 ? crmByPhone.get(r.phone_e164) : void 0;
        const existingCounts = existingCrm ? msgCounts[existingCrm.id] : void 0;
        const hasPriorCrmChat = Boolean(existingCrm && ((existingCounts?.total || 0) > 0 || existingCrm.last_message_at));
        const alreadyOnWa = Boolean(wa?.in_wa_account || hasPriorCrmChat);
        return {
          ...r,
          // Never auto-select numbers that already exist on user's WhatsApp or have prior chat history
          approved: alreadyOnWa ? false : r.approved,
          in_wa_account: alreadyOnWa,
          wa_has_chat: Boolean(wa?.wa_has_chat || hasPriorCrmChat),
          wa_has_messages: Boolean(wa?.wa_has_messages || hasPriorCrmChat),
          wa_saved_name: wa?.wa_saved_name || existingCrm?.whatsapp_name || null,
          registered_on_wa: wa ? wa.registered_on_wa : null
        };
      });
      const validCount = preview.filter((r) => r.is_valid_e164 && !r.is_duplicate && !r.in_wa_account).length;
      const dupCount = preview.filter((r) => r.is_duplicate).length;
      const invalidCount = preview.filter((r) => !r.is_valid_e164).length;
      const onWaAccountCount = preview.filter((r) => r.in_wa_account).length;
      await crmStore.recordUploadedFile({
        file_name: fileName,
        file_type: fileType,
        storage_path: storagePath,
        source_url: sourceUrl,
        total_rows: preview.length,
        valid_rows: validCount,
        duplicate_rows: dupCount,
        invalid_rows: invalidCount
      });
      return res.json({
        total: preview.length,
        valid_count: validCount,
        duplicate_count: dupCount,
        invalid_count: invalidCount,
        on_whatsapp_account_count: onWaAccountCount,
        whatsapp_connected: isWhatsAppConnected(),
        rows: preview,
        meta: parsedResult.meta
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : "Failed to parse contact file." });
    }
  })
);
app.post(
  "/api/contacts/commit",
  requireAuth,
  asyncHandler(async (req, res) => {
    syncWaKnownPeersFromAuthDir(true);
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    const defaultCountryCode = String(req.body?.default_country_code ?? "92").replace(/\D/g, "");
    const triggerWorkflows = req.body?.trigger_workflows !== false;
    const skipExistingWhatsApp = req.body?.skip_existing_whatsapp !== false;
    let imported = 0;
    let skipped = 0;
    let skippedOnWhatsApp = 0;
    const savedContacts = [];
    for (const row of rows) {
      if (!row.approved) {
        if (row.in_wa_account) skippedOnWhatsApp++;
        skipped++;
        continue;
      }
      const norm = normalizeSmartPhone(row.phone_e164 || row.phone_raw, defaultCountryCode);
      if (!norm.valid) {
        skipped++;
        continue;
      }
      if (skipExistingWhatsApp && (row.in_wa_account || getWhatsAppPeerInfo(norm.e164).in_wa_account)) {
        skipped++;
        skippedOnWhatsApp++;
        continue;
      }
      const up = await crmStore.upsertContact({
        full_name: String(row.full_name || "").trim() || norm.e164,
        phone_e164: norm.e164,
        email: String(row.email || "").trim(),
        company: String(row.company || "").trim(),
        service_interest: String(row.service_interest || "").trim() || "General Lead",
        consent_status: row.consent_status || "opted_in",
        notes: String(row.notes || "").trim(),
        source: "import"
      });
      savedContacts.push(up.contact);
      imported++;
    }
    let workflowTrigger = { workflowsFound: 0, contactsQueued: 0 };
    if (triggerWorkflows && savedContacts.length > 0) {
      workflowTrigger = triggerNewContactWorkflows(savedContacts, "contact_import", 6);
    }
    await crmStore.logActivity({
      actor_name: req.authUser.name,
      action: `Imported ${imported} contacts (${skipped} skipped${skippedOnWhatsApp > 0 ? `, ${skippedOnWhatsApp} already on WhatsApp` : ""})${workflowTrigger.contactsQueued > 0 ? ` \xB7 Auto-triggered ${workflowTrigger.workflowsFound} workflow(s)` : ""}`,
      entity_type: "contact_import",
      severity: "success"
    });
    res.json({
      imported,
      skipped,
      skipped_on_whatsapp: skippedOnWhatsApp,
      workflows_triggered: workflowTrigger.workflowsFound,
      contacts_queued: workflowTrigger.contactsQueued
    });
  })
);
app.get(
  "/api/contacts/export",
  requireAuth,
  asyncHandler(async (_req, res) => {
    const contacts = await crmStore.getContacts();
    const headers = [
      "Name",
      "Phone (E.164)",
      "Email",
      "Company",
      "Service Interest",
      "Consent Status",
      "Lead Classification",
      "Lead Status",
      "Follow-up Status",
      "Notes"
    ];
    const escapeCsv = (val) => `"${String(val || "").replace(/"/g, '""')}"`;
    const csvRows = [
      headers.join(","),
      ...contacts.map(
        (c) => [
          c.full_name,
          c.phone_e164,
          c.email,
          c.company,
          c.service_interest,
          c.consent_status,
          c.lead_classification,
          c.lead_status,
          c.follow_up_status,
          c.notes
        ].map(escapeCsv).join(",")
      )
    ];
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="relaypulse-contacts.csv"');
    res.send(csvRows.join("\n"));
  })
);
app.get(
  "/api/campaigns",
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(await crmStore.getCampaigns());
  })
);
app.get(
  "/api/campaigns/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    const camp = await crmStore.getCampaignById(String(req.params.id));
    if (!camp) return res.status(404).json({ error: "Campaign not found." });
    const items = await crmStore.getCampaignContacts(camp.id);
    res.json({ campaign: camp, contacts: items });
  })
);
app.post(
  "/api/campaigns/draft",
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      natural_language_prompt: z.string().min(3),
      objective: z.string().min(2),
      target_audience: z.string().default("All Opted-In Contacts"),
      ai_instructions: z.string().default(""),
      custom_message_template: z.string().optional(),
      contact_ids: z.array(z.string()).optional(),
      max_contacts: z.number().int().min(1).max(500).default(50)
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Campaign prompt and objective are required." });
    const allContacts = (await crmStore.getContacts()).filter((c) => c.consent_status === "opted_in");
    const selected = parsed.data.contact_ids && parsed.data.contact_ids.length > 0 ? allContacts.filter((c) => parsed.data.contact_ids.includes(c.id)) : allContacts;
    const targetContacts = selected.slice(0, parsed.data.max_contacts);
    if (targetContacts.length === 0) {
      return res.status(400).json({
        error: "No opted-in contacts available. Import or approve opted-in contacts before creating a campaign."
      });
    }
    try {
      const generated = await generateCampaignDrafts({
        agentSettings: await crmStore.getAIAgentSettings(),
        naturalLanguagePrompt: parsed.data.natural_language_prompt,
        objective: parsed.data.objective,
        targetAudience: parsed.data.target_audience,
        aiInstructions: parsed.data.ai_instructions,
        customMessageTemplate: parsed.data.custom_message_template,
        contacts: targetContacts
      });
      return res.json({ ...generated, target_contacts: targetContacts });
    } catch (err) {
      return res.status(500).json({ error: err instanceof Error ? err.message : "Failed to generate AI campaign drafts." });
    }
  })
);
app.post(
  "/api/campaigns",
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      name: z.string().min(2),
      description: z.string().default(""),
      objective: z.string().min(2),
      natural_language_prompt: z.string().min(2),
      target_audience: z.string().default("All Opted-In Contacts"),
      message_type: z.enum(["text", "voice", "template"]).default("text"),
      custom_message_template: z.string().default(""),
      media_file_id: z.string().nullable().default(null),
      template_name: z.string().default(""),
      template_language: z.string().default("en_US"),
      ai_instructions: z.string().default(""),
      max_contacts: z.number().int().min(1).max(1e3).default(100),
      daily_limit: z.number().int().min(1).max(2e3).default(250),
      follow_up_enabled: z.boolean().default(true),
      follow_up_interval_hours: z.number().int().min(1).max(168).default(24),
      max_follow_ups: z.number().int().min(1).max(5).default(3),
      scheduled_at: z.string().nullable().default(null),
      approve_now: z.boolean().default(false),
      drafts: z.array(z.object({ contact_id: z.string(), generated_message: z.string() })).min(1)
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid campaign configuration or missing drafts." });
    const d = parsed.data;
    const campaign = await crmStore.createCampaign(
      {
        name: d.name,
        description: d.description,
        objective: d.objective,
        natural_language_prompt: d.natural_language_prompt,
        target_audience: d.target_audience,
        message_type: d.message_type,
        custom_message_template: d.custom_message_template,
        media_file_id: d.media_file_id,
        template_name: d.template_name,
        template_language: d.template_language,
        ai_instructions: d.ai_instructions,
        max_contacts: d.max_contacts,
        daily_limit: d.daily_limit,
        follow_up_enabled: d.follow_up_enabled,
        follow_up_interval_hours: d.follow_up_interval_hours,
        max_follow_ups: d.max_follow_ups,
        scheduled_at: d.scheduled_at,
        approval_status: d.approve_now ? "approved" : "pending_approval",
        execution_status: d.scheduled_at ? "scheduled" : "idle"
      },
      d.drafts
    );
    await crmStore.logActivity({
      actor_name: req.authUser.name,
      action: `Created campaign "${campaign.name}" (${campaign.approval_status})`,
      entity_type: "campaign",
      entity_id: campaign.id,
      severity: "info"
    });
    res.json(campaign);
  })
);
app.post(
  "/api/campaigns/:id/approve",
  requireAuth,
  asyncHandler(async (req, res) => {
    const approved = Boolean(req.body?.approved ?? true);
    const camp = await crmStore.updateCampaign(String(req.params.id), {
      approval_status: approved ? "approved" : "rejected",
      approved_at: approved ? (/* @__PURE__ */ new Date()).toISOString() : null
    });
    if (!camp) return res.status(404).json({ error: "Campaign not found." });
    await crmStore.logActivity({
      actor_name: req.authUser.name,
      action: `${approved ? "Approved" : "Rejected"} campaign "${camp.name}"`,
      entity_type: "campaign",
      entity_id: camp.id,
      severity: approved ? "success" : "warning"
    });
    res.json(camp);
  })
);
app.post(
  "/api/campaigns/:id/launch",
  requireAuth,
  asyncHandler(async (req, res) => {
    try {
      const summary = await executeCampaignRun(String(req.params.id), req.authUser.name);
      res.json({
        ok: true,
        summary,
        campaign: await crmStore.getCampaignById(String(req.params.id))
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to launch campaign." });
    }
  })
);
app.get(
  "/api/conversations",
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(await crmStore.getConversationsWithDetails());
  })
);
app.get(
  "/api/conversations/:id/messages",
  requireAuth,
  asyncHandler(async (req, res) => {
    const convId = String(req.params.id);
    const messages = await crmStore.getMessagesForConversation(convId);
    void crmStore.updateConversation(convId, { unread_count: 0 }).catch(() => {
    });
    res.json(messages);
  })
);
app.patch(
  "/api/conversations/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    const updated = await crmStore.updateConversation(String(req.params.id), req.body);
    if (!updated) return res.status(404).json({ error: "Conversation not found." });
    res.json(updated);
  })
);
app.post(
  "/api/conversations/:id/read",
  requireAuth,
  asyncHandler(async (req, res) => {
    const conv = await crmStore.getConversationByIdWithContact(String(req.params.id));
    if (!conv) return res.status(404).json({ error: "Conversation not found." });
    await crmStore.markConversationRead(conv.id);
    if (isWhatsAppConnected()) {
      void markWhatsAppChatRead(conv.contact.phone_e164);
      void subscribeToContactPresence(conv.contact.phone_e164);
      const meta = crmStore.getContactWhatsAppProfile(conv.contact.phone_e164);
      const isStale = !meta?.last_fetched_at || Date.now() - new Date(meta.last_fetched_at).getTime() > 3 * 60 * 60 * 1e3;
      if (!meta?.avatar_url || isStale) {
        void fetchWhatsAppContactProfile(conv.contact.phone_e164);
      }
    }
    return res.json({ ok: true });
  })
);
app.post(
  "/api/conversations/:id/send",
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      message_type: z.enum(["text", "audio"]).default("text"),
      body: z.string().default(""),
      media_file_id: z.string().optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid message payload." });
    const conv = await crmStore.getConversationByIdWithContact(String(req.params.id));
    if (!conv) return res.status(404).json({ error: "Conversation not found." });
    if (conv.contact.consent_status === "opted_out") {
      return res.status(403).json({ error: "Contact has opted out. Messaging is blocked." });
    }
    if (!isWhatsAppConnected()) {
      return res.status(400).json({
        error: "WhatsApp device is not linked. Scan the QR code in WhatsApp Link first."
      });
    }
    if (parsed.data.message_type === "audio" && parsed.data.media_file_id) {
      const media = await crmStore.getMediaFileById(parsed.data.media_file_id);
      if (!media) return res.status(404).json({ error: "Audio file not found." });
      const buffer = await readMediaBuffer(media.storage_path);
      if (!buffer) {
        return res.status(404).json({ error: "Audio file missing from storage." });
      }
      const sendRes2 = await sendWhatsAppAudioMessage({
        toE164: conv.contact.phone_e164,
        buffer,
        mimetype: media.mime_type || "audio/mp4",
        ptt: true
      });
      const msg2 = await crmStore.addMessage({
        conversation_id: conv.id,
        contact_id: conv.contact.id,
        campaign_id: null,
        meta_message_id: sendRes2.meta_message_id || null,
        direction: "outbound",
        sender_type: "human_admin",
        message_type: "audio",
        body: `[Voice Message: ${media.title}]`,
        media_file_id: media.id,
        media_url: media.public_url,
        meta_media_id: null,
        delivery_status: sendRes2.ok ? "sent" : "failed",
        error_reason: sendRes2.error || null,
        classification: null,
        ai_model_used: null
      });
      if (!sendRes2.ok) return res.status(400).json({ error: sendRes2.error, message: msg2 });
      return res.json({ ok: true, message: msg2 });
    }
    if (!parsed.data.body.trim()) {
      return res.status(400).json({ error: "Message text cannot be empty." });
    }
    const sendRes = await sendWhatsAppTextMessage({
      toE164: conv.contact.phone_e164,
      body: parsed.data.body.trim()
    });
    const msg = await crmStore.addMessage({
      conversation_id: conv.id,
      contact_id: conv.contact.id,
      campaign_id: null,
      meta_message_id: sendRes.meta_message_id || null,
      direction: "outbound",
      sender_type: "human_admin",
      message_type: "text",
      body: parsed.data.body.trim(),
      media_file_id: null,
      media_url: null,
      meta_media_id: null,
      delivery_status: sendRes.ok ? "sent" : "failed",
      error_reason: sendRes.error || null,
      classification: null,
      ai_model_used: null
    });
    if (conv.ai_enabled) {
      void crmStore.updateConversation(conv.id, { ai_enabled: false }).catch(() => {
      });
    }
    if (!sendRes.ok) return res.status(400).json({ error: sendRes.error, message: msg });
    return res.json({ ok: true, message: msg });
  })
);
app.post(
  "/api/conversations/:id/send-media",
  requireAuth,
  uploadMemory.single("file"),
  asyncHandler(async (req, res) => {
    const file = req.file;
    if (!file) return res.status(400).json({ error: "Please attach an image, video, audio, or document file." });
    const conv = await crmStore.getConversationByIdWithContact(String(req.params.id));
    if (!conv) return res.status(404).json({ error: "Conversation not found." });
    if (conv.contact.consent_status === "opted_out") {
      return res.status(403).json({ error: "Contact has opted out. Messaging is blocked." });
    }
    if (!isWhatsAppConnected()) {
      return res.status(400).json({
        error: "WhatsApp device is not linked. Scan the QR code in WhatsApp Link first."
      });
    }
    const mime = file.mimetype || "application/octet-stream";
    const mediaType = mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : "document";
    const caption = typeof req.body?.caption === "string" ? req.body.caption.trim() : "";
    const safeExt = path10.extname(file.originalname || "").replace(/[^a-zA-Z0-9.]/g, "") || ".bin";
    const savedName = `chat_${Date.now()}_${crypto6.randomBytes(4).toString("hex")}${safeExt}`;
    const diskPath = path10.join(UPLOADS_DIR, savedName);
    if (!fs10.existsSync(UPLOADS_DIR)) fs10.mkdirSync(UPLOADS_DIR, { recursive: true });
    fs10.writeFileSync(diskPath, file.buffer);
    const publicUrl = `/api/uploads/${savedName}`;
    const sendRes = await sendWhatsAppMediaMessage({
      toE164: conv.contact.phone_e164,
      mediaType,
      buffer: file.buffer,
      mimetype: mime,
      fileName: file.originalname || savedName,
      caption
    });
    const bodyText = caption || (mediaType === "image" ? `[Image: ${file.originalname}]` : mediaType === "video" ? `[Video: ${file.originalname}]` : mediaType === "audio" ? `[Voice: ${file.originalname}]` : `[Document: ${file.originalname}]`);
    const msg = await crmStore.addMessage({
      conversation_id: conv.id,
      contact_id: conv.contact.id,
      campaign_id: null,
      meta_message_id: sendRes.meta_message_id || null,
      direction: "outbound",
      sender_type: "human_admin",
      message_type: mediaType,
      body: bodyText,
      media_file_id: null,
      media_url: publicUrl,
      meta_media_id: null,
      delivery_status: sendRes.ok ? "sent" : "failed",
      error_reason: sendRes.error || null,
      classification: null,
      ai_model_used: null
    });
    if (conv.ai_enabled) {
      void crmStore.updateConversation(conv.id, { ai_enabled: false }).catch(() => {
      });
    }
    if (!sendRes.ok) return res.status(400).json({ error: sendRes.error, message: msg });
    return res.json({ ok: true, message: msg });
  })
);
app.get(
  "/api/media",
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(await crmStore.getMediaFiles());
  })
);
app.post(
  "/api/media/upload",
  requireAuth,
  uploadMemory.single("audio"),
  asyncHandler(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: "Audio file is required." });
    const title = String(req.body.title || req.file.originalname || "Admin Voice Recording").trim();
    const durationSeconds = req.body.duration_seconds ? Number(req.body.duration_seconds) : null;
    const ext = path10.extname(req.file.originalname) || ".ogg";
    const safeFileName = `${crypto6.randomUUID()}${ext.replace(/[^a-zA-Z0-9.]/g, "")}`;
    const destPath = path10.resolve(UPLOADS_DIR, safeFileName);
    if (!destPath.startsWith(UPLOADS_DIR + path10.sep)) {
      return res.status(400).json({ error: "Invalid file path." });
    }
    fs10.writeFileSync(destPath, req.file.buffer);
    const sb = getSupabaseAdmin();
    if (sb) {
      await sb.storage.from("voice-media").upload(safeFileName, req.file.buffer, { contentType: req.file.mimetype, upsert: true }).catch(() => {
      });
    }
    const record = await crmStore.addMediaFile({
      title,
      file_name: req.file.originalname || safeFileName,
      mime_type: req.file.mimetype || "audio/ogg",
      file_size_bytes: req.file.size,
      duration_seconds: durationSeconds,
      storage_path: safeFileName,
      public_url: `/api/media/file/${safeFileName}`,
      meta_media_id: null,
      meta_uploaded_at: null,
      is_original_admin_voice: true
    });
    await crmStore.logActivity({
      actor_name: req.authUser.name,
      action: `Uploaded original admin voice recording "${record.title}"`,
      entity_type: "media",
      entity_id: record.id,
      severity: "success"
    });
    res.json(record);
  })
);
app.get(
  "/api/media/file/:filename",
  asyncHandler(async (req, res) => {
    const safeName = path10.basename(String(req.params.filename));
    const fullPath = path10.resolve(UPLOADS_DIR, safeName);
    if (fullPath.startsWith(UPLOADS_DIR + path10.sep) && fs10.existsSync(fullPath)) {
      return res.sendFile(fullPath);
    }
    const buf = await readMediaBuffer(safeName);
    if (!buf) {
      return res.status(404).send("Not found");
    }
    res.setHeader("Content-Type", "audio/ogg");
    return res.send(buf);
  })
);
app.get(
  "/api/tasks",
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(await crmStore.getTasks());
  })
);
app.post(
  "/api/tasks",
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      task_name: z.string().min(2),
      task_description: z.string().default(""),
      objective: z.string().min(2),
      target_audience: z.string().default("All Opted-In Contacts"),
      message_type: z.enum(["text", "voice"]).default("text"),
      custom_message: z.string().default(""),
      media_file_id: z.string().nullable().default(null),
      contact_ids: z.array(z.string()).default([]),
      max_contacts: z.number().int().min(1).max(1e3).default(50),
      follow_up_interval_hours: z.number().int().min(1).max(168).default(24),
      max_follow_ups: z.number().int().min(1).max(5).default(3),
      scheduled_at: z.string().nullable().default(null),
      instructions_text: z.string().min(2)
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Complete all required task assignment fields." });
    const task = await crmStore.createTask({
      ...parsed.data,
      status: "pending_approval",
      campaign_id: null
    });
    await crmStore.logActivity({
      actor_name: req.authUser.name,
      action: `Created AI Task "${task.task_name}" (pending approval)`,
      entity_type: "task",
      entity_id: task.id,
      severity: "info"
    });
    res.json(task);
  })
);
app.post(
  "/api/tasks/:id/approve",
  requireAuth,
  asyncHandler(async (req, res) => {
    const tasks = await crmStore.getTasks();
    const task = tasks.find((t) => t.id === String(req.params.id));
    if (!task) return res.status(404).json({ error: "Task not found." });
    const optedIn = (await crmStore.getContacts()).filter((c) => c.consent_status === "opted_in");
    const pool = task.contact_ids.length > 0 ? optedIn.filter((c) => task.contact_ids.includes(c.id)) : optedIn.slice(0, task.max_contacts);
    if (pool.length === 0) {
      return res.status(400).json({ error: "No opted-in contacts matched this task." });
    }
    let drafts = [];
    if (task.message_type === "voice") {
      drafts = pool.map((c) => ({
        contact_id: c.id,
        generated_message: task.custom_message || "[Original Admin Voice Message]"
      }));
    } else {
      try {
        const aiRes = await generateCampaignDrafts({
          agentSettings: await crmStore.getAIAgentSettings(),
          naturalLanguagePrompt: task.instructions_text,
          objective: task.objective,
          targetAudience: task.target_audience,
          aiInstructions: task.instructions_text,
          customMessageTemplate: task.custom_message || void 0,
          contacts: pool
        });
        drafts = aiRes.drafts.map((d) => ({
          contact_id: d.contact_id,
          generated_message: d.message
        }));
      } catch {
        drafts = pool.map((c) => ({
          contact_id: c.id,
          generated_message: task.custom_message.replace(/\{name\}/gi, c.full_name) || `Hello ${c.full_name}, ${task.objective}`
        }));
      }
    }
    const campaign = await crmStore.createCampaign(
      {
        name: task.task_name,
        description: task.task_description,
        objective: task.objective,
        natural_language_prompt: task.instructions_text,
        target_audience: task.target_audience,
        message_type: task.message_type,
        custom_message_template: task.custom_message,
        media_file_id: task.media_file_id,
        template_name: "",
        template_language: "en_US",
        ai_instructions: task.instructions_text,
        max_contacts: task.max_contacts,
        daily_limit: 250,
        follow_up_enabled: true,
        follow_up_interval_hours: task.follow_up_interval_hours,
        max_follow_ups: task.max_follow_ups,
        scheduled_at: task.scheduled_at,
        approval_status: "approved",
        execution_status: task.scheduled_at ? "scheduled" : "idle"
      },
      drafts
    );
    const updatedTask = await crmStore.updateTask(task.id, {
      status: "approved",
      campaign_id: campaign.id
    });
    res.json({ task: updatedTask, campaign });
  })
);
app.get(
  "/api/follow-ups",
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(await crmStore.getFollowUps());
  })
);
app.post(
  "/api/follow-ups/run-due",
  requireAuth,
  asyncHandler(async (_req, res) => {
    const result = await runDueFollowUpsAndSchedules();
    res.json(result);
  })
);
app.patch(
  "/api/follow-ups/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    const updated = await crmStore.updateFollowUp(String(req.params.id), req.body);
    if (!updated) return res.status(404).json({ error: "Follow-up not found." });
    res.json(updated);
  })
);
app.get(
  "/api/profiles",
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(await crmStore.getProfiles());
  })
);
app.post(
  "/api/profiles",
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      email: z.string().email(),
      full_name: z.string().min(2),
      role: z.enum(["admin", "supervisor", "agent"]).default("agent")
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Valid name and email required." });
    res.json(await crmStore.addStaffProfile(parsed.data));
  })
);
app.get(
  "/api/activity-logs",
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(await crmStore.getActivityLogs());
  })
);
app.get(
  "/api/system/supabase-status",
  requireAuth,
  asyncHandler(async (_req, res) => {
    const migrationPath = path10.resolve(process.cwd(), "supabase/migrations/001_initial_schema.sql");
    const migrationSql = fs10.existsSync(migrationPath) ? fs10.readFileSync(migrationPath, "utf8") : "";
    const conn = await checkSupabaseConnection();
    res.json({
      ...conn,
      supabase_url_present: conn.url_configured,
      service_role_present: conn.service_role_configured,
      gemini_configured: Boolean(process.env.GEMINI_API_KEY),
      migration_sql: migrationSql
    });
  })
);
app.get(
  "/api/workflows",
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(automationStore.getWorkflows());
  })
);
app.post(
  "/api/workflows",
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      name: z.string().min(2),
      description: z.string().default(""),
      is_active: z.boolean().default(true),
      stop_on_match: z.boolean().default(true),
      nodes: z.array(z.any()).default([])
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Valid workflow name is required." });
    const created = automationStore.createWorkflow(parsed.data);
    await crmStore.logActivity({
      actor_name: req.authUser.name,
      action: `Created automation workflow "${created.name}"`,
      entity_type: "workflow",
      entity_id: created.id,
      severity: "success"
    });
    res.json(created);
  })
);
app.put(
  "/api/workflows/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    const updated = automationStore.updateWorkflow(String(req.params.id), req.body);
    if (!updated) return res.status(404).json({ error: "Workflow not found." });
    res.json(updated);
  })
);
app.delete(
  "/api/workflows/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    const ok = automationStore.deleteWorkflow(String(req.params.id));
    if (!ok) return res.status(404).json({ error: "Workflow not found." });
    res.json({ ok: true });
  })
);
app.post(
  "/api/workflows/:id/test",
  requireAuth,
  asyncHandler(async (req, res) => {
    const wf = automationStore.getWorkflowById(String(req.params.id));
    if (!wf) return res.status(404).json({ error: "Workflow not found." });
    const schema = z.object({
      customer_name: z.string().min(1).default("Test Customer"),
      customer_phone: z.string().min(4).default("+923001234567"),
      message: z.string().min(1),
      dry_run: z.boolean().default(true)
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Provide a test message." });
    const now = (/* @__PURE__ */ new Date()).toISOString();
    let contact;
    let conv = null;
    if (parsed.data.dry_run) {
      contact = {
        id: "sim_contact",
        full_name: parsed.data.customer_name,
        phone_e164: parsed.data.customer_phone,
        email: "",
        company: "",
        service_interest: "Website Development",
        consent_status: "opted_in",
        lead_classification: "Interested",
        lead_status: "new",
        follow_up_status: "none",
        follow_up_attempts: 0,
        last_message_text: null,
        last_message_at: null,
        last_reply_text: parsed.data.message,
        last_reply_at: now,
        last_customer_inbound_at: now,
        assigned_agent_id: null,
        ai_paused: false,
        notes: "",
        source: "test_simulator",
        created_at: now,
        updated_at: now
      };
    } else {
      const up = await crmStore.upsertContact({
        full_name: parsed.data.customer_name,
        phone_e164: parsed.data.customer_phone,
        consent_status: "opted_in",
        source: "workflow_test"
      });
      contact = up.contact;
      conv = await crmStore.ensureConversation(contact.id);
    }
    const result = await executeSingleWorkflow({
      workflow: wf,
      contact,
      conversation: conv,
      incomingText: parsed.data.message,
      triggerSource: "test_simulator",
      dryRun: parsed.data.dry_run
    });
    res.json(result.run);
  })
);
app.post(
  "/api/workflows/:id/run-bulk",
  requireAuth,
  asyncHandler(async (req, res) => {
    const wf = automationStore.getWorkflowById(String(req.params.id));
    if (!wf) return res.status(404).json({ error: "Workflow not found." });
    const category = String(req.body?.category || "").trim().toLowerCase();
    const contactIds = Array.isArray(req.body?.contact_ids) ? req.body.contact_ids : null;
    const onlyNeverMessaged = Boolean(req.body?.only_never_messaged);
    const skipExistingWhatsApp = req.body?.skip_existing_whatsapp !== false;
    const limit = Number(req.body?.limit || 0);
    const staggerSeconds = Math.max(2, Math.min(60, Number(req.body?.stagger_seconds ?? 6)));
    const [allContacts, msgCounts] = await Promise.all([
      crmStore.getContacts(),
      crmStore.getContactMessageCounts()
    ]);
    let targets = allContacts.filter((c) => {
      if (c.consent_status === "opted_out") return false;
      if (skipExistingWhatsApp && getWhatsAppPeerInfo(c.phone_e164).in_wa_account) return false;
      if (contactIds && contactIds.length > 0 && !contactIds.includes(c.id)) return false;
      if (category && category !== "all" && !c.service_interest.toLowerCase().includes(category)) return false;
      if (onlyNeverMessaged) {
        const counts = msgCounts[c.id] || { outbound: 0, inbound: 0, total: 0 };
        if (counts.outbound > 0 || Boolean(c.last_message_at)) return false;
      }
      return true;
    });
    if (limit > 0 && targets.length > limit) {
      targets = targets.slice(0, limit);
    }
    if (targets.length === 0) {
      return res.status(400).json({ error: "No eligible opted-in contacts matched this filter." });
    }
    const { queued } = runWorkflowForContacts({
      workflow: wf,
      contacts: targets,
      triggerSource: "bulk_run",
      staggerSeconds
    });
    await crmStore.logActivity({
      actor_name: req.authUser.name,
      action: `Started bulk workflow "${wf.name}" on ${queued} contacts${onlyNeverMessaged ? " (unmessaged only)" : ""} (~${staggerSeconds}s stagger)`,
      entity_type: "workflow",
      entity_id: wf.id,
      severity: "success"
    });
    res.json({ ok: true, queued, stagger_seconds: staggerSeconds });
  })
);
app.get(
  "/api/workflow-runs",
  requireAuth,
  asyncHandler(async (req, res) => {
    const workflowId = typeof req.query.workflow_id === "string" ? req.query.workflow_id : void 0;
    res.json(automationStore.getWorkflowRuns(workflowId));
  })
);
app.get(
  "/api/deals",
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(automationStore.getDeals());
  })
);
app.post(
  "/api/deals",
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      title: z.string().min(2),
      contact_id: z.string().nullable().default(null),
      contact_name: z.string().default(""),
      contact_phone: z.string().default(""),
      company: z.string().default(""),
      service_type: z.string().default("Website Development"),
      value: z.number().min(0).default(0),
      currency: z.string().default("PKR"),
      stage: z.enum(["new_lead", "qualified", "proposal_sent", "negotiation", "won", "lost"]).default("new_lead"),
      expected_close_date: z.string().nullable().default(null),
      source: z.enum(["manual", "workflow", "whatsapp"]).default("manual"),
      notes: z.string().default("")
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Valid deal title and details required." });
    const deal = automationStore.createDeal(parsed.data);
    await crmStore.logActivity({
      actor_name: req.authUser.name,
      action: `Created deal "${deal.title}" (${deal.currency} ${deal.value.toLocaleString()})`,
      entity_type: "deal",
      entity_id: deal.id,
      severity: "info"
    });
    res.json(deal);
  })
);
app.patch(
  "/api/deals/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    const updated = automationStore.updateDeal(String(req.params.id), req.body);
    if (!updated) return res.status(404).json({ error: "Deal not found." });
    res.json(updated);
  })
);
app.delete(
  "/api/deals/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    const ok = automationStore.deleteDeal(String(req.params.id));
    if (!ok) return res.status(404).json({ error: "Deal not found." });
    res.json({ ok: true });
  })
);
app.get(
  "/api/templates",
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(automationStore.getTemplates());
  })
);
app.post(
  "/api/templates",
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      title: z.string().min(2),
      category: z.enum(["Greeting", "Website", "Web App", "Mobile App", "Pricing", "Follow-Up", "General"]).default("General"),
      body: z.string().min(2),
      shortcut: z.string().default("")
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Template title and body are required." });
    res.json(automationStore.createTemplate(parsed.data));
  })
);
app.patch(
  "/api/templates/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    const updated = automationStore.updateTemplate(String(req.params.id), req.body);
    if (!updated) return res.status(404).json({ error: "Template not found." });
    res.json(updated);
  })
);
app.delete(
  "/api/templates/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    const ok = automationStore.deleteTemplate(String(req.params.id));
    if (!ok) return res.status(404).json({ error: "Template not found." });
    res.json({ ok: true });
  })
);
app.get(
  "/api/ai/personality",
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(automationStore.getAIPersonality());
  })
);
app.put(
  "/api/ai/personality",
  requireAuth,
  asyncHandler(async (req, res) => {
    const updated = automationStore.updateAIPersonality(req.body || {});
    await crmStore.logActivity({
      actor_name: req.authUser.name,
      action: `Updated AI Agent personality to "${updated.preset}"`,
      entity_type: "ai_agent",
      entity_id: null,
      severity: "info"
    });
    res.json(updated);
  })
);
app.get(
  "/api/ai/provider",
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(automationStore.getAIProviderPublic());
  })
);
app.put(
  "/api/ai/provider",
  requireAuth,
  asyncHandler(async (req, res) => {
    const providerEntrySchema = z.object({
      id: z.string().optional(),
      provider: z.enum(["gemini", "openrouter", "openai", "groq", "together", "custom"]),
      provider_label: z.string().optional(),
      base_url: z.string().optional(),
      api_key: z.string().optional(),
      models: z.array(z.string()).min(1),
      enabled: z.boolean().optional(),
      temperature: z.number().min(0).max(2).optional(),
      custom_headers: z.record(z.string(), z.string()).optional()
    });
    const schema = z.object({
      provider: z.enum(["gemini", "openrouter", "openai", "groq", "together", "custom"]).optional(),
      provider_label: z.string().optional(),
      base_url: z.string().optional(),
      api_key: z.string().optional(),
      model: z.string().optional(),
      temperature: z.number().min(0).max(2).optional(),
      custom_headers: z.record(z.string(), z.string()).optional(),
      providers: z.array(providerEntrySchema).min(1).optional()
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Invalid AI provider configuration." });
    const updated = automationStore.updateAIProviderConfig(parsed.data);
    await crmStore.logActivity({
      actor_name: req.authUser.name,
      action: `Configured AI Failover Pool (${updated.providers.filter((p) => p.enabled).length} active provider(s), primary: ${updated.provider_label} / ${updated.model})`,
      entity_type: "ai_agent",
      entity_id: null,
      severity: "success"
    });
    res.json(updated);
  })
);
app.post(
  "/api/ai/provider/test",
  requireAuth,
  asyncHandler(async (req, res) => {
    try {
      const providerId = typeof req.body?.provider_id === "string" && req.body.provider_id.trim() ? req.body.provider_id.trim() : void 0;
      const result = await testAIProviderConnection(providerId);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : "AI provider connection test failed."
      });
    }
  })
);
app.post(
  "/api/workflows/ai-generate",
  requireAuth,
  asyncHandler(async (req, res) => {
    const instruction = String(req.body?.instruction || "").trim();
    if (!instruction) return res.status(400).json({ error: "Describe the workflow you want AI to build." });
    const result = await generateWorkflowWithAI(instruction);
    await crmStore.logActivity({
      actor_name: `${req.authUser.name} (AI Architect)`,
      action: `AI generated workflow "${result.workflow.name}" (${result.workflow.nodes.length} nodes)`,
      entity_type: "workflow",
      entity_id: result.workflow.id,
      severity: "success"
    });
    res.json(result);
  })
);
app.post(
  "/api/ai/command",
  requireAuth,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      prompt: z.string().min(1),
      history: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string() })).optional()
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Command prompt is required." });
    const result = await runAICommander({
      prompt: parsed.data.prompt,
      history: parsed.data.history,
      actorName: req.authUser.name
    });
    res.json(result);
  })
);
app.get(
  "/api/system/export-zip",
  requireAuth,
  asyncHandler(async (_req, res) => {
    const { buffer } = buildProjectZipBuffer(process.cwd());
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", 'attachment; filename="relaypulse-crm-source.zip"');
    res.setHeader("Content-Length", String(buffer.length));
    res.send(buffer);
  })
);
app.get("/api/download/relaypulse-crm.zip", (_req, res) => {
  if (process.env.NODE_ENV === "production") {
    return res.status(403).json({ error: "Direct source download is disabled in production." });
  }
  const { buffer } = buildProjectZipBuffer(process.cwd());
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", 'attachment; filename="relaypulse-crm-source.zip"');
  res.setHeader("Content-Length", String(buffer.length));
  return res.send(buffer);
});
app.use((err, _req, res, _next) => {
  const message = err instanceof Error ? err.message : "Internal server error.";
  res.status(500).json({ error: message });
});
async function startServer() {
  const port = Number(process.env.PORT || 3e3);
  const isProd = process.env.NODE_ENV === "production";
  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path10.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.all(/.*/, (req, res) => {
      if (req.path.startsWith("/api/")) {
        return res.status(404).json({ error: "API route not found." });
      }
      return res.sendFile(path10.join(distDir, "index.html"));
    });
  }
  setInboundMessageHandler(processInboundWhatsAppMessage);
  setMessageStatusHandler(
    (metaId, status) => crmStore.updateMessageStatusByMetaId(metaId, status)
  );
  setContactProfileHandler(
    (payload) => crmStore.setContactWhatsAppProfile(payload.phoneE164, {
      avatar_url: payload.avatarUrl,
      whatsapp_about: payload.about,
      whatsapp_name: payload.whatsappName
    })
  );
  setPresenceUpdateHandler((payload) => {
    crmStore.setContactPresence(payload.phoneE164, payload.status, payload.lastSeenAt);
  });
  void initWhatsAppEngine();
  startBackgroundWorker();
  app.listen(port, "0.0.0.0", () => {
    console.log(`RelayPulse CRM server listening on http://0.0.0.0:${port}`);
  });
}
void startServer();

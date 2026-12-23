import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  Contact,
  Conversation,
  MediaFile,
  Workflow,
  WorkflowNode,
  WorkflowNodeExecutionLog,
  WorkflowRun,
} from '../src/types/crm.ts';
import { generatePlainText } from './aiProvider.ts';
import { automationStore } from './automationStore.ts';
import { UPLOADS_DIR, crmStore } from './db.ts';
import { analyzeAndReplyToCustomerMessage } from './gemini.ts';
import {
  getWhatsAppPeerInfo,
  isWhatsAppConnected,
  sendWhatsAppAudioMessage,
  sendWhatsAppMediaMessage,
  sendWhatsAppTextMessage,
  sendWhatsAppTyping,
  syncWaKnownPeersFromAuthDir,
} from './whatsapp.ts';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function interpolateTemplate(
  template: string,
  vars: { name: string; phone: string; service: string; company: string; notes: string; message: string }
): string {
  return String(template || '')
    .replace(/\{\{\s*name\s*\}\}/gi, vars.name || 'there')
    .replace(/\{\{\s*phone\s*\}\}/gi, vars.phone || '')
    .replace(/\{\{\s*service\s*\}\}/gi, vars.service || 'digital solutions')
    .replace(/\{\{\s*category\s*\}\}/gi, vars.service || 'digital solutions')
    .replace(/\{\{\s*company\s*\}\}/gi, vars.company || '')
    .replace(/\{\{\s*notes\s*\}\}/gi, vars.notes || '')
    .replace(/\{\{\s*message\s*\}\}/gi, vars.message || '');
}

function resolveMediaBuffer(media: MediaFile): Buffer | null {
  const candidates = [
    media.storage_path,
    media.storage_path ? path.join(UPLOADS_DIR, path.basename(media.storage_path)) : '',
    media.file_name ? path.join(UPLOADS_DIR, media.file_name) : '',
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return fs.readFileSync(p);
    }
  }
  return null;
}

function detectMediaKind(mimeType: string): 'image' | 'video' | 'audio' | 'document' {
  const m = String(mimeType || '').toLowerCase();
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  return 'document';
}

function matchesKeywords(
  text: string,
  keywords: string[] = [],
  mode: 'any' | 'all' | 'exact' | 'regex' = 'any'
): { matched: boolean; matchedTerm?: string } {
  const cleanKeywords = keywords.map((k) => k.trim()).filter(Boolean);
  if (cleanKeywords.length === 0) return { matched: true };

  const lower = text.toLowerCase();
  if (mode === 'exact') {
    const hit = cleanKeywords.find((k) => lower.trim() === k.toLowerCase());
    return { matched: Boolean(hit), matchedTerm: hit };
  }
  if (mode === 'all') {
    const allHit = cleanKeywords.every((k) => lower.includes(k.toLowerCase()));
    return { matched: allHit, matchedTerm: allHit ? cleanKeywords.join(', ') : undefined };
  }
  if (mode === 'regex') {
    for (const pattern of cleanKeywords) {
      try {
        const re = new RegExp(pattern, 'i');
        if (re.test(text)) return { matched: true, matchedTerm: pattern };
      } catch {
        // Ignore invalid regex
      }
    }
    return { matched: false };
  }
  const hit = cleanKeywords.find((k) => lower.includes(k.toLowerCase()));
  return { matched: Boolean(hit), matchedTerm: hit };
}

export interface ExecuteWorkflowParams {
  workflow: Workflow;
  contact: Contact;
  conversation: Conversation | null;
  incomingText: string;
  triggerSource: WorkflowRun['trigger_source'];
  dryRun?: boolean;
}

export async function executeSingleWorkflow(params: ExecuteWorkflowParams): Promise<{
  run: WorkflowRun;
  matched: boolean;
  repliedText: string | null;
}> {
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();
  const { workflow, contact, incomingText, triggerSource, dryRun = false } = params;

  // Hard safety guard: NEVER send automated outreach or open a chat for contacts already on user's WhatsApp
  if (!dryRun && triggerSource !== 'whatsapp_inbound' && getWhatsAppPeerInfo(contact.phone_e164).in_wa_account) {
    const blockedRun: WorkflowRun = {
      id: `run_${crypto.randomBytes(6).toString('hex')}`,
      workflow_id: workflow.id,
      workflow_name: workflow.name,
      trigger_source: triggerSource,
      contact_name: contact.full_name,
      contact_phone: contact.phone_e164,
      input_message: incomingText || `[${triggerSource}]`,
      status: 'stopped_condition',
      replied_text: null,
      steps: [
        {
          node_id: 'wa_existing_guard',
          node_label: 'Existing WhatsApp Protection',
          node_type: workflow.nodes[0]?.type || 'trigger_new_contact',
          status: 'skipped',
          detail: 'Blocked: Contact is already on your WhatsApp account — automated message prevented.',
          duration_ms: 0,
        },
      ],
      started_at: startedAt,
      duration_ms: Date.now() - startedMs,
    };
    automationStore.recordWorkflowRun(blockedRun);
    return { run: blockedRun, matched: false, repliedText: null };
  }

  // Ensure a conversation exists in live mode so outbound messages appear in Inbox
  let conversation = params.conversation;
  if (!dryRun && !conversation && contact.id && contact.id !== 'sim_contact') {
    conversation = await crmStore.ensureConversation(contact.id);
  }

  const steps: WorkflowNodeExecutionLog[] = [];
  let repliedText: string | null = null;
  let stopped = false;
  let failed = false;

  const vars = {
    name: contact.full_name,
    phone: contact.phone_e164,
    service: contact.service_interest || 'Website / App Development',
    company: contact.company || '',
    notes: contact.notes || '',
    message: incomingText,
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
        dryRun,
      });

      steps.push({
        node_id: node.id,
        node_label: node.label,
        node_type: node.type,
        status: outcome.passed ? 'passed' : 'skipped',
        detail: outcome.detail,
        duration_ms: Date.now() - nodeStart,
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
        status: 'failed',
        detail: err instanceof Error ? err.message : 'Node execution failed',
        duration_ms: Date.now() - nodeStart,
      });
      break;
    }
  }

  const run: WorkflowRun = {
    id: `run_${crypto.randomBytes(6).toString('hex')}`,
    workflow_id: workflow.id,
    workflow_name: workflow.name,
    trigger_source: triggerSource,
    contact_name: contact.full_name,
    contact_phone: contact.phone_e164,
    input_message: incomingText || `[${triggerSource}]`,
    status: failed ? 'failed' : stopped ? 'stopped_condition' : 'completed',
    replied_text: repliedText,
    steps,
    started_at: startedAt,
    duration_ms: Date.now() - startedMs,
  };

  automationStore.recordWorkflowRun(run);

  if (!dryRun && !stopped && !failed) {
    await crmStore.logActivity({
      actor_name: 'Workflow Engine',
      action: `Executed workflow "${workflow.name}" for ${contact.full_name} (${triggerSource})`,
      entity_type: 'workflow',
      entity_id: workflow.id,
      severity: 'success',
      details: { replied: Boolean(repliedText), steps: steps.length, trigger: triggerSource },
    });
  }

  return {
    run,
    matched: !stopped && !failed,
    repliedText,
  };
}

async function runNode(ctx: {
  node: WorkflowNode;
  contact: Contact;
  conversation: Conversation | null;
  incomingText: string;
  triggerSource: WorkflowRun['trigger_source'];
  vars: { name: string; phone: string; service: string; company: string; notes: string; message: string };
  dryRun: boolean;
}): Promise<{ passed: boolean; detail: string; repliedText?: string }> {
  const { node, contact, conversation, incomingText, triggerSource, vars, dryRun } = ctx;
  const cfg = node.config || {};

  switch (node.type) {
    case 'trigger_whatsapp_message':
      return {
        passed: Boolean(incomingText.trim()),
        detail: `Triggered on inbound message (${incomingText.slice(0, 60)}${incomingText.length > 60 ? '...' : ''})`,
      };

    case 'trigger_keyword':
    case 'condition_keyword': {
      const res = matchesKeywords(incomingText, cfg.keywords, cfg.match_mode || 'any');
      return {
        passed: res.matched,
        detail: res.matched
          ? `Matched keyword "${res.matchedTerm || 'any'}"`
          : `No keyword matched (${(cfg.keywords || []).join(', ')})`,
      };
    }

    case 'trigger_new_contact': {
      // Optional source filter
      const srcFilter = cfg.source_filter || 'any';
      if (srcFilter !== 'any' && triggerSource !== 'test_simulator' && triggerSource !== 'bulk_run' && triggerSource !== 'ai_commander') {
        if (srcFilter === 'import' && triggerSource !== 'contact_import' && contact.source !== 'import') {
          return { passed: false, detail: `Skipped: source "${contact.source}" is not import` };
        }
        if (srcFilter === 'manual' && triggerSource !== 'contact_added' && contact.source !== 'manual') {
          return { passed: false, detail: `Skipped: source "${contact.source}" is not manual` };
        }
        if (srcFilter === 'whatsapp' && triggerSource !== 'whatsapp_inbound') {
          return { passed: false, detail: `Skipped: trigger "${triggerSource}" is not WhatsApp inbound` };
        }
      }
      // Optional category filter
      const catFilter = String(cfg.category_filter || '').trim().toLowerCase();
      if (catFilter && !contact.service_interest.toLowerCase().includes(catFilter)) {
        return {
          passed: false,
          detail: `Skipped: category "${contact.service_interest}" does not match "${cfg.category_filter}"`,
        };
      }
      return {
        passed: true,
        detail: `New contact trigger matched for ${contact.full_name} (${contact.service_interest})`,
      };
    }

    case 'condition_service': {
      const expected = (cfg.service_match || '').trim().toLowerCase();
      if (!expected) return { passed: true, detail: 'No category/service filter set; continuing' };
      const hit =
        contact.service_interest.toLowerCase().includes(expected) ||
        incomingText.toLowerCase().includes(expected);
      return {
        passed: hit,
        detail: hit
          ? `Category/Service matches "${cfg.service_match}"`
          : `Category "${contact.service_interest}" did not match "${cfg.service_match}"`,
      };
    }

    case 'condition_consent': {
      const required = cfg.required_consent || 'opted_in';
      const ok = contact.consent_status === required;
      return {
        passed: ok,
        detail: ok
          ? `Consent verified (${contact.consent_status})`
          : `Stopped: consent is "${contact.consent_status}" (required "${required}")`,
      };
    }

    case 'condition_has_email': {
      const field = cfg.require_field || 'either';
      const hasEmail = Boolean(contact.email?.trim());
      const hasCompany = Boolean(contact.company?.trim());
      const ok =
        field === 'email'
          ? hasEmail
          : field === 'company'
            ? hasCompany
            : hasEmail || hasCompany;
      return {
        passed: ok,
        detail: ok
          ? `Verified contact has ${field} info`
          : `Stopped: contact missing ${field} info`,
      };
    }

    case 'action_delay': {
      const baseSec = Math.min(60, Math.max(1, Number(cfg.delay_seconds || 5)));
      const jitter = cfg.random_jitter ? Math.floor(Math.random() * 4) : 0;
      const totalSec = baseSec + jitter;
      if (dryRun) {
        return {
          passed: true,
          detail: `[Simulated] Wait ${totalSec}s${cfg.random_jitter ? ' (with human jitter)' : ''}`,
        };
      }
      await sleep(totalSec * 1000);
      return {
        passed: true,
        detail: `Waited ${totalSec}s before next action`,
      };
    }

    case 'action_classify_contact': {
      if (!dryRun) {
        await crmStore.updateContact(contact.id, {
          ...(cfg.lead_classification ? { lead_classification: cfg.lead_classification } : {}),
          ...(cfg.service_interest ? { service_interest: cfg.service_interest } : {}),
          ...(cfg.lead_status ? { lead_status: cfg.lead_status } : {}),
        });
      }
      if (cfg.service_interest) {
        vars.service = cfg.service_interest;
      }
      return {
        passed: true,
        detail: `${dryRun ? '[Simulated] ' : ''}Updated contact -> ${cfg.lead_classification || contact.lead_classification} (${cfg.service_interest || contact.service_interest})`,
      };
    }

    case 'action_add_note': {
      const noteText = interpolateTemplate(cfg.note_text || 'Auto-tagged by workflow', vars).trim();
      if (!dryRun && noteText) {
        const merged = [contact.notes, noteText].filter(Boolean).join(' | ');
        await crmStore.updateContact(contact.id, { notes: merged });
        contact.notes = merged;
        vars.notes = merged;
      }
      return {
        passed: true,
        detail: `${dryRun ? '[Simulated] ' : ''}Added note: "${noteText.slice(0, 80)}"`,
      };
    }

    case 'action_toggle_ai': {
      const enableAi = cfg.ai_enabled !== false;
      if (!dryRun) {
        await crmStore.updateContact(contact.id, { ai_paused: !enableAi });
        if (conversation) {
          await crmStore.updateConversation(conversation.id, { ai_enabled: enableAi });
        }
      }
      return {
        passed: true,
        detail: `${dryRun ? '[Simulated] ' : ''}${enableAi ? 'Enabled' : 'Paused'} AI auto-reply on chat`,
      };
    }

    case 'action_create_deal': {
      const title = interpolateTemplate(
        cfg.deal_title_template || '{{name}} — {{service}}',
        vars
      );
      const value = Number(cfg.deal_value || 0);
      const currency = cfg.deal_currency || 'PKR';
      const stage = cfg.deal_stage || 'qualified';

      if (!dryRun) {
        const existing = automationStore
          .getDeals()
          .find(
            (d) =>
              d.contact_phone === contact.phone_e164 &&
              d.title.toLowerCase() === title.toLowerCase() &&
              d.stage !== 'won' &&
              d.stage !== 'lost'
          );
        if (!existing) {
          automationStore.createDeal({
            title,
            contact_id: contact.id,
            contact_name: contact.full_name,
            contact_phone: contact.phone_e164,
            company: contact.company || '',
            service_type: vars.service,
            value,
            currency,
            stage,
            expected_close_date: null,
            source: 'workflow',
            notes: `Auto-created via workflow (${triggerSource})${incomingText ? `: "${incomingText.slice(0, 140)}"` : ''}`,
          });
        }
      }
      return {
        passed: true,
        detail: `${dryRun ? '[Simulated] ' : ''}Created deal "${title}" (${currency} ${value.toLocaleString()} · ${stage})`,
      };
    }

    case 'action_send_whatsapp': {
      const body = interpolateTemplate(
        cfg.message_template || 'Hi {{name}}, thanks for connecting with HAXEN!',
        vars
      );
      if (dryRun) {
        return {
          passed: true,
          detail: `[Simulated Text] "${body}"`,
          repliedText: body,
        };
      }

      if (isWhatsAppConnected()) {
        await sendWhatsAppTyping(contact.phone_e164, true).catch(() => {});
        await sleep(700);
        const sendRes = await sendWhatsAppTextMessage({
          toE164: contact.phone_e164,
          body,
        });
        await sendWhatsAppTyping(contact.phone_e164, false).catch(() => {});

        if (conversation) {
          await crmStore.addMessage({
            conversation_id: conversation.id,
            contact_id: contact.id,
            campaign_id: null,
            meta_message_id: sendRes.meta_message_id || null,
            direction: 'outbound',
            sender_type: 'ai_agent',
            message_type: 'text',
            body,
            media_file_id: null,
            media_url: null,
            meta_media_id: null,
            delivery_status: sendRes.ok ? 'sent' : 'failed',
            error_reason: sendRes.error || null,
            classification: null,
            ai_model_used: 'workflow-engine',
          });
        }
        return {
          passed: true,
          detail: sendRes.ok
            ? 'Sent WhatsApp text message via linked device'
            : `WhatsApp send failed (${sendRes.error || 'error'}) — logged in inbox`,
          repliedText: body,
        };
      }

      if (conversation) {
        await crmStore.addMessage({
          conversation_id: conversation.id,
          contact_id: contact.id,
          campaign_id: null,
          meta_message_id: null,
          direction: 'outbound',
          sender_type: 'ai_agent',
          message_type: 'text',
          body,
          media_file_id: null,
          media_url: null,
          meta_media_id: null,
          delivery_status: 'queued',
          error_reason: 'WhatsApp device not linked yet',
          classification: null,
          ai_model_used: 'workflow-engine',
        });
      }
      return {
        passed: true,
        detail: 'Queued message in inbox (link WhatsApp QR code to dispatch live)',
        repliedText: body,
      };
    }

    case 'action_send_voice': {
      const mediaId = String(cfg.media_file_id || '').trim();
      let media: MediaFile | undefined;
      if (mediaId) {
        media = await crmStore.getMediaFileById(mediaId);
      } else {
        const allMedia = await crmStore.getMediaFiles();
        media = allMedia.find((m) => m.mime_type.startsWith('audio/'));
      }
      if (!media) {
        return {
          passed: false,
          detail: 'No voice/audio file found in Voice & Media Library. Upload an audio file first.',
        };
      }
      if (dryRun) {
        return {
          passed: true,
          detail: `[Simulated Voice Note] "${media.title || media.file_name}"`,
          repliedText: `[Voice Note: ${media.title || media.file_name}]`,
        };
      }

      const buffer = resolveMediaBuffer(media);
      if (!buffer) {
        return {
          passed: false,
          detail: `Audio file "${media.file_name}" not found on disk.`,
        };
      }

      if (isWhatsAppConnected()) {
        const sendRes = await sendWhatsAppAudioMessage({
          toE164: contact.phone_e164,
          buffer,
          mimetype: media.mime_type || 'audio/mp4',
          ptt: cfg.as_voice_note !== false,
        });
        if (conversation) {
          await crmStore.addMessage({
            conversation_id: conversation.id,
            contact_id: contact.id,
            campaign_id: null,
            meta_message_id: sendRes.meta_message_id || null,
            direction: 'outbound',
            sender_type: 'ai_agent',
            message_type: 'audio',
            body: media.title || media.file_name,
            media_file_id: media.id,
            media_url: media.public_url,
            meta_media_id: null,
            delivery_status: sendRes.ok ? 'sent' : 'failed',
            error_reason: sendRes.error || null,
            classification: null,
            ai_model_used: 'workflow-voice',
          });
        }
        return {
          passed: true,
          detail: sendRes.ok
            ? `Sent WhatsApp voice note "${media.title || media.file_name}"`
            : `Voice note failed (${sendRes.error || 'error'})`,
          repliedText: `[Voice Note: ${media.title || media.file_name}]`,
        };
      }

      return {
        passed: true,
        detail: `WhatsApp not connected — skipped live voice dispatch ("${media.title || media.file_name}")`,
      };
    }

    case 'action_send_media': {
      const mediaId = String(cfg.media_file_id || '').trim();
      const media = mediaId ? await crmStore.getMediaFileById(mediaId) : (await crmStore.getMediaFiles())[0];
      if (!media) {
        return {
          passed: false,
          detail: 'No media file selected. Upload a file in Voice & Media Library first.',
        };
      }
      const caption = interpolateTemplate(cfg.media_caption || '', vars).trim();
      const mediaType = detectMediaKind(media.mime_type);

      if (dryRun) {
        return {
          passed: true,
          detail: `[Simulated ${mediaType.toUpperCase()}] "${media.title || media.file_name}"${caption ? ` — "${caption}"` : ''}`,
          repliedText: caption || `[${mediaType}: ${media.title || media.file_name}]`,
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
          caption: caption || undefined,
        });
        if (conversation) {
          await crmStore.addMessage({
            conversation_id: conversation.id,
            contact_id: contact.id,
            campaign_id: null,
            meta_message_id: sendRes.meta_message_id || null,
            direction: 'outbound',
            sender_type: 'ai_agent',
            message_type: mediaType,
            body: caption || media.title || media.file_name,
            media_file_id: media.id,
            media_url: media.public_url,
            meta_media_id: null,
            delivery_status: sendRes.ok ? 'sent' : 'failed',
            error_reason: sendRes.error || null,
            classification: null,
            ai_model_used: 'workflow-media',
          });
        }
        return {
          passed: true,
          detail: sendRes.ok
            ? `Sent WhatsApp ${mediaType} "${media.title || media.file_name}"`
            : `Media send failed (${sendRes.error || 'error'})`,
          repliedText: caption || `[${mediaType}: ${media.title || media.file_name}]`,
        };
      }

      return {
        passed: true,
        detail: `WhatsApp not connected — skipped live ${mediaType} dispatch`,
      };
    }

    case 'action_ai_reply': {
      let reply = interpolateTemplate(
        cfg.fallback_message || 'Hi {{name}}, thanks for connecting with HAXEN! How can we help you today?',
        vars
      );
      let usedAi = false;

      try {
        const baseSettings = await crmStore.getAIAgentSettings();
        const isOutboundIntro = !incomingText.trim() || ['contact_added', 'contact_import', 'bulk_run'].includes(triggerSource);

        if (isOutboundIntro) {
          // Personalized outbound intro for new/imported contacts
          const res = await generatePlainText({
            systemInstruction: `You are HAXEN Solutions Consultant writing a short, warm, personalized WhatsApp intro message.
Language: ${baseSettings.response_language || 'Natural Roman Urdu & English'}.
Keep it concise (2-3 sentences max), human, polite, and non-spammy. Return ONLY the WhatsApp message text.`,
            prompt: `Contact Name: ${contact.full_name}
Category/Service: ${contact.service_interest}
Company: ${contact.company || 'N/A'}
Notes: ${contact.notes || 'N/A'}
Directive: ${cfg.ai_prompt || 'Introduce HAXEN web/app/automation services tailored to their business category and ask if they would like a quick demo.'}`,
          });
          if (res.text?.trim()) {
            reply = res.text.trim();
            usedAi = true;
          }
        } else {
          const customPrompt = cfg.ai_prompt
            ? `${baseSettings.custom_instructions}\n\nWorkflow-Specific Directive:\n${cfg.ai_prompt}`
            : baseSettings.custom_instructions;
          const history = conversation ? await crmStore.getMessagesForConversation(conversation.id) : [];

          const analysis = await analyzeAndReplyToCustomerMessage({
            agentSettings: { ...baseSettings, custom_instructions: customPrompt },
            contact,
            incomingText,
            history,
          });
          if (analysis.reply_text?.trim()) {
            reply = analysis.reply_text.trim();
            usedAi = true;
          }
        }
      } catch {
        // Gracefully use fallback message if AI fails
      }

      if (dryRun) {
        return {
          passed: true,
          detail: `${usedAi ? '[AI Generated]' : '[Fallback Template]'} "${reply}"`,
          repliedText: reply,
        };
      }

      if (isWhatsAppConnected()) {
        await sendWhatsAppTyping(contact.phone_e164, true).catch(() => {});
        await sleep(700);
        const sendRes = await sendWhatsAppTextMessage({
          toE164: contact.phone_e164,
          body: reply,
        });
        await sendWhatsAppTyping(contact.phone_e164, false).catch(() => {});

        if (conversation) {
          await crmStore.addMessage({
            conversation_id: conversation.id,
            contact_id: contact.id,
            campaign_id: null,
            meta_message_id: sendRes.meta_message_id || null,
            direction: 'outbound',
            sender_type: 'ai_agent',
            message_type: 'text',
            body: reply,
            media_file_id: null,
            media_url: null,
            meta_media_id: null,
            delivery_status: sendRes.ok ? 'sent' : 'failed',
            error_reason: sendRes.error || null,
            classification: null,
            ai_model_used: usedAi ? 'ai-workflow' : 'workflow-fallback',
          });
        }
      }

      return {
        passed: true,
        detail: `${usedAi ? 'Sent AI personalized message' : 'Sent fallback workflow message'}`,
        repliedText: reply,
      };
    }

    case 'action_schedule_followup': {
      const delayHours = Math.max(1, Number(cfg.delay_hours || 24));
      const msg = interpolateTemplate(
        cfg.followup_message || 'Hi {{name}}, just checking in regarding {{service}}.',
        vars
      );
      if (!dryRun) {
        await crmStore.scheduleFollowUp({
          contact,
          campaign_id: null,
          attempt_number: 1,
          max_attempts: 3,
          delay_hours: delayHours,
          message_preview: msg,
        });
      }
      return {
        passed: true,
        detail: `${dryRun ? '[Simulated] ' : ''}Scheduled follow-up in ${delayHours}h`,
      };
    }

    case 'action_assign_agent': {
      const agentId = cfg.agent_id || null;
      if (!dryRun && conversation && agentId) {
        await crmStore.updateConversation(conversation.id, {
          assigned_agent_id: agentId,
          status: 'pending_human',
        });
      }
      return {
        passed: true,
        detail: agentId
          ? `${dryRun ? '[Simulated] ' : ''}Assigned conversation to agent (${agentId})`
          : 'No agent selected; skipped assignment',
      };
    }

    case 'action_http_webhook': {
      const url = (cfg.webhook_url || '').trim();
      if (!url) {
        return { passed: true, detail: 'No webhook URL configured; skipped' };
      }
      if (dryRun) {
        return { passed: true, detail: `[Simulated] Would POST JSON payload to ${url}` };
      }
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Webhook URL must use http or https.');
      }
      const resp = await fetch(url, {
        method: cfg.webhook_method || 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: 'haxen_crm.workflow',
          trigger_source: triggerSource,
          contact: {
            id: contact.id,
            name: contact.full_name,
            phone: contact.phone_e164,
            service_interest: vars.service,
            classification: contact.lead_classification,
          },
          message: incomingText,
          timestamp: new Date().toISOString(),
        }),
      });
      return {
        passed: resp.ok,
        detail: `Webhook ${cfg.webhook_method || 'POST'} ${url} -> HTTP ${resp.status}`,
      };
    }

    default:
      return { passed: true, detail: 'Step completed' };
  }
}

export async function runMatchingInboundWorkflows(params: {
  contact: Contact;
  conversation: Conversation;
  incomingText: string;
}): Promise<{
  matchedCount: number;
  handledReply: boolean;
  replyText?: string;
}> {
  // Never fire inbound workflows on paused, closed, opted-out, or not-interested contacts
  if (
    !params.conversation.ai_enabled ||
    params.contact.ai_paused ||
    params.contact.lead_classification === 'Not Interested' ||
    params.contact.lead_classification === 'Opted Out' ||
    params.contact.lead_status === 'closed' ||
    params.contact.lead_status === 'opted_out'
  ) {
    return { matchedCount: 0, handledReply: false };
  }

  const activeWorkflows = automationStore
    .getWorkflows()
    .filter((w) => w.is_active && w.nodes.length > 0 && w.nodes[0].type !== 'trigger_new_contact');
  let matchedCount = 0;
  let handledReply = false;
  let replyText: string | undefined;

  for (const workflow of activeWorkflows) {
    const res = await executeSingleWorkflow({
      workflow,
      contact: params.contact,
      conversation: params.conversation,
      incomingText: params.incomingText,
      triggerSource: 'whatsapp_inbound',
      dryRun: false,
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

/**
 * Automatically triggers active `trigger_new_contact` workflows in the background
 * when new contacts are added manually or bulk-imported.
 * Uses staggered anti-ban delays when processing multiple contacts.
 */
export function triggerNewContactWorkflows(
  contacts: Contact[],
  triggerSource: 'contact_added' | 'contact_import',
  staggerSeconds = 6
): { workflowsFound: number; contactsQueued: number } {
  const activeNewContactFlows = automationStore
    .getWorkflows()
    .filter(
      (w) =>
        w.is_active &&
        Array.isArray(w.nodes) &&
        w.nodes.length > 0 &&
        w.nodes[0].type === 'trigger_new_contact'
    );

  syncWaKnownPeersFromAuthDir(true);
  const eligibleContacts = contacts.filter(
    (c) => c.consent_status !== 'opted_out' && !getWhatsAppPeerInfo(c.phone_e164).in_wa_account
  );
  if (activeNewContactFlows.length === 0 || eligibleContacts.length === 0) {
    return { workflowsFound: activeNewContactFlows.length, contactsQueued: 0 };
  }

  // Run staggered in background so HTTP response returns immediately
  void (async () => {
    for (let i = 0; i < eligibleContacts.length; i++) {
      const contact = eligibleContacts[i];
      if (i > 0) {
        const delayMs = (staggerSeconds + Math.floor(Math.random() * 4)) * 1000;
        await sleep(delayMs);
      }

      const conv = await crmStore.ensureConversation(contact.id);
      for (const wf of activeNewContactFlows) {
        try {
          const res = await executeSingleWorkflow({
            workflow: wf,
            contact,
            conversation: conv,
            incomingText: '',
            triggerSource,
            dryRun: false,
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
    contactsQueued: eligibleContacts.length,
  };
}

/**
 * Runs a specific workflow across a batch of contacts (e.g. from "Run on Contacts" button or Ctrl+K AI Commander)
 * with anti-ban staggering.
 */
export function runWorkflowForContacts(params: {
  workflow: Workflow;
  contacts: Contact[];
  triggerSource: 'bulk_run' | 'ai_commander';
  staggerSeconds?: number;
}): { queued: number; skippedExistingWhatsApp: number } {
  syncWaKnownPeersFromAuthDir(true);
  let skippedExistingWhatsApp = 0;
  const eligible = params.contacts.filter((c) => {
    if (c.consent_status === 'opted_out') return false;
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
        const delayMs = (stagger + Math.floor(Math.random() * 4)) * 1000;
        await sleep(delayMs);
      }
      try {
        const conv = await crmStore.ensureConversation(contact.id);
        await executeSingleWorkflow({
          workflow: params.workflow,
          contact,
          conversation: conv,
          incomingText: '',
          triggerSource: params.triggerSource,
          dryRun: false,
        });
      } catch (err) {
        console.error(`[Workflow BulkRun] Failed "${params.workflow.name}" for ${contact.phone_e164}:`, err);
      }
    }
  })();

  return { queued: eligible.length, skippedExistingWhatsApp };
}

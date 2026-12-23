import fs from 'node:fs';
import path from 'node:path';
import type { LeadClassification } from '../src/types/crm.ts';
import { analyzeAndReplyToCustomerMessage } from './gemini.ts';
import { automationStore } from './automationStore.ts';
import { UPLOADS_DIR, crmStore } from './db.ts';
import {
  getWhatsAppPeerInfo,
  isWhatsAppConnected,
  sendWhatsAppAudioMessage,
  sendWhatsAppTextMessage,
  sendWhatsAppTyping,
  syncWaKnownPeersFromAuthDir,
} from './whatsapp.ts';
import { runMatchingInboundWorkflows } from './workflowEngine.ts';

function readLocalMediaBuffer(storagePath: string): Buffer | null {
  const full = path.resolve(UPLOADS_DIR, path.basename(storagePath));
  return fs.existsSync(full) ? fs.readFileSync(full) : null;
}

function buildFollowUpText(contactName: string, attempt: number, serviceInterest: string): string {
  if (attempt === 1) {
    return `Hi ${contactName}, just checking in gently regarding our message on ${serviceInterest || 'digital solutions'}. Would you like to share a few details or explore options?`;
  }
  if (attempt === 2) {
    return `Hello ${contactName}, following up briefly to see if you are currently interested in ${serviceInterest || 'website, mobile app, or software development'}. Happy to answer any questions.`;
  }
  return `Hi ${contactName}, sending one final polite check-in. If now is not the right time, no worries at all—feel free to reply STOP anytime if you prefer not to hear from us.`;
}

export async function executeCampaignRun(campaignId: string, actorName: string): Promise<{
  sent: number;
  failed: number;
  skipped: number;
}> {
  const campaign = await crmStore.getCampaignById(campaignId);
  if (!campaign) throw new Error('Campaign not found.');
  if (campaign.approval_status !== 'approved') {
    throw new Error('Campaign must be approved by an administrator before launching.');
  }

  if (!isWhatsAppConnected()) {
    throw new Error('WhatsApp is not linked. Scan the QR code or use Pairing Code in WhatsApp Link first.');
  }

  const agentSettings = await crmStore.getAIAgentSettings();
  const items = await crmStore.getCampaignContacts(campaign.id);
  const mediaFile = campaign.media_file_id
    ? await crmStore.getMediaFileById(campaign.media_file_id)
    : undefined;

  await crmStore.updateCampaign(campaign.id, { execution_status: 'running' });

  syncWaKnownPeersFromAuthDir(true);
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  const limit = Math.min(campaign.max_contacts, agentSettings.daily_message_limit);

  for (const item of items) {
    if (sent >= limit) break;
    if (item.send_status !== 'pending' && item.send_status !== 'queued') continue;

    const contact = await crmStore.getContactById(item.contact_id);
    if (!contact || contact.consent_status !== 'opted_in') {
      await crmStore.updateCampaignContact(item.id, {
        send_status: 'skipped_no_consent',
        error_message: 'Opted-in consent required by WhatsApp messaging policy.',
      });
      skipped++;
      continue;
    }
    if (getWhatsAppPeerInfo(contact.phone_e164).in_wa_account) {
      await crmStore.updateCampaignContact(item.id, {
        send_status: 'skipped_no_consent',
        error_message: 'Blocked: Already on your WhatsApp account — automated campaign message skipped.',
      });
      skipped++;
      continue;
    }

    const conv = await crmStore.ensureConversation(contact.id);
    let result: { ok: boolean; meta_message_id?: string; error?: string };

    if (campaign.message_type === 'voice' && mediaFile) {
      const buffer = readLocalMediaBuffer(mediaFile.storage_path);
      if (!buffer) {
        result = { ok: false, error: 'Voice note file missing from storage.' };
      } else {
        result = await sendWhatsAppAudioMessage({
          toE164: contact.phone_e164,
          buffer,
          mimetype: mediaFile.mime_type || 'audio/mp4',
          ptt: true,
        });
      }
    } else {
      result = await sendWhatsAppTextMessage({
        toE164: contact.phone_e164,
        body: item.generated_message,
      });
    }

    if (result.ok) {
      sent++;
      await crmStore.updateCampaignContact(item.id, {
        send_status: 'sent',
        meta_message_id: result.meta_message_id || null,
        sent_at: new Date().toISOString(),
      });
      await crmStore.updateContact(contact.id, { campaign_name: campaign.name });
      await crmStore.addMessage({
        conversation_id: conv.id,
        contact_id: contact.id,
        campaign_id: campaign.id,
        meta_message_id: result.meta_message_id || null,
        direction: 'outbound',
        sender_type: 'ai_agent',
        message_type:
          campaign.message_type === 'voice'
            ? 'audio'
            : campaign.message_type === 'template'
              ? 'template'
              : 'text',
        body:
          campaign.message_type === 'voice'
            ? `[Voice Message: ${mediaFile?.title || 'Audio'}]`
            : item.generated_message,
        media_file_id: mediaFile?.id || null,
        media_url: mediaFile?.public_url || null,
        meta_media_id: mediaFile?.meta_media_id || null,
        delivery_status: 'sent',
        error_reason: null,
        classification: null,
        ai_model_used: agentSettings.model_name,
      });

      if (campaign.follow_up_enabled && agentSettings.follow_up_enabled) {
        await crmStore.scheduleFollowUp({
          contact,
          campaign_id: campaign.id,
          attempt_number: 1,
          max_attempts: Math.min(campaign.max_follow_ups, agentSettings.max_follow_up_attempts),
          delay_hours: campaign.follow_up_interval_hours || agentSettings.follow_up_interval_hours,
          message_preview: buildFollowUpText(contact.full_name, 1, contact.service_interest),
        });
      }
    } else {
      failed++;
      await crmStore.updateCampaignContact(item.id, {
        send_status: 'failed',
        error_message: result.error || 'Failed to send message via Meta Cloud API.',
      });
      await crmStore.addMessage({
        conversation_id: conv.id,
        contact_id: contact.id,
        campaign_id: campaign.id,
        meta_message_id: null,
        direction: 'outbound',
        sender_type: 'ai_agent',
        message_type: 'text',
        body: item.generated_message,
        media_file_id: null,
        media_url: null,
        meta_media_id: null,
        delivery_status: 'failed',
        error_reason: result.error || 'Send failed',
        classification: null,
        ai_model_used: agentSettings.model_name,
      });
    }
  }

  await crmStore.recomputeCampaignCounters(campaign.id);
  await crmStore.updateCampaign(campaign.id, { execution_status: 'completed' });
  await crmStore.logActivity({
    actor_name: actorName,
    action: `Executed campaign "${campaign.name}" (${sent} sent, ${failed} failed, ${skipped} skipped)`,
    entity_type: 'campaign',
    entity_id: campaign.id,
    severity: failed > 0 && sent === 0 ? 'error' : 'success',
  });

  return { sent, failed, skipped };
}

export async function processInboundWhatsAppMessage(params: {
  metaMessageId: string;
  fromPhoneRaw: string;
  profileName?: string;
  messageType: 'text' | 'audio' | 'image' | 'video' | 'document' | string;
  textBody: string;
  mediaUrl?: string | null;
  fromMe?: boolean;
  isHistorySync?: boolean;
  timestampIso?: string;
}): Promise<{
  contact_id: string;
  classification: string;
  auto_replied: boolean;
  reply_text?: string;
  error?: string;
}> {
  const phoneE164 = params.fromPhoneRaw.startsWith('+')
    ? params.fromPhoneRaw
    : `+${params.fromPhoneRaw}`;

  // Prevent duplicate messages during offline -> online history sync
  if (params.metaMessageId && (await crmStore.hasMessageByMetaId(params.metaMessageId))) {
    return {
      contact_id: '',
      classification: 'No Response',
      auto_replied: false,
    };
  }

  const { contact } = await crmStore.upsertContact({
    full_name: params.profileName || phoneE164,
    phone_e164: phoneE164,
    consent_status: 'opted_in',
    source: 'whatsapp_inbound',
  });

  const conv = await crmStore.ensureConversation(contact.id);

  const normalizedMsgType: 'text' | 'audio' | 'image' | 'video' | 'document' =
    params.messageType === 'audio' ||
    params.messageType === 'image' ||
    params.messageType === 'video' ||
    params.messageType === 'document'
      ? params.messageType
      : 'text';

  // Handle messages sent directly from the user's phone WhatsApp
  if (params.fromMe) {
    await crmStore.addMessage({
      conversation_id: conv.id,
      contact_id: contact.id,
      campaign_id: null,
      meta_message_id: params.metaMessageId,
      direction: 'outbound',
      sender_type: 'human_admin',
      message_type: normalizedMsgType,
      body: params.textBody,
      media_file_id: null,
      media_url: params.mediaUrl || null,
      meta_media_id: null,
      delivery_status: 'sent',
      error_reason: null,
      classification: null,
      ai_model_used: null,
      created_at: params.timestampIso,
      skip_unread_increment: true,
    });
    if (!params.isHistorySync && conv.ai_enabled) {
      await crmStore.updateConversation(conv.id, { ai_enabled: false });
    }
    return {
      contact_id: contact.id,
      classification: contact.lead_classification,
      auto_replied: false,
    };
  }

  // Cancel scheduled follow-ups since customer replied
  if (!params.isHistorySync) {
    await crmStore.cancelPendingFollowUps(contact.id, 'cancelled');
    await crmStore.updateContact(contact.id, { follow_up_status: 'completed' });
  }

  const isOldHistory =
    Boolean(params.isHistorySync) &&
    Boolean(params.timestampIso) &&
    Date.now() - new Date(params.timestampIso!).getTime() > 24 * 60 * 60 * 1000;

  const inboundMsg = await crmStore.addMessage({
    conversation_id: conv.id,
    contact_id: contact.id,
    campaign_id: null,
    meta_message_id: params.metaMessageId,
    direction: 'inbound',
    sender_type: 'customer',
    message_type: normalizedMsgType,
    body: params.textBody,
    media_file_id: null,
    media_url: params.mediaUrl || null,
    meta_media_id: null,
    delivery_status: 'received',
    error_reason: null,
    classification: null,
    ai_model_used: null,
    created_at: params.timestampIso,
    skip_unread_increment: isOldHistory,
  });

  // Never spam AI auto-replies on historical / offline-synced old messages
  if (params.isHistorySync) {
    return {
      contact_id: contact.id,
      classification: contact.lead_classification,
      auto_replied: false,
    };
  }

  // Respect human takeover, AI pause, or already Not Interested / Opted Out / Closed leads
  if (
    !conv.ai_enabled ||
    contact.ai_paused ||
    contact.lead_classification === 'Not Interested' ||
    contact.lead_classification === 'Opted Out' ||
    contact.lead_status === 'closed' ||
    contact.lead_status === 'opted_out'
  ) {
    return {
      contact_id: contact.id,
      classification: contact.lead_classification,
      auto_replied: false,
    };
  }

  const history = await crmStore.getMessagesForConversation(conv.id);
  const priorOutbound = history.filter((m) => m.direction === 'outbound');
  const lastOutbound = priorOutbound.length > 0 ? priorOutbound[priorOutbound.length - 1] : null;
  const normalizedInbound = String(params.textBody || '')
    .trim()
    .toLowerCase()
    .replace(/[!.,?।؟]+$/g, '')
    .replace(/\s+/g, ' ');

  // Fast deterministic guard 1: pure closing / acknowledgment / emoji -> stay 100% silent
  const isPureAckOrClosing =
    /^(ok+|okay+|ok\s*sir|okay\s*sir|ok\s*ji|ok\s*g|ok\s*bhai|ok\s*bro|ok\s*thanks?|k+|g|ji|jee|theek|theek\s*hai|theek\s*h|theek\s*sir|thik|thik\s*hai|sahi|sahi\s*hai|acha|achha|accha|hm+|hmm+|shukriya|thanks?|thank\s*you|thx|ty|jazak\s*allah|allah\s*hafiz|khuda\s*hafiz|bye|done|alright|fine|good|nice|great|cool|np|no\s*problem|welcome|ٹھیک|ٹھیک\s*ہے|اوکے|اوکے\s*سر|شکریہ|جی|اللہ\s*حافظ)$/.test(
      normalizedInbound
    ) || /^[\p{Emoji}\p{Emoji_Presentation}\s]+$/u.test(params.textBody.trim());

  if (isPureAckOrClosing) {
    await crmStore.logActivity({
      actor_name: 'AI Agent',
      action: `Stayed silent on closing/ack message from ${contact.full_name} ("${params.textBody.slice(0, 40)}")`,
      entity_type: 'conversation',
      entity_id: conv.id,
      severity: 'info',
    });
    return {
      contact_id: contact.id,
      classification: contact.lead_classification,
      auto_replied: false,
    };
  }

  // Fast deterministic guard 2: explicit Not Interested / Nahi banwani -> mark closed, pause AI, stay silent
  const isExplicitNotInterested = /\b(not interested|no thanks|no need|don't need|dont need|do not need|nahi chahiye|nhi chahiye|nahi banwani|nhi banwani|nahi banwana|nhi banwana|website nahi|abhi nahi chahiye|filhal nahi|mujhe nahi chahiye)\b|نہیں\s*چاہیے|نہیں\s*بنوانی/.test(
    normalizedInbound
  );
  const isStandaloneNoWithoutQuestion =
    /^(no|nope|nah|nahi|nhi|na|نہیں)$/.test(normalizedInbound) &&
    (!lastOutbound || !String(lastOutbound.body || '').includes('?'));

  if (isExplicitNotInterested || isStandaloneNoWithoutQuestion) {
    await Promise.all([
      crmStore.updateContact(contact.id, {
        lead_classification: 'Not Interested',
        lead_status: 'closed',
        follow_up_status: 'stopped',
        ai_paused: true,
      }),
      crmStore.updateConversation(conv.id, {
        ai_enabled: false,
      }),
      crmStore.logActivity({
        actor_name: 'AI Agent',
        action: `Paused AI & stayed silent for ${contact.full_name} (Not Interested: "${params.textBody.slice(0, 40)}")`,
        entity_type: 'conversation',
        entity_id: conv.id,
        severity: 'info',
      }),
    ]);
    return {
      contact_id: contact.id,
      classification: 'Not Interested',
      auto_replied: false,
    };
  }

  // 1. Run active n8n-style HAXEN workflows first
  try {
    const wfResult = await runMatchingInboundWorkflows({
      contact,
      conversation: conv,
      incomingText: params.textBody,
    });
    if (wfResult.handledReply) {
      const refreshedContact = (await crmStore.getContactById(contact.id)) || contact;
      return {
        contact_id: contact.id,
        classification: refreshedContact.lead_classification,
        auto_replied: true,
        reply_text: wfResult.replyText,
      };
    }
  } catch {
    // Non-fatal: fall through to default AI Agent handler
  }

  const agentSettings = await crmStore.getAIAgentSettings();

  // Count consecutive AI turns since the last human admin reply (hard cap = 5)
  let consecutiveAiTurns = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    if (msg.sender_type === 'human_admin') break;
    if (msg.sender_type === 'ai_agent') consecutiveAiTurns++;
  }
  const maxAiTurnsReached = consecutiveAiTurns >= 5;

  let classification: LeadClassification = contact.lead_classification;
  let autoReplied = false;
  let replyText: string | undefined;

  try {
    const analysis = await analyzeAndReplyToCustomerMessage({
      agentSettings,
      contact,
      incomingText: params.textBody,
      history,
    });

    classification = analysis.classification;
    await crmStore.updateMessageClassification(inboundMsg.id, analysis.classification);

    const isNotInterested = analysis.classification === 'Not Interested';
    if (analysis.is_opt_out || analysis.classification === 'Opted Out') {
      await crmStore.updateContact(contact.id, {
        consent_status: 'opted_out',
        lead_classification: 'Opted Out',
        lead_status: 'opted_out',
        follow_up_status: 'stopped',
        ai_paused: true,
      });
    } else if (isNotInterested) {
      await crmStore.updateContact(contact.id, {
        lead_classification: 'Not Interested',
        lead_status: 'closed',
        follow_up_status: 'stopped',
        ai_paused: true,
      });
    } else {
      await crmStore.updateContact(contact.id, {
        lead_classification: analysis.classification,
        service_interest: analysis.detected_service_interest || contact.service_interest,
        lead_status: analysis.requires_human_escalation ? 'qualified' : 'engaged',
      });
    }

    const confidence =
      typeof analysis.confidence_score === 'number' ? analysis.confidence_score : 70;
    const aiUnderstands = confidence >= 65 && (analysis.is_relevant_to_services || analysis.is_opt_out);
    const cleanReply = (analysis.reply_text || '').trim();

    // Anti-repeat & generic re-intro guard: never resend the same reply or "I am HAXEN / How can I help you?" after first outbound
    const normReply = cleanReply.toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ').trim();
    const recentOutboundNorms = priorOutbound
      .slice(-5)
      .map((m) => String(m.body || '').toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ').trim())
      .filter(Boolean);
    const isExactOrNearDuplicate =
      Boolean(normReply) &&
      recentOutboundNorms.some((prev) => {
        if (prev === normReply) return true;
        const aWords = new Set(normReply.split(' ').filter((w) => w.length > 2));
        const bWords = new Set(prev.split(' ').filter((w) => w.length > 2));
        if (aWords.size < 3 || bWords.size < 3) return false;
        let overlap = 0;
        for (const w of aWords) if (bWords.has(w)) overlap++;
        return overlap / Math.max(aWords.size, bWords.size) >= 0.8;
      });
    const isRepeatedGenericIntro =
      priorOutbound.length > 0 &&
      ((/\b(i am|i'm|this is|my name is)\b.{0,40}\b(haxen|assistant|ai|agent|bot)\b/i.test(cleanReply) &&
        /\b(how can i help|how may i help|kaise madad|kya madad|assist you today)\b/i.test(cleanReply)) ||
        /^(hi|hello|hey|salam|assalam)[^.?!]{0,55}(how can i help|how may i help|assist you today)/i.test(cleanReply));
    const blockedAsRepeat = isExactOrNearDuplicate || isRepeatedGenericIntro;

    const shouldStopAi =
      Boolean(analysis.should_stop_ai_after_reply) ||
      analysis.requires_human_escalation ||
      analysis.is_opt_out ||
      isNotInterested ||
      blockedAsRepeat ||
      !aiUnderstands ||
      maxAiTurnsReached;

    const canAutoReply =
      agentSettings.is_active &&
      !agentSettings.is_paused &&
      agentSettings.auto_reply_enabled &&
      conv.ai_enabled &&
      !contact.ai_paused &&
      !isNotInterested &&
      !blockedAsRepeat &&
      !maxAiTurnsReached &&
      aiUnderstands &&
      Boolean(cleanReply);

    if (canAutoReply) {
      replyText = cleanReply;

      if (isWhatsAppConnected()) {
        await sendWhatsAppTyping(contact.phone_e164, true);
        const sendRes = await sendWhatsAppTextMessage({
          toE164: contact.phone_e164,
          body: cleanReply,
        });
        void sendWhatsAppTyping(contact.phone_e164, false);

        await crmStore.addMessage({
          conversation_id: conv.id,
          contact_id: contact.id,
          campaign_id: null,
          meta_message_id: sendRes.meta_message_id || null,
          direction: 'outbound',
          sender_type: 'ai_agent',
          message_type: 'text',
          body: cleanReply,
          media_file_id: null,
          media_url: null,
          meta_media_id: null,
          delivery_status: sendRes.ok ? 'sent' : 'failed',
          error_reason: sendRes.error || null,
          classification: analysis.classification,
          ai_model_used: agentSettings.model_name,
        });
        autoReplied = sendRes.ok;
      }
    }

    // Run post-reply state updates in parallel so inbound handling stays fast
    const postTasks: Promise<unknown>[] = [
      crmStore.logActivity({
        actor_name: 'AI Agent',
        action: shouldStopAi
          ? `Handed off ${contact.full_name} to human (${classification}, confidence ${confidence}%)`
          : `Classified reply from ${contact.full_name} as "${classification}"`,
        entity_type: 'conversation',
        entity_id: conv.id,
        severity: 'info',
        details: {
          auto_replied: autoReplied,
          escalated: analysis.requires_human_escalation,
          confidence_score: confidence,
          ai_stopped: shouldStopAi,
          max_turns_reached: maxAiTurnsReached,
        },
      }),
    ];
    if (shouldStopAi) {
      postTasks.push(
        crmStore.updateConversation(conv.id, {
          status: 'pending_human',
          ai_enabled: false,
        })
      );
    }
    await Promise.all(postTasks);

    return {
      contact_id: contact.id,
      classification,
      auto_replied: autoReplied,
      reply_text: replyText,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'AI processing error';
    await crmStore.logActivity({
      actor_name: 'AI Agent',
      action: `Failed to process inbound message from ${contact.full_name}`,
      entity_type: 'conversation',
      entity_id: conv.id,
      severity: 'error',
      details: { error: msg },
    });
    return {
      contact_id: contact.id,
      classification,
      auto_replied: false,
      error: msg,
    };
  }
}

export async function runDueFollowUpsAndSchedules(): Promise<{
  followUpsProcessed: number;
  campaignsTriggered: number;
}> {
  const now = Date.now();
  const agentSettings = await crmStore.getAIAgentSettings();
  let followUpsProcessed = 0;
  let campaignsTriggered = 0;

  // 1. Scheduled campaigns due now
  const campaigns = await crmStore.getCampaigns();
  for (const camp of campaigns) {
    if (
      camp.approval_status === 'approved' &&
      camp.execution_status === 'scheduled' &&
      camp.scheduled_at &&
      new Date(camp.scheduled_at).getTime() <= now
    ) {
      try {
        await executeCampaignRun(camp.id, 'Scheduler');
        campaignsTriggered++;
      } catch (err) {
        await crmStore.logActivity({
          actor_name: 'Scheduler',
          action: `Scheduled campaign "${camp.name}" failed`,
          entity_type: 'campaign',
          entity_id: camp.id,
          severity: 'error',
          details: { error: err instanceof Error ? err.message : 'Unknown error' },
        });
      }
    }
  }

  // 2. Due follow-ups
  if (!agentSettings.is_active || agentSettings.is_paused || !agentSettings.follow_up_enabled) {
    return { followUpsProcessed, campaignsTriggered };
  }

  if (!isWhatsAppConnected()) {
    return { followUpsProcessed, campaignsTriggered };
  }
  syncWaKnownPeersFromAuthDir(false);
  const followUps = await crmStore.getFollowUps();
  for (const job of followUps) {
    if (job.status !== 'scheduled') continue;
    if (new Date(job.scheduled_for).getTime() > now) continue;

    const contact = await crmStore.getContactById(job.contact_id);
    if (
      !contact ||
      contact.consent_status !== 'opted_in' ||
      contact.lead_classification === 'Not Interested' ||
      getWhatsAppPeerInfo(contact.phone_e164).in_wa_account
    ) {
      await crmStore.updateFollowUp(job.id, { status: 'skipped_opted_out' });
      continue;
    }

    const res = await sendWhatsAppTextMessage({
      toE164: contact.phone_e164,
      body: job.message_preview,
    });

    if (res.ok) {
      followUpsProcessed++;
      await crmStore.updateFollowUp(job.id, { status: 'sent', sent_at: new Date().toISOString() });
      await crmStore.updateContact(contact.id, {
        follow_up_attempts: contact.follow_up_attempts + 1,
        follow_up_status: job.attempt_number >= job.max_attempts ? 'completed' : 'in_progress',
      });
      const conv = await crmStore.ensureConversation(contact.id);
      await crmStore.addMessage({
        conversation_id: conv.id,
        contact_id: contact.id,
        campaign_id: job.campaign_id,
        meta_message_id: res.meta_message_id || null,
        direction: 'outbound',
        sender_type: 'system_followup',
        message_type: 'text',
        body: job.message_preview,
        media_file_id: null,
        media_url: null,
        meta_media_id: null,
        delivery_status: 'sent',
        error_reason: null,
        classification: null,
        ai_model_used: agentSettings.model_name,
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
          ),
        });
      }
    } else {
      await crmStore.updateFollowUp(job.id, {
        status: 'failed',
        error_message: res.error || 'Failed to dispatch follow-up.',
      });
    }
  }

  return { followUpsProcessed, campaignsTriggered };
}

let workerTimer: NodeJS.Timeout | null = null;
export function startBackgroundWorker() {
  if (workerTimer) return;
  workerTimer = setInterval(() => {
    void runDueFollowUpsAndSchedules().catch(() => {});
  }, 60 * 1000);
}

import type { AIAgentSettings, Contact, LeadClassification, Message } from '../src/types/crm.ts';
import { LEAD_CLASSIFICATIONS } from '../src/types/crm.ts';
import { generatePlainText, generateStructuredJSON } from './aiProvider.ts';
import { automationStore } from './automationStore.ts';

const PERSONALITY_PROMPTS: Record<string, string> = {
  consultative_closer:
    'Act as a sharp Consultative Sales Closer: build trust quickly, uncover the exact project goal and budget/timeline, and gently guide the lead toward a concrete next step.',
  friendly_advisor:
    'Act as a Friendly Tech Advisor: explain options simply without jargon, sound approachable and helpful, and recommend the cleanest solution.',
  executive_director:
    'Act as an Executive Agency Director: polished, strategic, high-authority, concise, focused on ROI, scalability, and business outcomes.',
  bilingual_closer:
    'Act as a Bilingual Pakistani Urdu & English Sales Closer: mirror the customer language naturally (English, Urdu, or Roman Urdu) with respectful, confident warmth.',
  concise_support:
    'Act as a Concise Support Specialist: ultra-clear, polite, zero fluff, directly answering the question in 1-2 short sentences.',
};

export interface InboundAnalysisResult {
  classification: LeadClassification;
  is_relevant_to_services: boolean;
  is_opt_out: boolean;
  requires_human_escalation: boolean;
  confidence_score: number;
  should_stop_ai_after_reply: boolean;
  reply_text: string;
  detected_service_interest: string;
  reasoning: string;
}

export async function analyzeAndReplyToCustomerMessage(params: {
  agentSettings: AIAgentSettings;
  contact: Contact;
  incomingText: string;
  history: Message[];
}): Promise<InboundAnalysisResult> {
  const { agentSettings, contact, incomingText, history } = params;
  const personality = automationStore.getAIPersonality();
  const personaDirective =
    PERSONALITY_PROMPTS[personality.preset] || PERSONALITY_PROMPTS.consultative_closer;

  const formattedHistory = history
    .slice(-10)
    .map((m) => `${m.direction === 'inbound' ? 'Customer' : 'Assistant'}: ${m.body}`)
    .join('\n');

  const lengthRule =
    personality.response_length === 'detailed'
      ? '3-5 clear sentences with helpful specifics'
      : personality.response_length === 'balanced'
        ? '2-4 crisp sentences'
        : '1-3 short, punchy WhatsApp sentences';

  const systemInstruction = `You are ${personality.persona_name} representing ${personality.company_name}, an intelligent, honest, human-like WhatsApp Customer Support & CRM Automation Agent.
Personality Mode: ${personaDirective}
Greeting & Tone Style: ${personality.greeting_style || 'Warm, confident, and direct'}.
Emoji Usage: ${personality.use_emojis ? 'Use at most 1 tasteful emoji when natural.' : 'Do not use emojis.'}
Qualification Behavior: ${personality.ask_qualifying_questions ? 'Ask 1 natural, focused question to understand their exact requirement when needed.' : 'Answer directly without extra questions unless needed.'}
Target Services Offered: ${agentSettings.target_services.join(', ')}.
Response Language: ${agentSettings.response_language || 'Auto-detect'} (mirror the customer's exact language: English, Urdu, or Roman Urdu).

Administrator Custom Instructions:
${agentSettings.custom_instructions || 'Be helpful, concise, and professional.'}

Pricing & Service Information Provided by Administrator:
${agentSettings.pricing_guidelines || 'Do not quote specific prices unless explicitly provided above; gather their core requirement first and offer to connect them with our team.'}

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
9. Classification MUST be strictly one of: ${LEAD_CLASSIFICATIONS.join(', ')}.
10. Keep WhatsApp replies natural, polite, and ${lengthRule}.`;

  const prompt = `Customer Profile:
- Name: ${contact.full_name}
- Company: ${contact.company || 'N/A'}
- Prior Service Interest: ${contact.service_interest}
- Prior Classification: ${contact.lead_classification}

Recent Conversation History:
${formattedHistory || '(No prior messages)'}

New Incoming Customer Message:
"${incomingText}"

Return JSON with keys: classification, is_relevant_to_services, is_opt_out, requires_human_escalation, confidence_score, should_stop_ai_after_reply, reply_text, detected_service_interest, reasoning.`;

  const res = await generateStructuredJSON<InboundAnalysisResult>({
    systemInstruction,
    prompt,
    overrideGeminiModel: agentSettings.model_name,
    geminiSchema: {
      type: 'object',
      properties: {
        classification: {
          type: 'string',
          enum: [...LEAD_CLASSIFICATIONS],
        },
        is_relevant_to_services: { type: 'boolean' },
        is_opt_out: { type: 'boolean' },
        requires_human_escalation: { type: 'boolean' },
        confidence_score: { type: 'number' },
        should_stop_ai_after_reply: { type: 'boolean' },
        reply_text: { type: 'string' },
        detected_service_interest: { type: 'string' },
        reasoning: { type: 'string' },
      },
      required: [
        'classification',
        'is_relevant_to_services',
        'is_opt_out',
        'requires_human_escalation',
        'confidence_score',
        'should_stop_ai_after_reply',
        'reply_text',
        'detected_service_interest',
        'reasoning',
      ],
    },
  });

  return res.data;
}

export async function generateCampaignDrafts(params: {
  agentSettings: AIAgentSettings;
  naturalLanguagePrompt: string;
  objective: string;
  targetAudience: string;
  aiInstructions: string;
  customMessageTemplate?: string;
  contacts: Contact[];
}): Promise<{
  recommended_message_type: 'text' | 'template';
  campaign_summary: string;
  compliance_notes: string;
  drafts: Array<{ contact_id: string; message: string }>;
}> {
  const contactList = params.contacts.slice(0, 50).map((c) => ({
    id: c.id,
    name: c.full_name,
    company: c.company,
    service_interest: c.service_interest,
    notes: c.notes,
  }));

  const systemInstruction = `You are a Meta WhatsApp Business Cloud API Campaign Strategist.
Follow administrator instructions strictly. Never invent unauthorized discounts, guarantees, or fake claims.
Language: ${params.agentSettings.response_language || 'English'}.
Messages must be respectful, opt-in compliant, concise for WhatsApp, and personalized using each contact's real name and service interest.
${params.customMessageTemplate ? `Base message template provided by admin to adapt: "${params.customMessageTemplate}"` : ''}
${params.aiInstructions ? `Additional AI Instructions: ${params.aiInstructions}` : ''}`;

  const prompt = `Administrator Campaign Prompt: "${params.naturalLanguagePrompt}"
Objective: ${params.objective}
Target Audience: ${params.targetAudience}

Contacts to draft personalized messages for:
${JSON.stringify(contactList, null, 2)}

Return a JSON object with recommended_message_type ("text" or "template"), campaign_summary, compliance_notes, and personalized drafts array for every contact id listed above.`;

  const res = await generateStructuredJSON<{
    recommended_message_type: 'text' | 'template';
    campaign_summary: string;
    compliance_notes: string;
    drafts: Array<{ contact_id: string; message: string }>;
  }>({
    systemInstruction,
    prompt,
    overrideGeminiModel: params.agentSettings.model_name,
    geminiSchema: {
      type: 'object',
      properties: {
        recommended_message_type: { type: 'string', enum: ['text', 'template'] },
        campaign_summary: { type: 'string' },
        compliance_notes: { type: 'string' },
        drafts: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              contact_id: { type: 'string' },
              message: { type: 'string' },
            },
            required: ['contact_id', 'message'],
          },
        },
      },
      required: ['recommended_message_type', 'campaign_summary', 'compliance_notes', 'drafts'],
    },
  });

  return res.data;
}

export async function generateSuggestedReply(params: {
  agentSettings: AIAgentSettings;
  contact: Contact;
  history: Message[];
  adminHint?: string;
}): Promise<string> {
  const historyText = params.history
    .slice(-8)
    .map((m) => `${m.direction === 'inbound' ? 'Customer' : 'Agent'}: ${m.body}`)
    .join('\n');

  const res = await generatePlainText({
    overrideGeminiModel: params.agentSettings.model_name,
    systemInstruction: `You are drafting a WhatsApp reply for an administrator. Follow pricing guidelines strictly: ${params.agentSettings.pricing_guidelines || 'Do not fabricate pricing.'}. Never make unauthorized promises. Output plain reply text only.`,
    prompt: `Contact: ${params.contact.full_name} (${params.contact.service_interest})\nAdmin Hint: ${params.adminHint || 'Helpful follow-up'}\n\nConversation:\n${historyText}\n\nWrite a single concise WhatsApp reply in ${params.agentSettings.response_language || 'English'}.`,
  });

  return res.text;
}

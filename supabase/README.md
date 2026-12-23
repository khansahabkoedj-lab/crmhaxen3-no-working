# RelayPulse CRM — Supabase & 24/7 Cloud Deployment Guide

## 1. Database Migration
Run the SQL migration in `/supabase/migrations/001_initial_schema.sql` using the Supabase SQL Editor or CLI:

```bash
supabase db push
```

This creates all 14 core tables (`profiles`, `whatsapp_settings`, `contacts`, `contact_consents`, `campaigns`, `campaign_contacts`, `conversations`, `messages`, `ai_agent_settings`, `ai_instructions`, `follow_ups`, `uploaded_files`, `media_files`, `activity_logs`), `webhook_events` deduplication, indexes, and Row Level Security policies.

## 2. Edge Functions (24/7 Cloud Automation)
Deploy the webhook receiver and automated follow-up worker so automation runs 24/7 without requiring a local browser or computer:

```bash
supabase secrets set META_APP_SECRET=your_app_secret META_WEBHOOK_VERIFY_TOKEN=your_verify_token META_ACCESS_TOKEN=your_system_user_token META_PHONE_NUMBER_ID=your_phone_number_id
supabase functions deploy whatsapp-webhook --no-verify-jwt
supabase functions deploy followup-worker
```

## 3. Meta WhatsApp Cloud API Webhook
Configure your Meta App Dashboard -> WhatsApp -> Configuration:
- Callback URL: `https://<your-app-domain>/api/webhooks/whatsapp` (or your Supabase Edge Function URL)
- Verify Token: Matches the Webhook Verify Token configured in WhatsApp Integration settings
- Subscribed Fields: `messages`, `message_template_status_update`

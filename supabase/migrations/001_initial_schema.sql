-- RelayPulse CRM: Complete Supabase PostgreSQL Schema
-- Covers all 14 required tables + webhook_events deduplication + indexes + RLS + storage buckets

create extension if not exists "pgcrypto";

-- Helper trigger for updated_at
create or replace function public.handle_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = timezone('utc', now());
  return new;
end;
$$;

-- 1. profiles
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  full_name text not null,
  role text not null default 'agent' check (role in ('admin', 'supervisor', 'agent')),
  avatar_url text,
  is_active boolean not null default true,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- 2. whatsapp_settings
create table if not exists public.whatsapp_settings (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid references public.profiles(id) on delete set null,
  encrypted_access_token text,
  token_last4 text,
  phone_number_id text not null default '',
  waba_id text not null default '',
  app_id text not null default '',
  encrypted_app_secret text,
  app_secret_last4 text,
  webhook_verify_token text not null default '',
  webhook_callback_url text not null default '',
  connected_phone_number text,
  verified_name text,
  connection_status text not null default 'disconnected' check (connection_status in ('connected', 'disconnected', 'error', 'verifying')),
  last_verified_at timestamptz,
  last_error text,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- 3. contacts
create table if not exists public.contacts (
  id uuid primary key default gen_random_uuid(),
  full_name text not null,
  phone_e164 text not null unique,
  email text,
  company text,
  service_interest text not null default 'General Inquiry',
  consent_status text not null default 'pending' check (consent_status in ('opted_in', 'pending', 'opted_out')),
  lead_classification text not null default 'No Response' check (lead_classification in (
    'Interested',
    'Not Interested',
    'Wants Website',
    'Wants Mobile App',
    'Wants Software',
    'Wants Pricing',
    'Wants More Information',
    'Meeting Requested',
    'No Response',
    'Opted Out',
    'Needs Human Support'
  )),
  lead_status text not null default 'new' check (lead_status in ('new', 'contacted', 'engaged', 'qualified', 'converted', 'closed', 'opted_out')),
  follow_up_status text not null default 'none' check (follow_up_status in ('none', 'scheduled', 'in_progress', 'completed', 'stopped')),
  follow_up_attempts integer not null default 0,
  last_message_text text,
  last_message_at timestamptz,
  last_reply_text text,
  last_reply_at timestamptz,
  last_customer_inbound_at timestamptz,
  assigned_agent_id uuid references public.profiles(id) on delete set null,
  ai_paused boolean not null default false,
  notes text default '',
  source text not null default 'manual',
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- 4. contact_consents
create table if not exists public.contact_consents (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid not null references public.contacts(id) on delete cascade,
  status text not null check (status in ('opted_in', 'pending', 'opted_out')),
  channel text not null default 'whatsapp',
  source text not null default 'import',
  proof_reference text,
  recorded_by uuid references public.profiles(id) on delete set null,
  recorded_at timestamptz not null default timezone('utc', now())
);

-- 5. uploaded_files
create table if not exists public.uploaded_files (
  id uuid primary key default gen_random_uuid(),
  file_name text not null,
  file_type text not null,
  file_size_bytes bigint not null default 0,
  storage_path text not null,
  total_rows integer not null default 0,
  approved_rows integer not null default 0,
  rejected_rows integer not null default 0,
  uploaded_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now())
);

-- 6. media_files
create table if not exists public.media_files (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  file_name text not null,
  mime_type text not null,
  file_size_bytes bigint not null default 0,
  duration_seconds integer,
  storage_path text not null,
  public_url text,
  meta_media_id text,
  meta_uploaded_at timestamptz,
  is_original_admin_voice boolean not null default true,
  uploaded_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now())
);

-- 7. campaigns
create table if not exists public.campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text default '',
  objective text not null,
  natural_language_prompt text not null,
  target_audience text not null default 'All Opted-In Contacts',
  message_type text not null default 'text' check (message_type in ('text', 'voice', 'template')),
  custom_message_template text,
  media_file_id uuid references public.media_files(id) on delete set null,
  template_name text,
  template_language text default 'en_US',
  ai_instructions text default '',
  max_contacts integer not null default 100,
  daily_limit integer not null default 250,
  follow_up_enabled boolean not null default true,
  follow_up_interval_hours integer not null default 24,
  max_follow_ups integer not null default 3,
  scheduled_at timestamptz,
  approval_status text not null default 'pending_approval' check (approval_status in ('draft', 'pending_approval', 'approved', 'rejected')),
  approved_by uuid references public.profiles(id) on delete set null,
  approved_at timestamptz,
  execution_status text not null default 'idle' check (execution_status in ('idle', 'scheduled', 'running', 'paused', 'completed', 'cancelled')),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- 8. campaign_contacts
create table if not exists public.campaign_contacts (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  contact_id uuid not null references public.contacts(id) on delete cascade,
  generated_message text,
  send_status text not null default 'pending' check (send_status in ('pending', 'queued', 'sent', 'delivered', 'read', 'failed', 'skipped_no_consent')),
  meta_message_id text,
  error_message text,
  sent_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  unique (campaign_id, contact_id)
);

-- 9. conversations
create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid not null unique references public.contacts(id) on delete cascade,
  status text not null default 'open' check (status in ('open', 'pending_human', 'resolved', 'closed')),
  ai_enabled boolean not null default true,
  assigned_agent_id uuid references public.profiles(id) on delete set null,
  unread_count integer not null default 0,
  last_message_preview text,
  last_message_at timestamptz,
  window_expires_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- 10. messages
create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  contact_id uuid not null references public.contacts(id) on delete cascade,
  campaign_id uuid references public.campaigns(id) on delete set null,
  meta_message_id text unique,
  direction text not null check (direction in ('inbound', 'outbound')),
  sender_type text not null check (sender_type in ('customer', 'ai_agent', 'human_admin', 'system_followup')),
  message_type text not null default 'text' check (message_type in ('text', 'audio', 'template', 'image', 'document')),
  body text not null default '',
  media_file_id uuid references public.media_files(id) on delete set null,
  media_url text,
  meta_media_id text,
  delivery_status text not null default 'queued' check (delivery_status in ('queued', 'sent', 'delivered', 'read', 'failed', 'received')),
  error_reason text,
  classification text,
  ai_model_used text,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- 11. ai_agent_settings
create table if not exists public.ai_agent_settings (
  id uuid primary key default gen_random_uuid(),
  is_active boolean not null default true,
  is_paused boolean not null default false,
  auto_reply_enabled boolean not null default true,
  model_name text not null default 'gemini-4-hydrogen',
  response_language text not null default 'English',
  target_services text[] not null default array[
    'Website Development',
    'Mobile App Development',
    'Custom Software Development',
    'Web Applications',
    'Business Automation'
  ],
  custom_instructions text not null default '',
  pricing_guidelines text not null default '',
  daily_message_limit integer not null default 250,
  rate_limit_per_minute integer not null default 20,
  follow_up_enabled boolean not null default true,
  follow_up_interval_hours integer not null default 24,
  max_follow_up_attempts integer not null default 3,
  escalate_complex_queries boolean not null default true,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- 12. ai_instructions
create table if not exists public.ai_instructions (
  id uuid primary key default gen_random_uuid(),
  task_name text not null,
  task_description text not null,
  objective text not null,
  target_audience text not null,
  message_type text not null default 'text' check (message_type in ('text', 'voice')),
  custom_message text,
  media_file_id uuid references public.media_files(id) on delete set null,
  max_contacts integer not null default 50,
  follow_up_interval_hours integer not null default 24,
  max_follow_ups integer not null default 3,
  scheduled_at timestamptz,
  instructions_text text not null,
  status text not null default 'pending_approval' check (status in ('draft', 'pending_approval', 'approved', 'executing', 'completed', 'paused')),
  campaign_id uuid references public.campaigns(id) on delete set null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- 13. follow_ups
create table if not exists public.follow_ups (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid not null references public.contacts(id) on delete cascade,
  campaign_id uuid references public.campaigns(id) on delete set null,
  attempt_number integer not null default 1,
  max_attempts integer not null default 3,
  scheduled_for timestamptz not null,
  message_preview text not null,
  status text not null default 'scheduled' check (status in ('scheduled', 'sent', 'cancelled', 'failed', 'skipped_opted_out', 'skipped_window_closed')),
  requires_template boolean not null default false,
  error_message text,
  sent_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- 14. activity_logs
create table if not exists public.activity_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.profiles(id) on delete set null,
  actor_name text not null default 'System',
  action text not null,
  entity_type text not null,
  entity_id text,
  severity text not null default 'info' check (severity in ('info', 'success', 'warning', 'error')),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now())
);

-- Webhook Deduplication & Raw Event Log
create table if not exists public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  event_key text not null unique,
  event_type text not null,
  signature_valid boolean not null default false,
  payload jsonb not null,
  processed boolean not null default false,
  processing_error text,
  received_at timestamptz not null default timezone('utc', now()),
  processed_at timestamptz
);

-- Performance Indexes
create index if not exists idx_contacts_phone_e164 on public.contacts(phone_e164);
create index if not exists idx_contacts_classification on public.contacts(lead_classification);
create index if not exists idx_contacts_consent on public.contacts(consent_status);
create index if not exists idx_messages_conversation_created on public.messages(conversation_id, created_at desc);
create index if not exists idx_messages_meta_id on public.messages(meta_message_id);
create index if not exists idx_campaign_contacts_campaign on public.campaign_contacts(campaign_id, send_status);
create index if not exists idx_follow_ups_due on public.follow_ups(status, scheduled_for);
create index if not exists idx_activity_logs_created on public.activity_logs(created_at desc);
create index if not exists idx_webhook_events_key on public.webhook_events(event_key);

-- Updated-at Triggers
drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at before update on public.profiles for each row execute function public.handle_updated_at();

drop trigger if exists trg_whatsapp_settings_updated_at on public.whatsapp_settings;
create trigger trg_whatsapp_settings_updated_at before update on public.whatsapp_settings for each row execute function public.handle_updated_at();

drop trigger if exists trg_contacts_updated_at on public.contacts;
create trigger trg_contacts_updated_at before update on public.contacts for each row execute function public.handle_updated_at();

drop trigger if exists trg_campaigns_updated_at on public.campaigns;
create trigger trg_campaigns_updated_at before update on public.campaigns for each row execute function public.handle_updated_at();

drop trigger if exists trg_conversations_updated_at on public.conversations;
create trigger trg_conversations_updated_at before update on public.conversations for each row execute function public.handle_updated_at();

drop trigger if exists trg_messages_updated_at on public.messages;
create trigger trg_messages_updated_at before update on public.messages for each row execute function public.handle_updated_at();

drop trigger if exists trg_ai_agent_settings_updated_at on public.ai_agent_settings;
create trigger trg_ai_agent_settings_updated_at before update on public.ai_agent_settings for each row execute function public.handle_updated_at();

drop trigger if exists trg_ai_instructions_updated_at on public.ai_instructions;
create trigger trg_ai_instructions_updated_at before update on public.ai_instructions for each row execute function public.handle_updated_at();

drop trigger if exists trg_follow_ups_updated_at on public.follow_ups;
create trigger trg_follow_ups_updated_at before update on public.follow_ups for each row execute function public.handle_updated_at();

-- Enable Row Level Security (RLS) on all tables
alter table public.profiles enable row level security;
alter table public.whatsapp_settings enable row level security;
alter table public.contacts enable row level security;
alter table public.contact_consents enable row level security;
alter table public.uploaded_files enable row level security;
alter table public.media_files enable row level security;
alter table public.campaigns enable row level security;
alter table public.campaign_contacts enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.ai_agent_settings enable row level security;
alter table public.ai_instructions enable row level security;
alter table public.follow_ups enable row level security;
alter table public.activity_logs enable row level security;
alter table public.webhook_events enable row level security;

-- Helper function for admin/agent authorization
create or replace function public.is_staff_user()
returns boolean
language sql
stable
security definer
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and is_active = true
  );
$$;

create or replace function public.is_admin_user()
returns boolean
language sql
stable
security definer
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role in ('admin', 'supervisor') and is_active = true
  );
$$;

-- RLS Policies
create policy "Staff can read own and team profiles" on public.profiles
  for select using (auth.uid() = id or public.is_admin_user());

create policy "Admins manage whatsapp_settings" on public.whatsapp_settings
  for all using (public.is_admin_user()) with check (public.is_admin_user());

create policy "Staff read/write contacts" on public.contacts
  for all using (public.is_staff_user()) with check (public.is_staff_user());

create policy "Staff read/insert consents" on public.contact_consents
  for all using (public.is_staff_user()) with check (public.is_staff_user());

create policy "Staff manage uploaded_files" on public.uploaded_files
  for all using (public.is_staff_user()) with check (public.is_staff_user());

create policy "Staff manage media_files" on public.media_files
  for all using (public.is_staff_user()) with check (public.is_staff_user());

create policy "Admins manage campaigns" on public.campaigns
  for all using (public.is_admin_user()) with check (public.is_admin_user());

create policy "Staff manage campaign_contacts" on public.campaign_contacts
  for all using (public.is_staff_user()) with check (public.is_staff_user());

create policy "Staff manage conversations" on public.conversations
  for all using (public.is_staff_user()) with check (public.is_staff_user());

create policy "Staff manage messages" on public.messages
  for all using (public.is_staff_user()) with check (public.is_staff_user());

create policy "Admins manage ai_agent_settings" on public.ai_agent_settings
  for all using (public.is_admin_user()) with check (public.is_admin_user());

create policy "Admins manage ai_instructions" on public.ai_instructions
  for all using (public.is_admin_user()) with check (public.is_admin_user());

create policy "Staff manage follow_ups" on public.follow_ups
  for all using (public.is_staff_user()) with check (public.is_staff_user());

create policy "Staff read activity_logs" on public.activity_logs
  for select using (public.is_staff_user());

-- Storage Buckets (Voice & Contact Imports)
insert into storage.buckets (id, name, public)
values ('voice-media', 'voice-media', false)
on conflict (id) do nothing;

insert into storage.buckets (id, name, public)
values ('contact-imports', 'contact-imports', false)
on conflict (id) do nothing;

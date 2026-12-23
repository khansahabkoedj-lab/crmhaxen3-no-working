// Supabase Edge Function: 24/7 Meta WhatsApp Cloud API Webhook Processor
// Deploy with: supabase functions deploy whatsapp-webhook --no-verify-jwt

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const encoder = new TextEncoder();

async function verifyMetaSignature(rawBody: string, signatureHeader: string | null, appSecret: string): Promise<boolean> {
  if (!signatureHeader || !signatureHeader.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(appSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody));
  const expected = "sha256=" + Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
  if (expected.length !== signatureHeader.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signatureHeader.charCodeAt(i);
  return diff === 0;
}

Deno.serve(async (req) => {
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
  );

  const url = new URL(req.url);

  // GET: Meta Webhook Verification
  if (req.method === "GET") {
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");

    const { data: settings } = await supabase
      .from("whatsapp_settings")
      .select("webhook_verify_token")
      .limit(1)
      .maybeSingle();

    const expectedToken = settings?.webhook_verify_token || Deno.env.get("META_WEBHOOK_VERIFY_TOKEN") || "";
    if (mode === "subscribe" && token && token === expectedToken) {
      return new Response(challenge ?? "", { status: 200 });
    }
    return new Response("Forbidden", { status: 403 });
  }

  // POST: Incoming WhatsApp Events
  if (req.method === "POST") {
    const rawBody = await req.text();
    const signature = req.headers.get("x-hub-signature-256");
    const appSecret = Deno.env.get("META_APP_SECRET") ?? "";
    let signatureValid = true;

    if (appSecret) {
      signatureValid = await verifyMetaSignature(rawBody, signature, appSecret);
      if (!signatureValid) return new Response("Invalid signature", { status: 401 });
    }

    let payload: { entry?: Array<{ changes?: Array<{ value?: Record<string, unknown> }> }> };
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return new Response(JSON.stringify({ error: "Invalid JSON payload" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const entries = Array.isArray(payload.entry) ? payload.entry : [];
    const allowedStatuses = new Set(["queued", "sent", "delivered", "read", "failed", "received"]);

    for (const entry of entries) {
      const changes = Array.isArray(entry.changes) ? entry.changes : [];
      for (const change of changes) {
        const value = (change.value ?? {}) as Record<string, unknown>;
        const statuses = Array.isArray(value.statuses) ? value.statuses : [];
        const messages = Array.isArray(value.messages) ? value.messages : [];
        const waContacts = Array.isArray(value.contacts) ? value.contacts : [];

        // 1. Handle delivery status updates
        for (const statusItem of statuses as Array<Record<string, unknown>>) {
          const statusId = String(statusItem.id ?? "");
          const statusVal = String(statusItem.status ?? "");
          if (!statusId || !statusVal) continue;

          const eventKey = `status:${statusId}:${statusVal}:${statusItem.timestamp ?? ""}`;
          const { error: dupErr } = await supabase.from("webhook_events").insert({
            event_key: eventKey,
            event_type: "status",
            signature_valid: signatureValid,
            payload: statusItem,
          });
          if (dupErr) continue; // Deduplicate

          let processingError: string | null = null;
          if (allowedStatuses.has(statusVal)) {
            const firstErr = Array.isArray(statusItem.errors)
              ? (statusItem.errors[0] as { message?: string } | undefined)?.message
              : undefined;
            const updatePayload: Record<string, unknown> = { delivery_status: statusVal };
            if (firstErr) updatePayload.error_reason = String(firstErr);

            const { error: updErr } = await supabase
              .from("messages")
              .update(updatePayload)
              .eq("meta_message_id", statusId);
            if (updErr) processingError = updErr.message;
          }

          await supabase
            .from("webhook_events")
            .update({
              processed: !processingError,
              processing_error: processingError,
              processed_at: new Date().toISOString(),
            })
            .eq("event_key", eventKey);
        }

        // 2. Handle incoming customer messages
        for (const msg of messages as Array<Record<string, unknown>>) {
          const msgId = String(msg.id ?? "");
          const fromRaw = String(msg.from ?? "").trim();
          if (!msgId || !fromRaw) continue;

          const eventKey = `msg:${msgId}`;
          const { error: dupErr } = await supabase.from("webhook_events").insert({
            event_key: eventKey,
            event_type: "message",
            signature_valid: signatureValid,
            payload: msg,
          });
          if (dupErr) continue; // Deduplicate

          let processingError: string | null = null;
          try {
            const phone = fromRaw.startsWith("+") ? fromRaw : `+${fromRaw}`;
            const msgType = String(msg.type ?? "text");
            const textObj = msg.text as { body?: string } | undefined;
            const buttonObj = msg.button as { text?: string } | undefined;
            const interactiveObj = msg.interactive as
              | { button_reply?: { title?: string }; list_reply?: { title?: string } }
              | undefined;
            const textBody =
              textObj?.body ||
              buttonObj?.text ||
              interactiveObj?.button_reply?.title ||
              interactiveObj?.list_reply?.title ||
              (msgType === "audio" ? "[Voice Message Received]" : `[${msgType}]`);

            const matchedContact = (waContacts as Array<{ wa_id?: string; profile?: { name?: string } }>).find(
              (c) => c.wa_id === fromRaw
            );
            const profileName = matchedContact?.profile?.name;
            const nowIso = new Date().toISOString();

            // Preserve existing contact's full_name and consent_status on inbound messages
            const { data: existingContact } = await supabase
              .from("contacts")
              .select("id")
              .eq("phone_e164", phone)
              .maybeSingle();

            let contactId = existingContact?.id ?? null;
            if (contactId) {
              await supabase
                .from("contacts")
                .update({
                  last_reply_text: textBody,
                  last_reply_at: nowIso,
                  last_customer_inbound_at: nowIso,
                })
                .eq("id", contactId);
            } else {
              const { data: created, error: createErr } = await supabase
                .from("contacts")
                .insert({
                  phone_e164: phone,
                  full_name: profileName || phone,
                  consent_status: "opted_in",
                  last_reply_text: textBody,
                  last_reply_at: nowIso,
                  last_customer_inbound_at: nowIso,
                  source: "whatsapp_inbound",
                })
                .select("id")
                .single();
              if (createErr) throw new Error(createErr.message);
              contactId = created?.id ?? null;
            }

            if (contactId) {
              const { data: conv, error: convErr } = await supabase
                .from("conversations")
                .upsert(
                  {
                    contact_id: contactId,
                    last_message_preview: textBody,
                    last_message_at: nowIso,
                    window_expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
                  },
                  { onConflict: "contact_id" }
                )
                .select("id")
                .single();
              if (convErr) throw new Error(convErr.message);

              if (conv) {
                const dbMsgType = ["text", "audio", "template", "image", "document"].includes(msgType)
                  ? msgType
                  : "text";
                const { error: msgErr } = await supabase.from("messages").insert({
                  conversation_id: conv.id,
                  contact_id: contactId,
                  meta_message_id: msgId,
                  direction: "inbound",
                  sender_type: "customer",
                  message_type: dbMsgType,
                  body: textBody,
                  delivery_status: "received",
                });
                if (msgErr && !msgErr.message.includes("duplicate")) {
                  throw new Error(msgErr.message);
                }
              }
            }
          } catch (err) {
            processingError = err instanceof Error ? err.message : "Failed to process message";
          }

          await supabase
            .from("webhook_events")
            .update({
              processed: !processingError,
              processing_error: processingError,
              processed_at: new Date().toISOString(),
            })
            .eq("event_key", eventKey);
        }
      }
    }

    return new Response(JSON.stringify({ status: "EVENT_RECEIVED" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  return new Response("Method Not Allowed", { status: 405 });
});

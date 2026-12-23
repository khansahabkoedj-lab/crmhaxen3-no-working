// Supabase Edge Function: 24/7 Automated Follow-Up Scheduler Worker
// Schedule via pg_cron or Supabase Cron every 5 minutes to process due follow-ups.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

Deno.serve(async () => {
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
  );

  const nowIso = new Date().toISOString();
  const { data: dueFollowUps, error } = await supabase
    .from("follow_ups")
    .select("*, contacts(*)")
    .eq("status", "scheduled")
    .lte("scheduled_for", nowIso)
    .limit(50);

  if (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  }

  const metaToken = Deno.env.get("META_ACCESS_TOKEN") ?? "";
  const phoneNumberId = Deno.env.get("META_PHONE_NUMBER_ID") ?? "";

  let processed = 0;
  for (const item of dueFollowUps ?? []) {
    const contact = item.contacts;
    if (!contact || contact.consent_status === "opted_out" || contact.lead_classification === "Not Interested") {
      await supabase.from("follow_ups").update({ status: "skipped_opted_out" }).eq("id", item.id);
      continue;
    }

    // Check 24-hour customer service window
    const lastInbound = contact.last_customer_inbound_at ? new Date(contact.last_customer_inbound_at).getTime() : 0;
    const within24h = Date.now() - lastInbound < 24 * 60 * 60 * 1000;

    if (!within24h && !item.requires_template) {
      await supabase
        .from("follow_ups")
        .update({
          status: "skipped_window_closed",
          error_message: "24-hour WhatsApp messaging window closed; approved template required.",
        })
        .eq("id", item.id);
      continue;
    }

    if (metaToken && phoneNumberId) {
      const resp = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${metaToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: contact.phone_e164.replace("+", ""),
          type: "text",
          text: { body: item.message_preview },
        }),
      });

      if (resp.ok) {
        await supabase
          .from("follow_ups")
          .update({ status: "sent", sent_at: new Date().toISOString() })
          .eq("id", item.id);
        processed++;
      } else {
        const errText = await resp.text();
        await supabase
          .from("follow_ups")
          .update({ status: "failed", error_message: errText.slice(0, 500) })
          .eq("id", item.id);
      }
    }
  }

  return new Response(JSON.stringify({ processed }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
});

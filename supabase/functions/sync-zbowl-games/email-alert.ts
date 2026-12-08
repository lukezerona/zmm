import type { SupabaseClient } from "npm:@supabase/supabase-js@2.110.2";
import { bowlDeliveryEnabled } from "../_shared/zbowl-communications.ts";
import { renderBowlSyncAlert, sendBrevoEmail, type CommunicationConfig } from "../manage-tournament-launch/email.ts";

export async function maybeAlertBowlSync(
  admin: SupabaseClient,
  input: { mode: string; seasonKey: string; detail: string; dryRun: boolean },
) {
  if (input.dryRun || !["discover", "auto", "sync"].includes(input.mode)) return;
  if (!await bowlDeliveryEnabled(admin)) return;

  const detail = input.detail.slice(0, 1000);
  const { data: claimedAt, error: claimError } = await admin.rpc("claim_zbowl_sync_email_alert", {
    p_scope: input.mode, p_error: detail,
  });
  if (claimError) throw new Error(claimError.message);
  if (!claimedAt) return;

  let deliveryError: string | null = null;
  try {
    const { data, error } = await admin.from("tournament_communications_config")
      .select("commissioner_email,commissioner_name,commissioner_phone,venmo_handle,app_url")
      .eq("source", "mens-college-basketball").single();
    if (error || !data) throw new Error(error?.message ?? "Commissioner contact settings are unavailable.");
    const config = data as CommunicationConfig;
    await sendBrevoEmail({
      bowl: true,
      config,
      toEmail: config.commissioner_email,
      toName: config.commissioner_name,
      content: renderBowlSyncAlert({ ...input, detail, appUrl: config.app_url }),
      idempotencyKey: `zbowl-sync-${input.mode}-${claimedAt}`,
      tags: ["sync-alert", input.mode],
    });
  } catch (error) {
    deliveryError = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
  }

  const { error: saveError } = await admin.from("zbowl_sync_email_alerts").update({
    sent_at: deliveryError ? null : new Date().toISOString(),
    delivery_error: deliveryError,
  }).eq("scope", input.mode).eq("claimed_at", claimedAt);
  if (saveError) throw new Error(saveError.message);
  if (deliveryError) throw new Error(deliveryError);
}

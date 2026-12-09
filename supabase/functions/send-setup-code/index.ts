import { withSupabase } from "npm:@supabase/server@1.4.0";

export default {
  fetch: withSupabase({ auth: ["secret"] }, async (request) => {
    if (request.method !== "POST") return Response.json({ sent: false }, { status: 405 });
    const body = await request.json().catch(() => null);
    const email = typeof body?.email === "string" ? body.email.trim() : "";
    const code = typeof body?.code === "string" ? body.code : "";
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^[0-9]{6}$/.test(code)) {
      return Response.json({ sent: false }, { status: 400 });
    }

    const apiKey = Deno.env.get("BREVO_API_KEY")?.trim();
    if (!apiKey) return Response.json({ sent: false }, { status: 503 });
    const senderEmail = Deno.env.get("ZMM_ALERT_FROM_EMAIL")?.trim() || "luke.zerona@11697146.brevosend.com";
    try {
      const result = await fetch("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: { "Content-Type": "application/json", "api-key": apiKey },
        body: JSON.stringify({
          sender: { name: "Zerona Games", email: senderEmail },
          to: [{ email }],
          subject: "Your Zerona Games setup code",
          textContent: `Your Zerona Games account setup code is ${code}. Enter it on the setup page within 10 minutes. Don’t share or forward this code. If you didn’t request it, you can ignore this email.`,
          htmlContent: `<div style="padding:28px;background:#040b11;color:#f7fbfd;font-family:Arial,sans-serif;text-align:center"><img src="https://zeronagames.vercel.app/zerona-games-logo-v1.png" width="220" alt="Zerona Games" style="max-width:100%;height:auto"><h1 style="font-size:24px">Your account setup code</h1><p style="font-size:30px;letter-spacing:5px;color:#38b9ff"><strong>${code}</strong></p><p>Enter this code on the setup page within 10 minutes.</p><p style="color:#a7bac8">Don’t share or forward this code. If you didn’t request it, you can ignore this email.</p></div>`,
          tags: ["zerona-games", "account-setup-code"],
        }),
        signal: AbortSignal.timeout(12_000),
      });
      if (!result.ok) {
        // Log a bounded diagnostic, never the raw provider body or the code.
        const error = await result.json().catch(() => null);
        const message = typeof error?.message === "string" ? error.message : "";
        const reason = /unrecogni[sz]ed IP|IP address.{0,60}(?:not authorized|not allowed)|IP.{0,60}whitelist/i.test(message)
          ? "egress-ip-not-authorized"
          : /key not found|API key.{0,45}(?:invalid|expired|inactive|revoked)|invalid (?:API )?key/i.test(message)
            ? "api-key-invalid"
            : /^[a-z_]{1,40}$/.test(error?.code ?? "") ? error.code : "provider-error";
        console.error("[setup-code] Mail delivery rejected", result.status, reason);
      }
      return Response.json({ sent: result.ok }, { status: result.ok ? 200 : 502 });
    } catch {
      return Response.json({ sent: false }, { status: 502 });
    }
  }),
};

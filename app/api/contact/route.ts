// app/api/contact/route.ts
import { NextResponse } from "next/server"
import { Resend } from "resend"

function sanitizeAttrib(attrib: any, statistics: boolean, marketing: boolean) {
  let touches: any[] = []

  // Only process journey data if statistics consented
  if (statistics) {
    try {
      const parsed = attrib?.touches_json ? JSON.parse(attrib.touches_json) : []
      if (Array.isArray(parsed)) touches = parsed.slice(-10)
    } catch {}
  }

  return {
    // Visitor/session IDs only if statistics consented
    digify_visitor_id: statistics ? (attrib?.digify_visitor_id || null) : null,
    digify_session_id: statistics ? (attrib?.digify_session_id || null) : null,
    touches_json: statistics ? JSON.stringify(touches) : null,

    // Channel/source info is non-identifying — always include
    latest_channel: attrib?.latest_channel || null,
    latest_source: attrib?.latest_source || null,
    latest_medium: attrib?.latest_medium || null,
    latest_total_time_sec:
      statistics && attrib?.latest_total_time_sec != null
        ? Number(attrib.latest_total_time_sec)
        : null,

    // Hashed PII only if marketing consented
    email_hash: marketing ? (attrib?.email_hash || null) : null,
    phone_hash: marketing ? (attrib?.phone_hash || null) : null,

    // Consent audit record
    consent_statistics: statistics,
    consent_marketing: marketing,
  }
}

export async function POST(req: Request) {
  try {
    const RESEND_API_KEY = process.env.RESEND_API_KEY
    const CONTACT_TO_EMAIL = process.env.CONTACT_TO_EMAIL
    const CONTACT_FROM_EMAIL = process.env.CONTACT_FROM_EMAIL

    const body = await req.json()

    const {
      name,
      email,
      message,
      company,
      phone,
      attrib,
      hutk,
      pageUri,
      pageName,
      // Consent audit fields from client
      consent_statistics,
      consent_marketing,
      consent_timestamp,
      consent_version,
      // UTMs
      utm_source,
      utm_medium,
      utm_campaign,
      utm_term,
      utm_content,
    } = body || {}

    if (!name || !email || !message) {
      return NextResponse.json(
        { ok: false, error: "Missing required fields" },
        { status: 400 }
      )
    }

    // ✅ Server-side consent flags — second line of defence
    const statisticsConsented = consent_statistics === "true"
    const marketingConsented = consent_marketing === "true"

    // ✅ Sanitise attrib respecting consent flags
    const safeAttrib = attrib ? sanitizeAttrib(attrib, statisticsConsented, marketingConsented) : null

    if (!RESEND_API_KEY || !CONTACT_TO_EMAIL || !CONTACT_FROM_EMAIL) {
      return NextResponse.json({
        ok: true,
        delivered: false,
        reason: "Email not configured",
      })
    }

    const resend = new Resend(RESEND_API_KEY)

    // ✅ Attribution block for admin email
    const attribHtml = safeAttrib
      ? `
        <h3 style="margin-top:24px;">Attribution</h3>
        <p><strong>Visitor ID:</strong> ${safeAttrib.digify_visitor_id || "not tracked"}</p>
        <p><strong>Session ID:</strong> ${safeAttrib.digify_session_id || "not tracked"}</p>
        <p><strong>Channel:</strong> ${[
          safeAttrib.latest_channel,
          safeAttrib.latest_source,
          safeAttrib.latest_medium,
        ].filter(Boolean).join(" / ") || "-"}</p>
        <p><strong>Time on site (sec):</strong> ${safeAttrib.latest_total_time_sec ?? "-"}</p>
        ${utm_source ? `<p><strong>UTM Source:</strong> ${utm_source}</p>` : ""}
        ${utm_medium ? `<p><strong>UTM Medium:</strong> ${utm_medium}</p>` : ""}
        ${utm_campaign ? `<p><strong>UTM Campaign:</strong> ${utm_campaign}</p>` : ""}
        ${safeAttrib.touches_json
          ? `<pre style="white-space:pre-wrap;background:#f6f8fa;padding:8px;border-radius:6px;font-size:12px;">${safeAttrib.touches_json}</pre>`
          : "<p><em>Journey data not collected — statistics consent not given</em></p>"
        }

        <h3 style="margin-top:24px;">Consent Record</h3>
        <p><strong>Statistics:</strong> ${statisticsConsented ? "✅ Yes" : "❌ No"}</p>
        <p><strong>Marketing:</strong> ${marketingConsented ? "✅ Yes" : "❌ No"}</p>
        <p><strong>Timestamp:</strong> ${consent_timestamp || "-"}</p>
        <p><strong>Cookiebot Version:</strong> ${consent_version || "-"}</p>
      `
      : ""

    const { data, error } = await resend.emails.send({
      from: CONTACT_FROM_EMAIL,
      to: CONTACT_TO_EMAIL,
      replyTo: email,
      subject: `New contact form message from ${name}`,
      html: `
        <h2>New contact form message</h2>
        <p><strong>Name:</strong> ${name}</p>
        <p><strong>Email:</strong> ${email}</p>
        ${company ? `<p><strong>Company:</strong> ${company}</p>` : ""}
        ${phone ? `<p><strong>Phone:</strong> ${phone}</p>` : ""}
        <p><strong>Message:</strong></p>
        <p style="white-space:pre-wrap;">${message}</p>
        ${attribHtml}
      `,
    })

    if (error) {
      return NextResponse.json(
        { ok: false, error: "Failed to send email", details: error },
        { status: 500 }
      )
    }

    // 🔜 When you wire up the audience system / first-party connector,
    // forward safeAttrib + lead fields here — consent flags travel with it.
    // Only write to audience DB if safeAttrib.consent_marketing === true
    return NextResponse.json({ ok: true, delivered: true, emailId: data?.id })

  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: "Internal server error",
        details: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500 }
    )
  }
}

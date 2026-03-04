# Privacy-First Forms — Next.js

A reusable pattern for building GDPR-compliant, consent-gated forms in Next.js.
Built for nathanoconnor.co.uk. Designed to be replicated across client projects.

---

## Ecosystem

This pattern sits at the centre of several connected tools and platforms.
Understanding what each one does helps when reusing this on a new project.

| Tool | Type | Role |
|---|---|---|
| **Cookiebot** | Third-party CMP | Sets the `CookieConsent` cookie. Drives all consent gates. Must be present and configured with standard categories. |
| **GTM** | Third-party tag manager | Fires Cookiebot on page load. Loads the Digify recorder script. Receives `dataLayer` events from the form and routes them to Google Ads. |
| **Digify** | Your own tool | Visitor and session tracking. Writes `noc_attr_history` to localStorage. Powers `useDigifyAttribution`. Not a third-party dependency — needs to be ported or adapted for any project reusing this pattern. |
| **Resend** | Third-party email API | Delivers form submissions to your inbox. Receives plain PII (name, email, phone) for email delivery only — legitimate interest processing, not ad tracking. |
| **HubSpot** | Third-party CRM | Receives attribution stitching via `hutk` cookie and `pageUri`. Only populated when statistics consent is given. |
| **Google Ads** | Third-party ad platform | Receives the `contact_form_submit` dataLayer event. Gets hashed name + email in the user object only when marketing consent is given. |
| **Google Customer Match** | Third-party ad platform | Future audience system target. Will receive consented hashed records from the storage layer when that is built. |
| **Next.js** | Framework | App framework. API route handles server-side consent enforcement and Resend delivery. |
| **Cloudflare** | Infrastructure | Hosting and edge layer. Workers and D1 are the planned infrastructure for the audience system storage layer. |

---

## What This Does

Collects form submissions with full attribution data while respecting Cookiebot
consent state. Consent decisions gate exactly what data is collected, hashed,
and forwarded — both client-side and server-side.

**Two lines of consent enforcement:**
- Client: builds a gated payload before the fetch
- Server: re-enforces the same gates before processing

---

## Consent Gates

| Data | Gate | Consent Category |
|---|---|---|
| Visitor ID + Session ID | Cookiebot `statistics` | Analytics |
| Journey history (touches_json) | Cookiebot `statistics` | Analytics |
| HubSpot cookie (hutk) | Cookiebot `statistics` | Analytics |
| Hashed email (SHA-256) | Cookiebot `marketing` | Marketing |
| Hashed phone (SHA-256) | Cookiebot `marketing` | Marketing |
| dataLayer push with PII | Cookiebot `marketing` | Marketing |
| UTMs + channel (non-identifying) | Always included | — |
| Consent audit record | Always included | — |

---

## Files

```
lib/
  consent.ts                  Cookiebot cookie parser + consent serialiser

hooks/
  useDigifyAttribution.ts     Builds attribution blob + hashes email/phone

components/
  contact-form.tsx            Privacy-ready form component

app/api/contact/
  route.ts                    Consent-gated server endpoint → Resend email
```

---

## lib/consent.ts

Reads and parses the Cookiebot `CookieConsent` cookie.
Returns a typed `ConsentState` object and a `serializeConsent()` helper
that produces flat key/value pairs for inclusion in the form payload.

```typescript
import { getConsentState, serializeConsent } from "@/lib/consent"

const consent = getConsentState()
// {
//   necessary: true,
//   preferences: false,
//   statistics: true,
//   marketing: false,
//   timestamp: "2026-03-04T10:32:00Z",
//   version: "1"
// }

const consentFields = serializeConsent(consent)
// {
//   consent_statistics: "true",
//   consent_marketing: "false",
//   consent_timestamp: "2026-03-04T10:32:00Z",
//   consent_version: "1"
// }
```

**Fail-safe default:** if the cookie is missing or unparseable, all optional
categories return `false`. Never fails open.

---

## hooks/useDigifyAttribution.ts

Pulls visitor/session data from the Digify cookie/localStorage and hashes
email + phone client-side using `crypto.subtle` (SHA-256).

```typescript
const attrib = useDigifyAttribution(email, phone)
// {
//   digify_visitor_id: "abc123",
//   digify_session_id: "xyz789",
//   touches_json: "[...]",
//   latest_source: "google",
//   latest_medium: "cpc",
//   latest_channel: "paid_search",
//   email_hash: "sha256...",
//   phone_hash: "sha256..."
// }
```

Hashing spec:
- Email: trimmed, lowercased, then SHA-256
- Phone: non-digits stripped, then SHA-256
- Matches Google Enhanced Conversions and Google Customer Match normalisation spec

---

## components/contact-form.tsx

Standard shadcn/ui + React Hook Form contact form with consent gating
baked into `onSubmit`.

**Key pattern — gated attrib object:**

```typescript
const consent = getConsentState()

const gatedAttrib: Record<string, string> = {
  // Non-identifying — always included
  ...(attrib.latest_source ? { latest_source: attrib.latest_source } : {}),
  ...(attrib.latest_medium ? { latest_medium: attrib.latest_medium } : {}),
  ...(attrib.latest_channel ? { latest_channel: attrib.latest_channel } : {}),

  // Statistics gate
  ...(consent.statistics && attrib.digify_visitor_id
    ? { digify_visitor_id: attrib.digify_visitor_id } : {}),
  ...(consent.statistics && attrib.touches_json
    ? { touches_json: attrib.touches_json } : {}),

  // Marketing gate
  ...(consent.marketing && attrib.email_hash
    ? { email_hash: attrib.email_hash } : {}),
  ...(consent.marketing && attrib.phone_hash
    ? { phone_hash: attrib.phone_hash } : {}),
}
```

**dataLayer push is also gated:**

```typescript
if (consent.marketing) {
  await pushDLSuccess(name, email, delivered)   // with hashed PII
} else {
  await pushDLSuccessAnonymous(delivered)        // event only, no user object
}
```

**Consent audit record always travels with submission:**

```typescript
body: JSON.stringify({
  ...formFields,
  attrib: gatedAttrib,
  ...consentFields,   // consent_statistics, consent_marketing, timestamp, version
})
```

---

## app/api/contact/route.ts

Server-side endpoint. Receives the payload, re-enforces consent gates,
sends email via Resend.

**sanitizeAttrib signature:**

```typescript
function sanitizeAttrib(attrib: any, statistics: boolean, marketing: boolean)
```

Always enforces server-side regardless of what the client sent.

**Resend email includes:**
- Lead details (name, email, company, phone, message)
- Attribution block (gated by statistics consent)
- Full consent record with timestamp and Cookiebot version

---

## Consent Audit Trail

Every form submission — regardless of consent state — includes:

```
consent_statistics: true/false
consent_marketing:  true/false
consent_timestamp:  ISO 8601
consent_version:    Cookiebot policy version number
```

This is your GDPR evidence. If anyone ever asks whether you had consent
to process their data, it's in the Resend email tied to that submission.

---

## Dependencies

```
resend                  Email delivery
@radix-ui/react-label   shadcn/ui
react-hook-form         Form state
lucide-react            Icons
```

Digify and Cookiebot are loaded via GTM — no npm packages required.

---

## Reusing on a New Project

1. Copy `lib/consent.ts` — no changes needed, Cookiebot standard categories
2. Copy `hooks/useDigifyAttribution.ts` — check `getDigify()` import path
3. Copy `components/contact-form.tsx` — update fields, styling, copy as needed
4. Copy `app/api/contact/route.ts` — update env vars, add CRM forwarding
5. Set env vars:
   ```
   RESEND_API_KEY=
   CONTACT_TO_EMAIL=
   CONTACT_FROM_EMAIL=
   ```
6. Ensure Cookiebot + Digify are firing via GTM on the new domain

---

## Audience System — Next Build: Google Customer Match

The consent flags and hashed signals collected here are the foundation
for the first-party audience connector. First target: Google Customer Match.

**What this form already produces (when marketing consented):**

| Field | Format | Google Customer Match requirement |
|---|---|---|
| `email_hash` | SHA-256, trimmed + lowercased | ✅ Matches spec exactly |
| `phone_hash` | SHA-256, digits only | ✅ Matches spec exactly |
| `consent_marketing` | true/false | ✅ Consent gate for upload eligibility |
| `consent_timestamp` | ISO 8601 | ✅ Consent evidence |
| `consent_version` | Cookiebot version number | ✅ Policy version evidence |

**Google Customer Match upload format (CSV):**

```
Email,Phone
sha256emailhash,sha256phonehash
```

**What needs building next:**

1. Storage layer — save consented hashed records to a first-party database
   (Cloudflare D1 is the natural fit given existing stack)
2. Segment logic — filter by lead type, date range, source, consent status
3. Export endpoint — generate Customer Match CSV or call Google Ads API directly
4. Sync schedule — periodic upload to keep the list fresh
5. Suppression list — existing customers excluded from prospecting campaigns

**Hard rule for the audience system:**
Only records where `consent_marketing === true` are ever written to the
audience database. The consent gate is already enforced at form submission —
the storage layer just needs to honour the same flag.

The consent gate is already built. The audience system just needs
the storage and export layer on top.

---

## GDPR Notes

- Raw PII (name, email, phone) is used only for email delivery via Resend
- Hashed PII is only collected and forwarded when `marketing: true`
- Visitor/session IDs are only collected when `statistics: true`
- Channel/UTM data is non-identifying and always collected
- No personal data is stored in this codebase — Resend holds the email record
- Consent state is read at submission time from the Cookiebot cookie
- Server re-enforces all consent gates independently of client

---

*Last updated: March 2026*
*Stack: Next.js, Cookiebot, Digify, Resend, shadcn/ui*

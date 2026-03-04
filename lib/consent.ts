/**
 * lib/consent.ts
 *
 * Reads and parses the Cookiebot CookieConsent cookie.
 * Returns clean consent flags for use throughout the app.
 *
 * Cookiebot standard categories:
 *   necessary   → always true, no gate needed
 *   statistics  → analytics tracking, touches_json, visitor_id, session_id
 *   marketing   → dataLayer PII push, email_hash, phone_hash
 */

export interface ConsentState {
  necessary: boolean
  preferences: boolean
  statistics: boolean
  marketing: boolean
  raw: string | null
  timestamp: string
  version: string | null
}

export function getConsentState(): ConsentState {
  const timestamp = new Date().toISOString()

  // Privacy-safe default — deny everything except necessary
  const denied: ConsentState = {
    necessary: true,
    preferences: false,
    statistics: false,
    marketing: false,
    raw: null,
    timestamp,
    version: null,
  }

  if (typeof document === "undefined") return denied

  const raw = document.cookie
    .split("; ")
    .find((row) => row.startsWith("CookieConsent="))
    ?.split("=")
    .slice(1)
    .join("=")

  if (!raw) return denied

  try {
    const decoded = decodeURIComponent(raw)

    const parseBool = (key: string): boolean => {
      const match = decoded.match(new RegExp(`${key}:(true|false)`))
      return match ? match[1] === "true" : false
    }

    const parseVer = (): string | null => {
      const match = decoded.match(/ver:(\d+)/)
      return match ? match[1] : null
    }

    return {
      necessary: true,
      preferences: parseBool("preferences"),
      statistics: parseBool("statistics"),
      marketing: parseBool("marketing"),
      raw: decoded,
      timestamp,
      version: parseVer(),
    }
  } catch {
    // Fail safe — if parsing breaks, deny everything
    return { ...denied, raw }
  }
}

/**
 * Serialise consent for inclusion in form payload.
 * This is your audit trail — travels with every submission.
 */
export function serializeConsent(consent: ConsentState): Record<string, string> {
  return {
    consent_statistics: String(consent.statistics),
    consent_marketing: String(consent.marketing),
    consent_timestamp: consent.timestamp,
    consent_version: consent.version ?? "unknown",
  }
}

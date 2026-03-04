"use client"

import type React from "react"
import { useState } from "react"
import { Check } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Label } from "@/components/ui/label"
import { useToast } from "@/hooks/use-toast"
import { getConsentState, serializeConsent } from "@/lib/consent"
import { useDigifyAttribution } from "@/hooks/useDigifyAttribution"

declare global {
  interface Window {
    dataLayer?: any[]
  }
}

function getCookie(name: string) {
  if (typeof document === "undefined") return null
  const value = document.cookie
    .split("; ")
    .find((row) => row.startsWith(name + "="))
    ?.split("=")[1]
  return value ? decodeURIComponent(value) : null
}

function getUtmParams() {
  if (typeof window === "undefined") return {}
  const url = new URL(window.location.href)
  const keys = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"]
  const out: Record<string, string> = {}
  for (const k of keys) {
    const v = url.searchParams.get(k)
    if (v) out[k] = v
  }
  return out
}

async function sha256Hex(input: string) {
  const enc = new TextEncoder().encode(input.trim().toLowerCase())
  const hashBuffer = await crypto.subtle.digest("SHA-256", enc)
  const hashArray = Array.from(new Uint8Array(hashBuffer))
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("")
}

function getEventId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID()
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

async function pushDLAttempt() {
  const base = {
    page_location: typeof window !== "undefined" ? window.location.href : "",
    page_path: typeof window !== "undefined" ? window.location.pathname : "",
  }
  window.dataLayer = window.dataLayer || []
  window.dataLayer.push({ event: "contact_form_submit_attempt", ...base })
}

async function pushDLError() {
  const base = {
    page_location: typeof window !== "undefined" ? window.location.href : "",
    page_path: typeof window !== "undefined" ? window.location.pathname : "",
  }
  window.dataLayer = window.dataLayer || []
  window.dataLayer.push({ event: "contact_form_submit_error", ...base })
}

async function pushDLSuccess(name: string, email: string, delivered: boolean) {
  const base = {
    page_location: typeof window !== "undefined" ? window.location.href : "",
    page_path: typeof window !== "undefined" ? window.location.pathname : "",
  }
  const event_id = getEventId()
  const name_sha256 = await sha256Hex(name)
  const email_sha256 = await sha256Hex(email)

  window.dataLayer = window.dataLayer || []
  window.dataLayer.push({
    event: "contact_form_submit",
    event_id,
    delivered,
    ...base,
    user: { name_sha256, email_sha256 },
  })
}

async function pushDLSuccessAnonymous(delivered: boolean) {
  // Fires when marketing consent is denied
  // GTM still sees the conversion event — no PII attached
  window.dataLayer = window.dataLayer || []
  window.dataLayer.push({
    event: "contact_form_submit",
    delivered,
    page_location: typeof window !== "undefined" ? window.location.href : "",
    page_path: typeof window !== "undefined" ? window.location.pathname : "",
    // No event_id, no user object
  })
}

type Props = { className?: string }

export default function ContactForm({ className }: Props) {
  const { toast } = useToast()
  const [loading, setLoading] = useState(false)
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [message, setMessage] = useState("")
  const [company, setCompany] = useState("")
  const [phone, setPhone] = useState("")
  const [website, setWebsite] = useState("") // honeypot
  const [status, setStatus] = useState<{ type: "idle" | "success" | "error"; text?: string }>({ type: "idle" })

  const attrib = useDigifyAttribution(email, phone)

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (website) return

    if (!name || !email || !message) {
      setStatus({ type: "error", text: "Please fill in name, email, and message." })
      try { toast({ title: "Please fill in name, email, and message." }) } catch {}
      return
    }

    try {
      setLoading(true)
      setStatus({ type: "idle" })
      await pushDLAttempt()

      // ✅ Read consent state at submission time
      const consent = getConsentState()
      const consentFields = serializeConsent(consent)

      // ✅ Gate: HubSpot cookie only if statistics consented
      const hutk = consent.statistics ? getCookie("hubspotutk") : null
      const utm = getUtmParams()

      // ✅ Gate: build a clean attrib object based on consent
      // Never mutate the original — spread into a new object and selectively include
      const gatedAttrib: Record<string, string> = {
        // Non-identifying — always included
        ...(attrib.latest_source ? { latest_source: attrib.latest_source } : {}),
        ...(attrib.latest_medium ? { latest_medium: attrib.latest_medium } : {}),
        ...(attrib.latest_channel ? { latest_channel: attrib.latest_channel } : {}),

        // Statistics gate: visitor/session IDs and journey history
        ...(consent.statistics && attrib.digify_visitor_id
          ? { digify_visitor_id: attrib.digify_visitor_id }
          : {}),
        ...(consent.statistics && attrib.digify_session_id
          ? { digify_session_id: attrib.digify_session_id }
          : {}),
        ...(consent.statistics && attrib.touches_json
          ? { touches_json: attrib.touches_json }
          : {}),

        // Marketing gate: hashed PII
        ...(consent.marketing && attrib.email_hash
          ? { email_hash: attrib.email_hash }
          : {}),
        ...(consent.marketing && attrib.phone_hash
          ? { phone_hash: attrib.phone_hash }
          : {}),
      }

      const res = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          email,
          message,
          company,
          phone,

          // HubSpot attribution stitching (gated)
          hutk,
          pageUri: window.location.href,
          pageName: document.title,
          ...utm,

          // Consent-gated attribution blob
          attrib: gatedAttrib,

          // ✅ Consent audit record — always travels with submission
          ...consentFields,
        }),
      })

      const data = await res.json().catch(() => ({}))

      if (!res.ok || data?.ok === false) {
        await pushDLError()
        const errorMsg = data?.error || "Failed to send email."
        setStatus({ type: "error", text: errorMsg })
        try { toast({ title: errorMsg }) } catch {}
        return
      }

      const delivered = Boolean(data?.delivered !== false)

      // ✅ Gate: only push hashed PII to dataLayer if marketing consented
      if (consent.marketing) {
        await pushDLSuccess(name, email, delivered)
      } else {
        await pushDLSuccessAnonymous(delivered)
      }

      if (delivered) {
        setStatus({ type: "success", text: "Thanks! Your message has been sent." })
        try { toast({ title: "Thanks! Your message has been sent." }) } catch {}
      } else {
        setStatus({
          type: "success",
          text: "Message received. Email notifications aren't configured yet, but your message was submitted.",
        })
        try {
          toast({
            title: "Message received",
            description: "Email notifications aren't configured yet, but your message was submitted.",
          })
        } catch {}
      }

      setName("")
      setEmail("")
      setMessage("")
      setCompany("")
      setPhone("")

    } catch {
      await pushDLError()
      setStatus({ type: "error", text: "Something went wrong. Please try again." })
      try { toast({ title: "Something went wrong. Please try again." }) } catch {}
    } finally {
      setLoading(false)
    }
  }

  return (
    <section id="contact-form" className={className}>
      <div className="bg-[#101C3C]">
        <div className="container mx-auto grid max-w-5xl grid-cols-1 gap-10 px-4 py-12 sm:px-6 md:grid-cols-2 md:py-16 lg:px-8">
          {/* Left column */}
          <div className="self-center text-white">
            <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">Ready to grow your business?</h2>
            <p className="mt-2 text-white/85">Get started today and see how my solutions can transform your business.</p>
            <ul className="mt-6 space-y-3">
              {[
                "Performance-driven marketing strategies",
                "AI-powered workflow automation",
                "Privacy-first data management",
                "Personalised support",
              ].map((item) => (
                <li key={item} className="flex items-start gap-3">
                  <Check className="mt-0.5 h-5 w-5 flex-none text-[#FFA64C]" />
                  <span className="text-white/90">{item}</span>
                </li>
              ))}
            </ul>
          </div>

          {/* Right column: form card */}
          <div className="self-center">
            <div className="rounded-lg border border-white/10 bg-white p-6 shadow-sm">
              <h3 className="text-xl font-semibold text-zinc-900">Contact me</h3>
              <p className="mt-1 text-sm text-zinc-600">I'll get back to you as soon as possible.</p>

              <form onSubmit={onSubmit} className="mt-6 space-y-4">
                {/* Honeypot */}
                <div className="hidden">
                  <Label htmlFor="website">Website</Label>
                  <Input
                    id="website"
                    name="website"
                    autoComplete="off"
                    value={website}
                    onChange={(e) => setWebsite(e.target.value)}
                    tabIndex={-1}
                  />
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="name">Name</Label>
                    <Input id="name" name="name" value={name} onChange={(e) => setName(e.target.value)} required />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="email">Email</Label>
                    <Input id="email" type="email" name="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="company">Company (optional)</Label>
                    <Input id="company" name="company" value={company} onChange={(e) => setCompany(e.target.value)} placeholder="Company Ltd" />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="phone">Phone (optional)</Label>
                    <Input id="phone" name="phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+44 ..." />
                  </div>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="message">Message</Label>
                  <Textarea
                    id="message"
                    name="message"
                    rows={5}
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder="Tell me a bit about your goals..."
                    required
                  />
                </div>

                <div className="pt-2">
                  <Button type="submit" disabled={loading} className="bg-[#E8730C] text-white hover:bg-[#D4260A]">
                    {loading ? "Sending…" : "Send message"}
                  </Button>
                </div>

                {status.type !== "idle" && (
                  <p
                    role="status"
                    className={status.type === "success" ? "mt-3 text-sm text-emerald-700" : "mt-3 text-sm text-red-700"}
                  >
                    {status.text}
                  </p>
                )}
              </form>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

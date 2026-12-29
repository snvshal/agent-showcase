import { z } from "zod"

export function normalizeEmailNewlines(text: string): string {
  return text.replace(/%0d%0a|%0a|%0d/gi, "\n")
}

export const emailDraftSchema = z.object({
  to: z
    .string()
    .trim()
    .min(1)
    .max(254)
    .describe("Recipient email address, or a placeholder like recipient@example.com if unknown"),
  subject: z.string().trim().min(1).max(200).describe("Short, specific email subject line"),
  body: z
    .string()
    .trim()
    .min(1)
    .max(50_000)
    .describe(
      "Full email body in plain text (no markdown, HTML, or URL-encoded newlines like %0A). Use real newline characters, including greeting and sign-off. Use [Your Name] for unknown sender details.",
    ),
})

export type SenderIdentity = {
  name: string
  username: string
}

export const DEFAULT_FROM_DOMAIN = "mail.snvshal.in"
export const DEFAULT_SENDER_IDENTITY: SenderIdentity = { name: "No Reply", username: "noreply" }

export function usernameFromEmail(email: string): string {
  const local = email
    .trim()
    .toLowerCase()
    .split("@")[0]
    ?.replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "")
    .replace(/[._-]{2,}/g, "-")
    .slice(0, 40)
    .replace(/[._-]+$/g, "")
  return local && /^[a-z0-9]/.test(local) ? local : "user"
}

export function effectiveFromDomain(): string {
  return (
    process.env.RESEND_FROM_DOMAIN?.trim().toLowerCase().replace(/^@/, "") || DEFAULT_FROM_DOMAIN
  )
}

/** Public link to /send-email for the sent-email attribution footer, or null when unset/invalid. */
export function sendEmailAppUrl(): string | null {
  const raw = process.env.APP_URL?.trim()
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return null
    }
    const base = url.href.endsWith("/") ? url.href : `${url.href}/`
    return new URL("send-email", base).toString()
  } catch {
    return null
  }
}

export function fromAddressFor(
  identity: SenderIdentity,
  domain: string = DEFAULT_FROM_DOMAIN,
): string {
  const cleanDomain = domain.trim().toLowerCase().replace(/^@/, "")
  const displayName = identity.name
    .replace(/[\r\n]+/g, " ")
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .trim()
  return `"${displayName}" <${identity.username}.agent@${cleanDomain}>`
}

export const senderNameSchema = z.object({
  name: z.string().trim().min(1, "Enter your name").max(100),
})

export const sendEmailSchema = z.object({
  to: z.email().max(254),
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(50_000),
  sender: senderNameSchema,
})

export const sendEmailRequestSchema = sendEmailSchema.extend({
  toolCallId: z.string().min(1),
  approvalToken: z.string().min(1),
})

export const emailOtpRequestSchema = z.object({
  email: z.email().max(254),
})

export const emailOtpVerifySchema = z.object({
  email: z.email().max(254),
  code: z.string().regex(/^\d{6}$/, "Enter the 6-digit code"),
})

export const EMAIL_AUTH_REQUIRED_MESSAGE = "Verify your email to use Send Email."
export const EMAIL_NOT_CONFIGURED_MESSAGE =
  "Send Email is not configured. Set RESEND_API_KEY on the server."
export const EMAIL_SIGNING_NOT_CONFIGURED_MESSAGE =
  "Send Email is not configured. Set RESEND_API_KEY or SEND_EMAIL_SECRET on the server."

export interface EmailDraft {
  to: string
  subject: string
  body: string
}

export interface SentEmailRecord {
  id: string
  to: string
  subject: string
  body: string
  from: string
  replyTo?: string
  sentAt: string
}

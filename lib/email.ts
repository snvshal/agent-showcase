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
  replyTo: z
    .string()
    .trim()
    .max(254)
    .optional()
    .describe("Optional reply-to email address; omit unless the user specifies one"),
})

export const senderIdentitySchema = z.object({
  name: z.string().trim().min(1, "Enter your name").max(100),
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/,
      "Username can only contain letters, numbers, dots, underscores, and hyphens",
    ),
})

export type SenderIdentity = z.infer<typeof senderIdentitySchema>

export const DEFAULT_FROM_DOMAIN = "mail.snvshal.in"
export const DEFAULT_SENDER_IDENTITY: SenderIdentity = { name: "No Reply", username: "noreply" }
export const EMPTY_SENDER_IDENTITY: SenderIdentity = { name: "", username: "" }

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

export const sendEmailSchema = z.object({
  to: z.email().max(254),
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(50_000),
  replyTo: z.union([z.email().max(254), z.literal(""), z.literal("__none__")]).optional(),
  sender: senderIdentitySchema.optional(),
})

export const sendEmailRequestSchema = sendEmailSchema.extend({
  toolCallId: z.string().min(1),
  approvalToken: z.string().min(1),
})

export interface EmailDraft {
  to: string
  subject: string
  body: string
  replyTo: string
}

export const EMPTY_EMAIL_DRAFT: EmailDraft = {
  to: "",
  subject: "",
  body: "",
  replyTo: "",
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

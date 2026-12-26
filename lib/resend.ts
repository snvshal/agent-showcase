import { Resend } from "resend"
import { z } from "zod"
import { fromAddressFor, normalizeEmailNewlines, type sendEmailSchema } from "@/lib/email"

export type SendEmailInput = z.infer<typeof sendEmailSchema>

export interface SendEmailResult {
  id: string
  to: string
  from: string
  replyTo?: string
}

export class ResendError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = "ResendError"
    this.status = status
  }
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

export function htmlFromPlainText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replaceAll("\n", "<br />")}</p>`)
    .join("\n")
}

export async function sendEmail(
  input: SendEmailInput,
  { signal }: { signal?: AbortSignal } = {},
): Promise<SendEmailResult> {
  signal?.throwIfAborted()

  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) {
    throw new ResendError("RESEND_API_KEY is not configured. Add it to your .env.local file.", 503)
  }

  const from = input.sender
    ? fromAddressFor(input.sender, process.env.RESEND_FROM_DOMAIN?.trim() || undefined)
    : process.env.RESEND_FROM_EMAIL?.trim()
  if (!from) {
    throw new ResendError(
      "Enter your name and username before sending, or configure RESEND_FROM_EMAIL in .env.local.",
      400,
    )
  }

  const defaultReplyTo = process.env.RESEND_REPLY_TO?.trim()
  if (defaultReplyTo && !z.email().safeParse(defaultReplyTo).success) {
    throw new ResendError("RESEND_REPLY_TO is not a valid email address.", 503)
  }
  const replyTo = input.replyTo === "__none__" ? undefined : input.replyTo || defaultReplyTo

  const body = normalizeEmailNewlines(input.body)
  const resend = new Resend(apiKey)
  const { data, error } = await resend.emails.send(
    {
      from,
      to: [input.to],
      subject: input.subject,
      text: body,
      html: htmlFromPlainText(body),
      ...(replyTo ? { replyTo } : {}),
    },
    { signal },
  )

  if (error) {
    const status =
      error.statusCode &&
      error.statusCode >= 400 &&
      error.statusCode < 500 &&
      error.statusCode !== 429
        ? 400
        : 502
    throw new ResendError(`Resend rejected the email: ${error.message}`, status)
  }

  if (!data?.id) {
    throw new ResendError("Resend returned an unexpected response.", 502)
  }

  return { id: data.id, to: input.to, from, ...(replyTo ? { replyTo } : {}) }
}

import { Resend } from "resend"
import { z } from "zod"
import {
  effectiveFromDomain,
  fromAddressFor,
  normalizeEmailNewlines,
  sendEmailAppUrl,
  type SenderIdentity,
} from "@/lib/email"

export type SendEmailInput = {
  to: string
  subject: string
  body: string
  sender: SenderIdentity
}

export interface SendEmailResult {
  id: string
  to: string
  from: string
  replyTo: string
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

function escapeHtmlAttribute(value: string): string {
  return escapeHtml(value).replaceAll('"', "&quot;").replaceAll("'", "&#39;")
}

export function htmlFromPlainText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replaceAll("\n", "<br />")}</p>`)
    .join("\n")
}

function automatedFooter(replyTo: string, appUrl: string | null): { text: string; html: string } {
  const label = "Send Email agent"
  const labelText = appUrl ? `${label} (${appUrl})` : label
  const labelHtml = appUrl
    ? `<a href="${escapeHtmlAttribute(appUrl)}" style="color:#9ca3af;text-decoration:underline">${label}</a>`
    : label
  const text = `\n\n---\nThis email was drafted with the ${labelText} and sent by ${replyTo}. Reply to this message to reach the sender.`
  const html = `<hr style="border:0;border-top:1px solid #e5e7eb;margin:24px 0 12px" /><p style="margin:0;font-size:12px;line-height:1.5;color:#9ca3af">This email was drafted with the ${labelHtml} and sent by ${escapeHtml(replyTo)}. Reply to this message to reach the sender.</p>`
  return { text, html }
}

export async function sendEmail(
  input: SendEmailInput,
  { replyTo, signal }: { replyTo: string; signal?: AbortSignal },
): Promise<SendEmailResult> {
  signal?.throwIfAborted()

  const apiKey = process.env.RESEND_API_KEY?.trim()
  if (!apiKey) {
    throw new ResendError("RESEND_API_KEY is not configured. Add it to your .env.local file.", 503)
  }

  const from = fromAddressFor(input.sender, effectiveFromDomain())

  const body = normalizeEmailNewlines(input.body)
  const footer = automatedFooter(replyTo, sendEmailAppUrl())
  const resend = new Resend(apiKey)
  const { data, error } = await resend.emails.send(
    {
      from,
      to: [input.to],
      subject: input.subject,
      text: `${body}${footer.text}`,
      html: `${htmlFromPlainText(body)}\n${footer.html}`,
      replyTo,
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

  return { id: data.id, to: input.to, from, replyTo }
}

export async function sendOtpEmail(email: string, code: string): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim()
  if (!apiKey) {
    throw new ResendError("RESEND_API_KEY is not configured. Add it to your .env.local file.", 503)
  }

  const domain = effectiveFromDomain()
  if (!z.email().safeParse(`agents@${domain}`).success) {
    throw new ResendError("RESEND_FROM_DOMAIN is not a valid email domain.", 503)
  }
  const from = `"Agents" <agents@${domain}>`

  const text = `agents.\n\nVerify your email to sign in to the Send Email agent.\nYour verified email becomes the reply-to and sender identity for emails you send.\n\nYour verification code: ${code}\n\nThis code expires in 5 minutes. Do not share it with anyone.\nIf you didn't request this code, you can ignore this email.`

  const wordmarkFont = "'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace"
  const wordmarkStyle = `<style>
@-webkit-keyframes lava-flow{0%,100%{background-position:0% 50%}50%{background-position:100% 50%}}
@keyframes lava-flow{0%,100%{background-position:0% 50%}50%{background-position:100% 50%}}
@supports (-webkit-background-clip: text){
.agents-wordmark{
background-image:linear-gradient(110deg,#ff1e27 0%,#ff5e00 22%,#ffb703 45%,#fb5607 70%,#ff1e27 100%);
background-size:250% auto;
-webkit-background-clip:text;
background-clip:text;
-webkit-text-fill-color:transparent;
-webkit-animation:lava-flow 6s ease-in-out infinite;
animation:lava-flow 6s ease-in-out infinite
}
}
</style>`
  const html = `<!doctype html><html><head>${wordmarkStyle}</head><body style="margin:0;padding:24px;background:#f9fafb;font-family:ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111827"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;padding:32px"><tr><td class="agents-wordmark" style="font-family:${wordmarkFont};font-size:20px;font-weight:700;letter-spacing:-0.025em;color:#111827">agents.</td></tr><tr><td style="padding-top:20px;font-size:15px;line-height:1.5">Verify your email to sign in to the <strong>Send Email</strong> agent.</td></tr><tr><td style="padding-top:10px;font-size:13px;line-height:1.5;color:#6b7280">Your verified email becomes the reply-to and sender identity for emails you send.</td></tr><tr><td style="padding-top:24px"><span style="display:inline-block;padding:12px 20px;border:1px solid #e5e7eb;border-radius:8px;font-family:${wordmarkFont};font-size:28px;font-weight:700;letter-spacing:0.25em">${code}</span></td></tr><tr><td style="padding-top:20px;font-size:13px;line-height:1.5;color:#6b7280">This code expires in <strong>5 minutes</strong>. Do not share it with anyone.</td></tr><tr><td style="padding-top:10px;font-size:12px;line-height:1.5;color:#9ca3af">If you didn't request this code, you can ignore this email.</td></tr></table></body></html>`

  const resend = new Resend(apiKey)
  const { error } = await resend.emails.send({
    from,
    to: [email],
    subject: "Your Send Email verification code",
    text,
    html,
  })

  if (error) {
    throw new ResendError(`Resend rejected the verification email: ${error.message}`, 502)
  }
}

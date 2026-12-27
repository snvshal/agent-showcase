import {
  EMAIL_NOT_CONFIGURED_MESSAGE,
  EMAIL_SIGNING_NOT_CONFIGURED_MESSAGE,
  emailOtpRequestSchema,
} from "@/lib/email"
import {
  checkEmailRateLimit,
  firstHeaderValue,
  isEmailSigningConfigured,
  isSameOriginRequest,
} from "@/lib/email-approval"
import {
  clearEmailOtp,
  createEmailOtp,
  getEmailOtpCooldownMs,
  isEmailAllowed,
  OTP_RESEND_COOLDOWN_MS,
} from "@/lib/email-otp"
import { ResendError, sendOtpEmail } from "@/lib/resend"

const MAX_REQUESTS_PER_EMAIL = 5
const MAX_REQUESTS_PER_IP = 20

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return Response.json({ error: "Cross-origin requests are not allowed" }, { status: 403 })
  }
  if (!process.env.RESEND_API_KEY?.trim()) {
    return Response.json({ error: EMAIL_NOT_CONFIGURED_MESSAGE }, { status: 503 })
  }
  if (!isEmailSigningConfigured()) {
    return Response.json({ error: EMAIL_SIGNING_NOT_CONFIGURED_MESSAGE }, { status: 503 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 })
  }

  const parsed = emailOtpRequestSchema.safeParse(body)
  if (!parsed.success) {
    return Response.json({ error: "Enter a valid email address" }, { status: 400 })
  }

  const email = parsed.data.email.toLowerCase()
  const ip =
    firstHeaderValue(request, "x-forwarded-for") ??
    firstHeaderValue(request, "x-real-ip") ??
    "local"
  if (!checkEmailRateLimit(`otp-req-ip:${ip}`, MAX_REQUESTS_PER_IP)) {
    return Response.json({ error: "Too many code requests. Try again later." }, { status: 429 })
  }

  if (!isEmailAllowed(email)) {
    return Response.json({ error: "This email address is not allowed." }, { status: 403 })
  }

  const cooldownMs = getEmailOtpCooldownMs(email)
  if (cooldownMs > 0) {
    return Response.json(
      {
        error: `Please wait ${Math.ceil(cooldownMs / 1000)} seconds before requesting another code.`,
      },
      { status: 429 },
    )
  }

  if (!checkEmailRateLimit(`otp-req-email:${email}`, MAX_REQUESTS_PER_EMAIL)) {
    return Response.json({ error: "Too many code requests. Try again later." }, { status: 429 })
  }

  const result = createEmailOtp(email)
  if ("cooldownMs" in result) {
    return Response.json(
      {
        error: `Please wait ${Math.ceil(result.cooldownMs / 1000)} seconds before requesting another code.`,
      },
      { status: 429 },
    )
  }

  try {
    await sendOtpEmail(email, result.code)
  } catch (error) {
    clearEmailOtp(email)
    const status = error instanceof ResendError ? error.status : 502
    const message = error instanceof Error ? error.message : "Could not send the verification code."
    return Response.json({ error: message }, { status })
  }

  return Response.json({
    ok: true,
    email,
    cooldownSeconds: Math.ceil(OTP_RESEND_COOLDOWN_MS / 1000),
  })
}

import {
  EMAIL_NOT_CONFIGURED_MESSAGE,
  EMAIL_SIGNING_NOT_CONFIGURED_MESSAGE,
  emailOtpVerifySchema,
} from "@/lib/email"
import {
  checkEmailRateLimit,
  createAuthenticatedEmailSession,
  firstHeaderValue,
  isEmailSigningConfigured,
  isSameOriginRequest,
} from "@/lib/email-approval"
import { isEmailAllowed, verifyEmailOtp } from "@/lib/email-otp"

const MAX_VERIFY_ATTEMPTS_PER_IP = 20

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

  const parsed = emailOtpVerifySchema.safeParse(body)
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues.map((issue) => issue.message).join("; ") },
      { status: 400 },
    )
  }

  const email = parsed.data.email.toLowerCase()
  const ip =
    firstHeaderValue(request, "x-forwarded-for") ??
    firstHeaderValue(request, "x-real-ip") ??
    "local"
  if (!checkEmailRateLimit(`otp-verify-ip:${ip}`, MAX_VERIFY_ATTEMPTS_PER_IP)) {
    return Response.json({ error: "Too many attempts. Try again later." }, { status: 429 })
  }

  if (!isEmailAllowed(email)) {
    return Response.json({ error: "This email address is not allowed." }, { status: 403 })
  }

  const result = verifyEmailOtp(email, parsed.data.code)
  if (result !== "ok") {
    return Response.json(
      {
        error:
          result === "expired"
            ? "That code expired. Request a new one."
            : "Invalid or expired code.",
      },
      { status: 401 },
    )
  }

  const session = createAuthenticatedEmailSession(email)
  return Response.json(
    { authenticated: true, email: session.email },
    { headers: { "Set-Cookie": session.cookie, "Cache-Control": "no-store" } },
  )
}

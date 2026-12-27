import {
  EMAIL_AUTH_REQUIRED_MESSAGE,
  EMAIL_NOT_CONFIGURED_MESSAGE,
  EMAIL_SIGNING_NOT_CONFIGURED_MESSAGE,
  sendEmailRequestSchema,
  usernameFromEmail,
} from "@/lib/email"
import {
  checkEmailSendRateLimit,
  commitEmailApproval,
  getAuthenticatedEmailSession,
  isEmailSigningConfigured,
  isSameOriginRequest,
  releaseEmailApproval,
  reserveEmailApproval,
} from "@/lib/email-approval"
import { ResendError, sendEmail } from "@/lib/resend"

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return Response.json({ error: "Cross-origin send requests are not allowed" }, { status: 403 })
  }
  if (!process.env.RESEND_API_KEY?.trim()) {
    return Response.json({ error: EMAIL_NOT_CONFIGURED_MESSAGE }, { status: 503 })
  }
  if (!isEmailSigningConfigured()) {
    return Response.json({ error: EMAIL_SIGNING_NOT_CONFIGURED_MESSAGE }, { status: 503 })
  }

  const session = getAuthenticatedEmailSession(request)
  if (!session) {
    return Response.json({ error: EMAIL_AUTH_REQUIRED_MESSAGE }, { status: 401 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 })
  }

  const parsed = sendEmailRequestSchema.safeParse(body)
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues.map((issue) => issue.message).join("; ") },
      { status: 400 },
    )
  }

  const approval = reserveEmailApproval(
    parsed.data.approvalToken,
    session.sid,
    parsed.data.toolCallId,
  )
  if (!approval.ok) {
    return Response.json(
      {
        error:
          approval.reason === "used"
            ? "This send approval was already used. Ask the agent to draft a new email."
            : "Missing, expired, or invalid send approval. Ask the agent to draft a new email.",
      },
      { status: approval.reason === "used" ? 409 : 403 },
    )
  }

  if (!checkEmailSendRateLimit(session.sid)) {
    releaseEmailApproval(approval.key)
    return Response.json({ error: "Too many send attempts. Try again later." }, { status: 429 })
  }

  try {
    // Reply-to and sender username are always derived from the verified session.
    const result = await sendEmail(
      {
        to: parsed.data.to,
        subject: parsed.data.subject,
        body: parsed.data.body,
        sender: { name: parsed.data.sender.name, username: usernameFromEmail(session.email) },
      },
      {
        replyTo: session.email,
        signal: request.signal,
      },
    )
    commitEmailApproval(approval.key)
    return Response.json(result)
  } catch (error) {
    releaseEmailApproval(approval.key)
    if (request.signal.aborted) {
      return Response.json({ error: "Send request cancelled" }, { status: 499 })
    }
    const status = error instanceof ResendError ? error.status : 500
    const message =
      error instanceof Error ? error.message : "Failed to send email. Please try again."
    return Response.json({ error: message }, { status })
  }
}

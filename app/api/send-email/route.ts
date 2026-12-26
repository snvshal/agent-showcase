import { sendEmailRequestSchema } from "@/lib/email"
import {
  checkEmailSendRateLimit,
  commitEmailApproval,
  getEmailSessionId,
  isSameOriginRequest,
  releaseEmailApproval,
  reserveEmailApproval,
} from "@/lib/email-approval"
import { ResendError, sendEmail } from "@/lib/resend"

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return Response.json({ error: "Cross-origin send requests are not allowed" }, { status: 403 })
  }

  const sid = getEmailSessionId(request)
  if (!sid) {
    return Response.json({ error: "Missing or invalid email session" }, { status: 401 })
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

  const approval = reserveEmailApproval(parsed.data.approvalToken, sid, parsed.data.toolCallId)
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

  if (!checkEmailSendRateLimit(sid)) {
    releaseEmailApproval(approval.key)
    return Response.json({ error: "Too many send attempts. Try again later." }, { status: 429 })
  }

  try {
    const result = await sendEmail(parsed.data, { signal: request.signal })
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

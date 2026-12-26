import { sendEmailSchema } from "@/lib/email"
import { ResendError, sendEmail } from "@/lib/resend"

export async function POST(request: Request) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 })
  }

  const parsed = sendEmailSchema.safeParse(body)
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues.map((issue) => issue.message).join("; ") },
      { status: 400 },
    )
  }

  try {
    const result = await sendEmail(parsed.data, { signal: request.signal })
    return Response.json(result)
  } catch (error) {
    if (request.signal.aborted) {
      return Response.json({ error: "Send request cancelled" }, { status: 499 })
    }
    const status = error instanceof ResendError ? error.status : 500
    const message =
      error instanceof Error ? error.message : "Failed to send email. Please try again."
    return Response.json({ error: message }, { status })
  }
}

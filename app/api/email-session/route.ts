import { effectiveFromDomain } from "@/lib/email"
import {
  clearEmailSessionCookie,
  getAuthenticatedEmailSession,
  isEmailSigningConfigured,
  isSameOriginRequest,
} from "@/lib/email-approval"

export async function GET(request: Request) {
  const configured = Boolean(process.env.RESEND_API_KEY?.trim()) && isEmailSigningConfigured()
  const session = getAuthenticatedEmailSession(request)
  return Response.json(
    {
      configured,
      authenticated: configured && session !== null,
      email: configured ? (session?.email ?? null) : null,
      fromDomain: effectiveFromDomain(),
    },
    { headers: { "Cache-Control": "no-store" } },
  )
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) {
    return Response.json({ error: "Cross-origin requests are not allowed" }, { status: 403 })
  }
  return Response.json(
    { authenticated: false },
    { headers: { "Set-Cookie": clearEmailSessionCookie(), "Cache-Control": "no-store" } },
  )
}

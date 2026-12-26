import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto"

const COOKIE_NAME = "send_email_session"
const SESSION_TTL_MS = 24 * 60 * 60 * 1000
const APPROVAL_TTL_MS = 10 * 60 * 1000
const MAX_CONSUMED_TOKENS = 2000
const MAX_RATE_LIMIT_SESSIONS = 2000
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000
const RATE_LIMIT_MAX_REQUESTS = 10

interface SessionPayload {
  sid: string
  exp: number
}

interface ApprovalPayload {
  sid: string
  toolCallId: string
  exp: number
}

type VerifyResult<T> = { ok: true; value: T } | { ok: false }

// In-memory state is per process. For multi-instance deployments, move this
// (and the rate limit) to a shared store such as Redis or KV.
const consumedApprovals = new Map<string, number>()
const inFlightApprovals = new Set<string>()
const rateLimitHits = new Map<string, number[]>()

function signingSecret(): string | null {
  return process.env.SEND_EMAIL_SECRET?.trim() || process.env.RESEND_API_KEY?.trim() || null
}

function signPayload(payload: object, secret: string): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")
  const signature = createHmac("sha256", secret).update(encoded).digest("base64url")
  return `${encoded}.${signature}`
}

function verifyPayload<T extends object>(token: string, secret: string): VerifyResult<T> {
  const dot = token.indexOf(".")
  if (dot <= 0 || dot === token.length - 1) return { ok: false }
  const encoded = token.slice(0, dot)
  const signature = token.slice(dot + 1)
  const expected = createHmac("sha256", secret).update(encoded).digest("base64url")

  const actualBytes = Buffer.from(signature, "utf8")
  const expectedBytes = Buffer.from(expected, "utf8")
  if (actualBytes.length !== expectedBytes.length || !timingSafeEqual(actualBytes, expectedBytes)) {
    return { ok: false }
  }

  try {
    const value = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as unknown
    if (!value || typeof value !== "object") return { ok: false }
    const payload = value as Record<string, unknown>
    if (typeof payload.exp !== "number" || payload.exp <= Date.now()) return { ok: false }
    return { ok: true, value: payload as T }
  } catch {
    return { ok: false }
  }
}

function tokenKey(token: string): string {
  return createHash("sha256").update(token).digest("hex")
}

function pruneConsumed(now: number) {
  for (const [key, expiresAt] of consumedApprovals) {
    if (expiresAt <= now) consumedApprovals.delete(key)
  }
  while (consumedApprovals.size > MAX_CONSUMED_TOKENS) {
    const oldest = consumedApprovals.keys().next().value
    if (oldest === undefined) break
    consumedApprovals.delete(oldest)
  }
}

function readSessionCookie(request: Request): string | null {
  const header = request.headers.get("cookie")
  if (!header) return null
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=")
    if (name !== COOKIE_NAME) continue
    try {
      return decodeURIComponent(rest.join("="))
    } catch {
      return null
    }
  }
  return null
}

function serializeSessionCookie(token: string): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : ""
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(
    SESSION_TTL_MS / 1000,
  )}${secure}`
}

function firstHeaderValue(request: Request, name: string): string | null {
  const value = request.headers.get(name)
  if (!value) return null
  const first = value.split(",")[0]?.trim()
  return first || null
}

function expectedOrigin(request: Request): string {
  const requestUrl = new URL(request.url)
  const host = firstHeaderValue(request, "x-forwarded-host") ?? firstHeaderValue(request, "host")
  if (!host) return requestUrl.origin
  const proto = firstHeaderValue(request, "x-forwarded-proto") ?? requestUrl.protocol.slice(0, -1)
  try {
    return new URL(`${proto}://${host}`).origin
  } catch {
    return requestUrl.origin
  }
}

export function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get("origin")
  if (origin) {
    try {
      return new URL(origin).origin === expectedOrigin(request)
    } catch {
      return false
    }
  }
  const fetchSite = request.headers.get("sec-fetch-site")
  if (fetchSite) return fetchSite === "same-origin" || fetchSite === "none"
  // Non-browser clients have no Origin/Sec-Fetch-Site; they must still present
  // a valid session cookie and approval token.
  return true
}

export function getOrCreateEmailSession(request: Request): {
  sid: string
  cookie?: string
} {
  const secret = signingSecret()
  const existing = readSessionCookie(request)
  if (secret && existing) {
    const verified = verifyPayload<SessionPayload>(existing, secret)
    if (verified.ok && typeof verified.value.sid === "string") {
      return { sid: verified.value.sid }
    }
  }

  const sid = randomUUID()
  if (!secret) return { sid }
  const token = signPayload({ sid, exp: Date.now() + SESSION_TTL_MS }, secret)
  return { sid, cookie: serializeSessionCookie(token) }
}

export function getEmailSessionId(request: Request): string | null {
  const secret = signingSecret()
  const token = readSessionCookie(request)
  if (!secret || !token) return null
  const verified = verifyPayload<SessionPayload>(token, secret)
  if (!verified.ok || typeof verified.value.sid !== "string") return null
  return verified.value.sid
}

export function mintEmailApproval(sid: string, toolCallId: string): string | null {
  const secret = signingSecret()
  if (!secret) return null
  return signPayload({ sid, toolCallId, exp: Date.now() + APPROVAL_TTL_MS }, secret)
}

/** Verifies an approval token and reserves it synchronously to prevent concurrent replay. */
export function reserveEmailApproval(
  token: string,
  sid: string,
  toolCallId: string,
): { ok: true; key: string } | { ok: false; reason: "invalid" | "used" } {
  const secret = signingSecret()
  if (!secret) return { ok: false, reason: "invalid" }

  const verified = verifyPayload<ApprovalPayload>(token, secret)
  if (!verified.ok || verified.value.sid !== sid || verified.value.toolCallId !== toolCallId) {
    return { ok: false, reason: "invalid" }
  }

  const key = tokenKey(token)
  pruneConsumed(Date.now())
  if (consumedApprovals.has(key) || inFlightApprovals.has(key)) {
    return { ok: false, reason: "used" }
  }
  inFlightApprovals.add(key)
  return { ok: true, key }
}

export function commitEmailApproval(key: string) {
  inFlightApprovals.delete(key)
  consumedApprovals.set(key, Date.now() + APPROVAL_TTL_MS)
}

export function releaseEmailApproval(key: string) {
  inFlightApprovals.delete(key)
}

function pruneRateLimits(now: number) {
  for (const [sid, hits] of rateLimitHits) {
    const active = hits.filter((t) => now - t < RATE_LIMIT_WINDOW_MS)
    if (active.length === 0) {
      rateLimitHits.delete(sid)
    } else if (active.length !== hits.length) {
      rateLimitHits.set(sid, active)
    }
  }
  while (rateLimitHits.size > MAX_RATE_LIMIT_SESSIONS) {
    const oldest = rateLimitHits.keys().next().value
    if (oldest === undefined) break
    rateLimitHits.delete(oldest)
  }
}

export function checkEmailSendRateLimit(sid: string): boolean {
  const now = Date.now()
  pruneRateLimits(now)
  const hits = (rateLimitHits.get(sid) ?? []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS)
  if (hits.length >= RATE_LIMIT_MAX_REQUESTS) {
    rateLimitHits.set(sid, hits)
    return false
  }
  hits.push(now)
  rateLimitHits.set(sid, hits)
  return true
}

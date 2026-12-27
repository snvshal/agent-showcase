import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto"

const COOKIE_NAME = "send_email_session"
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000
const APPROVAL_TTL_MS = 10 * 60 * 1000
const MAX_CONSUMED_TOKENS = 2000
const MAX_RATE_LIMIT_KEYS = 2000
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000
const RATE_LIMIT_MAX_REQUESTS = 10

interface SessionPayload {
  sid: string
  email: string
  auth: true
  exp: number
}

interface ApprovalPayload {
  sid: string
  toolCallId: string
  exp: number
}

type VerifyResult<T> = { ok: true; value: T } | { ok: false }

// In-memory state is per process. For multi-instance deployments, move this
// (and the rate limits) to a shared store such as Redis or KV.
const consumedApprovals = new Map<string, number>()
const inFlightApprovals = new Set<string>()
const rateLimitHits = new Map<string, number[]>()

export function signingSecret(): string | null {
  return process.env.SEND_EMAIL_SECRET?.trim() || process.env.RESEND_API_KEY?.trim() || null
}

export function isEmailSigningConfigured(): boolean {
  return signingSecret() !== null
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

function cookieSuffix(maxAgeSeconds: number): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : ""
  return `; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`
}

function serializeSessionCookie(token: string, ttlMs: number): string {
  return `${COOKIE_NAME}=${encodeURIComponent(token)}${cookieSuffix(Math.floor(ttlMs / 1000))}`
}

export function clearEmailSessionCookie(): string {
  return `${COOKIE_NAME}=${cookieSuffix(0)}`
}

export function firstHeaderValue(request: Request, name: string): string | null {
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
  // an authenticated session cookie and approval token.
  return true
}

/** Issues a fresh authenticated session (rotating the sid avoids session fixation). */
export function createAuthenticatedEmailSession(email: string): {
  sid: string
  email: string
  cookie: string
} {
  const secret = signingSecret()
  if (!secret) throw new Error("Email signing secret is not configured")
  const sid = randomUUID()
  const token = signPayload(
    { sid, email: email.toLowerCase(), auth: true as const, exp: Date.now() + SESSION_TTL_MS },
    secret,
  )
  return { sid, email: email.toLowerCase(), cookie: serializeSessionCookie(token, SESSION_TTL_MS) }
}

export function getAuthenticatedEmailSession(
  request: Request,
): { sid: string; email: string } | null {
  const secret = signingSecret()
  const token = readSessionCookie(request)
  if (!secret || !token) return null
  const verified = verifyPayload<SessionPayload>(token, secret)
  if (
    !verified.ok ||
    verified.value.auth !== true ||
    typeof verified.value.sid !== "string" ||
    typeof verified.value.email !== "string"
  ) {
    return null
  }
  const email = verified.value.email.toLowerCase()
  const allowlist = process.env.SEND_EMAIL_ALLOWED_USERS?.trim()
  if (allowlist) {
    const allowed = allowlist
      .split(",")
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean)
    if (allowed.length > 0 && !allowed.includes(email)) return null
  }
  return { sid: verified.value.sid, email }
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

function pruneHits(map: Map<string, number[]>, now: number) {
  for (const [key, hits] of map) {
    const active = hits.filter((t) => now - t < RATE_LIMIT_WINDOW_MS)
    if (active.length === 0) {
      map.delete(key)
    } else if (active.length !== hits.length) {
      map.set(key, active)
    }
  }
  while (map.size > MAX_RATE_LIMIT_KEYS) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

export function checkEmailRateLimit(key: string, maxRequests: number): boolean {
  const now = Date.now()
  pruneHits(rateLimitHits, now)
  const hits = (rateLimitHits.get(key) ?? []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS)
  if (hits.length >= maxRequests) {
    rateLimitHits.set(key, hits)
    return false
  }
  hits.push(now)
  rateLimitHits.set(key, hits)
  return true
}

export function checkEmailSendRateLimit(sid: string): boolean {
  return checkEmailRateLimit(`send:${sid}`, RATE_LIMIT_MAX_REQUESTS)
}

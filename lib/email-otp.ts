import { createHash, randomInt, timingSafeEqual } from "node:crypto"
import { signingSecret } from "@/lib/email-approval"

export const OTP_TTL_MS = 5 * 60 * 1000
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000
const OTP_MAX_ATTEMPTS = 5
const MAX_OTP_ENTRIES = 2000

interface OtpEntry {
  digest: string
  expiresAt: number
  attempts: number
  lastSentAt: number
}

// In-memory state is per process. For multi-instance deployments, move this
// to a shared store such as Redis or KV.
const otpByEmail = new Map<string, OtpEntry>()

function digestFor(email: string, code: string, secret: string): string {
  return createHash("sha256").update(`${secret}:${email}:${code}`).digest("hex")
}

function prune(now: number) {
  for (const [email, entry] of otpByEmail) {
    if (entry.expiresAt <= now) otpByEmail.delete(email)
  }
  while (otpByEmail.size > MAX_OTP_ENTRIES) {
    const oldest = otpByEmail.keys().next().value
    if (oldest === undefined) break
    otpByEmail.delete(oldest)
  }
}

export function emailAllowlist(): string[] | null {
  const raw = process.env.SEND_EMAIL_ALLOWED_USERS?.trim()
  if (!raw) return null
  const list = raw
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean)
  return list.length > 0 ? list : null
}

export function isEmailAllowed(email: string): boolean {
  const allowlist = emailAllowlist()
  return !allowlist || allowlist.includes(email.toLowerCase())
}

export function getEmailOtpCooldownMs(email: string): number {
  const existing = otpByEmail.get(email.toLowerCase())
  if (!existing || existing.expiresAt <= Date.now()) return 0
  return Math.max(0, OTP_RESEND_COOLDOWN_MS - (Date.now() - existing.lastSentAt))
}

export function createEmailOtp(email: string): { code: string } | { cooldownMs: number } {
  const secret = signingSecret()
  if (!secret) throw new Error("Email signing secret is not configured")

  const normalized = email.toLowerCase()
  const now = Date.now()
  prune(now)

  const existing = otpByEmail.get(normalized)
  if (existing) {
    const remaining = OTP_RESEND_COOLDOWN_MS - (now - existing.lastSentAt)
    if (remaining > 0) return { cooldownMs: remaining }
  }

  const code = String(randomInt(0, 1_000_000)).padStart(6, "0")
  otpByEmail.set(normalized, {
    digest: digestFor(normalized, code, secret),
    expiresAt: now + OTP_TTL_MS,
    attempts: 0,
    lastSentAt: now,
  })
  return { code }
}

export function clearEmailOtp(email: string) {
  otpByEmail.delete(email.toLowerCase())
}

export function verifyEmailOtp(email: string, code: string): "ok" | "invalid" | "expired" {
  const secret = signingSecret()
  if (!secret) return "invalid"

  const normalized = email.toLowerCase()
  const entry = otpByEmail.get(normalized)
  if (!entry) return "invalid"
  if (entry.expiresAt <= Date.now()) {
    otpByEmail.delete(normalized)
    return "expired"
  }

  const actual = Buffer.from(digestFor(normalized, code, secret), "utf8")
  const expected = Buffer.from(entry.digest, "utf8")
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    entry.attempts += 1
    if (entry.attempts >= OTP_MAX_ATTEMPTS) otpByEmail.delete(normalized)
    return "invalid"
  }

  otpByEmail.delete(normalized)
  return "ok"
}

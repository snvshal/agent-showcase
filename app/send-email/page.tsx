"use client"

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type KeyboardEvent,
} from "react"
import type { UIMessage } from "ai"
import {
  ArrowLeft,
  Bot,
  Check,
  ChevronDown,
  CircleDashed,
  Clock,
  Copy,
  Loader2,
  LogOut,
  Mail,
  MailCheck,
  MailX,
  Send,
  Trash2,
  X,
  XCircle,
} from "lucide-react"
import AgentPanel from "@/components/agent/AgentPanel"
import { useAgentChat } from "@/components/agent/useAgentChat"
import BackLink from "@/components/BackLink"
import { Button } from "@/components/ui/button"
import { ThemeToggle } from "@/components/ui/theme-toggle"
import { Badge } from "@/components/ui/badge"
import {
  DEFAULT_FROM_DOMAIN,
  DEFAULT_SENDER_IDENTITY,
  EMAIL_AUTH_REQUIRED_MESSAGE,
  EMAIL_NOT_CONFIGURED_MESSAGE,
  emailDraftSchema,
  fromAddressFor,
  normalizeEmailNewlines,
  sendEmailRequestSchema,
  senderNameSchema,
  usernameFromEmail,
  type EmailDraft,
  type SentEmailRecord,
} from "@/lib/email"

const EXAMPLES = [
  "Draft a polite follow-up email after today's product demo",
  "Write a short invitation to a design review on Friday at 2pm",
  "Write a thank-you note to a teammate after launch",
]

const INPUT_CLASS =
  "border-input placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 dark:bg-input/30 w-full min-w-0 rounded-md border bg-transparent px-3 py-2 text-sm transition-colors outline-none focus-visible:ring-3 disabled:cursor-not-allowed disabled:opacity-50"

const OTP_INPUT_CLASS =
  "border-input focus-visible:border-ring focus-visible:ring-ring/50 dark:bg-input/30 h-11 w-full min-w-0 rounded-md border bg-transparent text-center font-mono text-lg transition-colors outline-none focus-visible:ring-3 disabled:cursor-not-allowed disabled:opacity-50"

const LEGACY_SENDER_STORAGE_KEYS = [
  "send-email-sender-settings-v2",
  "send-email-sender-settings-v3",
]
const LEGACY_SENT_STORAGE_KEY = "send-email-sent-records"
const SENDER_STORAGE_PREFIX = "send-email-sender-settings-v4:"
const SENT_STORAGE_PREFIX = "send-email-sent-records-v2:"
const DEFAULT_EMAIL_TO = process.env.NEXT_PUBLIC_DEFAULT_EMAIL_TO ?? "recipient@example.com"

type SenderSettings = {
  name: string
  configured: boolean
}

const DEFAULT_SENDER_SETTINGS: SenderSettings = {
  name: DEFAULT_SENDER_IDENTITY.name,
  configured: false,
}

type DraftToolOutcome =
  | { kind: "sent"; id: string; to: string; from: string; replyTo?: string }
  | { kind: "cancelled" }
  | { kind: "superseded" }

let activeStorageEmail: string | null = null

function scopedStorageKey(prefix: string): string | null {
  return activeStorageEmail ? `${prefix}${activeStorageEmail}` : null
}

function readJson<T>(key: string | null, fallback: T): T {
  if (!key) return fallback
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function writeJson(key: string | null, value: unknown) {
  if (!key) return
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Ignore unavailable local storage.
  }
}

function removeLegacyLocalStorage() {
  try {
    for (const key of LEGACY_SENDER_STORAGE_KEYS) {
      window.localStorage.removeItem(key)
    }
    window.localStorage.removeItem(LEGACY_SENT_STORAGE_KEY)
  } catch {
    // Ignore unavailable local storage.
  }
}

/* sender settings store */
const senderListeners = new Set<() => void>()
let senderSnapshot: SenderSettings = DEFAULT_SENDER_SETTINGS
let senderHydrated = false

function defaultSenderName(email: string): string {
  const local = email.trim().toLowerCase().split("@")[0] ?? ""
  const clean = local.replace(/[._-]+/g, " ").trim()
  if (!clean) return DEFAULT_SENDER_IDENTITY.name
  return clean.charAt(0).toUpperCase() + clean.slice(1)
}

function normalizeSenderSettings(value: unknown): SenderSettings {
  const v = value && typeof value === "object" ? (value as Partial<SenderSettings>) : {}
  return {
    name: typeof v.name === "string" ? v.name : DEFAULT_SENDER_SETTINGS.name,
    configured: typeof v.configured === "boolean" ? v.configured : false,
  }
}
function notifySender() {
  for (const l of senderListeners) l()
}
function getServerSender() {
  return DEFAULT_SENDER_SETTINGS
}
function getClientSender() {
  if (!senderHydrated) {
    senderHydrated = true
    senderSnapshot = normalizeSenderSettings(
      readJson(scopedStorageKey(SENDER_STORAGE_PREFIX), DEFAULT_SENDER_SETTINGS),
    )
  }
  return senderSnapshot
}
function subscribeSender(listener: () => void) {
  senderListeners.add(listener)
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== scopedStorageKey(SENDER_STORAGE_PREFIX)) return
    senderSnapshot = normalizeSenderSettings(
      readJson(scopedStorageKey(SENDER_STORAGE_PREFIX), DEFAULT_SENDER_SETTINGS),
    )
    notifySender()
  }
  window.addEventListener("storage", onStorage)
  return () => {
    senderListeners.delete(listener)
    window.removeEventListener("storage", onStorage)
  }
}
function storeSender(next: SenderSettings) {
  senderSnapshot = next
  writeJson(scopedStorageKey(SENDER_STORAGE_PREFIX), next)
  notifySender()
}

/* sent emails store */
const sentListeners = new Set<() => void>()
let sentSnapshot: SentEmailRecord[] = []
let sentHydrated = false

function normalizeSentRecords(value: unknown): SentEmailRecord[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is SentEmailRecord => {
    if (!item || typeof item !== "object") return false
    const r = item as Record<string, unknown>
    return (
      typeof r.id === "string" &&
      typeof r.to === "string" &&
      typeof r.subject === "string" &&
      typeof r.body === "string" &&
      typeof r.from === "string" &&
      typeof r.sentAt === "string"
    )
  })
}
const EMPTY_SENT: SentEmailRecord[] = []
function notifySent() {
  for (const l of sentListeners) l()
}
function getServerSent() {
  return EMPTY_SENT
}
function getClientSent() {
  if (!sentHydrated) {
    sentHydrated = true
    sentSnapshot = normalizeSentRecords(readJson(scopedStorageKey(SENT_STORAGE_PREFIX), []))
  }
  return sentSnapshot
}
function subscribeSent(listener: () => void) {
  sentListeners.add(listener)
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== scopedStorageKey(SENT_STORAGE_PREFIX)) return
    sentSnapshot = normalizeSentRecords(readJson(scopedStorageKey(SENT_STORAGE_PREFIX), []))
    notifySent()
  }
  window.addEventListener("storage", onStorage)
  return () => {
    sentListeners.delete(listener)
    window.removeEventListener("storage", onStorage)
  }
}
function storeSent(next: SentEmailRecord[]) {
  sentSnapshot = next
  writeJson(scopedStorageKey(SENT_STORAGE_PREFIX), next)
  notifySent()
}

function activateLocalStorageForEmail(email: string | null) {
  activeStorageEmail = email?.trim().toLowerCase() || null
  removeLegacyLocalStorage()
  senderHydrated = false
  sentHydrated = false
  getClientSender()
  getClientSent()
  notifySender()
  notifySent()
}

type SendStatus = { kind: "idle" } | { kind: "sending" } | { kind: "error"; message: string }

function formatSentDate(value: string) {
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ""
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  })
}

function formatSentDateFull(value: string) {
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ""
  return d.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })
}

function parseFromHeader(from: string): { name: string; address: string } {
  const match = from.match(/^\s*"?([^"<]+?)"?\s*<([^>]+)>\s*$/)
  if (!match) return { name: from, address: "" }
  return { name: match[1].trim(), address: match[2].trim() }
}

function initialFor(value: string): string {
  const cleaned = value.trim().replace(/^["'<]+/, "")
  const ch = cleaned.charAt(0)
  return ch ? ch.toUpperCase() : "E"
}

function emailSnippet(body: string): string {
  return body.replace(/\s+/g, " ").trim()
}

function emailDraftFromPart(part: { input?: unknown }): EmailDraft | null {
  const parsedInput = emailDraftSchema.safeParse(part.input)
  if (!parsedInput.success) return null
  return {
    to: parsedInput.data.to,
    subject: parsedInput.data.subject,
    body: normalizeEmailNewlines(parsedInput.data.body),
  }
}

function parseDraftOutcome(output: unknown): DraftToolOutcome | null {
  if (!output || typeof output !== "object" || !("status" in output)) return null
  const record = output as Record<string, unknown>
  if (record.status === "sent") {
    return {
      kind: "sent",
      id: typeof record.id === "string" ? record.id : "unknown",
      to: typeof record.to === "string" ? record.to : "",
      from: typeof record.from === "string" ? record.from : "",
      ...(typeof record.replyTo === "string" ? { replyTo: record.replyTo } : {}),
    }
  }
  if (record.status === "cancelled") return { kind: "cancelled" }
  if (record.status === "superseded") return { kind: "superseded" }
  return null
}

function latestDraftToolCall(
  messages: ReadonlyArray<UIMessage>,
): { toolCallId: string; draft: EmailDraft } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg.role !== "assistant") continue
    for (let j = msg.parts.length - 1; j >= 0; j--) {
      const part = msg.parts[j]
      if (part.type !== "dynamic-tool" || part.toolName !== "draft_email") continue
      if (part.state !== "input-available" && part.state !== "input-streaming") continue
      const draft = emailDraftFromPart(part)
      if (draft) return { toolCallId: part.toolCallId, draft }
    }
  }
  return null
}

function resolveInitialTo(draftTo: string, defaultEmailTo: string) {
  const trimmed = draftTo.trim()
  const isPlaceholder = !trimmed || /@example\.(com|org|net)$/i.test(trimmed)
  if (isPlaceholder && defaultEmailTo) {
    return defaultEmailTo
  }
  return trimmed
}

function approvalTokenFromMessages(
  messages: ReadonlyArray<UIMessage>,
  toolCallId: string,
): string | null {
  for (const msg of messages) {
    if (msg.role !== "assistant") continue
    for (const part of msg.parts) {
      if (part.type !== "data-email-approval") continue
      const data = part.data
      if (
        data &&
        typeof data === "object" &&
        "toolCallId" in data &&
        data.toolCallId === toolCallId &&
        "token" in data &&
        typeof data.token === "string"
      ) {
        return data.token
      }
    }
  }
  return null
}

/* -------------------------------------------------------------------------- */
/*  Compact chat pills (matching ReasoningRenderer / ToolCallRenderer)        */
/* -------------------------------------------------------------------------- */

function EmailStatusPill({
  outcome,
  draft,
  onSentClick,
}: {
  outcome: DraftToolOutcome
  draft: EmailDraft | null
  onSentClick: (id: string) => void
}) {
  const isSent = outcome.kind === "sent"
  const isCancelled = outcome.kind === "cancelled"

  const icon = isSent ? (
    <MailCheck className="size-3.5 text-emerald-600 dark:text-emerald-400" />
  ) : isCancelled ? (
    <MailX className="size-3.5 text-amber-600 dark:text-amber-400" />
  ) : (
    <Mail className="text-muted-foreground size-3.5" />
  )

  const label = isSent ? "Email sent" : isCancelled ? "Email cancelled" : "Draft skipped"

  const badge = isSent ? (
    <span className="rounded-md border border-emerald-500/20 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
      Sent
    </span>
  ) : isCancelled ? (
    <span className="rounded-md border border-amber-500/20 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
      Cancelled
    </span>
  ) : (
    <span className="bg-muted text-muted-foreground/80 rounded-md px-1.5 py-0.5 font-mono text-[10px]">
      Superseded
    </span>
  )

  const summaryHint = isSent ? outcome.to : draft?.subject || ""

  return (
    <details className="group border-border/70 bg-muted/25 overflow-hidden rounded-lg border text-xs shadow-2xs transition-all duration-200">
      <summary className="hover:bg-muted/40 text-muted-foreground flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 transition-colors select-none [&::-webkit-details-marker]:hidden">
        <div className="flex min-w-0 items-center gap-2 font-medium">
          <span className="shrink-0">{icon}</span>
          <span className="text-foreground/90 shrink-0">{label}</span>
          {badge}
          {summaryHint && (
            <span className="text-muted-foreground hidden min-w-0 truncate font-normal sm:inline">
              {summaryHint}
            </span>
          )}
        </div>
        <ChevronDown className="text-muted-foreground/60 size-3.5 shrink-0 transition-transform duration-200 group-open:rotate-180" />
      </summary>

      <div className="border-border/50 bg-background/50 space-y-2 border-t p-3 text-xs">
        {isSent ? (
          <>
            <dl className="grid gap-1.5 text-[11.5px]">
              <div className="flex gap-2">
                <dt className="text-muted-foreground w-14 shrink-0">To</dt>
                <dd className="text-foreground/90 min-w-0 break-all">{outcome.to}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="text-muted-foreground w-14 shrink-0">From</dt>
                <dd className="text-foreground/90 min-w-0 break-all">{outcome.from}</dd>
              </div>
              {draft?.subject && (
                <div className="flex gap-2">
                  <dt className="text-muted-foreground w-14 shrink-0">Subject</dt>
                  <dd className="text-foreground/90 min-w-0 font-medium">{draft.subject}</dd>
                </div>
              )}
              <div className="flex gap-2">
                <dt className="text-muted-foreground w-14 shrink-0">ID</dt>
                <dd className="text-muted-foreground min-w-0 font-mono text-[11px] break-all">
                  {outcome.id}
                </dd>
              </div>
            </dl>
            <button
              type="button"
              onClick={() => onSentClick(outcome.id)}
              className="focus-visible:ring-ring inline-flex cursor-pointer items-center gap-1.5 rounded font-medium text-emerald-600 underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:outline-none dark:text-emerald-400"
            >
              <MailCheck className="size-3.5" />
              View in Sent
            </button>
          </>
        ) : draft ? (
          <dl className="grid gap-1.5 text-[11.5px]">
            <div className="flex gap-2">
              <dt className="text-muted-foreground w-14 shrink-0">To</dt>
              <dd className="text-foreground/80 min-w-0 break-all">{draft.to}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-muted-foreground w-14 shrink-0">Subject</dt>
              <dd className="text-foreground/80 min-w-0">{draft.subject}</dd>
            </div>
            <p className="text-muted-foreground line-clamp-3 pt-1 leading-relaxed">
              {emailSnippet(draft.body)}
            </p>
          </dl>
        ) : (
          <p className="text-muted-foreground">
            {isCancelled
              ? "Sending was cancelled. Nothing was sent."
              : "This draft was replaced by a newer message."}
          </p>
        )}
      </div>
    </details>
  )
}

/* -------------------------------------------------------------------------- */
/*  Human-in-the-loop approval card (shown only while awaiting user action)   */
/* -------------------------------------------------------------------------- */

type SendApprovalCardProps = {
  toolCallId: string
  draft: EmailDraft
  status: SendStatus
  defaultSender: SenderSettings
  defaultEmailTo: string
  fromDomain: string
  verifiedEmail: string
  approvalToken: string | null
  onDraftChange: (toolCallId: string, draft: EmailDraft) => void
  onCancel: (toolCallId: string) => void
  onSend: (
    toolCallId: string,
    draft: EmailDraft,
    sender: SenderSettings,
    approvalToken: string | null,
  ) => void | Promise<void>
}

function SendApprovalCard({
  toolCallId,
  draft,
  status,
  defaultSender,
  defaultEmailTo,
  fromDomain,
  verifiedEmail,
  approvalToken,
  onDraftChange,
  onCancel,
  onSend,
}: SendApprovalCardProps) {
  const [local, setLocal] = useState<SenderSettings>(() => ({ ...defaultSender }))
  const [edited, setEdited] = useState<EmailDraft>(() => ({
    ...draft,
    to: resolveInitialTo(draft.to, defaultEmailTo),
  }))
  const localRef = useRef(local)
  useEffect(() => {
    localRef.current = local
  }, [local])

  const isSending = status.kind === "sending"

  const senderUsername = usernameFromEmail(verifiedEmail)

  function updateLocal(patch: Partial<SenderSettings>) {
    setLocal((s) => {
      const next = { ...s, ...patch }
      localRef.current = next
      return next
    })
  }

  function updateEdited(patch: Partial<EmailDraft>) {
    const next = { ...edited, ...patch }
    setEdited(next)
    onDraftChange(toolCallId, next)
  }

  function persistLocal() {
    storeSender(localRef.current)
  }

  return (
    <div className="border-border bg-background overflow-hidden rounded-lg border shadow-sm">
      <div className="border-border/60 bg-muted/30 flex items-center gap-2 border-b px-3 py-2">
        <Clock className="size-3.5 text-amber-500" />
        <p className="text-xs font-medium">Waiting for your action</p>
        <span className="rounded-md border border-amber-500/20 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
          Review
        </span>
      </div>

      <div className="space-y-3 p-3">
        <fieldset disabled={isSending} className="space-y-3 disabled:opacity-80">
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-1">
              <span className="text-muted-foreground text-[11px] font-medium">Your name</span>
              <input
                value={local.name}
                onChange={(e) => updateLocal({ name: e.target.value })}
                onBlur={() => persistLocal()}
                placeholder="No Reply"
                className={INPUT_CLASS}
                autoComplete="name"
              />
            </label>
            <label className="grid gap-1">
              <span className="text-muted-foreground text-[11px] font-medium">To</span>
              <input
                type="email"
                inputMode="email"
                value={edited.to}
                onChange={(e) => updateEdited({ to: e.target.value })}
                placeholder="recipient@example.com"
                className={INPUT_CLASS}
                autoComplete="off"
              />
            </label>
          </div>

          <p className="text-muted-foreground text-[11px] leading-relaxed">
            From{" "}
            <span className="font-mono">
              {senderUsername}.agent@{fromDomain}
            </span>
            {" · "}replies go to <span className="font-mono">{verifiedEmail}</span>
          </p>

          <label className="grid gap-1">
            <span className="text-muted-foreground text-[11px] font-medium">Subject</span>
            <input
              value={edited.subject}
              onChange={(e) => updateEdited({ subject: e.target.value })}
              placeholder="Email subject"
              className={INPUT_CLASS}
            />
          </label>

          <label className="grid gap-1">
            <span className="text-muted-foreground text-[11px] font-medium">Message</span>
            <textarea
              value={edited.body}
              onChange={(e) => updateEdited({ body: e.target.value })}
              placeholder="Email body..."
              rows={7}
              className={`${INPUT_CLASS} min-h-32 resize-y leading-relaxed`}
            />
          </label>
        </fieldset>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isSending}
            onClick={() => onCancel(toolCallId)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={isSending}
            onClick={() => onSend(toolCallId, edited, local, approvalToken)}
          >
            {isSending ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Send className="size-3.5" />
            )}
            {isSending ? "Sending..." : "Send email"}
          </Button>
        </div>

        {status.kind === "error" && (
          <div aria-live="polite" className="text-xs">
            <span className="inline-flex items-start gap-1.5 text-red-600 dark:text-red-400">
              <XCircle className="mt-0.5 size-3.5 shrink-0" />
              <span>{status.message}</span>
            </span>
          </div>
        )}
      </div>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/*  Sent Email reader view                                                    */
/* -------------------------------------------------------------------------- */

function SentEmailReader({
  email,
  onBack,
  onDelete,
}: {
  email: SentEmailRecord
  onBack?: () => void
  onDelete: (id: string) => void
}) {
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const copyTimerRef = useRef<number | null>(null)
  const sender = parseFromHeader(email.from)
  const copied = copiedId === email.id

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  function handleCopyId() {
    void navigator.clipboard?.writeText(email.id).then(() => {
      setCopiedId(email.id)
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => setCopiedId(null), 2000)
    })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {onBack && (
        <div className="border-border/70 shrink-0 border-b px-4 py-2 xl:hidden">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onBack}
            className="-ml-2 gap-1.5"
          >
            <ArrowLeft className="size-4" />
            All sent
          </Button>
        </div>
      )}

      <div className="border-border/70 flex shrink-0 flex-col justify-center gap-3 border-b px-5 py-4 sm:px-6 xl:h-[144px] xl:py-0">
        <div className="flex items-center justify-between gap-3">
          <h3
            title={email.subject || "(no subject)"}
            className="text-foreground min-w-0 flex-1 text-lg leading-snug font-semibold tracking-tight sm:text-xl xl:truncate"
          >
            {email.subject || "(no subject)"}
          </h3>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => onDelete(email.id)}
            aria-label="Delete sent email"
            title="Delete"
            className="text-muted-foreground hover:text-destructive shrink-0"
          >
            <Trash2 className="size-4" />
          </Button>
        </div>

        <div className="flex items-start gap-3">
          <div
            aria-hidden="true"
            className="flex size-9 shrink-0 items-center justify-center rounded-full bg-rose-500/10 text-sm font-semibold text-rose-600 dark:text-rose-400"
          >
            {initialFor(sender.name || email.from)}
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span className="text-foreground text-sm font-medium">{sender.name}</span>
                {sender.address && (
                  <span className="text-muted-foreground truncate text-xs">
                    &lt;{sender.address}&gt;
                  </span>
                )}
              </div>
              <span className="text-muted-foreground text-xs tabular-nums">
                {formatSentDateFull(email.sentAt)}
              </span>
            </div>

            <dl className="grid gap-1 text-xs">
              <div className="flex gap-2">
                <dt className="text-muted-foreground w-12 shrink-0">To</dt>
                <dd className="text-foreground/90 min-w-0 truncate">{email.to}</dd>
              </div>
              {email.replyTo && (
                <div className="flex gap-2">
                  <dt className="text-muted-foreground w-12 shrink-0">Reply-to</dt>
                  <dd className="text-foreground/90 min-w-0 truncate">{email.replyTo}</dd>
                </div>
              )}
            </dl>
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">
        <div className="text-foreground/90 text-sm leading-7 whitespace-pre-wrap">{email.body}</div>
      </div>

      <div className="border-border/70 flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-5 py-2.5 sm:px-6">
        <div className="flex min-w-0 items-center gap-2 text-[11px]">
          <span className="text-muted-foreground shrink-0 font-medium tracking-wide uppercase">
            ID
          </span>
          <code className="text-muted-foreground truncate font-mono">{email.id}</code>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={handleCopyId}
          aria-label={copied ? "Copied ID" : "Copy ID"}
          className="text-muted-foreground hover:text-foreground h-7 gap-1.5 px-2 text-xs"
        >
          {copied ? (
            <>
              <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" />
              Copied
            </>
          ) : (
            <>
              <Copy className="size-3.5" />
              Copy ID
            </>
          )}
        </Button>
      </div>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/*  Email OTP sign-in                                                         */
/* -------------------------------------------------------------------------- */

function OtpCodeInput({
  code,
  disabled,
  onChange,
}: {
  code: string
  disabled: boolean
  onChange: (value: string) => void
}) {
  const inputRefs = useRef<Array<HTMLInputElement | null>>([])
  const digits = Array.from({ length: 6 }, (_, index) => code[index] ?? "")

  function focusIndex(index: number) {
    inputRefs.current[Math.min(Math.max(index, 0), 5)]?.focus()
  }

  function applyDigits(text: string, index: number) {
    const cleaned = text.replace(/\D/g, "").slice(0, 6)
    if (!cleaned) return
    if (cleaned.length === 6) {
      onChange(cleaned)
      focusIndex(5)
      return
    }
    const start = Math.min(index, code.length)
    const next = (code.slice(0, start) + cleaned + code.slice(start + cleaned.length)).slice(0, 6)
    onChange(next)
    focusIndex(start + cleaned.length)
  }

  function handleChange(index: number, value: string, inputType?: string) {
    const cleaned = value.replace(/\D/g, "")
    if (!cleaned) {
      if (value.length > 0 && (!inputType || !inputType.startsWith("delete"))) {
        return
      }
      if (code.length > index) {
        onChange(code.slice(0, index) + code.slice(index + 1))
      }
      return
    }
    if (cleaned.length > 1) {
      const currentDigit = code[index] ?? ""
      if (
        cleaned.length === 2 &&
        currentDigit.length === 1 &&
        (cleaned[0] === currentDigit || cleaned[1] === currentDigit)
      ) {
        const typed = cleaned[0] === currentDigit ? cleaned[1] : cleaned[0]
        onChange(code.slice(0, index) + typed + code.slice(index + 1))
        if (index < 5) focusIndex(index + 1)
        return
      }
      applyDigits(cleaned, index)
      return
    }
    const isAppend = index >= code.length
    const next = isAppend
      ? (code + cleaned).slice(0, 6)
      : code.slice(0, index) + cleaned + code.slice(index + 1)
    onChange(next)
    focusIndex(isAppend ? next.length : index + 1)
  }

  function handleKeyDown(index: number, event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Backspace") {
      event.preventDefault()
      if (code.length > index) {
        onChange(code.slice(0, index) + code.slice(index + 1))
        if (index > 0) focusIndex(index - 1)
      } else if (code.length > 0) {
        const nextLength = code.length - 1
        onChange(code.slice(0, nextLength))
        focusIndex(nextLength)
      }
      return
    }
    if (event.key === "ArrowLeft" && index > 0) {
      event.preventDefault()
      focusIndex(index - 1)
    } else if (event.key === "ArrowRight" && index < 5) {
      event.preventDefault()
      focusIndex(index + 1)
    }
  }

  return (
    <div
      role="group"
      aria-labelledby="send-email-otp-code-label"
      className="grid grid-cols-6 gap-2"
    >
      {digits.map((digit, index) => (
        <input
          key={index}
          ref={(node) => {
            inputRefs.current[index] = node
          }}
          id={index === 0 ? "send-email-otp-code" : undefined}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete={index === 0 ? "one-time-code" : "off"}
          aria-label={`Verification code digit ${index + 1} of 6`}
          value={digit}
          disabled={disabled}
          onChange={(event) => {
            const nativeEvent = event.nativeEvent as InputEvent | undefined
            handleChange(index, event.target.value, nativeEvent?.inputType)
          }}
          onKeyDown={(event) => handleKeyDown(index, event)}
          onPaste={(event) => {
            event.preventDefault()
            applyDigits(event.clipboardData.getData("text"), index)
          }}
          onFocus={(event) => event.currentTarget.select()}
          className={OTP_INPUT_CLASS}
        />
      ))}
    </div>
  )
}

function EmailAuthGate({
  step,
  configured,
  email,
  code,
  error,
  submitting,
  cooldownSeconds,
  onEmailChange,
  onCodeChange,
  onRequestCode,
  onResend,
  onVerifyCode,
  onStartOver,
}: {
  step: "email" | "code"
  configured: boolean
  email: string
  code: string
  error: string | null
  submitting: boolean
  cooldownSeconds: number
  onEmailChange: (value: string) => void
  onCodeChange: (value: string) => void
  onRequestCode: (event: FormEvent<HTMLFormElement>) => void
  onResend: () => void
  onVerifyCode: (event: FormEvent<HTMLFormElement>) => void
  onStartOver: () => void
}) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-4">
      <div className="border-border bg-background w-full max-w-sm rounded-lg border p-6 shadow-sm">
        <div className="mb-4 flex size-10 items-center justify-center rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400">
          <Mail className="size-5" />
        </div>
        <h1 className="text-foreground text-lg font-semibold">
          {step === "email" ? "Verify your email" : "Enter your code"}
        </h1>
        <p className="text-muted-foreground mt-1.5 text-sm leading-relaxed">
          {!configured
            ? EMAIL_NOT_CONFIGURED_MESSAGE
            : step === "email"
              ? "Enter your email address and we'll send you a one-time verification code. Your email will be used as the reply-to address for emails you send."
              : `We sent a 6-digit code to ${email}. It expires in 5 minutes.`}
        </p>

        {configured && step === "email" && (
          <form onSubmit={onRequestCode} className="mt-5 space-y-3">
            <div>
              <label
                htmlFor="send-email-otp-email"
                className="text-foreground mb-1.5 block text-xs font-medium"
              >
                Email address
              </label>
              <input
                id="send-email-otp-email"
                type="email"
                inputMode="email"
                autoComplete="email"
                value={email}
                onChange={(event) => onEmailChange(event.target.value)}
                placeholder="you@example.com"
                disabled={submitting}
                className={INPUT_CLASS}
              />
            </div>
            {error && (
              <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                {error}
              </p>
            )}
            <Button type="submit" disabled={submitting || !email.trim()} className="w-full">
              {submitting ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Mail className="size-4" />
              )}
              {submitting ? "Sending code..." : "Send verification code"}
            </Button>
          </form>
        )}

        {configured && step === "code" && (
          <form onSubmit={onVerifyCode} className="mt-5 space-y-3">
            <div>
              <label
                id="send-email-otp-code-label"
                htmlFor="send-email-otp-code"
                className="text-foreground mb-1.5 block text-xs font-medium"
              >
                Verification code
              </label>
              <OtpCodeInput code={code} disabled={submitting} onChange={onCodeChange} />
            </div>
            {error && (
              <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                {error}
              </p>
            )}
            <Button type="submit" disabled={submitting || code.length !== 6} className="w-full">
              {submitting ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Check className="size-4" />
              )}
              {submitting ? "Verifying..." : "Verify & continue"}
            </Button>
            <div className="flex items-center justify-between gap-2 pt-1 text-xs">
              <button
                type="button"
                onClick={onStartOver}
                className="text-muted-foreground hover:text-foreground cursor-pointer underline-offset-2 hover:underline"
              >
                Use a different email
              </button>
              <button
                type="button"
                disabled={submitting || cooldownSeconds > 0}
                onClick={onResend}
                className="text-foreground cursor-pointer underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
              >
                {cooldownSeconds > 0 ? `Resend in ${cooldownSeconds}s` : "Resend code"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/*  Page                                                                      */
/* -------------------------------------------------------------------------- */

export default function SendEmailPage() {
  const [authState, setAuthState] = useState<"loading" | "locked" | "unlocked">("loading")
  const [authConfigured, setAuthConfigured] = useState(true)
  const [authStep, setAuthStep] = useState<"email" | "code">("email")
  const [authEmail, setAuthEmail] = useState("")
  const [verifiedEmail, setVerifiedEmail] = useState("")
  const [authCode, setAuthCode] = useState("")
  const [authError, setAuthError] = useState<string | null>(null)
  const [authSubmitting, setAuthSubmitting] = useState(false)
  const [cooldownUntil, setCooldownUntil] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const [fromDomain, setFromDomain] = useState(DEFAULT_FROM_DOMAIN)
  const cooldownSeconds =
    cooldownUntil <= 0 ? 0 : Math.max(0, Math.ceil((cooldownUntil - now) / 1000))
  const [tab, setTab] = useState<"sent" | "agent">("agent")
  const [selectedSentId, setSelectedSentId] = useState<string | null>(null)
  const [showCompactDetail, setShowCompactDetail] = useState(false)
  const [confirmClearSent, setConfirmClearSent] = useState(false)
  const [sendStatusByToolCall, setSendStatusByToolCall] = useState<Record<string, SendStatus>>({})
  const [switchSendNotice, setSwitchSendNotice] = useState(false)
  const sender = useSyncExternalStore(subscribeSender, getClientSender, getServerSender)
  const sentEmails = useSyncExternalStore(subscribeSent, getClientSent, getServerSent)

  const senderRef = useRef(sender)
  const messagesRef = useRef<UIMessage[]>([])
  const editedDraftsRef = useRef<Record<string, EmailDraft>>({})
  const chatEpochRef = useRef(0)
  const sessionMutationRef = useRef(0)
  const syncedSessionEmailRef = useRef<string | null | undefined>(undefined)
  const verifiedEmailRef = useRef("")

  useEffect(() => {
    senderRef.current = sender
  }, [sender])

  useEffect(() => {
    verifiedEmailRef.current = verifiedEmail
  }, [verifiedEmail])

  useEffect(() => {
    if (cooldownUntil <= 0) return
    const timer = window.setInterval(() => {
      const current = Date.now()
      setNow(current)
      if (current >= cooldownUntil) setCooldownUntil(0)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [cooldownUntil])

  const getCurrentDraft = useCallback(() => {
    const s = senderRef.current
    const parsedName = senderNameSchema.safeParse({ name: s.name })
    const latest = latestDraftToolCall(messagesRef.current)
    const activeDraft = latest ? (editedDraftsRef.current[latest.toolCallId] ?? latest.draft) : null
    const username = usernameFromEmail(verifiedEmail)
    return JSON.stringify({
      ...(activeDraft ? { draft: activeDraft } : {}),
      sender: {
        name: s.name,
        username,
        replyTo: verifiedEmail || "(verified on sign-in)",
        configured: s.configured,
        ...(parsedName.success
          ? { fromPreview: fromAddressFor({ name: parsedName.data.name, username }, fromDomain) }
          : {}),
      },
    })
  }, [fromDomain, verifiedEmail])

  const chat = useAgentChat("send-email", undefined, getCurrentDraft)
  useEffect(() => {
    messagesRef.current = chat.messages
  }, [chat.messages])
  const chatSyncRef = useRef({ stopAndClear: chat.stopAndClear, clearError: chat.clearError })
  const chatErrorRef = useRef(chat.error)
  useEffect(() => {
    chatSyncRef.current = { stopAndClear: chat.stopAndClear, clearError: chat.clearError }
  }, [chat.stopAndClear, chat.clearError])
  useEffect(() => {
    chatErrorRef.current = chat.error
  }, [chat.error])
  const chatAuthExpired = chat.error?.message.includes(EMAIL_AUTH_REQUIRED_MESSAGE) ?? false
  const effectiveAuthState = chatAuthExpired ? "locked" : authState

  useEffect(() => {
    let active = true
    let inFlight = false

    async function syncSession() {
      if (inFlight) return
      if (document.visibilityState === "hidden") return
      const mutation = sessionMutationRef.current
      inFlight = true
      try {
        const response = await fetch("/api/email-session", { cache: "no-store" })
        if (!response.ok) {
          if (
            active &&
            mutation === sessionMutationRef.current &&
            syncedSessionEmailRef.current == null
          ) {
            setAuthState("locked")
          }
          return
        }
        const data = (await response.json()) as {
          configured?: boolean
          authenticated?: boolean
          email?: string | null
          fromDomain?: unknown
        }
        if (!active || mutation !== sessionMutationRef.current) return
        setAuthConfigured(data.configured !== false)
        if (typeof data.fromDomain === "string" && data.fromDomain.trim()) {
          setFromDomain(data.fromDomain.trim().toLowerCase())
        }
        const nextEmail =
          data.authenticated && typeof data.email === "string" && data.email.trim()
            ? data.email.trim().toLowerCase()
            : null
        if (nextEmail !== syncedSessionEmailRef.current) {
          const hadSession = syncedSessionEmailRef.current != null
          const previousEmail = verifiedEmailRef.current
          syncedSessionEmailRef.current = nextEmail
          chatEpochRef.current += 1
          if (hadSession || (previousEmail && previousEmail !== nextEmail)) {
            chatSyncRef.current.stopAndClear()
            chatSyncRef.current.clearError()
            setSendStatusByToolCall({})
            editedDraftsRef.current = {}
            messagesRef.current = []
            setSelectedSentId(null)
            setShowCompactDetail(false)
            setConfirmClearSent(false)
          }
          if (nextEmail) {
            activateLocalStorageForEmail(nextEmail)
            verifiedEmailRef.current = nextEmail
            setVerifiedEmail(nextEmail)
            if (!getClientSender().configured) {
              storeSender({ name: defaultSenderName(nextEmail), configured: true })
            }
            setAuthState("unlocked")
            setCooldownUntil(0)
          } else {
            activateLocalStorageForEmail(null)
            verifiedEmailRef.current = ""
            setVerifiedEmail("")
            setAuthState("locked")
            setCooldownUntil(0)
          }
          setAuthStep("email")
          setAuthCode("")
          setAuthError(null)
          setSwitchSendNotice(false)
        } else if (
          nextEmail &&
          chatErrorRef.current?.message.includes(EMAIL_AUTH_REQUIRED_MESSAGE)
        ) {
          chatSyncRef.current.clearError()
        }
      } catch {
        if (
          active &&
          mutation === sessionMutationRef.current &&
          syncedSessionEmailRef.current == null
        ) {
          setAuthState("locked")
        }
      } finally {
        inFlight = false
      }
    }

    void syncSession()
    const onVisible = () => {
      if (document.visibilityState === "visible") void syncSession()
    }
    const timer = window.setInterval(() => void syncSession(), 5000)
    window.addEventListener("focus", onVisible)
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener("focus", onVisible)
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [])

  async function requestOtp(emailValue: string) {
    setAuthSubmitting(true)
    setAuthError(null)
    try {
      const response = await fetch("/api/email-otp/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: emailValue }),
      })
      const data = (await response.json().catch(() => ({}))) as {
        error?: unknown
        cooldownSeconds?: number
      }
      if (!response.ok) {
        throw new Error(
          typeof data.error === "string" ? data.error : "Could not send the verification code.",
        )
      }
      setAuthStep("code")
      setAuthCode("")
      const current = Date.now()
      setNow(current)
      setCooldownUntil(current + (data.cooldownSeconds ?? 60) * 1000)
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Could not send the verification code.")
    } finally {
      setAuthSubmitting(false)
    }
  }

  function handleRequestCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void requestOtp(authEmail.trim())
  }

  async function handleVerifyCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setAuthSubmitting(true)
    setAuthError(null)
    try {
      const response = await fetch("/api/email-otp/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: authEmail.trim(), code: authCode }),
      })
      const data = (await response.json().catch(() => ({}))) as {
        email?: unknown
        error?: unknown
      }
      if (!response.ok) {
        throw new Error(typeof data.error === "string" ? data.error : "Could not verify the code.")
      }
      const nextEmail =
        typeof data.email === "string" && data.email.trim()
          ? data.email.trim().toLowerCase()
          : authEmail.trim().toLowerCase()
      const previousEmail = verifiedEmailRef.current
      sessionMutationRef.current += 1
      syncedSessionEmailRef.current = nextEmail
      chatEpochRef.current += 1
      if (previousEmail && previousEmail !== nextEmail) {
        chat.stopAndClear()
        setSendStatusByToolCall({})
        editedDraftsRef.current = {}
        messagesRef.current = []
        setSelectedSentId(null)
        setShowCompactDetail(false)
        setConfirmClearSent(false)
        setSwitchSendNotice(false)
      }
      activateLocalStorageForEmail(nextEmail)
      verifiedEmailRef.current = nextEmail
      setVerifiedEmail(nextEmail)
      setAuthState("unlocked")
      setAuthStep("email")
      setAuthCode("")
      setAuthError(null)
      setCooldownUntil(0)
      if (!getClientSender().configured) {
        storeSender({ name: defaultSenderName(nextEmail), configured: true })
      }
      setTab("agent")
      chat.clearError()
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Could not verify the code.")
    } finally {
      setAuthSubmitting(false)
    }
  }

  function handleStartOver() {
    setAuthStep("email")
    setAuthCode("")
    setAuthError(null)
    setCooldownUntil(0)
    chat.clearError()
  }

  async function handleSignOut() {
    sessionMutationRef.current += 1
    try {
      const response = await fetch("/api/email-session", { method: "DELETE" })
      if (!response.ok) return
    } catch {
      return
    }
    sessionMutationRef.current += 1
    chatEpochRef.current += 1
    chat.stopAndClear()
    setSendStatusByToolCall({})
    editedDraftsRef.current = {}
    messagesRef.current = []
    setSelectedSentId(null)
    setShowCompactDetail(false)
    setConfirmClearSent(false)
    activateLocalStorageForEmail(null)
    syncedSessionEmailRef.current = null
    verifiedEmailRef.current = ""
    setSwitchSendNotice(false)
    setVerifiedEmail("")
    setAuthStep("email")
    setAuthCode("")
    setAuthError(null)
    setCooldownUntil(0)
    setAuthState("locked")
  }

  const activeSent = sentEmails.find((e) => e.id === selectedSentId) ?? sentEmails[0] ?? null

  const handleDraftChange = useCallback((toolCallId: string, draft: EmailDraft) => {
    editedDraftsRef.current[toolCallId] = draft
  }, [])

  const handleSentClick = useCallback((id: string) => {
    setSelectedSentId(id)
    setShowCompactDetail(true)
    setTab("sent")
  }, [])

  const handleCancel = useCallback(
    (toolCallId: string) => {
      setSendStatusByToolCall((m) => {
        const next = { ...m }
        delete next[toolCallId]
        return next
      })
      void Promise.resolve(
        chat.addToolOutput({
          tool: "draft_email",
          toolCallId,
          output: { status: "cancelled" },
        }),
      ).catch(() => {
        // Ignore if chat was cleared before output was recorded.
      })
    },
    [chat],
  )

  function handleNewChat() {
    chatEpochRef.current += 1
    setSwitchSendNotice(false)
    chat.stopAndClear()
    setSendStatusByToolCall({})
    editedDraftsRef.current = {}
    messagesRef.current = []
    setTab("agent")
  }

  async function handleSend(
    toolCallId: string,
    draft: EmailDraft,
    cardSender: SenderSettings,
    approvalToken: string | null,
  ) {
    if (!approvalToken) {
      setSendStatusByToolCall((m) => ({
        ...m,
        [toolCallId]: {
          kind: "error",
          message:
            "This draft's approval is missing or expired. Ask the agent to draft a new email.",
        },
      }))
      return
    }

    const parsedName = senderNameSchema.safeParse({ name: cardSender.name })
    if (!parsedName.success) {
      setSendStatusByToolCall((m) => ({
        ...m,
        [toolCallId]: {
          kind: "error",
          message: parsedName.error.issues.map((i) => i.message).join("; "),
        },
      }))
      return
    }

    const payload = {
      to: draft.to,
      subject: draft.subject,
      body: draft.body,
      sender: parsedName.data,
      toolCallId,
      approvalToken,
    }

    const parsed = sendEmailRequestSchema.safeParse(payload)
    if (!parsed.success) {
      setSendStatusByToolCall((m) => ({
        ...m,
        [toolCallId]: {
          kind: "error",
          message: parsed.error.issues.map((i) => i.message).join("; "),
        },
      }))
      return
    }

    const epoch = chatEpochRef.current
    const sendStorageEmail = activeStorageEmail
    setSendStatusByToolCall((m) => ({ ...m, [toolCallId]: { kind: "sending" } }))
    try {
      const response = await fetch("/api/send-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      })
      const data = (await response.json().catch(() => ({}))) as {
        id?: unknown
        from?: unknown
        replyTo?: unknown
        error?: unknown
      }
      if (!response.ok) {
        throw new Error(
          typeof data.error === "string" ? data.error : "Failed to send email. Please try again.",
        )
      }

      if (activeStorageEmail !== sendStorageEmail) {
        setSwitchSendNotice(true)
        return
      }

      storeSender({ ...cardSender, configured: true })

      const id = typeof data.id === "string" ? data.id : "unknown"
      const from =
        typeof data.from === "string"
          ? data.from
          : fromAddressFor(
              { name: parsedName.data.name, username: usernameFromEmail(verifiedEmail) },
              fromDomain,
            )
      const replyTo = typeof data.replyTo === "string" ? data.replyTo : undefined
      const record: SentEmailRecord = {
        id,
        to: parsed.data.to,
        subject: parsed.data.subject,
        body: parsed.data.body,
        from,
        ...(replyTo ? { replyTo } : {}),
        sentAt: new Date().toISOString(),
      }
      storeSent([record, ...getClientSent()].slice(0, 50))
      setSelectedSentId(id)
      setShowCompactDetail(true)

      if (chatEpochRef.current !== epoch || activeStorageEmail !== sendStorageEmail) return

      setSendStatusByToolCall((m) => {
        const next = { ...m }
        delete next[toolCallId]
        return next
      })
      try {
        await chat.addToolOutput({
          tool: "draft_email",
          toolCallId,
          output: {
            status: "sent",
            id,
            to: parsed.data.to,
            from,
            ...(replyTo ? { replyTo } : {}),
          },
        })
      } catch {
        // Ignore if chat state changed after the email was already sent.
      }
    } catch (error) {
      if (chatEpochRef.current !== epoch || activeStorageEmail !== sendStorageEmail) return
      const message =
        error instanceof Error ? error.message : "Failed to send email. Please try again."
      if (message === EMAIL_AUTH_REQUIRED_MESSAGE) {
        sessionMutationRef.current += 1
        syncedSessionEmailRef.current = null
        setAuthStep("email")
        setAuthCode("")
        setAuthError(null)
        setCooldownUntil(0)
        setAuthState("locked")
      }
      setSendStatusByToolCall((m) => ({
        ...m,
        [toolCallId]: { kind: "error", message },
      }))
    }
  }

  const handleDeleteSent = useCallback((id: string) => {
    const next = getClientSent().filter((item) => item.id !== id)
    storeSent(next)
    setSelectedSentId((current) => (current === id ? null : current))
    setShowCompactDetail(false)
    if (next.length === 0) setConfirmClearSent(false)
  }, [])

  const handleClearSent = useCallback(() => {
    storeSent([])
    setSelectedSentId(null)
    setShowCompactDetail(false)
    setConfirmClearSent(false)
  }, [])

  const sentPanel = (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-4">
      <div className="mb-3 flex min-h-7 items-center gap-2">
        <h2 className="text-muted-foreground flex flex-1 items-center gap-2 text-sm font-medium">
          <Mail className="size-4" />
          Sent emails
        </h2>
        <Badge variant="secondary" className="tabular-nums">
          {sentEmails.length}
        </Badge>
        {sentEmails.length > 0 &&
          (confirmClearSent ? (
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirmClearSent(false)}
                className="h-7 px-2 text-xs"
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={handleClearSent}
                className="h-7 px-2 text-xs"
              >
                Clear all
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setConfirmClearSent(true)}
              aria-label="Clear all sent emails"
              className="text-muted-foreground hover:text-destructive h-7 gap-1.5 px-2 text-xs"
            >
              <Trash2 className="size-3.5" />
              Clear
            </Button>
          ))}
      </div>

      <div className="border-border flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border">
        {sentEmails.length === 0 ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <div className="flex size-12 items-center justify-center rounded-full bg-rose-500/10 text-rose-600 dark:text-rose-400">
              <Mail className="size-6" />
            </div>
            <div className="space-y-1">
              <p className="text-foreground text-sm font-semibold">No sent emails yet</p>
              <p className="text-muted-foreground max-w-[260px] text-xs leading-relaxed">
                Ask the agent to draft an email. Once you review and click Send, it will show up
                here with its ID.
              </p>
            </div>
            <div className="text-muted-foreground mt-1 flex items-center gap-1.5 text-[11px]">
              <span className="bg-muted rounded-md px-2 py-0.5 font-medium">Draft</span>
              <span>&rarr;</span>
              <span className="bg-muted rounded-md px-2 py-0.5 font-medium">Review</span>
              <span>&rarr;</span>
              <span className="rounded-md bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-600 dark:text-emerald-400">
                Sent
              </span>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {/* List rail: always shown on xl+, or on smaller viewports when not viewing detail */}
            <div
              className={`min-h-0 flex-col overflow-y-auto pb-6 xl:flex xl:w-[256px] xl:shrink-0 xl:border-r ${
                showCompactDetail ? "hidden" : "flex w-full"
              }`}
            >
              {sentEmails.map((item) => {
                const active = activeSent?.id === item.id
                return (
                  <button
                    key={`${item.id}-${item.sentAt}`}
                    type="button"
                    aria-current={active ? "true" : undefined}
                    onClick={() => {
                      setSelectedSentId(item.id)
                      setShowCompactDetail(true)
                      setTab("sent")
                    }}
                    className={`hover:bg-muted/40 focus-visible:ring-ring flex h-[72px] w-full shrink-0 cursor-pointer flex-col justify-center gap-0.5 border-b px-3.5 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset ${
                      active ? "bg-muted/60" : ""
                    }`}
                  >
                    <div className="flex w-full items-baseline gap-2">
                      <p className="text-foreground min-w-0 flex-1 truncate text-sm font-medium">
                        To: {item.to}
                      </p>
                      <span className="text-muted-foreground shrink-0 text-[10.5px] tabular-nums">
                        {formatSentDate(item.sentAt)}
                      </span>
                    </div>
                    <p className="text-muted-foreground truncate text-xs">
                      {item.subject || "(no subject)"}
                    </p>
                  </button>
                )
              })}
            </div>

            {/* Email reader */}
            <div
              className={`min-h-0 min-w-0 flex-1 flex-col overflow-hidden xl:flex ${
                showCompactDetail ? "flex" : "hidden"
              }`}
            >
              {activeSent ? (
                <SentEmailReader
                  email={activeSent}
                  onBack={() => setShowCompactDetail(false)}
                  onDelete={handleDeleteSent}
                />
              ) : null}
            </div>
          </div>
        )}
      </div>
    </section>
  )

  const agentPanel = (
    <AgentPanel
      messages={chat.messages}
      status={chat.status}
      error={chat.error}
      sendMessage={chat.sendMessage}
      stop={chat.stop}
      regenerate={chat.regenerate}
      onNewChat={handleNewChat}
      hideFooterWhileToolOutputPending
      renderToolCallOverride={(part, { isResponseActive, isLastMessage }) => {
        if (part.toolName !== "draft_email") return undefined

        if (
          (part.state === "input-streaming" || part.state === "input-available") &&
          isResponseActive
        ) {
          return (
            <div className="border-border/70 bg-muted/25 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs shadow-2xs">
              <CircleDashed className="size-3.5 animate-spin text-amber-500" />
              <span className="text-foreground font-medium">Drafting email...</span>
              <span className="bg-muted text-muted-foreground/80 rounded-md px-1.5 py-0.5 font-mono text-[10px]">
                Live
              </span>
            </div>
          )
        }

        if (part.state === "output-available") {
          const outcome = parseDraftOutcome(part.output)
          if (!outcome) return undefined
          return (
            <EmailStatusPill
              outcome={outcome}
              draft={emailDraftFromPart(part)}
              onSentClick={handleSentClick}
            />
          )
        }

        if (part.state === "input-available" || part.state === "input-streaming") {
          const draft = emailDraftFromPart(part)
          if (!draft) return undefined
          if (!isLastMessage) {
            return (
              <EmailStatusPill
                outcome={{ kind: "superseded" }}
                draft={draft}
                onSentClick={handleSentClick}
              />
            )
          }
          return (
            <SendApprovalCard
              toolCallId={part.toolCallId}
              draft={draft}
              status={sendStatusByToolCall[part.toolCallId] ?? { kind: "idle" }}
              defaultSender={sender}
              defaultEmailTo={DEFAULT_EMAIL_TO}
              fromDomain={fromDomain}
              verifiedEmail={verifiedEmail}
              approvalToken={approvalTokenFromMessages(chat.messages, part.toolCallId)}
              onDraftChange={handleDraftChange}
              onCancel={handleCancel}
              onSend={handleSend}
            />
          )
        }

        return undefined
      }}
      placeholder="Describe the email you want to draft..."
      emptyTitle="Draft an email"
      emptyHint="I'll draft the email and pause for your review. Send or cancel, and I'll continue from there."
      suggestions={EXAMPLES}
    />
  )

  return (
    <div className="flex h-screen flex-col">
      <header className="flex shrink-0 flex-col border-b px-4 py-3 lg:flex-row lg:items-center lg:gap-3 lg:px-6">
        <div className="flex items-center gap-2 text-base font-semibold tracking-tight lg:text-lg">
          <BackLink />
          <Mail className="size-4 shrink-0 lg:size-5" />
          <span>Send Email</span>
          <div className="ml-auto flex items-center gap-1 lg:hidden">
            {effectiveAuthState === "unlocked" && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => void handleSignOut()}
                aria-label="Sign out of Send Email"
                title="Sign out"
              >
                <LogOut className="size-4" />
              </Button>
            )}
            <ThemeToggle />
          </div>
        </div>
        <div className="flex items-center gap-3 lg:flex-1">
          <div className="hidden lg:ml-auto lg:flex lg:items-center lg:gap-2">
            {effectiveAuthState === "unlocked" && (
              <>
                <span
                  className="text-muted-foreground max-w-[240px] truncate text-xs"
                  title={`Reply-to: ${verifiedEmail}`}
                >
                  {verifiedEmail}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => void handleSignOut()}
                  aria-label="Sign out of Send Email"
                  title="Sign out"
                >
                  <LogOut className="size-4" />
                </Button>
              </>
            )}
            <ThemeToggle />
          </div>
        </div>
      </header>

      {switchSendNotice && (
        <div
          role="status"
          className="flex shrink-0 items-start gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs"
        >
          <MailCheck className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <p className="flex-1 leading-relaxed text-amber-900 dark:text-amber-100">
            The email finished sending right as the account changed. It was sent, but its record
            wasn&apos;t saved here — check the previous account&apos;s Sent history and avoid
            sending it again.
          </p>
          <button
            type="button"
            onClick={() => setSwitchSendNotice(false)}
            aria-label="Dismiss notice"
            className="focus-visible:ring-ring rounded-sm p-0.5 text-amber-700 hover:text-amber-900 focus-visible:ring-2 focus-visible:outline-none dark:text-amber-300 dark:hover:text-amber-100"
          >
            <X className="size-4" />
          </button>
        </div>
      )}

      {effectiveAuthState === "loading" ? (
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <Loader2 className="text-muted-foreground size-5 animate-spin" />
        </div>
      ) : effectiveAuthState === "locked" ? (
        <EmailAuthGate
          step={authStep}
          configured={authConfigured}
          email={authEmail}
          code={authCode}
          error={authError}
          submitting={authSubmitting}
          cooldownSeconds={cooldownSeconds}
          onEmailChange={setAuthEmail}
          onCodeChange={setAuthCode}
          onRequestCode={handleRequestCode}
          onResend={() => void requestOtp(authEmail.trim())}
          onVerifyCode={handleVerifyCode}
          onStartOver={handleStartOver}
        />
      ) : (
        <>
          <div className="flex min-h-0 flex-1 flex-col lg:hidden">
            <div role="tablist" aria-label="Send email panels" className="flex shrink-0 border-b">
              {(
                [
                  ["sent", "Sent", Mail],
                  ["agent", "Agent", Bot],
                ] as const
              ).map(([id, label, Icon]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  id={`send-email-tab-${id}`}
                  aria-selected={tab === id}
                  aria-controls={`send-email-panel-${id}`}
                  tabIndex={tab === id ? 0 : -1}
                  onClick={() => setTab(id)}
                  onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
                    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
                    event.preventDefault()
                    setTab(id === "sent" ? "agent" : "sent")
                  }}
                  className={`focus-visible:ring-ring flex flex-1 cursor-pointer items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium transition-colors focus-visible:z-10 focus-visible:ring-2 focus-visible:outline-none ${
                    tab === id
                      ? "bg-muted text-foreground"
                      : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                  }`}
                >
                  <Icon className="size-4" />
                  {label}
                  {id === "sent" && sentEmails.length > 0 && (
                    <Badge variant="secondary" className="px-1.5 py-0 text-[10px] tabular-nums">
                      {sentEmails.length}
                    </Badge>
                  )}
                </button>
              ))}
            </div>
            <div
              role="tabpanel"
              id={`send-email-panel-${tab}`}
              aria-labelledby={`send-email-tab-${tab}`}
              className={
                tab === "sent"
                  ? "flex min-h-0 flex-1 flex-col overflow-hidden"
                  : "min-h-0 flex-1 overflow-hidden p-3 sm:p-4"
              }
            >
              {tab === "sent" ? sentPanel : agentPanel}
            </div>
          </div>

          <main className="hidden min-h-0 flex-1 gap-0 overflow-hidden lg:flex">
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-r">
              {sentPanel}
            </div>
            <section className="flex min-h-0 w-[460px] shrink-0 flex-col overflow-hidden p-4 xl:w-[500px]">
              {agentPanel}
            </section>
          </main>
        </>
      )}
    </div>
  )
}

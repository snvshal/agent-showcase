# agent-showcase

A collection of AI agent demonstrations built with [Next.js](https://nextjs.org), the [Vercel AI SDK](https://ai-sdk.dev), [shadcn/ui](https://ui.shadcn.com), and [Bun](https://bun.sh).

Each showcase features a different agent use case with real tool calling, streaming responses, and a polished UI.

## Showcases

The home page (`/`) is a hub that lists every showcase as a card. Each agent has its own page:

- **`/financial`** — Financial Transactions Agent
- **`/pdf`** — PDF Generator Agent
- **`/design`** — Design Generator Agent
- **`/search`** — Web Search Agent
- **`/webpage`** — Webpage Builder Agent
- **`/send-email`** — Send Email Agent

### Financial Transactions Agent

A read-only financial data analyst agent. Browse income/expense transactions in a sortable table and ask natural-language questions about the data.

- **Tool**: Single `search_transactions` tool with parameterized filters (type, category, department, amount range, date range, group-by, sort)
- **Data**: 80+ seeded transactions stored as JSON, auto-seeded on first access
- **UI**: Side-by-side layout (data table + agent chat), responsive tabs on mobile
- **Features**: Streaming responses, visible tool calls with reasoning, shimmer loading status

### PDF Generator Agent

Ask for any document — a resume, report, contract, or letter — and the agent drafts the content and renders it into a downloadable PDF file.

- **Tool**: Single `generate_pdf` tool taking a structured document spec (title, author, sections with paragraphs, bullets, and tables)
- **Rendering**: `@react-pdf/renderer` renders the spec to a styled A4 PDF, returned as base64 in the tool result and shown/downloaded in the browser via an in-memory blob URL — nothing is written to disk
- **UI**: Dedicated `/pdf` showcase with example prompts and a custom tool-call renderer showing a Download card when the PDF is ready
- **Features**: Streaming responses, visible tool calls, scoped document-writing persona

### Design Generator Agent

Ask for any graphic — a social media post, banner, flyer, or quote card — and the agent plans the layout, palette, and typography, then renders a downloadable vector image.

- **Tool**: Single `generate_design` tool taking a structured design spec (canvas size, solid or gradient background, title/subtitle/footer text layers, decorative shapes)
- **Rendering**: A server-side SVG renderer builds a sanitized, responsive vector graphic from the spec, returned in the tool result and rendered in-memory as a data URL (no image-gen API required, nothing written to disk)
- **UI**: Dedicated `/design` showcase with example prompts and a preview pane showing the latest design with Download/Open buttons
- **Features**: Streaming responses, visible tool calls, scoped graphic-design persona

### Web Search Agent

Ask anything — news, specs, prices, comparisons — and the agent searches the live web and answers with cited sources.

- **Tool**: Single `search_web` tool backed by the [Exa](https://exa.ai) API, taking a query plus optional result count and depth
- **Data**: Results are cached in-memory for 5 minutes to avoid duplicate calls; results carry title, URL, and a snippet built from Exa highlights
- **UI**: Dedicated `/search` showcase (two-pane layout with sources panel and agent chat) featuring inline `[n]` citation links with hover popovers and a sources sidebar
- **Features**: Streaming responses, visible tool calls, scoped research persona that refuses to answer from memory alone

### Webpage Builder Agent

Create and revise single-file web pages from a prompt. The current editor source is included with chat requests so revisions reflect manual edits.

- **Tool**: Single `generate_webpage` tool returning a complete HTML document with embedded CSS
- **Rendering**: Generated HTML is sanitized and previewed in an isolated iframe; manually added JavaScript can run in the preview, but the iframe has no same-origin access. Pages are downloaded explicitly, while version snapshots are stored locally in browser IndexedDB
- **UI**: Dedicated `/webpage` workspace with a syntax-highlighted source editor, a Preview/Code toggle, manual Save button, AI-generated version notes based on HTML diffs, local history for the latest 10 snapshots with code comparison, click-to-rename filename, and a download action
- **Features**: Streaming responses, visible tool calls, external links that open safely in a new tab, internal hash links that work in the preview, and a generated-page policy that rejects scripts, inline event handlers, and embedded frames

### Send Email Agent

Describe an email and the agent drafts it; a human-in-the-loop approval card appears in chat before anything is sent.

- **Tool**: Single `draft_email` tool taking `to`, `subject`, and `body` (plain text)
- **Delivery**: The approval card's **Send email** action posts to `/api/send-email`, which sends with the official [`resend`](https://resend.com) package using `RESEND_API_KEY`. The server builds `from` as `"<Name>" <username.agent@<RESEND_FROM_DOMAIN>>` and always sets `replyTo` to the OTP-verified email address (no no-reply option)
- **UI**: Two-panel `/send-email` workspace: left shows sent emails (selectable, with Resend ID/details); right is the agent chat. When a draft is ready, chat shows an approval card with an editable display name and Send/Cancel actions
- **Features**: Streaming responses, visible tool calls, scoped drafting persona that never sends email itself, display name and sent history saved locally per verified account
- **Email OTP sign-in**: `/send-email` asks for your email and a 6-digit one-time code sent from `agents@<RESEND_FROM_DOMAIN>` (default `agents@mail.snvshal.in`, expires in 5 minutes). Verifying sets a signed 7-day httpOnly session cookie; both `/api/agent` (send-email) and `/api/send-email` fail closed without it. `/api/agent` then issues a short-lived, signed single-use approval token for each `draft_email` tool call bound to that session, and `/api/send-email` rejects cross-origin requests, missing/invalid/replayed approvals, and excessive send attempts (in-memory rate limits: 5 code requests per email and 10 sends per 10 minutes, 60s resend cooldown, 5 wrong-code attempts). Set `SEND_EMAIL_ALLOWED_USERS` to restrict sign-in to specific emails. OTP/approval/rate-limit state is in-memory per process, so move it to a shared store if running multiple instances.

## Tech Stack

| Tool                                           | Purpose                   |
| ---------------------------------------------- | ------------------------- |
| [Bun](https://bun.sh)                          | Runtime & package manager |
| [Next.js 16](https://nextjs.org)               | React framework           |
| [Vercel AI SDK](https://ai-sdk.dev)            | Agent runtime & streaming |
| [shadcn/ui](https://ui.shadcn.com) (base-nova) | UI components             |
| [Tailwind CSS v4](https://tailwindcss.com)     | Styling                   |
| [lucide-react](https://lucide.dev)             | Icons                     |

## Getting Started

```bash
bun install
bun dev
```

Open [http://localhost:3000](http://localhost:3000).

## Configuration

Copy `.env.example` to `.env.local` and add your API keys:

| Variable                       | Purpose                                                                                    |
| ------------------------------ | ------------------------------------------------------------------------------------------ |
| `GROQ_API_KEY`                 | Groq API key (primary GPT model; fallback for the code model)                              |
| `OPENROUTER_API_KEY`           | OpenRouter API key (GPT fallback and primary code model)                                   |
| `EXA_API_KEY`                  | Exa key for the Web Search agent                                                           |
| `RESEND_API_KEY`               | Resend API key for the Send Email agent (also sends OTP codes)                             |
| `SEND_EMAIL_SECRET`            | HMAC secret for session/approval tokens (defaults to `RESEND_API_KEY`)                     |
| `SEND_EMAIL_ALLOWED_USERS`     | Optional comma-separated allowlist of emails that can sign in (blank = any email with OTP) |
| `RESEND_FROM_DOMAIN`           | Domain for per-user `from` addresses and `agents@` OTP sender (default `mail.snvshal.in`)  |
| `NEXT_PUBLIC_DEFAULT_EMAIL_TO` | Default recipient prefilled in the send approval card (default `recipient@example.com`)    |
| `APP_URL`                      | Public app origin for the `/send-email` attribution link in sent emails (optional)         |

GPT-backed agents use Groq's `openai/gpt-oss-20b` model by default and automatically fall back to OpenRouter if the request fails. The code agents use OpenRouter's DeepSeek model by default and fall back to Groq's GPT model.

For the Send Email agent, verify your sending domain in Resend and set `RESEND_FROM_DOMAIN` (defaults to `mail.snvshal.in`); OTP codes are sent from `agents@<RESEND_FROM_DOMAIN>`. Optionally set `SEND_EMAIL_ALLOWED_USERS` to restrict who can sign in. After email verification, the display name is editable (auto-filled from the email username on first sign-in) and the sender username is derived from that verified email as `<username>.agent@<RESEND_FROM_DOMAIN>`; reply-to is always the verified email, and a small attribution footer is appended server-side. When `APP_URL` is set to the public app origin, the footer links the "Send Email agent" text to `/send-email` (and includes the bare URL in the plain-text part); otherwise the footer has no link. Display name and sent history are stored locally per verified account and cleared from view on sign-out.

## Adding a Showcase

Each showcase lives in its own directory under `app/` with corresponding agent tools under `agent/`. See the Financial Transactions showcase as a reference pattern.

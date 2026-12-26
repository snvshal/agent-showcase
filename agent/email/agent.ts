import { Agent } from "@/agent/core/Agent"
import { generalModel } from "@/agent/core/models"
import { EMAIL_SYSTEM_PROMPT } from "./persona"
import { draft_email_tool } from "./tools"

export const emailAgent = new Agent({
  name: "send-email",
  description: "Drafts emails for review and sends them via Resend",
  model: generalModel,
  system: EMAIL_SYSTEM_PROMPT,
  tools: { draft_email: draft_email_tool },
  maxSteps: 5,
  providerOptions: {
    groq: {
      reasoningEffort: "medium",
    },
  },
})

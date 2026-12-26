import { dynamicTool } from "ai"
import { emailDraftSchema } from "@/lib/email"

export const draft_email_tool = dynamicTool({
  description:
    "Propose an email draft for the user to review, edit, send, or cancel. Execution pauses until the user clicks Send or Cancel and returns the user's action result ({ status: 'sent', id, to, from, replyTo? } or { status: 'cancelled' }). Only call again when the user explicitly asks to draft or revise an email.",
  inputSchema: emailDraftSchema,
})

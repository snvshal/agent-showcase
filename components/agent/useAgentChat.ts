"use client"

import { useCallback, useEffect, useRef } from "react"
import { useChat } from "@ai-sdk/react"
import {
  DefaultChatTransport,
  isDynamicToolUIPart,
  type UIDataTypes,
  type UIMessage,
  type UIMessagePart,
  type UITools,
} from "ai"
import { finalizeAbortedParts } from "@/components/agent/finalizeAbortedParts"

export type AgentKey = "financial" | "pdf" | "design" | "search" | "webpage" | "send-email"

type AbortIntent = "stop" | "clear"

function shouldResumeEmailToolCall({ messages }: { messages: UIMessage[] }): boolean {
  const last = messages[messages.length - 1]
  if (!last || last.role !== "assistant") return false

  const lastStepStart = last.parts.reduce(
    (idx, part, current) => (part.type === "step-start" ? current : idx),
    -1,
  )
  const lastStepTools = last.parts
    .slice(lastStepStart + 1)
    .filter(
      (part): part is UIMessagePart<UIDataTypes, UITools> & { type: "dynamic-tool" } =>
        isDynamicToolUIPart(part) && part.toolName === "draft_email",
    )

  if (lastStepTools.length === 0) return false

  return lastStepTools.every((part) => {
    if (part.state !== "output-available") return false
    const status =
      part.output && typeof part.output === "object" && "status" in part.output
        ? (part.output as { status?: unknown }).status
        : undefined
    return status === "sent" || status === "cancelled"
  })
}

export function useAgentChat(
  agent: AgentKey,
  getCurrentHtml?: () => string,
  getCurrentDraft?: () => string,
) {
  const chatRef = useRef<ReturnType<typeof useChat> | null>(null)
  const abortIntentRef = useRef<AbortIntent | null>(null)

  const chat = useChat({
    transport: new DefaultChatTransport({
      api: "/api/agent",
      body: { agent },
      prepareSendMessagesRequest: ({ body, messages, id, trigger, messageId }) => ({
        body: {
          ...body,
          id,
          messages,
          trigger,
          messageId,
          ...(agent === "webpage" && getCurrentHtml ? { currentHtml: getCurrentHtml() } : {}),
          ...(agent === "send-email" && getCurrentDraft ? { currentDraft: getCurrentDraft() } : {}),
        },
      }),
    }),
    ...(agent === "send-email" ? { sendAutomaticallyWhen: shouldResumeEmailToolCall } : {}),
    onFinish: ({ isAbort, messages }) => {
      const abortIntent = abortIntentRef.current
      abortIntentRef.current = null

      if (isAbort && abortIntent === "stop") {
        chatRef.current?.setMessages(finalizeAbortedParts(messages))
      }
    },
  })

  useEffect(() => {
    chatRef.current = chat
  }, [chat])

  const stop = useCallback(() => {
    const activeChat = chatRef.current
    if (!activeChat) return

    if (activeChat.status === "submitted" || activeChat.status === "streaming") {
      abortIntentRef.current = "stop"
    }
    void activeChat.stop()
  }, [])

  const stopAndClear = useCallback(() => {
    const activeChat = chatRef.current
    if (!activeChat) return

    if (activeChat.status === "submitted" || activeChat.status === "streaming") {
      abortIntentRef.current = "clear"
    } else {
      abortIntentRef.current = null
    }
    void activeChat.stop()
    activeChat.setMessages([])
    activeChat.clearError()
  }, [])

  return { ...chat, stop, stopAndClear }
}

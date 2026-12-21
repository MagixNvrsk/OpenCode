export function extractSessionAssistantText(messages: readonly unknown[], after?: number): string {
  const assistant = messages.flatMap((message, index) => {
    if (!message || typeof message !== "object") return []
    const item = message as {
      type?: unknown
      time?: { created?: unknown }
      content?: unknown
    }
    if (item.type !== "assistant" || !Array.isArray(item.content)) return []
    const created = item.time?.created
    if (after !== undefined && (typeof created !== "number" || created < after)) return []
    const text = item.content
      .filter((part): part is { type: string; text: string } =>
        !!part &&
        typeof part === "object" &&
        (part as { type?: unknown }).type === "text" &&
        typeof (part as { text?: unknown }).text === "string",
      )
      .map((part) => part.text)
      .join("\n\n")
      .trim()
    return text ? [{ created: typeof created === "number" ? created : index, index, text }] : []
  })
  return assistant
    .sort((left, right) => left.created - right.created || left.index - right.index)
    .map((item) => item.text)
    .join("\n\n")
}


/**
 * Returns the latest text-bearing assistant message from a terminal session.
 * Unlike extractSessionAssistantText, this deliberately excludes earlier
 * assistant turns so strict machine-readable decisions can be replayed.
 */
export function extractLatestSessionAssistantText(messages: readonly unknown[]): string {
  const assistant = messages.flatMap((message, index) => {
    if (!message || typeof message !== "object") return []
    const item = message as { type?: unknown; time?: { created?: unknown }; content?: unknown }
    if (item.type !== "assistant" || !Array.isArray(item.content)) return []
    const text = item.content
      .filter((part): part is { type: string; text: string } =>
        !!part &&
        typeof part === "object" &&
        (part as { type?: unknown }).type === "text" &&
        typeof (part as { text?: unknown }).text === "string",
      )
      .map((part) => part.text)
      .join("\\n\\n")
      .trim()
    if (!text) return []
    const created = item.time?.created
    return [{ created: typeof created === "number" ? created : index, index, text }]
  })
  assistant.sort((left, right) => left.created - right.created || left.index - right.index)
  return assistant.at(-1)?.text ?? ""
}

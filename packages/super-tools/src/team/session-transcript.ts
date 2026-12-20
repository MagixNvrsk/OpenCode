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

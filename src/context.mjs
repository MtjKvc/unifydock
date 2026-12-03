const MAX_HISTORY = 64_000;
const MAX_REFERENCE = 12_000;

export function referenceFor(chat) {
  const lines = [];
  let remaining = MAX_REFERENCE;
  for (const message of chat.messages.toReversed()) {
    if (!remaining) break;
    const line = `${message.role}: ${message.text}`.slice(0, remaining);
    if (!line) continue;
    lines.push(line);
    remaining = Math.max(0, remaining - line.length - 1);
  }
  return { kind: 'chat', id: chat.id, label: chat.title, excerpt: lines.reverse().join('\n') };
}

export function textWithReferences(message) {
  if (!message.references?.length) return message.text;
  const quoted = message.references.map(({ kind, label, excerpt }) => ({
    source: kind === 'file' ? 'file' : 'conversation', label, excerpt,
  }));
  return `${message.text}\n\nReference material supplied by the user (JSON):\n${JSON.stringify(quoted)}`;
}

export function providerHistory(messages) {
  let remaining = MAX_HISTORY;
  const result = [];
  for (const message of messages.toReversed()) {
    if (message.role === 'assistant' && message.status) continue;
    const content = textWithReferences(message);
    if (result.length && content.length > remaining) break;
    result.push({ role: message.role, content });
    remaining -= content.length;
  }
  while (result.at(-1)?.role === 'assistant') result.pop();
  return result.reverse();
}

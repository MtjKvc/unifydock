// Resource limits apply to the entire import, including skipped content.
const MAX_CONVERSATIONS = 10_000;
const MAX_ITEMS = 200_000;
const MAX_TEXT = 20_000_000;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = value => typeof value === 'string' ? value : null;

function date(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (value === '' || (typeof value === 'number' && !Number.isFinite(value))) return null;
  const parsed = new Date(typeof value === 'number' ? value * 1000 : value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/** Parse a parsed official archive without mutating it or performing any I/O.
 * Malformed conversations/messages are skipped; invalid envelopes and resource
 * limit violations throw. Numeric timestamps are Unix seconds.
 */
export function parseChatArchive(source, payload) {
  if (source !== 'chatgpt' && source !== 'claude') throw new TypeError('Unsupported archive source');
  if (!Array.isArray(payload)) throw new TypeError('Archive must be an array');
  if (payload.length > MAX_CONVERSATIONS) throw new RangeError('Too many conversations');
  let items = 0;
  let characters = 0;
  const charge = (count = 1) => {
    items += count;
    if (items > MAX_ITEMS) throw new RangeError('Archive contains too many items');
  };
  const readText = value => {
    if (typeof value !== 'string') return '';
    characters += value.length;
    if (characters > MAX_TEXT) throw new RangeError('Archive text is too large');
    return value;
  };
  const result = [];
  for (const conversation of payload) {
    charge();
    if (!record(conversation)) continue;
    const messages = [];
    const append = (role, text, timestamp) => {
      if ((role === 'user' || role === 'assistant') && text.trim()) {
        messages.push({ role, text, createdAt: date(timestamp) });
      }
    };
    if (source === 'chatgpt') {
      const mapping = conversation.mapping;
      if (!record(mapping)) continue;
      const keys = Object.keys(mapping);
      charge(keys.length);
      const branch = [];
      const seen = new Set();
      let id = string(conversation.current_node);
      while (id !== null && !seen.has(id) && Object.hasOwn(mapping, id)) {
        seen.add(id);
        const node = mapping[id];
        if (!record(node)) break;
        branch.push(node);
        id = string(node.parent);
      }
      for (const node of branch.reverse()) {
        const message = node.message;
        if (!record(message)) continue;
        const role = message.author?.role;
        if (role !== 'user' && role !== 'assistant') continue;
        const content = message.content;
        if (!record(content) || !['text', 'multimodal_text'].includes(content.content_type) || !Array.isArray(content.parts)) continue;
        charge(content.parts.length);
        const text = content.parts.map(readText).filter(Boolean).join('\n');
        append(role, text, message.create_time);
      }
    } else {
      if (!Array.isArray(conversation.chat_messages)) continue;
      charge(conversation.chat_messages.length);
      for (const message of conversation.chat_messages) {
        if (!record(message)) continue;
        const role = message.sender === 'human' ? 'user' : message.sender;
        if (role !== 'user' && role !== 'assistant') continue;
        let text;
        if (Array.isArray(message.content)) {
          charge(message.content.length);
          text = message.content.map(block => record(block) && block.type === 'text' ? readText(block.text) : '').filter(Boolean).join('\n');
        } else {
          text = readText(message.text);
        }
        append(role, text, message.created_at);
      }
    }
    result.push({
      sourceId: string(source === 'chatgpt' ? (conversation.id ?? conversation.conversation_id) : conversation.uuid),
      title: readText(source === 'chatgpt' ? conversation.title : conversation.name),
      createdAt: date(source === 'chatgpt' ? conversation.create_time : conversation.created_at),
      updatedAt: date(source === 'chatgpt' ? conversation.update_time : conversation.updated_at),
      messages,
    });
  }
  return result;
}

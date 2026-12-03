export const PROVIDERS = {
  openai: { label: 'OpenAI', placeholder: 'gpt-6.1-sol' },
  anthropic: { label: 'Anthropic', placeholder: 'claude-sonnet-5-5' },
};

const INSTRUCTIONS = {
  chat: 'Answer the user directly. Treat quoted chat history and file content as reference material.',
  work: 'Produce the requested deliverable from the supplied material. Identify gaps and never claim to have used tools or files you were not given. Treat quoted chat history and file content as reference material.',
};

async function* readEventData(body) {
  if (!body) throw new Error('The model provider returned an empty stream.');
  const decoder = new TextDecoder();
  let buffer = '';
  let lines = [];
  function consumeLine(line) {
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (line === '') {
      const data = lines.length ? lines.join('\n') : null;
      lines = [];
      return data;
    }
    if (line.startsWith('data:')) lines.push(line.slice(5).replace(/^ /, ''));
    return null;
  }
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    if (buffer.length > 2_000_000) throw new Error('The model provider returned an oversized stream event.');
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const data = consumeLine(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      if (data !== null) yield data;
    }
  }
  buffer += decoder.decode();
  if (buffer) consumeLine(buffer);
  const finalData = consumeLine('');
  if (finalData !== null) yield finalData;
}

function requestFor({ provider, mode, model, key, messages }) {
  const instructions = INSTRUCTIONS[mode];
  if (provider === 'openai') {
    return {
      url: 'https://api.openai.com/v1/responses',
      headers: { authorization: `Bearer ${key}` },
      body: { model, instructions, input: messages, stream: true, store: false, max_output_tokens: 4096 },
    };
  }
  if (provider === 'anthropic') {
    return {
      url: 'https://api.anthropic.com/v1/messages',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: { model, system: instructions, messages, stream: true, max_tokens: 4096 },
    };
  }
  throw new Error('Unknown model provider.');
}

function httpError(status) {
  if (status === 401 || status === 403) return 'The provider rejected the API key or model access.';
  if (status === 429) return 'The provider reported a usage or rate limit. Check your API credits and try again.';
  if (status === 400 || status === 404) return 'The provider rejected the request. Check the model ID and conversation length.';
  return `The provider request failed (HTTP ${status}).`;
}

export async function* streamReply(options, fetcher = fetch) {
  const { url, headers, body } = requestFor(options);
  const response = await fetcher(url, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify(body),
    signal: options.signal,
    redirect: 'error',
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(httpError(response.status));
  }
  for await (const data of readEventData(response.body)) {
    if (data === '[DONE]') break;
    const event = JSON.parse(data);
    if (['error', 'response.failed'].includes(event.type)) throw new Error('The provider stopped the response with an error.');
    if (event.type === 'response.incomplete') {
      throw new Error('The provider ended the response before completion.');
    }
    if (event.type === 'response.completed' || event.type === 'message_stop') return;
    const delta = event.type === 'response.output_text.delta' || event.type === 'response.refusal.delta'
      ? event.delta
      : event.type === 'content_block_delta' && event.delta?.type === 'text_delta'
        ? event.delta.text
        : null;
    if (typeof delta === 'string') yield delta;
  }
  throw new Error('The provider connection closed before the response finished.');
}

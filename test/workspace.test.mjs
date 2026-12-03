import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStore } from '../src/store.mjs';
import { providerHistory, referenceFor } from '../src/context.mjs';
import { streamReply } from '../src/providers.mjs';

test('importing twice preserves one copy and chat references survive in history', t => {
  const store = createStore(':memory:');
  t.after(() => store.close());
  const archive = [{
    sourceId: 'original-1', title: 'Release notes',
    messages: [{ role: 'user', text: 'Keep releases readable.' }],
  }];
  assert.deepEqual(store.importArchive('chatgpt', archive), { imported: 1, skipped: 0 });
  assert.deepEqual(store.importArchive('chatgpt', archive), { imported: 0, skipped: 1 });
  const [imported] = store.list('readable');
  const work = store.create('work');
  store.addUserTurn(work.id, {
    text: 'Draft a changelog', provider: 'anthropic', model: 'claude-test', directory: null,
    references: [referenceFor(store.get(imported.id))],
  });
  const [turn] = providerHistory(store.get(work.id).messages);
  assert.match(turn.content, /Keep releases readable/);
  assert.equal(store.get(work.id).messages[0].references[0].id, imported.id);
});

test('repeated T3 refreshes preserve one reply per run', t => {
  const store = createStore(':memory:');
  t.after(() => store.close());
  const chat = store.create('code');
  store.bindThread(chat.id, 'mcp:mock');
  const replies = new Map([['run-1', 'Tests passed.']]);
  store.addT3Replies(chat.id, replies);
  store.addT3Replies(chat.id, replies);
  assert.equal(store.get(chat.id).t3_thread_id, 'mcp:mock');
  assert.equal(store.get(chat.id).messages.length, 1);
});

for (const provider of ['openai', 'anthropic']) {
  test(`${provider} streams text and receives the same conversation context`, async () => {
    const messages = [{ role: 'user', content: 'Context from the previous model' }];
    const events = provider === 'openai'
      ? [{ type: 'response.output_text.delta', delta: 'Hello' }, { type: 'response.completed' }]
      : [{ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello' } }, { type: 'message_stop' }];
    const data = events.map(event => `data: ${JSON.stringify(event)}\r\n\r\n`).join('');
    const request = async (url, options) => {
      const body = JSON.parse(options.body);
      assert.deepEqual(body.input ?? body.messages, messages);
      assert.equal(options.redirect, 'error');
      assert.match(url, /^https:\/\/api\.(openai|anthropic)\.com\//u);
      return new Response(data);
    };
    const chunks = [];
    for await (const text of streamReply({ provider, mode: 'chat', model: 'test', key: 'test', messages }, request)) {
      chunks.push(text);
    }
    assert.deepEqual(chunks, ['Hello']);
  });
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseChatArchive } from '../src/imports.mjs';

const node = (parent, role, parts, create_time = 1) => ({ parent, message: { author: { role }, content: { content_type: 'text', parts }, create_time } });

test('ChatGPT follows selected ancestry in chronological order and preserves text', () => {
  const input = [{ id: 'c', title: 'Title', create_time: 0, update_time: 2, current_node: 'answer', mapping: {
    answer: node('question', 'assistant', ['Hello', { image: 'ignored' }, 'world']),
    unused: node('question', 'assistant', ['Other branch']),
    question: node('system', 'user', ['Question']),
    system: node(null, 'system', ['Instructions']),
  } }];
  const before = structuredClone(input);
  assert.deepEqual(parseChatArchive('chatgpt', input), [{ sourceId: 'c', title: 'Title', createdAt: '1970-01-01T00:00:00.000Z', updatedAt: '1970-01-01T00:00:02.000Z', messages: [
    { role: 'user', text: 'Question', createdAt: '1970-01-01T00:00:01.000Z' },
    { role: 'assistant', text: 'Hello\nworld', createdAt: '1970-01-01T00:00:01.000Z' },
  ] }]);
  assert.deepEqual(input, before);
});

test('ChatGPT tolerates cycles, missing parents and missing current nodes', () => {
  const base = { current_node: 'a', mapping: { a: node('b', 'user', ['A']), b: node('a', 'assistant', ['B']) } };
  assert.deepEqual(parseChatArchive('chatgpt', [base])[0].messages.map(m => m.text), ['B', 'A']);
  base.mapping.a.parent = 'absent';
  assert.equal(parseChatArchive('chatgpt', [base])[0].messages.length, 1);
  base.current_node = 'absent';
  assert.deepEqual(parseChatArchive('chatgpt', [base])[0].messages, []);
});

test('ChatGPT skips empty, nontext and nonhuman messages', () => {
  const mapping = { a: node(null, 'tool', ['tool']), b: node('a', 'user', ['  ']), c: node('b', 'assistant', ['image']) };
  mapping.c.message.content.content_type = 'image';
  assert.deepEqual(parseChatArchive('chatgpt', [{ mapping, current_node: 'c' }])[0].messages, []);
});

test('Claude prefers content blocks, supports legacy text and normalizes dates', () => {
  const [conversation] = parseChatArchive('claude', [{ uuid: 'uuid', name: 'Claude', created_at: '2024-01-01T01:00:00+01:00', updated_at: 'invalid', chat_messages: [
    { sender: 'human', text: 'legacy', created_at: 'invalid' },
    { sender: 'assistant', text: 'stale', content: [{ type: 'text', text: 'One' }, { type: 'image', text: 'ignore' }, { type: 'text', text: 'Two' }] },
    { sender: 'assistant', text: 'stale', content: [] },
    { sender: 'system', text: 'ignore' }, null,
  ] }]);
  assert.equal(conversation.sourceId, 'uuid');
  assert.equal(conversation.createdAt, '2024-01-01T00:00:00.000Z');
  assert.equal(conversation.updatedAt, null);
  assert.deepEqual(conversation.messages, [{ role: 'user', text: 'legacy', createdAt: null }, { role: 'assistant', text: 'One\nTwo', createdAt: null }]);
});

test('validates envelopes and tolerates malformed records', () => {
  for (const payload of [null, {}, '[]', 1]) assert.throws(() => parseChatArchive('claude', payload), TypeError);
  assert.throws(() => parseChatArchive('other', []), TypeError);
  assert.deepEqual(parseChatArchive('chatgpt', [null, [], {}, { mapping: null }]), []);
  const [result] = parseChatArchive('claude', [{ chat_messages: [], created_at: true, updated_at: 1e100 }]);
  assert.deepEqual(result, { sourceId: null, title: '', createdAt: null, updatedAt: null, messages: [] });
});

test('bounds conversation count, item work and text size', () => {
  assert.throws(() => parseChatArchive('claude', Array(10_001)), RangeError);
  assert.throws(() => parseChatArchive('claude', [{ chat_messages: Array(200_001) }]), RangeError);
  assert.throws(() => parseChatArchive('claude', [{ chat_messages: [{ sender: 'human', text: 'x'.repeat(20_000_001) }] }]), RangeError);
});

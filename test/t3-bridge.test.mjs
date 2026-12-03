import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createT3Bridge } from '../src/t3-bridge.mjs';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'unifydock-workspace-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'fake-cli.mjs');
  await writeFile(path, `
    const [, , command, subcommand, ...args] = process.argv;
    if (command === 'project') {
      console.error('ProjectAlreadyExistsError: An active project already exists.');
      process.exitCode = 1;
    } else if (command === 'thread' && subcommand === 'show') {
      console.log(JSON.stringify({ thread: { status: 'completed' }, messages: [] }));
    } else if (command === '--version') {
      console.log('t3 v1.2.3');
    } else {
      let input = '';
      process.stdin.setEncoding('utf8');
      for await (const chunk of process.stdin) input += chunk;
      if (input === 'literal $() & symbols' && args.includes('--model')) {
        console.log(JSON.stringify({ threadId: 'mcp:mock' }));
      } else {
        console.log(JSON.stringify({ runId: 'run:mock' }));
      }
    }
  `);
  return { directory, bridge: createT3Bridge({ executable: process.execPath, argvPrefix: [path] }) };
}

test('T3 registration is idempotent and explicit tasks use stdin, paired models, and thread IDs', async t => {
  const { directory, bridge } = await fixture(t);
  assert.equal(await bridge.version(), 't3 v1.2.3');
  await bridge.registerProject(directory);
  const prompt = 'literal $() & symbols';
  await assert.rejects(bridge.startThread({ directory, prompt, provider: 'codex' }), /both/);
  const { threadId } = await bridge.startThread({ directory, prompt, provider: 'codex', model: 'gpt-test' });
  assert.equal(threadId, 'mcp:mock');
  assert.equal((await bridge.followUp(threadId, 'next message')).runId, 'run:mock');
  assert.equal((await bridge.showThread(threadId)).thread.status, 'completed');
  await assert.rejects(bridge.showThread('--help'), /Invalid/);
});

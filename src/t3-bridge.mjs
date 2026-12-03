import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

const MAX_CLI_OUTPUT = 512 * 1024;

function defaultExecutable() {
  const name = process.platform === 'win32' ? 't3.exe' : 't3';
  return [join(homedir(), '.local', 'bin', name), join(homedir(), '.t3', 'bin', name)]
    .find(candidate => existsSync(candidate)) ?? name;
}

function validId(value) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9:._%/-]{0,255}$/iu.test(value);
}

async function directoryPath(directory) {
  if (typeof directory !== 'string' || !isAbsolute(directory) || directory.includes('\0')) {
    throw new Error('Choose an absolute local project folder.');
  }
  const folder = resolve(directory);
  if (!(await stat(folder, { throwIfNoEntry: false }))?.isDirectory()) {
    throw new Error('The selected project folder is unavailable.');
  }
  return folder;
}

// Integrates with the installed T3 Code control plane through its CLI.
export function createT3Bridge({ executable = defaultExecutable(), argvPrefix = [], timeoutMs = 10_000 } = {}) {
  function run(args, input = '') {
    return new Promise((resolveOutput, reject) => {
      let stdinError;
      const subprocess = execFile(executable, [...argvPrefix, ...args], {
        shell: false, windowsHide: true, timeout: timeoutMs, killSignal: 'SIGKILL',
        encoding: 'utf8', maxBuffer: MAX_CLI_OUTPUT,
      }, (error, stdout, stderr) => {
        if (error) {
          if (error.code === 'ENOENT') {
            reject(Object.assign(new Error('The T3 Code CLI was not found.'), { code: 'MISSING_BINARY' }));
            return;
          }
          if (error.killed) {
            reject(new Error('T3 Code did not respond in time. Check its thread list before retrying.'));
            return;
          }
          const detail = `${stderr}\n${stdout}`.match(/ProjectAlreadyExistsError: [^\r\n]+/u)?.[0]
            ?? `${stderr}\n${stdout}`.trim().split(/\r?\n/u)[0];
          reject(new Error(detail?.slice(0, 360) || 'The T3 Code command failed.'));
          return;
        }
        if (stdinError) {
          reject(new Error('T3 Code stopped reading the prompt. Check the thread before retrying.'));
          return;
        }
        resolveOutput(stdout.trim());
      });
      subprocess.stdin.on('error', error => { stdinError = error; });
      subprocess.stdin.end(input, 'utf8');
    });
  }

  async function json(args, input) {
    const output = await run(args, input);
    try {
      return JSON.parse(output);
    } catch {
      throw new Error('T3 Code returned an unreadable response.');
    }
  }

  return {
    version: () => run(['--version']),
    async registerProject(directory) {
      const folder = await directoryPath(directory);
      try {
        await run(['project', 'add', folder]);
      } catch (error) {
        if (!error.message.startsWith('ProjectAlreadyExistsError:')) throw error;
      }
    },
    async startThread({ directory, prompt, provider, model }) {
      const folder = await directoryPath(directory);
      if ((provider || model) && (!validId(provider) || !validId(model))) {
        throw new Error('Provide both a T3 Code provider and model ID.');
      }
      if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Write a task for T3 Code.');
      const flags = provider ? ['--provider', provider, '--model', model] : [];
      const result = await json(['thread', 'start', '--json', ...flags, folder, '-'], prompt);
      if (!validId(result?.threadId)) throw new Error('T3 Code returned no thread ID.');
      return { threadId: result.threadId };
    },
    async followUp(threadId, prompt) {
      if (!validId(threadId)) throw new Error('Invalid T3 Code thread ID.');
      return json(['thread', 'send', '--json', threadId, '-'], prompt);
    },
    async showThread(threadId) {
      if (!validId(threadId)) throw new Error('Invalid T3 Code thread ID.');
      return json(['thread', 'show', '--json', '--messages', '8', threadId]);
    },
  };
}

import { app, BrowserWindow, dialog, ipcMain, safeStorage } from 'electron';
import squirrelStartup from 'electron-squirrel-startup';
import { randomUUID } from 'node:crypto';
import { open, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from './store.mjs';
import { parseChatArchive } from './imports.mjs';
import { PROVIDERS, streamReply } from './providers.mjs';
import { providerHistory, referenceFor, textWithReferences } from './context.mjs';
import { createT3Bridge } from './t3-bridge.mjs';

const page = new URL('./ui/index.html', import.meta.url);
const t3 = createT3Bridge();
const running = new Map();
const selectedFiles = new Map();
const CODE_AGENTS = new Set(['codex', 'claudeAgent', 'antigravity']);
let window;
let store;

function boundedText(value, maxLength, label) {
  if (typeof value !== 'string' || value.length > maxLength || !value.trim() || value.includes('\0')) {
    throw new Error(`${label} is missing or exceeds its size limit.`);
  }
  return value.trim();
}

function limitedIds(values, limit = 3) {
  if (!Array.isArray(values) || values.length > limit || values.some(value => typeof value !== 'string' || value.length > 200)) {
    throw new Error('Too many context sources were selected.');
  }
  return [...new Set(values)];
}

function providerKey(provider) {
  if (!Object.hasOwn(PROVIDERS, provider)) throw new Error('Unknown provider.');
  return `key:${provider}`;
}

function keyringAvailable() {
  return safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text');
}

function getApiKey(provider) {
  const encrypted = store.preference(providerKey(provider));
  if (!encrypted) throw new Error(`Add your ${PROVIDERS[provider].label} API key in Settings.`);
  if (!keyringAvailable()) throw new Error('Unlock your operating system keyring to access API keys.');
  return safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
}

function emit(name, payload) {
  if (window && !window.isDestroyed()) window.webContents.send(name, payload);
}

function handle(channel, callback) {
  ipcMain.handle(channel, async (event, input) => {
    if (event.sender !== window?.webContents || event.senderFrame?.url !== page.href) {
      throw new Error('This action must come from the UnifyDock workspace.');
    }
    return callback(input);
  });
}

async function readFileWithLimit(path, maxBytes) {
  const file = await open(path, 'r');
  try {
    const stats = await file.stat();
    if (!stats.isFile() || stats.size > maxBytes) throw new Error('This file exceeds the supported size limit.');
    const buffer = Buffer.alloc(stats.size + 1);
    const { bytesRead } = await file.read({ buffer, length: buffer.length });
    if (bytesRead > stats.size) throw new Error('This file changed while opening it. Try selecting it again.');
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await file.close();
  }
}

function configureHandlers() {
  handle('chats:list', query => store.list(typeof query === 'string' ? query.trim().slice(0, 200) : ''));
  handle('chats:get', id => store.get(id));
  handle('chats:create', mode => store.create(mode));
  handle('chats:rename', ({ id, title }) => store.rename(id, boundedText(title, 120, 'Chat title')));
  handle('keys:status', () => Object.fromEntries(
    Object.keys(PROVIDERS).map(provider => [provider, Boolean(store.preference(providerKey(provider)))]),
  ));
  handle('keys:save', ({ provider, key }) => {
    const name = providerKey(provider);
    if (key === '') return store.savePreference(name, '');
    const value = boundedText(key, 1024, 'API key');
    if (!keyringAvailable()) throw new Error('UnifyDock needs an unlocked operating system keyring to save this key.');
    store.savePreference(name, safeStorage.encryptString(value).toString('base64'));
  });
  handle('archive:import', async source => {
    if (source !== 'chatgpt' && source !== 'claude') throw new Error('Choose a supported export.');
    const choice = await dialog.showOpenDialog(window, {
      title: 'Choose conversations.json from your export',
      properties: ['openFile'],
      filters: [{ name: 'Conversation export', extensions: ['json'] }],
    });
    if (choice.canceled) return null;
    const data = await readFileWithLimit(choice.filePaths[0], 50 * 1024 * 1024);
    const entries = parseChatArchive(source, JSON.parse(data.replace(/^\uFEFF/u, '')));
    return store.importArchive(source, entries);
  });
  handle('work:attach', async id => {
    if (store.get(id).mode !== 'work') throw new Error('Open a Work chat to attach a file.');
    const choice = await dialog.showOpenDialog(window, {
      title: 'Choose a text file for this chat',
      properties: ['openFile'],
      filters: [{ name: 'Text files', extensions: ['txt', 'md', 'csv', 'json', 'log'] }],
    });
    if (choice.canceled) return null;
    const path = choice.filePaths[0];
    const text = await readFileWithLimit(path, 256 * 1024);
    if (text.includes('\0')) throw new Error('Choose a plain text file.');
    const token = randomUUID();
    const file = { kind: 'file', label: basename(path), excerpt: text.slice(0, 12_000) };
    if (selectedFiles.size >= 24) selectedFiles.delete(selectedFiles.keys().next().value);
    selectedFiles.set(token, { chatId: id, file });
    return { token, label: file.label, excerptOnly: text.length > file.excerpt.length };
  });
  handle('code:directory', async id => {
    const chat = store.get(id);
    if (chat.mode !== 'code' || running.has(id)) throw new Error('The Code workspace is busy or unavailable.');
    if (chat.t3_thread_id) throw new Error('Start a new Code chat to choose a different folder.');
    const choice = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
    if (choice.canceled) return null;
    store.setRoute(id, chat.provider, chat.model, choice.filePaths[0]);
    return choice.filePaths[0];
  });
  handle('code:refresh', async id => {
    const chat = store.get(id);
    if (!chat.t3_thread_id) return null;
    const result = await t3.showThread(chat.t3_thread_id);
    const replies = new Map();
    for (const item of result.messages ?? []) {
      if (item.role !== 'assistant' || !item.runId || !item.text || item.runId === result.thread?.activeRunId) continue;
      const combined = [replies.get(item.runId), item.text].filter(Boolean).join('\n\n');
      replies.set(item.runId, combined.slice(0, 160_000));
    }
    store.addT3Replies(id, replies);
    return {
      chat: store.get(id),
      busy: Boolean(result.thread?.activeRunId),
      status: result.thread?.status ?? '',
      needsInput: Number(result.thread?.pendingRequestCount) > 0,
    };
  });
  handle('chat:export', async id => {
    const chat = store.get(id);
    const choice = await dialog.showSaveDialog(window, {
      defaultPath: 'conversation.md',
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (choice.canceled) return false;
    const lines = chat.messages.map(message => `## ${message.role === 'user' ? 'You' : message.provider ?? 'Assistant'}\n\n${message.text}`);
    await writeFile(choice.filePath, `# ${chat.title}\n\n${lines.join('\n\n')}\n`, 'utf8');
    return true;
  });
  handle('chat:send', sendMessage);
  handle('chat:stop', id => {
    const run = running.get(id);
    if (run?.type === 'provider') run.controller.abort();
  });
}

async function sendMessage({ id, text, provider, model, referenceIds, fileTokens }) {
  const chat = store.get(id);
  text = boundedText(text, 16_000, 'Message');
  if (running.has(id)) throw new Error('A reply is already running in this chat.');
  const references = limitedIds(referenceIds).filter(sourceId => sourceId !== id).map(sourceId => referenceFor(store.get(sourceId)));
  const tokens = limitedIds(fileTokens);
  for (const token of tokens) {
    const selected = selectedFiles.get(token);
    if (chat.mode !== 'work' || selected?.chatId !== id) throw new Error('Select this attachment again.');
    references.push(selected.file);
  }

  const codeMode = chat.mode === 'code';
  let key;
  if (codeMode) {
    if (!chat.directory) throw new Error('Choose a local folder before sending a Code task.');
    if (provider && !CODE_AGENTS.has(provider)) throw new Error('Choose a supported T3 Code agent.');
    if (chat.t3_thread_id) ({ provider, model } = chat);
    else if (provider) model = boundedText(model, 180, 'T3 model ID');
    else model = '';
  } else {
    key = getApiKey(provider);
    model = boundedText(model, 180, 'Model ID');
  }
  const controller = new AbortController();
  running.set(id, { controller, type: codeMode ? 't3' : 'provider' });
  let reply = '';
  let saved = false;
  try {
    const turn = store.addUserTurn(id, { text, provider, model, directory: chat.directory, references });
    saved = true;
    tokens.forEach(token => selectedFiles.delete(token));
    emit('run:update', { id, type: 'accepted', turn });
    if (codeMode) {
      const prompt = textWithReferences(turn);
      if (chat.t3_thread_id) {
        await t3.followUp(chat.t3_thread_id, prompt);
      } else {
        await t3.registerProject(chat.directory);
        const { threadId } = await t3.startThread({
          directory: chat.directory,
          prompt,
          ...(provider ? { provider, model } : {}),
        });
        store.bindThread(id, threadId);
      }
      return;
    } else {
      const messages = providerHistory(store.get(id).messages);
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180_000)]);
      for await (const delta of streamReply({ provider, mode: chat.mode, model, key, messages, signal })) {
        reply += delta;
        if (reply.length > 160_000) throw new Error('The response exceeded the size limit.');
        emit('run:update', { id, type: 'delta', delta });
      }
      if (!reply.trim()) throw new Error('The provider returned no text.');
    }
    store.addMessage(id, { role: 'assistant', text: reply, provider, model });
  } catch (error) {
    if (saved && reply) store.addMessage(id, { role: 'assistant', text: reply, provider, model, status: 'interrupted' });
    if (!controller.signal.aborted) {
      const message = error.code === 'MISSING_BINARY'
        ? 'Install the T3 Code CLI and make sure its t3 executable is available to the desktop app.'
        : error.message;
      throw new Error(message);
    }
  } finally {
    running.delete(id);
    emit('run:update', { id, type: 'settled' });
  }
}

function openWindow() {
  window = new BrowserWindow({
    title: 'UnifyDock',
    width: 1240, height: 820, minWidth: 760, minHeight: 560,
    backgroundColor: '#f5f4f0',
    webPreferences: {
      preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
      contextIsolation: true, sandbox: true, nodeIntegration: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.loadFile(fileURLToPath(page));
}

if (squirrelStartup || !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.whenReady().then(() => {
    store = createStore(join(app.getPath('userData'), 'history.sqlite'));
    configureHandlers();
    openWindow();
  });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) openWindow();
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}

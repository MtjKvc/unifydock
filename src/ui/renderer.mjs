const api = window.unifydock;
const byId = id => document.getElementById(id);
const names = { openai: 'OpenAI', anthropic: 'Anthropic', codex: 'Codex', claudeAgent: 'Claude Code', antigravity: 'Antigravity', '': 'T3 project default' };
const modelHints = { openai: 'gpt-6.1-sol', anthropic: 'claude-sonnet-5-5', codex: 'gpt-6.1-sol', claudeAgent: 'claude-sonnet-5-5', antigravity: 'gemini-4-hydrogen' };
const modeIcons = { chat: '○', work: '□', code: '‹›' };
const modeInfo = {
  chat: ['What’s on your mind?', 'Start a conversation and choose the model you want to use.', 'Message UnifyDock · type @ to reference a chat'],
  work: ['What are we working on?', 'Attach a text file or reference a past conversation to start a deliverable.', 'Describe the deliverable and attach any source material'],
  code: ['What are we building?', 'Choose a local folder and send a task to one of your T3 Code agents.', 'Describe the coding task'],
};

let active = null;
let viewSequence = 0;
let searchSequence = 0;
let referenceSequence = 0;
let searchTimer;
let referenceTimer;
let codeTimer;
const drafts = new Map();
const runs = new Map();
const history = byId('history');
const conversation = byId('conversation');
const messages = byId('messages');
const composer = byId('composer');
const messageInput = byId('message');
const providerInput = byId('provider');
const modelInput = byId('model');
const settings = byId('settings');

function messageOf(error) {
  return String(error?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/u, '');
}

function notice(text = '', error = false, target = 'notice') {
  const box = byId(target);
  box.textContent = text;
  box.dataset.error = String(error);
  box.hidden = !text;
}

function button(text, onClick, className = '') {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = text;
  element.className = className;
  element.addEventListener('click', onClick);
  return element;
}

function draftFor(chat) {
  if (!drafts.has(chat.id)) {
    const provider = chat.mode === 'code'
      ? (['codex', 'claudeAgent', 'antigravity'].includes(chat.provider) ? chat.provider : '')
      : (chat.provider || 'openai');
    drafts.set(chat.id, { text: '', provider, model: chat.model || '', references: [], files: [] });
  }
  return drafts.get(chat.id);
}

async function refreshHistory() {
  const sequence = ++searchSequence;
  const chats = await api.list(byId('search').value);
  if (sequence !== searchSequence) return;
  history.replaceChildren();
  for (const chat of chats) {
    const row = button('', () => selectChat(chat.id).catch(showError), 'history-item');
    const icon = document.createElement('span');
    icon.className = 'history-icon';
    icon.textContent = modeIcons[chat.mode];
    icon.setAttribute('aria-hidden', 'true');
    const title = document.createElement('span');
    title.className = 'history-title';
    title.textContent = chat.title;
    row.title = chat.title;
    row.setAttribute('aria-current', String(chat.id === active?.id));
    row.append(icon, title);
    history.append(row);
  }
  if (!chats.length) {
    const empty = document.createElement('p');
    empty.textContent = byId('search').value ? 'No matching conversations' : 'Your conversations will appear here.';
    history.append(empty);
  }
}

function showError(error) {
  notice(messageOf(error), true);
}

async function selectChat(id) {
  const sequence = ++viewSequence;
  clearTimeout(codeTimer);
  const chat = await api.get(id);
  if (sequence !== viewSequence) return;
  active = chat;
  notice(runs.get(id)?.notice ?? '');
  closeReferences();
  renderChat();
  await refreshHistory();
  if (active.id === id && chat.t3_thread_id && !runs.has(id)) void refreshCode();
}

async function newChat(mode = active?.mode ?? 'chat') {
  const chat = await api.create(mode);
  await selectChat(chat.id);
  messageInput.focus();
}

function messageNode(message) {
  const node = document.createElement('article');
  node.className = `message ${message.role}`;
  const label = document.createElement('div');
  label.className = 'message-label';
  label.textContent = message.role === 'user' ? 'You'
    : `${names[message.provider] ?? message.provider ?? 'Assistant'}${message.status === 'interrupted' ? ' · Interrupted' : ''}`;
  const content = document.createElement('div');
  content.className = 'message-text';
  content.textContent = message.text;
  node.append(label, content);
  if (message.references?.length) {
    const context = document.createElement('div');
    context.className = 'message-context';
    for (const source of message.references) {
      if (source.kind === 'chat') {
        context.append(button(`↗ ${source.label}`, () => selectChat(source.id).catch(showError), 'context-link'));
      } else {
        const label = document.createElement('span');
        label.className = 'context-link';
        label.textContent = source.label;
        context.append(label);
      }
    }
    node.append(context);
  }
  return node;
}

function scrollToEnd() {
  conversation.scrollTop = conversation.scrollHeight;
}

function renderMessages() {
  const run = runs.get(active.id);
  const existing = active.messages;
  const hasMessages = existing.length > 0;
  byId('welcome').hidden = hasMessages;
  byId('chat-title').hidden = !hasMessages;
  byId('chat-title').textContent = active.title;
  const fragment = document.createDocumentFragment();
  for (const message of existing) fragment.append(messageNode(message));
  messages.replaceChildren(fragment);
  if (run?.type === 'provider' && run.accepted) {
    const bubble = messageNode({ role: 'assistant', text: run.reply || 'Waiting for reply…', provider: run.provider });
    bubble.id = 'live-reply';
    bubble.setAttribute('aria-label', 'Streaming reply');
    messages.append(bubble);
  }
  scrollToEnd();
}

function renderContext() {
  const draft = draftFor(active);
  const node = byId('context');
  node.replaceChildren(
    ...draft.references.map(reference => button(`↗ ${reference.title} ×`, () => {
      draft.references = draft.references.filter(item => item.id !== reference.id);
      renderContext();
    })),
    ...draft.files.map(file => button(`${file.label}${file.excerptOnly ? ' (excerpt)' : ''} ×`, () => {
      draft.files = draft.files.filter(item => item.token !== file.token);
      renderContext();
    })),
  );
  node.hidden = !node.childElementCount;
}

function renderControls() {
  const draft = draftFor(active);
  const run = runs.get(active.id);
  const code = active.mode === 'code';
  providerInput.replaceChildren(...(code ? ['', 'codex', 'antigravity', 'claudeAgent'] : ['openai', 'anthropic']).map(
    value => new Option(names[value], value, false, value === draft.provider),
  ));
  modelInput.hidden = code && !draft.provider;
  modelInput.placeholder = modelHints[draft.provider] ?? 'Model ID';
  modelInput.value = draft.model;
  providerInput.disabled = Boolean(run || active.t3_thread_id);
  modelInput.disabled = Boolean(run || active.t3_thread_id);
  byId('folder').hidden = !code;
  byId('folder').disabled = Boolean(run || active.t3_thread_id);
  byId('folder').textContent = active.directory ? active.directory.split(/[/\\]/u).at(-1) || active.directory : 'Choose folder';
  byId('folder').title = active.directory ?? 'Choose a local folder';
  byId('attach').hidden = active.mode !== 'work';
  byId('attach').disabled = Boolean(run);
  byId('reference-button').disabled = Boolean(run);
  messageInput.readOnly = Boolean(run);
  byId('send').hidden = run?.type === 'provider';
  byId('send').disabled = Boolean(run);
  byId('stop').hidden = run?.type !== 'provider';
  renderContext();
}

function renderChat() {
  const [title, detail, prompt] = modeInfo[active.mode];
  byId('welcome-title').textContent = title;
  byId('welcome-detail').textContent = detail;
  messageInput.placeholder = prompt;
  messageInput.value = draftFor(active).text;
  byId('rename-chat').hidden = false;
  byId('refresh-code').hidden = !active.t3_thread_id;
  byId('export-chat').hidden = !active.messages.length;
  for (const tab of document.querySelectorAll('[data-mode]')) {
    tab.setAttribute('aria-pressed', String(tab.dataset.mode === active.mode));
  }
  renderMessages();
  renderControls();
}

async function refreshCode() {
  const id = active?.id;
  if (!active?.t3_thread_id || runs.has(id)) return;
  clearTimeout(codeTimer);
  byId('refresh-code').disabled = true;
  try {
    const result = await api.refreshCode(id);
    if (!result || active?.id !== id || runs.has(id)) return;
    if (active.messages.length !== result.chat.messages.length) {
      active = result.chat;
      renderMessages();
      byId('export-chat').hidden = !active.messages.length;
      await refreshHistory();
    }
    if (result.needsInput) notice('T3 Code needs approval or input. Open the project in T3 Code to respond.');
    else if (result.busy) notice('T3 Code is working on this task.');
    else if (result.status === 'failed') notice('The task failed in T3 Code. Open its chat to see the details.', true);
    else notice('');
    if (result.busy) codeTimer = setTimeout(() => { if (active?.id === id) void refreshCode(); }, 5000);
  } catch (error) {
    if (active?.id === id) showError(error);
  } finally {
    byId('refresh-code').disabled = false;
  }
}

function closeReferences() {
  byId('reference-picker').hidden = true;
  ++referenceSequence;
}

async function findReferences() {
  const sequence = ++referenceSequence;
  const results = await api.list(byId('reference-search').value);
  if (sequence !== referenceSequence || !active) return;
  const draft = draftFor(active);
  const choices = results.filter(chat => chat.id !== active.id && !draft.references.some(item => item.id === chat.id)).slice(0, 10);
  const container = byId('reference-results');
  container.replaceChildren(...choices.map(chat => button(chat.title, () => {
    if (draft.references.length < 3) draft.references.push({ id: chat.id, title: chat.title });
    else notice('You can reference up to three conversations per message.', true);
    closeReferences();
    renderContext();
    messageInput.focus();
  })));
  if (!choices.length) container.textContent = 'No conversations found.';
}

function openReferences() {
  if (runs.has(active.id)) return;
  byId('reference-picker').hidden = false;
  byId('reference-search').value = '';
  byId('reference-search').focus();
  findReferences().catch(showError);
}

async function submitMessage(event) {
  event.preventDefault();
  const { id, mode } = active;
  const draft = draftFor(active);
  if (runs.has(id) || !draft.text.trim()) return;
  const model = draft.model.trim() || modelHints[draft.provider] || '';
  const run = { type: mode === 'code' ? 't3' : 'provider', provider: draft.provider, reply: '' };
  runs.set(id, run);
  notice(mode === 'code' ? 'Sending to T3 Code…' : '');
  closeReferences();
  renderControls();
  let issue = '';
  try {
    await api.send({
      id, text: draft.text, provider: draft.provider, model,
      referenceIds: draft.references.map(item => item.id), fileTokens: draft.files.map(item => item.token),
    });
  } catch (error) {
    issue = messageOf(error);
  } finally {
    runs.delete(id);
    if (active.id === id) {
      await selectChat(id);
      if (issue) notice(issue, true);
    } else {
      await refreshHistory();
    }
  }
}

api.onRun(event => {
  const run = runs.get(event.id);
  if (!run) return;
  if (event.type === 'accepted') {
    run.accepted = true;
    const draft = drafts.get(event.id);
    Object.assign(draft, { text: '', files: [], references: [] });
    if (active.id === event.id) {
      if (!active.messages.some(item => item.id === event.turn.id)) active.messages.push(event.turn);
      messageInput.value = '';
      renderContext();
      renderMessages();
    }
  }
  if (event.type === 'delta') {
    run.reply += event.delta;
    if (active.id === event.id) {
      const text = byId('live-reply')?.querySelector('.message-text');
      if (text) {
        const nearEnd = conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 130;
        text.textContent = run.reply;
        if (nearEnd) scrollToEnd();
      }
    }
  }
});

byId('new-chat').addEventListener('click', () => newChat().catch(showError));
for (const tab of document.querySelectorAll('[data-mode]')) {
  tab.addEventListener('click', () => {
    if (active?.mode !== tab.dataset.mode) newChat(tab.dataset.mode).catch(showError);
  });
}
byId('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => refreshHistory().catch(showError), 130);
});
messageInput.addEventListener('input', event => {
  const draft = draftFor(active);
  draft.text = messageInput.value;
  if (event.data === '@' && /(?:^|\s)@$/u.test(draft.text)) {
    draft.text = draft.text.slice(0, -1);
    messageInput.value = draft.text;
    openReferences();
  }
});
messageInput.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    composer.requestSubmit();
  }
});
providerInput.addEventListener('change', () => {
  const draft = draftFor(active);
  draft.provider = providerInput.value;
  draft.model = '';
  renderControls();
});
modelInput.addEventListener('input', () => { draftFor(active).model = modelInput.value; });
byId('reference-button').addEventListener('click', openReferences);
byId('reference-search').addEventListener('input', () => {
  clearTimeout(referenceTimer);
  referenceTimer = setTimeout(() => findReferences().catch(showError), 110);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !byId('reference-picker').hidden) {
    closeReferences();
    messageInput.focus();
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') {
    event.preventDefault();
    if (!document.querySelector('dialog[open]')) newChat().catch(showError);
  }
});
composer.addEventListener('submit', event => submitMessage(event).catch(showError));
byId('stop').addEventListener('click', () => api.stop(active.id).catch(showError));
byId('refresh-code').addEventListener('click', refreshCode);
byId('folder').addEventListener('click', async () => {
  const id = active.id;
  try {
    const directory = await api.chooseFolder(id);
    if (directory && active.id === id) {
      active.directory = directory;
      renderControls();
    }
  } catch (error) { showError(error); }
});
byId('attach').addEventListener('click', async () => {
  const { id } = active;
  const draft = draftFor(active);
  if (draft.files.length >= 3) return notice('You can attach up to three files per message.', true);
  try {
    const file = await api.attach(id);
    if (file) draft.files.push(file);
    if (active.id === id) renderContext();
  } catch (error) { showError(error); }
});

byId('export-chat').addEventListener('click', () => api.exportChat(active.id).then(result => {
  if (result) notice('Conversation exported.');
}).catch(showError));
byId('rename-chat').addEventListener('click', () => {
  const dialog = byId('rename');
  dialog.returnValue = '';
  byId('rename-input').value = active.title;
  dialog.showModal();
  byId('rename-input').select();
});
byId('rename').addEventListener('close', async () => {
  if (byId('rename').returnValue !== 'save' || !active) return;
  const { id } = active;
  try {
    await api.rename({ id, title: byId('rename-input').value });
    if (active.id === id) await selectChat(id);
  } catch (error) { showError(error); }
});

async function refreshKeys() {
  const keys = await api.keys();
  for (const form of settings.querySelectorAll('[data-provider]')) {
    const saved = keys[form.dataset.provider];
    form.querySelector('input').placeholder = saved ? 'Key saved' : 'API key';
    form.querySelector('.remove-key').hidden = !saved;
  }
}
function settingsNotice(text, error = false) { notice(text, error, 'settings-status'); }
byId('open-settings').addEventListener('click', () => {
  settingsNotice('');
  settings.showModal();
  refreshKeys().catch(error => settingsNotice(messageOf(error), true));
});
settings.querySelector('.close-dialog').addEventListener('click', () => settings.close());
settings.addEventListener('close', () => {
  for (const field of settings.querySelectorAll('input[type="password"]')) field.value = '';
});
for (const form of settings.querySelectorAll('[data-provider]')) {
  async function save(key) {
    const provider = form.dataset.provider;
    try {
      await api.saveKey({ provider, key });
      form.querySelector('input').value = '';
      await refreshKeys();
      settingsNotice(key ? 'API key saved.' : 'API key removed.');
    } catch (error) { settingsNotice(messageOf(error), true); }
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    const key = form.querySelector('input').value.trim();
    if (key) save(key);
  });
  form.querySelector('.remove-key').addEventListener('click', () => save(''));
}
for (const option of settings.querySelectorAll('[data-import]')) {
  option.addEventListener('click', async () => {
    option.disabled = true;
    settingsNotice('');
    try {
      const result = await api.importArchive(option.dataset.import);
      if (result) {
        settingsNotice(`Imported ${result.imported} · Already in library ${result.skipped}`);
        await refreshHistory();
      }
    } catch (error) { settingsNotice(messageOf(error), true); }
    finally { option.disabled = false; }
  });
}

async function initialize() {
  const chats = await api.list('');
  if (chats.length) await selectChat(chats[0].id);
  else await newChat();
}
initialize().catch(showError);

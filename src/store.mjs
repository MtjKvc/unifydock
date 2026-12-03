import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const now = () => new Date().toISOString();
export const MODES = ['chat', 'work', 'code'];
const MODE_NAME = { chat: 'New chat', work: 'New work chat', code: 'New code chat' };

export function createStore(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, mode TEXT NOT NULL,
      provider TEXT NOT NULL, model TEXT NOT NULL, directory TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      source TEXT, source_id TEXT, t3_thread_id TEXT, UNIQUE(source, source_id)
    );
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      role TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL,
      provider TEXT, model TEXT, status TEXT, references_json TEXT NOT NULL DEFAULT '[]'
    );
    CREATE INDEX IF NOT EXISTS messages_by_chat ON messages(chat_id);
    CREATE INDEX IF NOT EXISTS chats_by_recency ON chats(updated_at DESC);
    CREATE TABLE IF NOT EXISTS preferences (name TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  if (!db.prepare('PRAGMA table_info(chats)').all().some(column => column.name === 't3_thread_id')) {
    db.exec('ALTER TABLE chats ADD COLUMN t3_thread_id TEXT');
  }

  const insertChat = db.prepare(`
    INSERT INTO chats (id, title, mode, provider, model, directory, created_at, updated_at, source, source_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(source, source_id) DO NOTHING
  `);
  const insertMessage = db.prepare(`
    INSERT INTO messages (id, chat_id, role, text, created_at, provider, model, status, references_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const selectChat = db.prepare('SELECT * FROM chats WHERE id = ?');
  const messageRows = db.prepare('SELECT * FROM messages WHERE chat_id = ? ORDER BY rowid');
  const listChats = db.prepare(`
    SELECT * FROM chats c WHERE (? = '' OR instr(lower(c.title), lower(?)) > 0 OR EXISTS (
      SELECT 1 FROM messages m WHERE m.chat_id = c.id AND instr(lower(m.text), lower(?)) > 0
    )) ORDER BY c.updated_at DESC, c.id
  `);
  const updateRouting = db.prepare('UPDATE chats SET provider = ?, model = ?, directory = ? WHERE id = ?');
  const bindThread = db.prepare('UPDATE chats SET t3_thread_id = ? WHERE id = ?');
  const messageExists = db.prepare('SELECT 1 FROM messages WHERE id = ?');
  const updateTitle = db.prepare('UPDATE chats SET title = ? WHERE id = ?');
  const touchChat = db.prepare('UPDATE chats SET updated_at = ? WHERE id = ?');
  const getPreference = db.prepare('SELECT value FROM preferences WHERE name = ?');
  const savePreference = db.prepare(`
    INSERT INTO preferences VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value
  `);

  function getChat(id) {
    const row = selectChat.get(id);
    if (!row) throw new Error('This chat is no longer available.');
    return row;
  }

  function addMessage(id, { messageId = randomUUID(), role, text, createdAt, provider = null, model = null, status = null, references = [] }) {
    const row = {
      id: messageId, chat_id: id, role, text, created_at: createdAt ?? now(),
      provider, model, status, references,
    };
    insertMessage.run(row.id, id, role, text, row.created_at, provider, model, status, JSON.stringify(references));
    touchChat.run(now(), id);
    return row;
  }

  function transact(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    list(query = '') {
      return listChats.all(query, query, query);
    },
    get(id) {
      return {
        ...getChat(id),
        messages: messageRows.all(id).map(({ references_json, ...message }) => ({
          ...message, references: JSON.parse(references_json),
        })),
      };
    },
    create(mode) {
      if (!MODES.includes(mode)) throw new Error('Unknown chat mode.');
      const id = randomUUID();
      const timestamp = now();
      insertChat.run(id, MODE_NAME[mode], mode, 'openai', '', null, timestamp, timestamp, null, null);
      return getChat(id);
    },
    rename(id, title) {
      getChat(id);
      updateTitle.run(title, id);
    },
    setRoute(id, provider, model, directory) {
      getChat(id);
      updateRouting.run(provider, model, directory, id);
    },
    bindThread(id, threadId) {
      bindThread.run(threadId, id);
    },
    addT3Replies(id, messages) {
      return transact(() => {
        for (const [runId, text] of messages) {
          const messageId = `t3:${id}:${runId}`;
          if (!messageExists.get(messageId)) {
            addMessage(id, { messageId, role: 'assistant', text, provider: 'T3 Code' });
          }
        }
      });
    },
    addMessage,
    addUserTurn(id, { text, references, provider, model, directory }) {
      return transact(() => {
        const chat = getChat(id);
        updateRouting.run(provider, model, directory, id);
        if (chat.title === MODE_NAME[chat.mode]) {
          updateTitle.run(text.replace(/\s+/gu, ' ').trim().slice(0, 68), id);
        }
        return addMessage(id, { role: 'user', text, references });
      });
    },
    importArchive(source, entries) {
      return transact(() => {
        let imported = 0;
        const timestamp = now();
        for (const entry of entries) {
          const id = randomUUID();
          const created = entry.createdAt ?? timestamp;
          const updated = entry.updatedAt ?? created;
          const provider = source === 'claude' ? 'anthropic' : 'openai';
          if (!entry.sourceId || !entry.messages.length) continue;
          if (!insertChat.run(id, entry.title?.trim().slice(0, 120) || 'Imported conversation', 'chat', provider, '', null, created, updated, source, entry.sourceId).changes) {
            continue;
          }
          for (const { role, text, createdAt } of entry.messages) {
            insertMessage.run(randomUUID(), id, role, text, createdAt ?? created, null, null, null, '[]');
          }
          imported++;
        }
        return { imported, skipped: entries.length - imported };
      });
    },
    preference(name) {
      return getPreference.get(name)?.value ?? null;
    },
    savePreference(name, value) {
      savePreference.run(name, value);
    },
    close() {
      db.close();
    },
  };
}

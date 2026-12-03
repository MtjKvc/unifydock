# UnifyDock

UnifyDock is a desktop workspace for Chat, Work, and Code. It brings conversations from different AI providers into one local, searchable history.

## What works today

- **Chat** streams replies from OpenAI and Anthropic. Change the provider or model before your next message to continue with the same conversation context.
- **Work** adds plain-text file excerpts and references to other conversations. Export a completed conversation as Markdown.
- **Code** sends a task to Codex, Claude Code, or Antigravity through your local T3 Code environment. Follow up in the same T3 thread and refresh its replies in UnifyDock. Handle T3 approvals in T3 Code.
- **History** imports the selected text branch of ChatGPT and Claude `conversations.json` exports. Use **Settings → Import conversations**. Images, attachments, and alternative branches stay in the original exports. Re-imports skip conversations that are already present.
- **Context** uses `@` to find and attach excerpts from another conversation. Click a source chip on a sent message to reopen that conversation.

## Run from source

Install Node.js 24 and run:

```sh
npm ci
npm start
```

In **Settings**, add an OpenAI or Anthropic API key for Chat and Work. Choose a model ID available to that key. API usage is billed by the provider. Import, search, and export are available without keys.

For Code, install the [T3 Code CLI](https://github.com/pingdotgg/t3code/blob/main/docs/user/install.md) and keep its local desktop or server environment running. In UnifyDock, select a folder and use the T3 project default or enter the provider and model ID from that environment. UnifyDock finds the CLI on the system path or in the standard user install directory.

## Development

```sh
npm test
npm run package
npm run make
```

Run `make` on the target operating system to build a Linux DEB, Windows installer, or macOS DMG. CI runs tests and packages the desktop application on all three platforms. This is an early development build. Public signed installers and update delivery are future release work.

## Data and providers

UnifyDock stores chat text and reference excerpts in a local SQLite database. It encrypts API keys using Electron’s operating system storage integration. Sending a message shares the relevant conversation context and selected excerpts with the chosen provider. Code tasks run through the selected T3 Code provider and its existing permissions.

UnifyDock uses [T3 Code](https://github.com/pingdotgg/t3code) as an optional coding runtime through its CLI. T3 Code is an independent open-source project by T3 Tools, Inc.

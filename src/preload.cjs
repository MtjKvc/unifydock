const { contextBridge, ipcRenderer } = require('electron');

const invoke = channel => input => ipcRenderer.invoke(channel, input);
contextBridge.exposeInMainWorld('unifydock', {
  list: invoke('chats:list'),
  get: invoke('chats:get'),
  create: invoke('chats:create'),
  rename: invoke('chats:rename'),
  keys: invoke('keys:status'),
  saveKey: invoke('keys:save'),
  importArchive: invoke('archive:import'),
  attach: invoke('work:attach'),
  chooseFolder: invoke('code:directory'),
  refreshCode: invoke('code:refresh'),
  exportChat: invoke('chat:export'),
  send: invoke('chat:send'),
  stop: invoke('chat:stop'),
  onRun(callback) {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('run:update', listener);
    return () => ipcRenderer.removeListener('run:update', listener);
  },
});

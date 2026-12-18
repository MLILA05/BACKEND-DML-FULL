import makeWASocket, { initAuthCreds, jidDecode } from 'toxic-baileys';
import pino from 'pino';

// The fork is pinned to a reviewed API revision, but it is NOT a scoped OAuth
// client. Only run this with your own account. No message event subscriptions,
// session export, persistent store, or chat history handling are provided.
export function createOwnerDriver() {
  const creds = initAuthCreds();
  const values = new Map();
  const readiness = new WeakMap();
  let released = false;
  const auth = {
    creds,
    keys: {
      async get(type, ids) {
        if (released) return {};
        const result = {};
        for (const id of ids) {
          const value = values.get(type)?.get(id);
          if (value !== undefined) result[id] = value;
        }
        return result;
      },
      async set(data) {
        if (released) return;
        for (const [type, items] of Object.entries(data)) {
          // This tool does not use history chunks. Do not retain them.
          if (type === 'history-chunk' || type === 'history-chunk-index') continue;
          const group = values.get(type) || new Map();
          for (const [key, value] of Object.entries(items)) {
            if (value == null) group.delete(key);
            else group.set(key, value);
          }
          values.set(type, group);
        }
      },
      async clear() { values.clear(); }
    }
  };
  const logger = pino({ level: 'silent' });
  return {
    open(onUpdate) {
      if (released) throw new Error('Session is closed');
      const sock = makeWASocket({
        auth,
        logger,
        browser: ['Ubuntu', 'Chrome', '1.0.0'],
        printQRInTerminal: false,
        syncFullHistory: false,
        shouldSyncHistoryMessage: () => false,
        ignoreOfflineMessages: true,
        fireInitQueries: false,
        markOnlineOnConnect: false,
        enableRecentMessageCache: false,
        enableAutoSessionRecreation: false,
        getMessage: async () => undefined,
        connectTimeoutMs: 25000,
        defaultQueryTimeoutMs: 30000
      });
      sock.ev.on('creds.update', update => { if (!released) Object.assign(creds, update); });
      let readyResolve, readyReject;
      const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
      // Avoid an unhandled rejection if the socket closes before a code is needed.
      ready.catch(() => {});
      readiness.set(sock, ready);
      sock.ev.on('connection.update', update => {
        if (update.qr) readyResolve();
        if (update.connection === 'close') readyReject(new Error('Socket closed before readiness'));
        onUpdate(update);
      });
      return sock;
    },
    async requestCode(socket, phone) {
      // Retain only the useful readiness rule from pair.js. No original router,
      // disk auth state or session export is reused.
      await readiness.get(socket);
      if (released) throw new Error('Session closed');
      return socket.requestPairingCode(phone);
    },
    hasIdentity() { return Boolean(creds.me?.id || creds.registered); },
    isOwner(socket, phone) {
      // Never allow the caller to specify a target JID. Check the linked account
      // matches the configured number before using its own user ID.
      const id = socket.user?.id || creds.me?.id;
      const jid = id && jidDecode(id);
      return Boolean(jid && (jid.server === 's.whatsapp.net' || jid.server === 'c.us') && jid.user === phone);
    },
    async updatePhoto(socket, photo) {
      const ownId = socket.user?.id || creds.me?.id;
      if (!ownId) throw new Error('Missing authenticated owner identity');
      await socket.updateProfilePicture(ownId, photo, { full: true, quality: 95 });
    },
    logout(socket) { return socket.logout('Personal photo update finished'); },
    close(socket) { return socket.end(undefined); },
    release() {
      released = true;
      values.clear();
      // Drop local references; this is not a guarantee of RAM zeroization.
      for (const key of Object.keys(creds)) delete creds[key];
    }
  };
}

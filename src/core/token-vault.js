export function createInMemoryTokenVault() {
  const store = new Map();
  const latestByScope = new Map();

  return {
    save({ scope, messageId, tokenMap, metadata = {} }) {
      const key = buildKey(scope, messageId);
      const entry = {
        tokenMap,
        metadata,
        createdAt: new Date().toISOString(),
      };
      store.set(key, entry);
      latestByScope.set(scope, entry);
      return key;
    },

    get({ scope, messageId }) {
      return store.get(buildKey(scope, messageId)) ?? null;
    },

    getLatest({ scope }) {
      if (!scope) {
        throw new Error("Token vault latest lookup requires scope.");
      }
      return latestByScope.get(scope) ?? null;
    },

    delete({ scope, messageId }) {
      const deleted = store.delete(buildKey(scope, messageId));
      const latest = latestByScope.get(scope);
      if (latest?.metadata?.messageId === messageId) {
        latestByScope.delete(scope);
      }
      return deleted;
    },

    clear() {
      store.clear();
      latestByScope.clear();
    },
  };
}

function buildKey(scope, messageId) {
  if (!scope || !messageId) {
    throw new Error("Token vault entries require both scope and messageId.");
  }
  return `${scope}:${messageId}`;
}

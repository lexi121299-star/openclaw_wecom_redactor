export function createInMemoryTokenVault() {
  const store = new Map();

  return {
    save({ scope, messageId, tokenMap, metadata = {} }) {
      const key = buildKey(scope, messageId);
      store.set(key, {
        tokenMap,
        metadata,
        createdAt: new Date().toISOString(),
      });
      return key;
    },

    get({ scope, messageId }) {
      return store.get(buildKey(scope, messageId)) ?? null;
    },

    delete({ scope, messageId }) {
      return store.delete(buildKey(scope, messageId));
    },

    clear() {
      store.clear();
    },
  };
}

function buildKey(scope, messageId) {
  if (!scope || !messageId) {
    throw new Error("Token vault entries require both scope and messageId.");
  }
  return `${scope}:${messageId}`;
}


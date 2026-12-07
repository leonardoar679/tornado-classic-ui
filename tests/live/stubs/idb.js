// IndexedDB stand-in for the live checks: behaves like an empty database that keeps nothing,
// so every check syncs from the same sources a first visit does.
const db = {
  isBlocked: true,
  getAll: async () => [],
  getFromIndex: async () => undefined,
  getItem: async () => undefined,
  putItem: async () => {},
  createMultipleTransactions: async () => {}
}

export const getIndexedDB = () => db

import type { Table } from 'dexie';

/** Typed CRUD plus bulk operations shared by every repo whose primary key is a string. */
export interface BaseRepo<T, K extends string = string> {
  get(key: K): Promise<T | undefined>;
  getMany(keys: K[]): Promise<(T | undefined)[]>;
  all(): Promise<T[]>;
  put(item: T): Promise<K>;
  bulkPut(items: T[]): Promise<void>;
  delete(key: K): Promise<void>;
  bulkDelete(keys: K[]): Promise<void>;
  count(): Promise<number>;
  clear(): Promise<void>;
}

export function createBaseRepo<T, K extends string = string>(table: Table<T, K>): BaseRepo<T, K> {
  return {
    get: (key) => table.get(key),
    getMany: (keys) => table.bulkGet(keys),
    all: () => table.toArray(),
    put: (item) => table.put(item),
    bulkPut: async (items) => {
      await table.bulkPut(items);
    },
    delete: (key) => table.delete(key),
    bulkDelete: (keys) => table.bulkDelete(keys),
    count: () => table.count(),
    clear: () => table.clear(),
  };
}

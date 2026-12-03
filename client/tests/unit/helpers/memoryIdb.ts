type StoreRecord = Record<string, unknown>;

function cloneValue<T>(value: T): T {
  if (value === undefined || value === null) return value;
  return typeof structuredClone === 'function'
    ? structuredClone(value)
    : (JSON.parse(JSON.stringify(value)) as T);
}

function makeRequest<T>(run: () => T): IDBRequest<T> {
  const req: Partial<IDBRequest<T>> = { readyState: 'pending' };
  queueMicrotask(() => {
    let ok = false;
    let res: T | undefined;
    try {
      res = run();
      ok = true;
    } catch (err) {
      (req as { error: DOMException }).error = err as DOMException;
      (req as { readyState: IDBRequestReadyState }).readyState = 'done';
      req.onerror?.(new Event('error'));
    }
    if (ok) {
      (req as { result: T }).result = res as T;
      (req as { readyState: IDBRequestReadyState }).readyState = 'done';
      req.onsuccess?.(new Event('success'));
    }
  });
  return req as IDBRequest<T>;
}

interface TableState {
  keyPath: string;
  indexes: Map<string, string>;
  rows: Map<string, StoreRecord>;
}

/** Minimal in-memory IDBFactory test double for HangoutIdbStore unit tests. */
export function createMemoryIdbFactory(): IDBFactory {
  const databases = new Map<string, Map<string, TableState>>();

  return {
    open(name: string) {
      let stores = databases.get(name);
      const isNew = !stores;
      if (!stores) {
        stores = new Map();
        databases.set(name, stores);
      }

      const db = {
        name,
        objectStoreNames: {
          contains: (storeName: string) => stores!.has(storeName),
        },
        createObjectStore(storeName: string, opts?: IDBObjectStoreParameters) {
          const keyPath = typeof opts?.keyPath === 'string' ? opts.keyPath : 'id';
          const table: TableState = {
            keyPath,
            indexes: new Map(),
            rows: new Map(),
          };
          stores!.set(storeName, table);
          return {
            createIndex: (idxName: string, idxKeyPath: string) => {
              table.indexes.set(idxName, idxKeyPath);
              return {};
            },
          } as unknown as IDBObjectStore;
        },
        transaction(storeName: string) {
          const tx: Partial<IDBTransaction> = {};
          let scheduled = false;
          const scheduleFinish = () => {
            if (scheduled) return;
            scheduled = true;
            setTimeout(() => tx.oncomplete?.(new Event('complete')), 0);
          };
          return Object.assign(tx, {
            objectStore(nameArg: string) {
              const table = stores!.get(nameArg || storeName)!;
              return {
                get: (key: IDBValidKey) => {
                  scheduleFinish();
                  return makeRequest(() => cloneValue(table.rows.get(String(key))));
                },
                getAll: () => {
                  scheduleFinish();
                  return makeRequest(() => cloneValue(Array.from(table.rows.values())));
                },
                put: (value: StoreRecord) => {
                  scheduleFinish();
                  const snapshot = cloneValue(value);
                  return makeRequest(() => {
                    const key = String(snapshot[table.keyPath]);
                    table.rows.set(key, snapshot);
                    return key;
                  });
                },
                delete: (key: IDBValidKey) => {
                  scheduleFinish();
                  return makeRequest(() => {
                    table.rows.delete(String(key));
                    return undefined;
                  });
                },
                clear: () => {
                  scheduleFinish();
                  return makeRequest(() => {
                    table.rows.clear();
                    return undefined;
                  });
                },
                index: (idxName: string) => {
                  const keyField = table.indexes.get(idxName) ?? idxName;
                  return {
                    getAll: (query?: IDBValidKey) => {
                      scheduleFinish();
                      return makeRequest(() => {
                        const rows = Array.from(table.rows.values());
                        const filtered =
                          query === undefined
                            ? rows
                            : rows.filter((r) => String(r[keyField]) === String(query));
                        return cloneValue(filtered);
                      });
                    },
                  } as unknown as IDBIndex;
                },
              } as unknown as IDBObjectStore;
            },
          }) as unknown as IDBTransaction;
        },
      } as unknown as IDBDatabase;

      const openReq: Partial<IDBOpenDBRequest> = {};
      queueMicrotask(() => {
        (openReq as { result: IDBDatabase }).result = db;
        if (isNew) {
          openReq.onupgradeneeded?.(new Event('upgradeneeded') as IDBVersionChangeEvent);
        }
        openReq.onsuccess?.(new Event('success'));
      });
      return openReq as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;
}

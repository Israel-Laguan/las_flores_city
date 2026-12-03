type StoreRecord = Record<string, unknown>;

function makeRequest<T>(run: () => T): IDBRequest<T> {
  const req: Partial<IDBRequest<T>> = { readyState: 'pending' };
  queueMicrotask(() => {
    try {
      const res = run();
      (req as { result: T }).result = res;
      (req as { readyState: IDBRequestReadyState }).readyState = 'done';
      req.onsuccess?.(new Event('success'));
    } catch (err) {
      (req as { error: DOMException }).error = err as DOMException;
      (req as { readyState: IDBRequestReadyState }).readyState = 'done';
      req.onerror?.(new Event('error'));
    }
  });
  return req as IDBRequest<T>;
}

/** Minimal in-memory IDBFactory test double for HangoutIdbStore unit tests. */
export function createMemoryIdbFactory(): IDBFactory {
  const databases = new Map<string, Map<string, { keyPath: string; rows: Map<string, StoreRecord> }>>();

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
          const table = { keyPath, rows: new Map<string, StoreRecord>() };
          stores!.set(storeName, table);
          return { createIndex: () => ({}) } as unknown as IDBObjectStore;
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
                  return makeRequest(() => table.rows.get(String(key)));
                },
                getAll: () => {
                  scheduleFinish();
                  return makeRequest(() => Array.from(table.rows.values()));
                },
                put: (value: StoreRecord) => {
                  const key = String(value[table.keyPath]);
                  table.rows.set(key, { ...value });
                  scheduleFinish();
                  return makeRequest(() => key);
                },
                delete: (key: IDBValidKey) => {
                  table.rows.delete(String(key));
                  scheduleFinish();
                  return makeRequest(() => undefined);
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

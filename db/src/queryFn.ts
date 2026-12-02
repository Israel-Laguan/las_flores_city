// Shared query-function shape for adapters that accept an injectable query (pool or tx client).
export type QueryFn = (text: string, params?: any[]) => Promise<{ rows: any[]; rowCount: number | null }>;

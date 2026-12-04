// SC-M4: framework-free HTTP shape for planning handlers. Mirrors api/runtime/src/serve/http.ts (planning must not
// import runtime). The Express mount in server/ only translates {status, body}.
export interface HandlerRequest {
  /** Authenticated admin, filled in by the mount (never read from the client body). */
  actorId?: string;
  params?: Record<string, string | undefined>;
  query?: Record<string, string | undefined>;
  body?: unknown;
}
export interface HandlerResponse {
  status: number;
  body: { success: true; data: unknown; timestamp: string } | { success: false; error: string; timestamp: string };
}
export const ok = (data: unknown, status = 200): HandlerResponse => ({ status, body: { success: true, data, timestamp: new Date().toISOString() } });
export const fail = (status: number, error: string): HandlerResponse => ({ status, body: { success: false, error, timestamp: new Date().toISOString() } });

// api/runtime/src/serve/http.ts
// SC-510: framework-free HTTP shape. Handlers return {status, body}; the Express mount (server/) only translates.
// Envelope matches the legacy server: { success: true, data, timestamp } | { success: false, error, timestamp }.
export interface HandlerRequest {
  /** Authenticated player, filled in by the mount (never read from the client body). */
  playerId: string;
  params?: Record<string, string | undefined>;
  /** Lower-cased header names (Node/Express convention). */
  headers?: Record<string, string | string[] | undefined>;
  /** Parsed JSON body for POST/PUT handlers. */
  body?: Record<string, unknown>;
}
export interface HandlerResponse { status: number; body: { success: true; data: unknown; timestamp: string } | { success: false; error: string; timestamp: string } }

export const ok = (data: unknown, status = 200): HandlerResponse => ({ status, body: { success: true, data, timestamp: new Date().toISOString() } });
export const fail = (status: number, error: string): HandlerResponse => ({ status, body: { success: false, error, timestamp: new Date().toISOString() } });

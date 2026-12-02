// SC-510: POST /runtime/sessions -> the revision the client should pin (client owns the pin, SC-504).
import type { RevisionReader } from '@las-flores/api-contracts';
import { NoActiveRevisionError, startSession } from '../session/pin.js';
import { fail, ok, type HandlerRequest, type HandlerResponse } from './http.js';

export const createSessionHandler = (deps: { revisions: Pick<RevisionReader, 'getActive'> }) =>
  async (_req: HandlerRequest): Promise<HandlerResponse> => {
    try {
      return ok(await startSession(deps.revisions));
    } catch (err) {
      if (err instanceof NoActiveRevisionError) return fail(503, err.code);
      throw err;
    }
  };

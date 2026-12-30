// #184: the webhook mints paid currency, so it must never process an event PayPal has not vouched for.
import { afterEach, beforeEach, describe, test, expect, jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';

const mockModifyBalance = jest.fn<any>();
const mockRecordIap = jest.fn<any>();

jest.mock('../../src/middleware/auth.js', () => ({ authMiddleware: (_req: any, _res: any, next: any) => next() }));
jest.mock('../../src/services/BankService.js', () => ({ BankService: { modifyBalance: mockModifyBalance } }));
jest.mock('../../src/services/MarketplaceEvents.js', () => ({ recordIapCompletedEvent: mockRecordIap }));

import { paypalRouter } from '../../src/routes/paypal.js';
import { paypalApiResponse } from '../helpers/paypalApi.js';

const app = express();
app.use(express.json());
app.use('/paypal', paypalRouter);

const USER_ID = 'a1840000-0000-4000-8000-000000000001';
const REFERENCE_ID = 'a1840000-0000-4000-8000-000000000002';
const event = {
  event_type: 'PAYMENT.CAPTURE.COMPLETED',
  resource: {
    id: 'CAPTURE1',
    status: 'COMPLETED',
    custom_id: USER_ID,
    amount: { currency_code: 'USD', value: '5.00' },
    purchase_units: [{ reference_id: REFERENCE_ID, custom_id: USER_ID }],
  },
};
const post = () => request(app).post('/paypal/webhook').send(event);

const savedEnv = { ...process.env };
// Set after the router was imported, as resolveFileEnvVars() does with the production secret file.
beforeEach(() => {
  Object.assign(process.env, {
    NODE_ENV: 'production', PAYPAL_CLIENT_ID: 'client', PAYPAL_SECRET: 'secret', PAYPAL_WEBHOOK_ID: 'webhook-1',
  });
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  mockModifyBalance.mockResolvedValue({ newBalance: 500 });
});
afterEach(() => {
  process.env = { ...savedEnv };
});

describe('POST /paypal/webhook', () => {
  test.each(['production', 'development', 'test'])('refuses events while unconfigured (NODE_ENV=%s)', async (nodeEnv) => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    process.env.NODE_ENV = nodeEnv;
    for (const missing of ['PAYPAL_CLIENT_ID', 'PAYPAL_SECRET', 'PAYPAL_WEBHOOK_ID']) {
      const value = process.env[missing];
      process.env[missing] = '';
      expect((await post()).status).toBe(503);
      process.env[missing] = value;
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(mockModifyBalance).not.toHaveBeenCalled();
    expect(mockRecordIap).not.toHaveBeenCalled();
  });

  test('refuses an event PayPal does not recognise', async () => {
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url) => paypalApiResponse(url, 'FAILURE')!);
    expect((await post()).status).toBe(401);
    expect(mockModifyBalance).not.toHaveBeenCalled();
  });

  test('grants credits once PayPal confirms the signature', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (url) => paypalApiResponse(url, 'SUCCESS')!);
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.body.data.gold_credits_granted).toBe(500);
    expect(mockModifyBalance).toHaveBeenCalledWith(
      USER_ID, 500, 'gold_credits', 'credit', expect.any(String), 'paypal_capture', REFERENCE_ID,
    );
    const verify = fetchSpy.mock.calls.find(([url]) => String(url).endsWith('/verify-webhook-signature'));
    expect(JSON.parse(String(verify?.[1]?.body)).webhook_id).toBe('webhook-1');
  });
});

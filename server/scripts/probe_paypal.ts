/**
 * probe_paypal.ts
 *
 * Smoke-tests the PayPal sandbox integration end-to-end without needing
 * a browser or a public webhook URL.
 *
 * Steps:
 *   1. Verify PayPal sandbox credentials → fetch an access token
 *   2. Create a real checkout order on sandbox → log the approve_url
 *   3. Send an unsigned PAYMENT.CAPTURE.COMPLETED webhook to the running
 *      server and verify it is refused and grants nothing
 *
 * Prerequisites:
 *   - .env has PAYPAL_MODE=sandbox, PAYPAL_CLIENT_ID, PAYPAL_SECRET
 *   - Server is running on PORT (default 3000)
 *   - A valid USER_ID exists in the DB (set via env var PROBE_USER_ID or
 *     the script picks the first user from player_states)
 *
 * Usage:
 *   npx tsx scripts/probe_paypal.ts
 */

import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { oltpPool, closeConnections } from '@las-flores/infra';
import { closeRedis } from '@las-flores/infra';

dotenv.config();
dotenv.config({ path: path.resolve(process.cwd(), '../.env') });

const PAYPAL_MODE = process.env.PAYPAL_MODE || 'sandbox';
const PAYPAL_API_BASE =
  PAYPAL_MODE === 'live'
    ? 'https://api-m.paypal.com'
    : 'https://api-m.sandbox.paypal.com';
const PAYPAL_CLIENT_ID = process.env.PAYPAL_CLIENT_ID;
const PAYPAL_SECRET = process.env.PAYPAL_SECRET;
const SERVER_PORT = process.env.PORT || '3000';
const SERVER_URL = `http://localhost:${SERVER_PORT}`;
const AMOUNT_USD = 5.00;

let hasFailures = false;
function ok(msg: string) { console.log(`  ✅ ${msg}`); }
function fail(msg: string) { hasFailures = true; console.error(`  ❌ ${msg}`); }
function info(msg: string) { console.log(`  ℹ  ${msg}`); }
function section(msg: string) { console.log(`\n── ${msg} ──`); }

// ── Step 0: config check ──────────────────────────────────────
function checkConfig(): boolean {
  section('Config');
  if (!PAYPAL_CLIENT_ID || PAYPAL_CLIENT_ID === 'your-paypal-client-id') {
    fail('PAYPAL_CLIENT_ID not set in .env');
    return false;
  }
  if (!PAYPAL_SECRET || PAYPAL_SECRET === 'your-paypal-secret') {
    fail('PAYPAL_SECRET not set in .env');
    return false;
  }
  ok(`PAYPAL_MODE=${PAYPAL_MODE}`);
  ok(`PAYPAL_API_BASE=${PAYPAL_API_BASE}`);
  return true;
}

// ── Step 1: get access token ──────────────────────────────────
async function getAccessToken(): Promise<string> {
  section('Step 1 — PayPal OAuth (sandbox credentials)');
  const credentials = Buffer.from(`${PAYPAL_CLIENT_ID}:${PAYPAL_SECRET}`).toString('base64');
  const res = await fetch(`${PAYPAL_API_BASE}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Token fetch failed ${res.status}: ${text}`);
  }
  const data = await res.json() as { access_token: string; expires_in: number };
  ok(`Access token obtained (expires in ${data.expires_in}s)`);
  return data.access_token;
}

// ── Step 2: create a checkout order via our server ────────────
async function createCheckoutOrder(userId: string): Promise<{ orderId: string; referenceId: string; approveUrl: string }> {
  section('Step 2 — Create checkout order via POST /paypal/checkout');

  // We call the server endpoint directly with a fake auth cookie.
  // Since we're hitting the server from within the same machine in dev,
  // we use the dev-login route to get a real session cookie first.
  info(`Logging in as userId=${userId}`);
  const loginRes = await fetch(`${SERVER_URL}/api/auth/dev-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId }),
  });
  if (!loginRes.ok) {
    throw new Error(`dev-login failed: ${loginRes.status} ${await loginRes.text()}`);
  }
  const setCookie = loginRes.headers.get('set-cookie');
  if (!setCookie) throw new Error('No set-cookie header from dev-login');
  const cookie = setCookie.split(';')[0]; // grab token=xxx part
  ok(`Session cookie obtained`);

  const checkoutRes = await fetch(`${SERVER_URL}/api/paypal/checkout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ amount_usd: AMOUNT_USD }),
  });
  if (!checkoutRes.ok) {
    throw new Error(`/paypal/checkout failed: ${checkoutRes.status} ${await checkoutRes.text()}`);
  }
  const body = await checkoutRes.json() as {
    success: boolean;
    data: { order_id: string; reference_id: string; approve_url: string };
  };
  ok(`Order created: order_id=${body.data.order_id}`);
  ok(`reference_id=${body.data.reference_id}`);
  info(`approve_url (open in browser to complete real payment):`);
  info(`  ${body.data.approve_url}`);
  return {
    orderId: body.data.order_id,
    referenceId: body.data.reference_id,
    approveUrl: body.data.approve_url,
  };
}

// ── Step 3: a forged webhook must be refused ──────────────────
// Only PayPal can sign an event, so granting credits needs a real sandbox payment through the approve_url.
async function checkForgedWebhookRefused(userId: string, referenceId: string): Promise<void> {
  section('Step 3 — Unsigned PAYMENT.CAPTURE.COMPLETED webhook is refused');
  const res = await fetch(`${SERVER_URL}/api/paypal/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: randomUUID(),
      event_type: 'PAYMENT.CAPTURE.COMPLETED',
      resource: {
        id: randomUUID(),
        status: 'COMPLETED',
        amount: { value: AMOUNT_USD.toFixed(2), currency_code: 'USD' },
        custom_id: userId,
        purchase_units: [{ reference_id: referenceId, custom_id: userId }],
      },
    }),
  });
  if (res.status === 401) ok('Forged webhook refused (401)');
  else if (res.status === 503) fail('Webhook refuses everything (503): PAYPAL_WEBHOOK_ID is not set on the server');
  else fail(`Forged webhook returned ${res.status}: ${await res.text()}`);

  const { rows } = await oltpPool.query(
    `SELECT 1 FROM bank_transactions WHERE reference_id = $1 AND reference_type = 'paypal_capture'`,
    [referenceId]
  );
  if (rows.length === 0) ok('No credits were granted');
  else fail(`Forged webhook granted credits for reference_id=${referenceId}`);
}

// ── Main ──────────────────────────────────────────────────────
async function main() {
  console.log('=== PayPal Sandbox Integration Probe ===');
  console.log(`Target: ${SERVER_URL} | PayPal: ${PAYPAL_API_BASE}`);

  try {
    if (!checkConfig()) {
      console.log('\nAdd PAYPAL_CLIENT_ID and PAYPAL_SECRET to your .env and retry.');
      process.exitCode = 1;
      return;
    }

    // Resolve test user: prefer PROBE_USER_ID env, else pick first from player_states
    let userId = process.env.PROBE_USER_ID;
    if (!userId) {
      const client = await oltpPool.connect();
      try {
        const { rows } = await client.query(
          `SELECT user_id FROM player_states LIMIT 1`
        );
        if (rows.length === 0) throw new Error('No users in player_states — run the dev seed first');
        userId = rows[0].user_id as string;
        info(`Auto-selected userId=${userId} (set PROBE_USER_ID env var to override)`);
      } finally {
        client.release();
      }
    }

    // Step 1: verify sandbox credentials work
    await getAccessToken();

    // Step 2: create a real order through our server
    const { referenceId } = await createCheckoutOrder(userId);

    // Step 3: a webhook PayPal did not sign must grant nothing
    await checkForgedWebhookRefused(userId, referenceId);

    if (hasFailures) {
      console.log('\n=== PROBE COMPLETED WITH FAILURES ❌ ===\n');
      process.exitCode = 1;
    } else {
      console.log('\n=== All checks passed ✅ ===\n');
    }
  } catch (err) {
    console.error('\n=== PROBE FAILED ===');
    console.error(err);
    process.exitCode = 1;
  } finally {
    await closeConnections();
    await closeRedis();
  }
}

main();

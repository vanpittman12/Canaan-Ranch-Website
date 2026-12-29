#!/usr/bin/env node
/**
 * Opt-in Intuit sandbox flow. Does nothing unless QBO_SANDBOX_TEST=1 and
 * sandbox client credentials are set. Never run against a live company.
 *
 *   QBO_SANDBOX_TEST=1 QBO_ENVIRONMENT=sandbox QBO_CLIENT_ID=... QBO_CLIENT_SECRET=... \
 *     QBO_SANDBOX_REALM_ID=... QBO_SANDBOX_ACCESS_TOKEN=... QBO_SANDBOX_CUSTOMER_ID=... \
 *     QBO_SANDBOX_ITEM_ID=... node scripts/qbo-sandbox-flow.mjs
 *
 * Checks the assumptions invoice recovery depends on:
 * - SyncToken changes when an invoice is edited
 * - repeating the same requestid returns the original response, including after a later edit
 * - an update with a stale SyncToken is rejected
 */
if (process.env.QBO_SANDBOX_TEST !== "1") {
  console.log("Skipped. Set QBO_SANDBOX_TEST=1 and sandbox credentials to run.");
  process.exit(0);
}
if (process.env.QBO_ENVIRONMENT !== "sandbox") {
  console.error("Refusing to run: QBO_ENVIRONMENT must be sandbox.");
  process.exit(1);
}
if (!process.env.QBO_CLIENT_ID || !process.env.QBO_CLIENT_SECRET) {
  console.error("Set QBO_CLIENT_ID and QBO_CLIENT_SECRET for the sandbox app.");
  process.exit(1);
}

const realm = process.env.QBO_SANDBOX_REALM_ID;
const token = process.env.QBO_SANDBOX_ACCESS_TOKEN;
const customerId = process.env.QBO_SANDBOX_CUSTOMER_ID;
const itemId = process.env.QBO_SANDBOX_ITEM_ID;
if (!realm || !token || !customerId || !itemId) {
  console.log(`
Sandbox app credentials are present, but this run has no sandbox company token.
Set QBO_SANDBOX_REALM_ID, QBO_SANDBOX_ACCESS_TOKEN, QBO_SANDBOX_CUSTOMER_ID, and
QBO_SANDBOX_ITEM_ID after connecting a sandbox company. This script will not
contact production QuickBooks.
`);
  process.exit(0);
}

const base = `https://sandbox-quickbooks.api.intuit.com/v3/company/${realm}`;

async function qbo(path, init = {}) {
  const response = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const body = await response.text();
  return { status: response.status, body, json: body ? JSON.parse(body) : null };
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

const createId = `sandbox-create-${Date.now()}`.slice(0, 50);
const created = await qbo(`/invoice?minorversion=75&requestid=${createId}`, {
  method: "POST",
  body: JSON.stringify({
    CustomerRef: { value: customerId },
    Line: [
      {
        DetailType: "SalesItemLineDetail",
        Amount: 10,
        SalesItemLineDetail: { ItemRef: { value: itemId }, Qty: 1, UnitPrice: 10 },
      },
    ],
  }),
});
assert(created.status === 200, `create failed: ${created.body}`);
const invoice = created.json.Invoice;
const createdToken = invoice.SyncToken;

const edited = await qbo(`/invoice?minorversion=75&requestid=sandbox-edit-${Date.now()}`.slice(0, 80), {
  method: "POST",
  body: JSON.stringify({
    Id: invoice.Id,
    SyncToken: createdToken,
    sparse: true,
    PrivateNote: "sandbox edit",
  }),
});
assert(edited.status === 200, `edit failed: ${edited.body}`);
assert(edited.json.Invoice.SyncToken !== createdToken, "SyncToken did not change after an edit");

const replay = await qbo(`/invoice?minorversion=75&requestid=${createId}`, {
  method: "POST",
  body: JSON.stringify({
    CustomerRef: { value: customerId },
    Line: [
      {
        DetailType: "SalesItemLineDetail",
        Amount: 10,
        SalesItemLineDetail: { ItemRef: { value: itemId }, Qty: 1, UnitPrice: 10 },
      },
    ],
  }),
});
assert(replay.status === 200, `requestid replay failed: ${replay.body}`);
assert(replay.json.Invoice.Id === invoice.Id, "requestid replay created a second invoice");
assert(replay.json.Invoice.SyncToken === createdToken, "requestid replay did not return the original SyncToken");

const stale = await qbo(`/invoice?minorversion=75&requestid=sandbox-stale-${Date.now()}`.slice(0, 80), {
  method: "POST",
  body: JSON.stringify({
    Id: invoice.Id,
    SyncToken: createdToken,
    sparse: true,
    PrivateNote: "stale write",
  }),
});
assert(stale.status !== 200, "stale SyncToken was accepted");
assert(/5010|Stale Object/i.test(stale.body), `stale write was not a stale-object rejection: ${stale.body}`);

console.log("Sandbox checks passed: SyncToken changed, requestid replayed the original response, stale token rejected.");

/**
 * In-process QuickBooks Accounting API mock. Used when QBO_ENVIRONMENT=mock
 * so tests and the preview Worker never contact a live company.
 */
export type MockInvoice = {
  Id: string;
  SyncToken: string;
  DocNumber: string;
  PrivateNote: string;
  EmailStatus: string;
  TotalAmt: number;
  Balance: number;
  DueDate?: string;
  TxnDate?: string;
  LinkedTxn?: Array<{ TxnId: string; TxnType: string }>;
  TxnTaxDetail?: { TotalTax: number };
  CustomerRef: { value: string; name?: string };
  Line: unknown[];
  voided: boolean;
  MetaData: { CreateTime: string; LastUpdatedTime: string };
};

export type MockPayment = {
  Id: string;
  TotalAmt: number;
  TxnDate: string;
  Line: Array<{ Amount: number; LinkedTxn: Array<{ TxnId: string; TxnType: string }> }>;
};

export type MockCreditMemo = {
  Id: string;
  TotalAmt: number;
  TxnDate: string;
  Line: Array<{ Amount: number; LinkedTxn: Array<{ TxnId: string; TxnType: string }> }>;
};

export type MockCustomer = {
  Id: string;
  DisplayName: string;
  PrimaryEmailAddr?: { Address: string };
};

export type MockItem = { Id: string; Name: string; Type: string };

type RequestRecord = { status: number; body: unknown };

export type QboMockState = {
  realmId: string;
  nextId: number;
  customers: MockCustomer[];
  items: MockItem[];
  invoices: MockInvoice[];
  payments: MockPayment[];
  creditMemos: MockCreditMemo[];
  requests: Map<string, RequestRecord>;
  failNextPaymentRead: boolean;
  writes: string[];
  failNextCreate: boolean;
  timeoutAfterCreate: boolean;
  failNextQuery: boolean;
  salesTaxRate: number;
  refreshCount: number;
  lastRefreshToken: string | null;
  revoked: boolean;
};

export function createQboMockState(): QboMockState {
  return {
    realmId: "mock-realm",
    nextId: 1,
    customers: [],
    items: [
      { Id: "1", Name: "Gopher tortoise acceptance", Type: "Service" },
      { Id: "2", Name: "Services", Type: "Service" },
    ],
    invoices: [],
    payments: [],
    creditMemos: [],
    requests: new Map(),
    failNextPaymentRead: false,
    writes: [],
    failNextCreate: false,
    timeoutAfterCreate: false,
    failNextQuery: false,
    salesTaxRate: 0,
    refreshCount: 0,
    lastRefreshToken: "mock-refresh-token",
    revoked: false,
  };
}

let shared = createQboMockState();

export function getQboMockState() {
  return shared;
}

export function resetQboMockState() {
  shared = createQboMockState();
  return shared;
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function snapshotResponse(body: unknown) {
  return structuredClone(body);
}

function parseQuery(url: URL) {
  return {
    requestid: url.searchParams.get("requestid"),
    query: url.searchParams.get("query") ?? "",
    operation: url.searchParams.get("operation"),
  };
}

export async function handleQboMockRequest(
  input: RequestInfo | URL,
  init?: RequestInit,
  state: QboMockState = shared,
): Promise<Response> {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  const method = (init?.method ?? "GET").toUpperCase();
  const { requestid, query, operation } = parseQuery(url);

  if (url.pathname.includes("/oauth2/") || url.href.includes("tokens/bearer") || url.href.includes("tokens/revoke")) {
    return handleOAuth(url, init, state);
  }

  if (state.revoked) {
    return json(401, { Fault: { Error: [{ Message: "Token revoked" }] } });
  }

  if (requestid && state.requests.has(requestid) && method === "POST") {
    const prior = state.requests.get(requestid)!;
    return json(prior.status, prior.body);
  }

  if (url.pathname.endsWith("/query") || url.searchParams.has("query")) {
    return handleQuery(query, state);
  }

  if (method === "GET" && /\/invoice\/[^/]+$/.test(url.pathname)) {
    const id = url.pathname.split("/").pop()!;
    const invoice = state.invoices.find((row) => row.Id === id);
    if (!invoice) {
      return json(400, { Fault: { Error: [{ Message: "Object Not Found", code: "610" }] } });
    }
    return json(200, { Invoice: invoice });
  }

  if (method === "GET" && /\/customer\/[^/]+$/.test(url.pathname)) {
    const id = url.pathname.split("/").pop()!;
    const customer = state.customers.find((row) => row.Id === id);
    if (!customer) {
      return json(400, { Fault: { Error: [{ Message: "Object Not Found", code: "610" }] } });
    }
    return json(200, { Customer: customer });
  }

  if (method === "POST" && url.pathname.endsWith("/invoice") && operation === "void") {
    const body = JSON.parse(String(init?.body ?? "{}")) as { Id: string; SyncToken: string };
    const invoice = state.invoices.find((row) => row.Id === body.Id);
    if (!invoice) {
      return json(400, { Fault: { Error: [{ Message: "Object Not Found", code: "610" }] } });
    }
    if (body.SyncToken !== invoice.SyncToken) {
      return json(400, { Fault: { Error: [{ Message: "Stale Object", code: "5010" }] } });
    }
    state.writes.push("void");
    invoice.voided = true;
    invoice.TotalAmt = 0;
    invoice.Balance = 0;
    invoice.PrivateNote = `Voided ${invoice.PrivateNote}`.trim();
    invoice.SyncToken = String(Number(invoice.SyncToken) + 1);
    const payload = { Invoice: snapshotResponse(invoice) };
    if (requestid) {
      state.requests.set(requestid, { status: 200, body: payload });
    }
    return json(200, payload);
  }

  if (method === "POST" && url.pathname.endsWith("/invoice")) {
    if (state.failNextCreate) {
      state.failNextCreate = false;
      return json(503, { Fault: { Error: [{ Message: "QuickBooks unavailable" }] } });
    }
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      Id?: string;
      SyncToken?: string;
      DocNumber?: string;
      PrivateNote?: string;
      TxnDate?: string;
      CustomerRef: { value: string };
      Line: Array<{ Amount: number }>;
      EmailStatus?: string;
      sparse?: boolean;
    };
    const taxed = (amount: number) => Math.round(amount * (1 + state.salesTaxRate) * 100) / 100;
    state.writes.push(body.Id ? "update" : "create");
    if (body.Id) {
      const invoice = state.invoices.find((row) => row.Id === body.Id);
      if (!invoice) {
        return json(400, { Fault: { Error: [{ Message: "Object Not Found", code: "610" }] } });
      }
      if (body.SyncToken !== invoice.SyncToken) {
        return json(400, { Fault: { Error: [{ Message: "Stale Object", code: "5010" }] } });
      }
      if (invoice.EmailStatus === "EmailSent" || invoice.Balance < invoice.TotalAmt) {
        return json(400, { Fault: { Error: [{ Message: "Invoice is sent or paid" }] } });
      }
      invoice.Line = body.Line ?? invoice.Line;
      invoice.PrivateNote = body.PrivateNote ?? invoice.PrivateNote;
      invoice.TxnDate = body.TxnDate ?? invoice.TxnDate;
      if (body.CustomerRef) {
        invoice.CustomerRef = body.CustomerRef;
      }
      const lineTotal = (body.Line ?? []).reduce((sum, line) => sum + Number(line.Amount || 0), 0);
      invoice.TotalAmt = taxed(lineTotal);
      invoice.Balance = invoice.TotalAmt;
      invoice.TxnTaxDetail = { TotalTax: Math.round((invoice.TotalAmt - lineTotal) * 100) / 100 };
      invoice.SyncToken = String(Number(invoice.SyncToken) + 1);
      const payload = { Invoice: snapshotResponse(invoice) };
      if (requestid) {
        state.requests.set(requestid, { status: 200, body: payload });
      }
      return json(200, payload);
    }
    const lineTotal = (body.Line ?? []).reduce((sum, line) => sum + Number(line.Amount || 0), 0);
    const total = taxed(lineTotal);
    const invoice: MockInvoice = {
      Id: String(state.nextId++),
      SyncToken: "0",
      DocNumber: body.DocNumber || String(1000 + state.nextId),
      PrivateNote: body.PrivateNote ?? "",
      TxnDate: body.TxnDate,
      TxnTaxDetail: { TotalTax: Math.round((total - lineTotal) * 100) / 100 },
      EmailStatus: body.EmailStatus || "NotSet",
      TotalAmt: total,
      Balance: total,
      DueDate: body.TxnDate,
      LinkedTxn: [],
      CustomerRef: body.CustomerRef,
      Line: body.Line ?? [],
      voided: false,
      MetaData: { CreateTime: new Date().toISOString(), LastUpdatedTime: new Date().toISOString() },
    };
    state.invoices.push(invoice);
    const payload = { Invoice: snapshotResponse(invoice) };
    if (requestid) {
      state.requests.set(requestid, { status: 200, body: payload });
    }
    if (state.timeoutAfterCreate) {
      state.timeoutAfterCreate = false;
      throw new Error("network timeout after create");
    }
    return json(200, payload);
  }

  if (method === "POST" && (url.pathname.endsWith("/payment") || url.pathname.endsWith("/invoice"))) {
    state.writes.push("unexpected-write");
  }

  if (method === "POST" && url.pathname.endsWith("/customer")) {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      DisplayName: string;
      PrimaryEmailAddr?: { Address: string };
    };
    const existing = state.customers.find(
      (row) => row.DisplayName.toLowerCase() === body.DisplayName.toLowerCase(),
    );
    if (existing) {
      return json(400, {
        Fault: { Error: [{ Message: "Duplicate Name Exists Error", code: "6240" }] },
      });
    }
    const customer: MockCustomer = {
      Id: String(state.nextId++),
      DisplayName: body.DisplayName,
      PrimaryEmailAddr: body.PrimaryEmailAddr,
    };
    state.customers.push(customer);
    const payload = { Customer: snapshotResponse(customer) };
    if (requestid) {
      state.requests.set(requestid, { status: 200, body: payload });
    }
    return json(200, payload);
  }

  return json(404, { Fault: { Error: [{ Message: `Unhandled mock path ${url.pathname}` }] } });
}

function handleQuery(query: string, state: QboMockState) {
  if (state.failNextQuery) {
    state.failNextQuery = false;
    return json(503, { Fault: { Error: [{ Message: "QuickBooks unavailable" }] } });
  }
  const q = query.replace(/\s+/g, " ");
  if (/FROM Customer/i.test(q)) {
    const name = q.match(/DisplayName = '([^']*)'/i)?.[1];
    const id = q.match(/Id = '([^']*)'/i)?.[1];
    const rows = id
      ? state.customers.filter((row) => row.Id === id)
      : name
        ? state.customers.filter((row) => row.DisplayName === name)
        : state.customers;
    return json(200, { QueryResponse: { Customer: rows } });
  }
  if (/FROM Item/i.test(q)) {
    return json(200, { QueryResponse: { Item: state.items } });
  }
  if (/FROM CreditMemo/i.test(q)) {
    const ids = [...q.matchAll(/'([^']+)'/g)].map((match) => match[1]);
    const rows = ids.length > 0 ? state.creditMemos.filter((row) => ids.includes(row.Id)) : state.creditMemos;
    return json(200, { QueryResponse: { CreditMemo: rows } });
  }
  if (/FROM Payment/i.test(q)) {
    if (state.failNextPaymentRead) {
      state.failNextPaymentRead = false;
      return json(503, { Fault: { Error: [{ Message: "QuickBooks unavailable" }] } });
    }
    const ids = [...q.matchAll(/'([^']+)'/g)].map((match) => match[1]);
    const rows = ids.length > 0 ? state.payments.filter((row) => ids.includes(row.Id)) : state.payments;
    return json(200, { QueryResponse: { Payment: rows } });
  }
  if (/FROM Invoice/i.test(q)) {
    const doc = q.match(/DocNumber = '([^']*)'/i)?.[1];
    const idIn = /Id IN \(/i.test(q) ? [...q.matchAll(/'([^']+)'/g)].map((match) => match[1]) : null;
    const createdAfter = q.match(/MetaData\.CreateTime >= '([^']*)'/i)?.[1];
    if (createdAfter && Number.isNaN(Date.parse(createdAfter))) {
      return json(400, {
        Fault: { Error: [{ Message: "Invalid date", Detail: "Invalid date in MetaData.CreateTime", code: "4000" }] },
      });
    }
    let rows = doc
      ? state.invoices.filter((row) => row.DocNumber === doc)
      : idIn
        ? state.invoices.filter((row) => idIn.includes(row.Id))
        : createdAfter
          ? state.invoices.filter((row) => Date.parse(row.MetaData.CreateTime) >= Date.parse(createdAfter))
          : state.invoices;
    const start = Number(q.match(/STARTPOSITION (\d+)/i)?.[1] ?? 1);
    const max = Number(q.match(/MAXRESULTS (\d+)/i)?.[1] ?? 100);
    const page = rows.slice(Math.max(start - 1, 0), Math.max(start - 1, 0) + max);
    return json(200, {
      QueryResponse: { startPosition: start, maxResults: page.length, Invoice: page },
    });
  }
  return json(200, { QueryResponse: {} });
}

async function handleOAuth(url: URL, init: RequestInit | undefined, state: QboMockState) {
  if (url.href.includes("revoke")) {
    state.revoked = true;
    return json(200, {});
  }
  const body = new URLSearchParams(String(init?.body ?? ""));
  const grant = body.get("grant_type");
  if (grant === "authorization_code") {
    state.revoked = false;
    state.lastRefreshToken = "mock-refresh-token";
    return json(200, {
      token_type: "bearer",
      expires_in: 3600,
      refresh_token: state.lastRefreshToken,
      x_refresh_token_expires_in: 8640000,
      access_token: "mock-access-token",
    });
  }
  if (grant === "refresh_token") {
    if (state.revoked) {
      return json(400, { error: "invalid_grant" });
    }
    state.refreshCount += 1;
    state.lastRefreshToken = `mock-refresh-token-${state.refreshCount}`;
    return json(200, {
      token_type: "bearer",
      expires_in: 3600,
      refresh_token: state.lastRefreshToken,
      x_refresh_token_expires_in: 8640000,
      access_token: `mock-access-token-${state.refreshCount}`,
    });
  }
  return json(400, { error: "unsupported_grant_type" });
}

export function recordMockPayment(
  invoiceId: string,
  amount: number,
  txnDate: string,
  state: QboMockState = shared,
) {
  const invoice = state.invoices.find((row) => row.Id === invoiceId);
  if (!invoice) {
    throw new Error("Mock invoice not found.");
  }
  const payment: MockPayment = {
    Id: String(state.nextId++),
    TotalAmt: amount,
    TxnDate: txnDate,
    Line: [{ Amount: amount, LinkedTxn: [{ TxnId: invoice.Id, TxnType: "Invoice" }] }],
  };
  state.payments.push(payment);
  invoice.LinkedTxn = [...(invoice.LinkedTxn ?? []), { TxnId: payment.Id, TxnType: "Payment" }];
  invoice.Balance = Math.max(0, Math.round((invoice.Balance - amount) * 100) / 100);
  invoice.SyncToken = String(Number(invoice.SyncToken) + 1);
  return payment;
}

export function recordMockCredit(
  invoiceId: string,
  amount: number,
  txnDate: string,
  state: QboMockState = shared,
) {
  const invoice = state.invoices.find((row) => row.Id === invoiceId);
  if (!invoice) {
    throw new Error("Mock invoice not found.");
  }
  const credit: MockCreditMemo = {
    Id: String(state.nextId++),
    TotalAmt: amount,
    TxnDate: txnDate,
    Line: [{ Amount: amount, LinkedTxn: [{ TxnId: invoice.Id, TxnType: "Invoice" }] }],
  };
  // Real QuickBooks usually applies the credit through a $0 payment whose lines
  // link both the invoice and the credit memo. Check this in a sandbox later.
  const payment: MockPayment = {
    Id: String(state.nextId++),
    TotalAmt: 0,
    TxnDate: txnDate,
    Line: [
      { Amount: amount, LinkedTxn: [{ TxnId: invoice.Id, TxnType: "Invoice" }] },
      { Amount: amount, LinkedTxn: [{ TxnId: credit.Id, TxnType: "CreditMemo" }] },
    ],
  };
  state.creditMemos.push(credit);
  state.payments.push(payment);
  invoice.LinkedTxn = [...(invoice.LinkedTxn ?? []), { TxnId: payment.Id, TxnType: "Payment" }];
  invoice.Balance = Math.max(0, Math.round((invoice.Balance - amount) * 100) / 100);
  invoice.SyncToken = String(Number(invoice.SyncToken) + 1);
  return credit;
}

export function recordMockDirectCredit(
  invoiceId: string,
  amount: number,
  txnDate: string,
  state: QboMockState = shared,
) {
  const invoice = state.invoices.find((row) => row.Id === invoiceId);
  if (!invoice) {
    throw new Error("Mock invoice not found.");
  }
  const credit: MockCreditMemo = {
    Id: String(state.nextId++),
    TotalAmt: amount,
    TxnDate: txnDate,
    Line: [{ Amount: amount, LinkedTxn: [{ TxnId: invoice.Id, TxnType: "Invoice" }] }],
  };
  state.creditMemos.push(credit);
  invoice.LinkedTxn = [...(invoice.LinkedTxn ?? []), { TxnId: credit.Id, TxnType: "CreditMemo" }];
  invoice.Balance = Math.max(0, Math.round((invoice.Balance - amount) * 100) / 100);
  invoice.SyncToken = String(Number(invoice.SyncToken) + 1);
  return credit;
}

export function qboMockFetch(state: QboMockState = shared): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) =>
    handleQboMockRequest(input, init, state)) as typeof fetch;
}

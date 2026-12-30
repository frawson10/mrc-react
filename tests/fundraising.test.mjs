import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const dom = new JSDOM(
  '<!doctype html><html><body><div id="root"></div></body></html>',
  { url: "https://example.test/admin" },
);
for (const name of [
  "window",
  "document",
  "HTMLElement",
  "HTMLInputElement",
  "Event",
  "MouseEvent",
  "FormData",
  "sessionStorage",
]) {
  Object.defineProperty(globalThis, name, {
    value: dom.window[name],
    configurable: true,
    writable: true,
  });
}
Object.defineProperty(globalThis, "navigator", {
  value: dom.window.navigator,
  configurable: true,
});
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
dom.window.HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
dom.window.HTMLDialogElement.prototype.close = function () {
  this.open = false;
};
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const {
  FundraisingAdmin,
  FundraisingGoals,
  createFundraisingApi,
  dollarsToCents,
  mediaCsv,
} = await import("../.test-server/test-entry.mjs");
const container = document.getElementById("root");
const response = (data) =>
  new Response(JSON.stringify({ data: { success: true, ...data } }), {
    status: 200,
  });
const goals = [
  {
    id: "media",
    title: "Media",
    targetCents: 1640000,
    raisedCents: 391400,
    openingCents: 391400,
    status: "open",
    visible: true,
  },
];
const donation = {
  id: "stripe_ch_fixture",
  source: "stripe",
  amountCents: 10000,
  refundedCents: 0,
  currency: "usd",
  recurring: false,
  paymentStatus: "paid",
  donorName: "Fixture Donor",
  donorEmail: "donor@example.test",
  message: "For Media",
  messageStatus: "provided",
  receivedDate: "2026-12-29",
  paidAt: "2026-12-29T12:00:00.000Z",
  revision: 0,
  allocations: {},
  excludedCents: 0,
  allocatedCents: 0,
  remainingCents: 10000,
  adjustmentRequired: false,
  reviewState: "pending",
  splitPreview: { media: 10000 },
  stripeChargeId: "ch_fixture",
};
const overview = (items = [donation]) => ({
  items,
  nextCursor: null,
  goals,
  revision: 0,
  importStart: "2026-09-15T07:00:00.000Z",
  sync: { lastSuccessAt: null, incomplete: false, lastError: null },
});
async function mount(component, props = {}) {
  const root = createRoot(container);
  await act(async () => root.render(createElement(component, props)));
  return root;
}
async function unmount(root) {
  await act(async () => root.unmount());
}
function button(text) {
  const found = [...container.querySelectorAll("button")].find(
    (item) => item.textContent.trim() === text,
  );
  assert.ok(found, `Button ${text} exists`);
  return found;
}
async function click(element) {
  await act(async () =>
    element.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    ),
  );
}

test("USD parsing is exact and rejects fractional cents, scientific notation and nonpositive gifts", () => {
  assert.equal(dollarsToCents("123.45"), 12345);
  assert.equal(dollarsToCents("0.01"), 1);
  for (const value of ["0", "-1", "1.001", "1e3", "NaN", ""])
    assert.throws(() => dollarsToCents(value));
});
test("the API keeps private requests uncached and sends integer cents using existing admin sessions", async () => {
  const requests = [];
  const api = createFundraisingApi({
    baseUrl: "https://fixture.test",
    fetcher: async (url, options) => {
      requests.push({ url, options });
      return response({ message: "Saved" });
    },
  });
  await api.list("admin-token");
  await api.manual("admin-token", {
    operationId: "unique-operation",
    amountCents: 12345,
    source: "cash",
    receivedDate: "2026-12-29",
    donorName: "Donor",
    message: "Media",
  });
  await api.goals();
  assert.ok(
    requests
      .slice(0, 2)
      .every(
        ({ options }) =>
          options.cache === "no-store" &&
          options.credentials === "omit" &&
          options.referrerPolicy === "no-referrer",
      ),
  );
  assert.equal(JSON.parse(requests[1].options.body).data.amountCents, 12345);
  assert.equal(
    JSON.parse(requests[1].options.body).data.sessionToken,
    "admin-token",
  );
  assert.equal(requests[2].options.method, "GET");
  assert.equal(requests[2].options.body, undefined);
});
test("opening the inbox reads saved records only; a one-click approval includes concurrency and retry protection", async () => {
  const requests = [];
  let approved = false;
  globalThis.fetch = async (url, options) => {
    const payload = JSON.parse(options.body).data;
    requests.push({ url, payload });
    if (url.endsWith("getAdminDonations"))
      return response(overview(approved ? [] : [donation]));
    if (url.endsWith("approveDonation")) {
      approved = true;
      return response({ message: "Allocation approved." });
    }
    throw new Error("Unexpected request");
  };
  const root = await mount(FundraisingAdmin, {
    token: "admin-token",
    onSessionExpired() {},
  });
  assert.ok(container.textContent.includes("Fixture Donor"));
  assert.ok(container.textContent.includes("Imports begin September 15, 2026"));
  assert.ok(requests.every(({ url }) => url.endsWith("getAdminDonations")));
  await click(button("Split evenly"));
  const approval = requests.find(({ url }) =>
    url.endsWith("approveDonation"),
  ).payload;
  assert.equal(approval.action, "equal");
  assert.equal(approval.expectedRevision, 0);
  assert.equal(approval.expectedPaymentRevision, 0);
  assert.match(approval.operationId, /^[\w-]{16,100}$/);
  assert.ok(container.textContent.includes("No gifts waiting for review."));
  await unmount(root);
});
test("Stripe fetch continuation starts only on a click and imports without approving anything", async () => {
  let imports = 0;
  globalThis.fetch = async (url) => {
    if (url.endsWith("getAdminDonations"))
      return response(overview(imports ? [donation] : []));
    if (url.endsWith("fetchDonations")) {
      imports++;
      return response({
        complete: imports === 2,
        imported: 1,
        checked: imports,
        message: "Fetch complete.",
      });
    }
    throw new Error("Unexpected request or automatic allocation");
  };
  const root = await mount(FundraisingAdmin, {
    token: "admin-token",
    onSessionExpired() {},
  });
  assert.equal(imports, 0);
  await click(button("Fetch new donations"));
  assert.equal(imports, 2);
  assert.ok(container.textContent.includes("Fixture Donor"));
  await unmount(root);
});
test("cash form records one full gift for review without approving its allocation", async () => {
  let saved = null;
  globalThis.fetch = async (url, options) => {
    if (url.endsWith("getAdminDonations"))
      return response(
        overview(
          saved
            ? [
                {
                  ...donation,
                  id: "manual_cash",
                  source: "cash",
                  donorName: "Cash Guest",
                },
              ]
            : [],
        ),
      );
    if (url.endsWith("addManualDonation")) {
      saved = JSON.parse(options.body).data;
      return response({ message: "Gift recorded." });
    }
    throw new Error("Unexpected allocation");
  };
  const root = await mount(FundraisingAdmin, {
    token: "admin-token",
    onSessionExpired() {},
  });
  await click(button("Record cash or other gift"));
  const form = container.querySelector("form");
  form.elements.amount.value = "123.45";
  form.elements.donor.value = "Cash Guest";
  form.elements.message.value = "For Media";
  await act(async () =>
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    ),
  );
  assert.equal(saved.amountCents, 12345);
  assert.equal(saved.source, "cash");
  assert.equal(saved.donorName, "Cash Guest");
  assert.ok(container.textContent.includes("Cash Guest"));
  assert.equal(container.querySelector("dialog"), null);
  await unmount(root);
});
test("leaving administration during an in-flight fetch prevents subsequent Stripe fetch chunks", async () => {
  let finish;
  let imports = 0;
  globalThis.fetch = async (url) => {
    if (url.endsWith("getAdminDonations")) return response(overview([]));
    if (url.endsWith("fetchDonations")) {
      imports++;
      return new Promise((resolve) => {
        finish = resolve;
      });
    }
    throw new Error("Unexpected request");
  };
  const root = await mount(FundraisingAdmin, {
    token: "admin-token",
    onSessionExpired() {},
  });
  await click(button("Fetch new donations"));
  await unmount(root);
  await act(async () =>
    finish(response({ complete: false, imported: 1, checked: 1 })),
  );
  assert.equal(imports, 1);
  assert.equal(container.textContent, "");
});
test("expired fundraising sessions invoke the parent logout handler", async () => {
  let expired = 0;
  globalThis.fetch = async () =>
    response({
      success: false,
      sessionExpired: true,
      error: "Session expired",
    });
  const root = await mount(FundraisingAdmin, {
    token: "expired-token",
    onSessionExpired() {
      expired++;
    },
  });
  assert.equal(expired, 1);
  await unmount(root);
});
test("the public block shows approved totals with accessible progress and does not invent zero totals on error", async () => {
  globalThis.fetch = async (url) => {
    assert.match(url, /getFundraisingGoals$/);
    return response({ goals, updatedAt: "2026-12-29T12:00:00Z" });
  };
  const root = await mount(FundraisingGoals, {});
  assert.ok(container.textContent.includes("$3,914.00"));
  assert.match(
    container.querySelector("progress").getAttribute("aria-label"),
    /Media.*3,914/,
  );
  await unmount(root);
  globalThis.fetch = async () => {
    throw new Error("Unavailable");
  };
  const failed = await mount(FundraisingGoals, {});
  assert.ok(container.textContent.includes("temporarily unavailable"));
  assert.equal(container.querySelector("progress"), null);
  assert.equal(container.textContent.includes("$0"), false);
  await unmount(failed);
});
test("Media exports preserve signed corrections, identify the opening balance, and neutralize spreadsheet formulas", () => {
  const csv = mediaCsv(
    [
      {
        receivedDate: "2026-12-29",
        approvedAt: "2026-12-29T20:00:00Z",
        action: "reverse",
        source: "cash",
        paymentId: "cash_1",
        donorName: '=HYPERLINK("example")',
        allocations: { media: -500 },
        note: "Correction\nVerified",
      },
    ],
    391400,
    "2026-09-15T07:00:00.000Z",
  );
  assert.ok(csv.includes("Before 2026-09-15"));
  assert.ok(csv.includes("opening_balance"));
  assert.ok(csv.includes('"-5"'));
  assert.ok(csv.includes("'=HYPERLINK"));
  assert.ok(csv.includes("Correction\nVerified"));
});

import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const dom = new JSDOM(
  '<!doctype html><html><body><div id="test-root"></div></body></html>',
  { url: "https://example.test" },
);
for (const name of [
  "window",
  "document",
  "HTMLElement",
  "HTMLInputElement",
  "Event",
  "MouseEvent",
  "sessionStorage",
])
  Object.defineProperty(globalThis, name, {
    value: dom.window[name],
    configurable: true,
    writable: true,
  });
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
const { createRoot, hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { MemoryRouter, useNavigate } = await import("react-router-dom");
const {
  AdminPage,
  CancellationPage,
  ConfirmationPage,
  SuiteReservations,
  SiteChrome,
} = await import("../.test-server/test-entry.mjs");
const container = document.getElementById("test-root");
const response = (data) =>
  new Response(JSON.stringify({ data }), { status: 200 });
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function button(label) {
  const element = [...container.querySelectorAll("button")].find(
    (item) => item.textContent.trim() === label,
  );
  assert.ok(element, `Button ${label} exists`);
  return element;
}
async function click(element) {
  await act(async () =>
    element.dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
}
async function enter(element, value) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    ).set.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
let navigate;
function Harness({ component }) {
  navigate = useNavigate();
  return createElement(component);
}
async function mount(component, path) {
  const root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [path] },
        createElement(Harness, { component }),
      ),
    ),
  );
  return root;
}
async function unmount(root) {
  await act(async () => root.unmount());
  sessionStorage.clear();
}
test("late admin refresh cannot restore a logged-out session or guest data", async () => {
  sessionStorage.setItem("mrc_admin_session", "test-session");
  const pending = deferred();
  let reads = 0;
  globalThis.fetch = async (url) => {
    if (url.endsWith("getAdminReservations")) {
      reads += 1;
      return reads === 1
        ? response({
            success: true,
            reservationsBySuite: {
              "St. Scholastica": [
                {
                  reservationId: "private-record",
                  name: "Private Test Guest",
                  startDate: "2027-03-01",
                  endDate: "2027-03-03",
                },
              ],
            },
          })
        : pending.promise;
    }
    if (url.endsWith("logoutAdminSession")) return response({ success: true });
    throw new Error("Unexpected request");
  };
  const root = await mount(AdminPage, "/admin");
  assert.ok(container.textContent.includes("Log out"));
  await click(button("Refresh"));
  await click(button("Log out"));
  await act(async () =>
    pending.resolve(
      response({
        success: true,
        reservationsBySuite: {
          "St. Scholastica": [
            {
              name: "Private Test Guest",
              startDate: "2027-03-01",
              endDate: "2027-03-03",
            },
          ],
        },
      }),
    ),
  );
  assert.equal(sessionStorage.getItem("mrc_admin_session"), null);
  assert.equal(container.textContent.includes("Private Test Guest"), false);
  assert.ok(container.querySelector('input[type="password"]'));
  await unmount(root);
});
test("expired admin session removes the token and private records", async () => {
  sessionStorage.setItem("mrc_admin_session", "expired");
  globalThis.fetch = async () =>
    response({
      success: false,
      sessionExpired: true,
      error: "Session expired.",
    });
  const root = await mount(AdminPage, "/admin");
  assert.equal(sessionStorage.getItem("mrc_admin_session"), null);
  assert.ok(container.textContent.includes("Session expired."));
  await unmount(root);
});
function staffCancellationFixture(options = {}) {
  const calls = [];
  let record = {
    reservationId: "staffCancellationStay",
    suite: "St. Benedict",
    name: "Phone Request Guest",
    email: "caller@example.test",
    phone: "555-0100",
    startDate: "2099-03-10",
    endDate: "2099-03-12",
    nights: 2,
    status: "confirmed",
    paymentReceived: true,
    paymentIntentId: "pi_example_deposit",
    depositAmount: 12000,
    ...options.record,
  };
  sessionStorage.setItem("mrc_admin_session", "staff-session");
  globalThis.fetch = async (url, init) => {
    calls.push({ url, data: JSON.parse(init.body).data });
    if (url.endsWith("getAdminReservations")) {
      if (options.refreshFails && calls.length > 1)
        throw new Error("Network unavailable");
      return response({
        success: true,
        reservationsBySuite: { "St. Benedict": [record] },
      });
    }
    if (url.endsWith("cancelAdminReservation")) {
      if (options.pending) return options.pending.promise;
      if (!options.failure || options.savedCancelled)
        record = {
          ...record,
          status: "cancelled",
          refundId: "re_example_deposit",
        };
      return response(
        options.failure
          ? { success: false, error: options.failure }
          : { ...record, success: true },
      );
    }
    if (url.endsWith("logoutAdminSession")) return response({ success: true });
    throw new Error(`Unexpected fixture request ${url}`);
  };
  return calls;
}
async function reviewStaffCancellation() {
  await click(button("Cancel a reservation"));
  const input = container.querySelector('dialog input[type="search"]');
  await enter(input, "caller@example.test");
  assert.match(container.querySelector("dialog").textContent, /St\. Benedict/);
  await click(button("Review cancellation"));
}
test("staff can search across suites, keep a stay, then cancel its deposit and release its schedule", async () => {
  const calls = staffCancellationFixture();
  const root = await mount(AdminPage, "/admin");
  await reviewStaffCancellation();
  assert.match(
    container.querySelector("dialog").textContent,
    /\$120 deposit refund/,
  );
  assert.equal(
    calls.filter((call) => call.url.endsWith("cancelAdminReservation")).length,
    0,
  );
  await click(button("Keep reservation"));
  assert.match(container.textContent, /Phone Request Guest/);
  await reviewStaffCancellation();
  await click(button("Confirm cancellation"));
  assert.match(
    container.querySelector('[role="status"]').textContent,
    /reserved dates have been released/,
  );
  assert.match(
    container.querySelector('[role="status"]').textContent,
    /refund request was submitted to Stripe/,
  );
  assert.doesNotMatch(
    container.querySelector(".admin-suite-grid").textContent,
    /Phone Request Guest/,
  );
  const mutation = calls.filter((call) =>
    call.url.endsWith("cancelAdminReservation"),
  );
  assert.equal(mutation.length, 1);
  assert.deepEqual(mutation[0].data, {
    reservationID: "staffCancellationStay",
    suite: "St. Benedict",
    sessionToken: "staff-session",
  });
  await click(button("St. Benedict"));
  assert.match(container.querySelector("tbody").textContent, /cancelled/);
  assert.match(container.querySelector("tbody").textContent, /Refund recorded/);
  await click(button("Cancel a reservation"));
  assert.match(
    container.querySelector("dialog").textContent,
    /No matching future reservations/,
  );
  await unmount(root);
});
test("a failed Stripe refund keeps the saved stay on the schedule and is not retried", async () => {
  const calls = staffCancellationFixture({
    failure: "Stripe could not submit the refund.",
  });
  const root = await mount(AdminPage, "/admin");
  await reviewStaffCancellation();
  await click(button("Confirm cancellation"));
  assert.match(
    container.querySelector('[role="alert"]').textContent,
    /saved reservation is still active/,
  );
  assert.match(
    container.querySelector(".admin-suite-grid").textContent,
    /Phone Request Guest/,
  );
  assert.equal(
    calls.filter((call) => call.url.endsWith("cancelAdminReservation")).length,
    1,
  );
  await unmount(root);
});
test("a saved cancellation survives a failed list refresh without restoring the blocked stay", async () => {
  staffCancellationFixture({ refreshFails: true });
  const root = await mount(AdminPage, "/admin");
  await reviewStaffCancellation();
  await click(button("Confirm cancellation"));
  assert.match(
    container.querySelector('[role="alert"]').textContent,
    /Cancellation succeeded/,
  );
  assert.doesNotMatch(
    container.querySelector(".admin-suite-grid").textContent,
    /Phone Request Guest/,
  );
  await unmount(root);
});
test("a later email failure checks the saved cancellation without resubmitting the refund", async () => {
  const calls = staffCancellationFixture({
    failure: "Guest email could not be sent.",
    savedCancelled: true,
  });
  const root = await mount(AdminPage, "/admin");
  await reviewStaffCancellation();
  await click(button("Confirm cancellation"));
  assert.match(
    container.querySelector('[role="status"]').textContent,
    /saved reservation is cancelled/,
  );
  assert.match(
    container.querySelector('[role="alert"]').textContent,
    /Verify the deposit refund and guest notification/,
  );
  assert.doesNotMatch(
    container.querySelector(".admin-suite-grid").textContent,
    /Phone Request Guest/,
  );
  assert.equal(
    calls.filter((call) => call.url.endsWith("cancelAdminReservation")).length,
    1,
  );
  await unmount(root);
});
test("a paid stay missing a Stripe reference cannot submit a misleading automatic refund", async () => {
  const calls = staffCancellationFixture({
    record: { paymentIntentId: null, source: "admin" },
  });
  const root = await mount(AdminPage, "/admin");
  await reviewStaffCancellation();
  assert.match(
    container.querySelector('[role="alert"]').textContent,
    /no Stripe payment reference/,
  );
  assert.equal(button("Confirm cancellation").disabled, true);
  assert.equal(
    calls.filter((call) => call.url.endsWith("cancelAdminReservation")).length,
    0,
  );
  await click(button("Keep reservation"));
  assert.match(
    container.querySelector(".admin-suite-grid").textContent,
    /Phone Request Guest/,
  );
  await unmount(root);
});
test("late cancellation results cannot restore guest data or success messages after logout", async () => {
  const pending = deferred();
  const calls = staffCancellationFixture({ pending });
  const root = await mount(AdminPage, "/admin");
  await reviewStaffCancellation();
  await click(button("Confirm cancellation"));
  assert.equal(button("Cancelling…").disabled, true);
  await click(button("Log out"));
  await act(async () =>
    pending.resolve(response({ success: true, status: "cancelled" })),
  );
  assert.equal(sessionStorage.getItem("mrc_admin_session"), null);
  assert.doesNotMatch(
    container.textContent,
    /Phone Request Guest|refund request was submitted/,
  );
  assert.equal(
    calls.filter((call) => call.url.endsWith("getAdminReservations")).length,
    1,
  );
  await unmount(root);
});
test("stale lookup cannot replace a new token preview, and cancellation uses the verified token", async () => {
  const pending = deferred();
  const calls = [];
  globalThis.fetch = async (url, options) => {
    const data = JSON.parse(options.body).data;
    calls.push({ url, data });
    if (url.endsWith("lookupReservationForCancellation"))
      return pending.promise;
    if (url.endsWith("getCancellableReservation"))
      return response({
        success: true,
        reservationId: "reservationB",
        name: "Guest B",
        suite: "St. Benedict",
        startDate: "2027-03-10",
        endDate: "2027-03-12",
      });
    if (url.endsWith("cancelReservationByToken"))
      return response({
        success: true,
        reservationId: "reservationB",
        status: "cancelled",
      });
    throw new Error("Unexpected request");
  };
  const root = await mount(CancellationPage, "/cancel-reservation");
  const fields = container.querySelectorAll("input");
  await enter(fields[0], "reservationA");
  await enter(fields[1], "a@example.test");
  await act(async () =>
    container
      .querySelector("form")
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  assert.ok(fields[0].disabled && fields[1].disabled);
  await act(async () => navigate("/cancel-reservation?token=verified-token-B"));
  await act(async () =>
    pending.resolve(
      response({
        success: true,
        reservationId: "reservationA",
        name: "Guest A",
      }),
    ),
  );
  assert.ok(container.textContent.includes("Guest B"));
  assert.equal(container.textContent.includes("Guest A"), false);
  await click(button("Cancel this reservation"));
  await click(button("Confirm cancellation"));
  const cancellation = calls.find((call) =>
    call.url.endsWith("cancelReservationByToken"),
  );
  assert.deepEqual(cancellation.data, { token: "verified-token-B" });
  await unmount(root);
});
test("changing a loading confirmation to a cancelled route clears the spinner", async () => {
  const pending = deferred();
  globalThis.fetch = async () => pending.promise;
  const root = await mount(
    ConfirmationPage,
    "/reservation/confirm?session_id=cs_test_pending",
  );
  assert.ok(container.textContent.includes("Checking your payment"));
  await act(async () => navigate("/reservation/confirm?checkout=cancelled"));
  assert.equal(container.textContent.includes("Checking your payment"), false);
  assert.ok(container.textContent.includes("Checkout cancelled"));
  await act(async () =>
    pending.resolve(
      response({ success: true, paymentReceived: true, status: "confirmed" }),
    ),
  );
  assert.equal(container.textContent.includes("Reservation confirmed"), false);
  await unmount(root);
});
test("query-string checkout and emailed cancellation links hydrate without replacing prerendered markup", async () => {
  const requests = [];
  globalThis.fetch = async (url) => {
    requests.push(url);
    return response({
      success: false,
      error: "This fixture link has expired.",
    });
  };
  const cases = [
    [
      SuiteReservations,
      "/retreats",
      "?checkout=cancelled",
      "Checkout was cancelled before payment",
    ],
    [
      ConfirmationPage,
      "/reservation/confirm",
      "?checkout=cancelled",
      "Checkout cancelled",
    ],
    [
      CancellationPage,
      "/cancel-reservation",
      "?token=fixture-token",
      "This fixture link has expired.",
    ],
  ];
  for (const [component, path, search, expected] of cases) {
    const renderAt = (location) =>
      createElement(
        MemoryRouter,
        { initialEntries: [location] },
        createElement(component, { search: "" }),
      );
    container.innerHTML = renderToString(renderAt(path));
    const errors = [];
    let root;
    await act(async () => {
      root = hydrateRoot(container, renderAt(path + search), {
        onRecoverableError: (error) => errors.push(error.message),
      });
    });
    assert.deepEqual(errors, [], path);
    assert.ok(container.textContent.includes(expected), path);
    await unmount(root);
  }
  assert.equal(
    requests.length,
    1,
    "Only the synthetic cancellation preview is requested",
  );
  assert.ok(requests[0].endsWith("getCancellableReservation"));
});
test("returning from an open mobile menu to desktop unlocks the page", async () => {
  const listeners = new Set();
  let desktop = false;
  const originalMatchMedia = window.matchMedia;
  const originalRequestFrame = window.requestAnimationFrame;
  const originalCancelFrame = window.cancelAnimationFrame;
  window.matchMedia = () => ({
    get matches() {
      return desktop;
    },
    addEventListener: (_event, listener) => listeners.add(listener),
    removeEventListener: (_event, listener) => listeners.delete(listener),
  });
  window.requestAnimationFrame = (callback) => setTimeout(callback, 0);
  window.cancelAnimationFrame = clearTimeout;
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(
            SiteChrome,
            {
              pages: {},
              path: "/",
              search: "",
              branch: null,
              operational: false,
            },
            createElement("p", null, "Page content"),
          ),
        ),
      ),
    );
    await click(container.querySelector(".menu-toggle"));
    assert.equal(container.querySelector("main").hasAttribute("inert"), true);
    assert.equal(document.body.classList.contains("menu-open"), true);
    desktop = true;
    await act(async () => listeners.forEach((listener) => listener()));
    assert.equal(container.querySelector("main").hasAttribute("inert"), false);
    assert.equal(document.body.classList.contains("menu-open"), false);
    assert.equal(
      container.querySelector(".menu-toggle").getAttribute("aria-expanded"),
      "false",
    );
  } finally {
    await unmount(root);
    window.matchMedia = originalMatchMedia;
    window.requestAnimationFrame = originalRequestFrame;
    window.cancelAnimationFrame = originalCancelFrame;
  }
  assert.equal(listeners.size, 0, "Viewport listener is removed on unmount");
});

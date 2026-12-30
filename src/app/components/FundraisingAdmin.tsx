import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  fundraisingApi,
  FundraisingError,
  giftMoney,
  dollarsToCents,
  mediaCsv,
  type Donation,
  type DonationPage,
  type FundraisingGoal,
  type HistoryPage,
  type AllocationRequest,
} from "../lib/fundraising-api";
import { ErrorNotice, Modal } from "./ui";
import { GoalCards } from "./FundraisingGoals";

const localDate = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
const dateTime = (value: string | null) =>
  value
    ? new Intl.DateTimeFormat("en-US", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "America/Los_Angeles",
      }).format(new Date(value)) + " Pacific"
    : "Not fetched yet";
const importStartLabel = (value: string) =>
  new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(new Date(value));
const label = (value: string) =>
  ({
    pending: "Needs review",
    partial: "Partly allocated",
    approved: "Reviewed",
    adjustment: "Correction needed",
    unavailable: "Not available to allocate",
  })[value] || value;
const actionLabel = (value: string) =>
  ({
    equal: "Equal split",
    goal: "Designated gift",
    custom: "Custom split",
    reservation: "Reservation payment",
    other: "Other / excluded",
    reverse: "Reversal",
  })[value] || value;
const sum = (lines: Record<string, number>) =>
  Object.values(lines).reduce((value, amount) => value + amount, 0);
type View = "review" | "all" | "history" | "goals" | "media";
type Dialog =
  | { kind: "manual" }
  | { kind: "goal"; goal?: FundraisingGoal }
  | { kind: "allocate" | "reverse"; payment: Donation };

export function FundraisingAdmin({
  token,
  onSessionExpired,
}: {
  token: string;
  onSessionExpired: () => void;
}) {
  const [view, setView] = useState<View>("review");
  const [data, setData] = useState<DonationPage | null>(null);
  const [history, setHistory] = useState<HistoryPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [fetching, setFetching] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [reportFrom, setReportFrom] = useState("");
  const [reportTo, setReportTo] = useState("");
  const mounted = useRef(false);
  const readController = useRef<AbortController | null>(null);
  const actionController = useRef<AbortController | null>(null);
  const readEpoch = useRef(0);
  const attempts = useRef(new Map<string, string>());

  function fail(failure: unknown) {
    if (!mounted.current) return;
    if (failure instanceof FundraisingError && failure.sessionExpired) {
      onSessionExpired();
      return;
    }
    setError(
      failure instanceof Error
        ? failure.message
        : "The fundraising service is unavailable.",
    );
  }
  async function load(append = false) {
    readController.current?.abort();
    const controller = new AbortController();
    readController.current = controller;
    const epoch = ++readEpoch.current;
    setLoading(true);
    try {
      const next = await fundraisingApi.list(
        token,
        {
          view,
          cursor: append && view !== "history" ? data?.nextCursor : null,
        },
        controller.signal,
      );
      const nextHistory =
        view === "history"
          ? await fundraisingApi.history(
              token,
              { cursor: append ? history?.nextCursor : null },
              controller.signal,
            )
          : null;
      if (
        !mounted.current ||
        controller.signal.aborted ||
        epoch !== readEpoch.current
      )
        return;
      setData(
        append && view !== "history"
          ? { ...next, items: [...(data?.items || []), ...next.items] }
          : next,
      );
      if (nextHistory)
        setHistory(
          append
            ? {
                ...nextHistory,
                items: [...(history?.items || []), ...nextHistory.items],
              }
            : nextHistory,
        );
    } catch (failure) {
      if (!controller.signal.aborted) fail(failure);
    } finally {
      if (
        mounted.current &&
        !controller.signal.aborted &&
        epoch === readEpoch.current
      )
        setLoading(false);
    }
  }
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      readController.current?.abort();
      actionController.current?.abort();
    };
  }, [token]);
  useEffect(() => {
    setError("");
    void load();
    return () => readController.current?.abort();
  }, [token, view]);

  async function execute(
    work: (signal: AbortSignal) => Promise<{ message: string }>,
    refresh = true,
  ) {
    if (busyRef.current) return false;
    busyRef.current = true;
    const controller = new AbortController();
    actionController.current = controller;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await work(controller.signal);
      if (!mounted.current || controller.signal.aborted) return false;
      setMessage(result.message);
      if (refresh) await load();
      return true;
    } catch (failure) {
      if (!controller.signal.aborted) fail(failure);
      return false;
    } finally {
      busyRef.current = false;
      if (mounted.current && !controller.signal.aborted) setBusy(false);
    }
  }
  function open(value: Dialog) {
    setError("");
    setDialog(value);
  }
  async function approve(
    payment: Donation,
    action: AllocationRequest["action"],
    extra: Partial<AllocationRequest> = {},
  ) {
    if (!data) return false;
    const key = JSON.stringify([payment.id, payment.revision, action, extra]);
    const operationId = attempts.current.get(key) || crypto.randomUUID();
    attempts.current.set(key, operationId);
    const success = await execute((signal) =>
      fundraisingApi.approve(
        token,
        {
          paymentId: payment.id,
          action,
          expectedRevision: data.revision,
          expectedPaymentRevision: payment.revision,
          ...extra,
          operationId,
        },
        signal,
      ),
    );
    if (success) attempts.current.delete(key);
    return success;
  }
  async function fetchNew() {
    if (busyRef.current) return;
    setFetching(true);
    await execute(async (signal) => {
      let result;
      do {
        result = await fundraisingApi.fetchNew(token, signal);
        if (signal.aborted || !mounted.current)
          throw new DOMException("Cancelled", "AbortError");
        setMessage(
          `${result.checked} payment records checked; ${result.imported} new payments found…`,
        );
      } while (!result.complete);
      return result;
    });
    if (mounted.current) setFetching(false);
  }
  async function exportMedia() {
    if (reportFrom && reportTo && reportFrom > reportTo) {
      setError("The start date must be on or before the end date.");
      return;
    }
    await execute(async (signal) => {
      const entries = [];
      let cursor: string | null = null;
      let openingCents = 0;
      let importStart = data?.importStart || "";
      do {
        const response = await fundraisingApi.media(
          token,
          { from: reportFrom, to: reportTo, cursor },
          signal,
        );
        if (signal.aborted || !mounted.current)
          throw new DOMException("Cancelled", "AbortError");
        entries.push(...response.items);
        openingCents = response.openingCents;
        importStart = response.importStart || importStart;
        cursor = response.nextCursor;
      } while (cursor);
      const url = URL.createObjectURL(
        new Blob([mediaCsv(entries, openingCents, importStart)], {
          type: "text/csv;charset=utf-8",
        }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = `mrc-media-${reportFrom || "all"}-${reportTo || localDate()}.csv`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return {
        message: `Media report downloaded with ${entries.length} allocation and correction entries.`,
      };
    }, false);
  }
  const goalName = (id: string) =>
    data?.goals.find((goal) => goal.id === id)?.title || id;
  const openGoals = data?.goals.filter((goal) => goal.status === "open") || [];
  const historyItems = history?.items || [];

  return (
    <div className="fundraising-admin">
      <div className="fundraising-admin-intro">
        <p>
          Review each gift before it contributes to a goal. Totals use the full
          donation before Stripe fees. Recurring gifts are split evenly across
          goals open at approval.
        </p>
        <div className="button-row">
          <button
            className="btn"
            disabled={busy}
            onClick={() => void fetchNew()}
          >
            {fetching ? "Fetching donations…" : "Fetch new donations"}
          </button>
          <button
            className="btn outline"
            disabled={busy || !data}
            onClick={() => open({ kind: "manual" })}
          >
            Record cash or other gift
          </button>
          <button
            className="plain-button"
            disabled={busy || loading}
            onClick={() => {
              setError("");
              void load();
            }}
          >
            Refresh saved records
          </button>
        </div>
        <p className="fundraising-meta">
          Imports begin {data ? importStartLabel(data.importStart) : "…"},
          Pacific time. Last completed fetch:{" "}
          {dateTime(data?.sync.lastSuccessAt || null)}.
        </p>
        {data?.sync.incomplete && (
          <p className="fundraising-notice">
            An import is unfinished. Fetch new donations will resume it.
          </p>
        )}
      </div>
      <nav className="fundraising-tabs" aria-label="Donation views">
        {(
          [
            ["review", "Needs review"],
            ["all", "All payments"],
            ["history", "Allocation history"],
            ["goals", "Goals"],
            ["media", "Media report"],
          ] as [View, string][]
        ).map(([key, title]) => (
          <button
            key={key}
            className="filter"
            aria-pressed={view === key}
            disabled={busy}
            onClick={() => setView(key)}
          >
            {title}
          </button>
        ))}
      </nav>
      {message && (
        <p className="status-panel" role="status">
          {message}
        </p>
      )}
      {error && !dialog && <ErrorNotice>{error}</ErrorNotice>}
      {loading && (
        <p className="muted" role="status">
          Loading saved records…
        </p>
      )}
      {data && view === "goals" && (
        <>
          <div className="fundraising-heading">
            <h2>Fundraising goals</h2>
            <button
              className="btn outline"
              disabled={busy}
              onClick={() => open({ kind: "goal" })}
            >
              Add goal
            </button>
          </div>
          <p>
            Goals close automatically at their target. Equal-split overflow goes
            to the other open goals. Designated-gift overflow and gifts received
            when all goals are full stay in review.
          </p>
          <GoalCards goals={data.goals} />
          <div className="fundraising-goal-actions">
            {data.goals.map((goal) => (
              <div key={goal.id}>
                <span>
                  {goal.title}
                  {goal.visible === false ? " · Hidden from website" : ""}
                </span>
                <button
                  className="plain-button"
                  disabled={busy}
                  onClick={() => open({ kind: "goal", goal })}
                >
                  Edit goal
                </button>
              </div>
            ))}
          </div>
        </>
      )}
      {data && view === "media" && (
        <div className="fundraising-report">
          <div className="eyebrow">Symposio support</div>
          <h2>Media allocations</h2>
          <p className="fundraising-report-total">
            {giftMoney(
              data.goals.find((goal) => goal.id === "media")?.raisedCents || 0,
            )}
          </p>
          <p>
            The total includes the{" "}
            {giftMoney(
              data.goals.find((goal) => goal.id === "media")?.openingCents || 0,
            )}{" "}
            opening balance. Export signed allocations and reversals for
            reconciliation.
          </p>
          <div className="details-form">
            <label>
              Approvals from
              <input
                type="date"
                value={reportFrom}
                disabled={busy}
                onChange={(event) => setReportFrom(event.target.value)}
              />
            </label>
            <label>
              Approvals through
              <input
                type="date"
                value={reportTo}
                disabled={busy}
                onChange={(event) => setReportTo(event.target.value)}
              />
            </label>
            <p className="fundraising-meta">
              Dates use Pacific time. Leave blank for all recorded approvals.
              The opening balance is listed separately in every export.
            </p>
            <button
              className="btn"
              disabled={busy}
              onClick={() => void exportMedia()}
            >
              Download Media CSV
            </button>
          </div>
        </div>
      )}
      {data && view === "history" && (
        <>
          <div className="fundraising-heading">
            <h2>Allocation history</h2>
          </div>
          {!loading && !historyItems.length && (
            <p>No allocations have been approved yet.</p>
          )}
          <div className="fundraising-history">
            {historyItems.map((entry) => (
              <article key={entry.id}>
                <div className="fundraising-heading">
                  <h3>{actionLabel(entry.action)}</h3>
                  <span className="fundraising-meta">
                    {dateTime(entry.approvedAt)}
                  </span>
                </div>
                <p>
                  {entry.donorName || "Unnamed donor"} ·{" "}
                  {entry.source === "stripe" ? "Stripe" : entry.source} · Gift
                  date {entry.receivedDate}
                </p>
                <ul>
                  {Object.entries(entry.allocations).map(([id, amount]) => (
                    <li key={id}>
                      {goalName(id)}: {giftMoney(amount)}
                    </li>
                  ))}
                  {!!entry.excludedCents && (
                    <li>
                      Outside fundraising: {giftMoney(entry.excludedCents)}
                    </li>
                  )}
                </ul>
                {entry.note && <p>{entry.note}</p>}
                <p className="fundraising-meta">
                  Admin session {entry.actorSessionId.slice(0, 8)} ·{" "}
                  {entry.stripeChargeId || entry.paymentId}
                </p>
              </article>
            ))}
          </div>
          {history?.nextCursor && (
            <button
              className="btn outline"
              disabled={loading || busy}
              onClick={() => void load(true)}
            >
              Load older allocations
            </button>
          )}
        </>
      )}
      {data && ["review", "all"].includes(view) && (
        <>
          {!loading && !data.items.length && (
            <div className="fundraising-empty">
              <h2>
                {view === "review"
                  ? "No gifts waiting for review."
                  : "No payments recorded yet."}
              </h2>
              <p>
                Fetch new Stripe donations or record a cash, check, or other
                gift.
              </p>
            </div>
          )}
          <div className="donation-inbox">
            {data.items.map((payment) => (
              <article key={payment.id} className="donation-card">
                <div className="donation-card-heading">
                  <div>
                    <div className="eyebrow">
                      {payment.source === "stripe"
                        ? payment.recurring
                          ? "Recurring Stripe gift"
                          : "Stripe payment"
                        : `${payment.source} gift`}
                    </div>
                    <h3>{payment.donorName || "Unnamed donor"}</h3>
                    <p>{payment.donorEmail}</p>
                  </div>
                  <div className="donation-card-amount">
                    <strong>
                      {giftMoney(payment.amountCents, payment.currency)}
                    </strong>
                    <span>{payment.receivedDate}</span>
                    <span className="fundraising-status">
                      {label(payment.reviewState)}
                    </span>
                  </div>
                </div>
                <div className="donation-message">
                  <span className="fundraising-meta">
                    Gift designation / message
                  </span>
                  <p>
                    {payment.message ||
                      (payment.messageStatus === "unavailable"
                        ? "No goal field was available on this payment. Check its Stripe record if needed."
                        : "No designation provided.")}
                  </p>
                </div>
                {payment.sourceKind === "reservation" && (
                  <p className="fundraising-notice">
                    This payment is linked to a suite reservation. Review it as
                    a reservation payment.
                  </p>
                )}
                {payment.currency !== "usd" && (
                  <p className="fundraising-notice">
                    This payment is in {payment.currency.toUpperCase()}. Review
                    its USD value in Stripe before recording any corresponding
                    adjustment; no exchange rate has been applied.
                  </p>
                )}
                {!!payment.refundedCents && (
                  <p className="fundraising-notice">
                    Refunded:{" "}
                    {giftMoney(payment.refundedCents, payment.currency)}
                  </p>
                )}
                {payment.disputed && (
                  <p className="fundraising-notice">
                    This payment is disputed and cannot be allocated.
                  </p>
                )}
                {payment.adjustmentRequired && (
                  <p className="fundraising-notice">
                    The payment amount has changed. Reverse its earlier
                    allocations, then review the remaining gift.
                  </p>
                )}
                {!!payment.allocatedCents && (
                  <p>
                    Approved:{" "}
                    {Object.entries(payment.allocations)
                      .map(
                        ([id, amount]) =>
                          `${goalName(id)} ${giftMoney(amount)}`,
                      )
                      .join(" · ")}
                  </p>
                )}
                {!!payment.excludedCents && (
                  <p>Outside fundraising: {giftMoney(payment.excludedCents)}</p>
                )}
                {payment.remainingCents > 0 && !payment.adjustmentRequired && (
                  <>
                    <p>
                      <strong>
                        {giftMoney(payment.remainingCents)} awaiting allocation
                      </strong>
                    </p>
                    {sum(payment.splitPreview) > 0 ? (
                      <p className="fundraising-split-preview">
                        Equal split:{" "}
                        {Object.entries(payment.splitPreview)
                          .map(
                            ([id, amount]) =>
                              `${goalName(id)} ${giftMoney(amount)}`,
                          )
                          .join(" · ")}
                        {payment.remainingCents > sum(payment.splitPreview)
                          ? ` · ${giftMoney(payment.remainingCents - sum(payment.splitPreview))} stays in review`
                          : ""}
                      </p>
                    ) : (
                      <p>
                        All goals are full or closed. This amount will remain
                        unallocated.
                      </p>
                    )}
                    <div className="button-row donation-actions">
                      <button
                        className="btn"
                        disabled={busy || loading || !sum(payment.splitPreview)}
                        onClick={() => void approve(payment, "equal")}
                      >
                        Split evenly
                      </button>
                      {!payment.recurring &&
                        openGoals.map((goal) => (
                          <button
                            className="btn outline"
                            key={goal.id}
                            disabled={busy || loading}
                            onClick={() =>
                              void approve(payment, "goal", { goalId: goal.id })
                            }
                          >
                            {goal.title}
                          </button>
                        ))}
                      <button
                        className="btn outline"
                        disabled={busy || loading}
                        onClick={() => void approve(payment, "reservation")}
                      >
                        Reservation payment
                      </button>
                      <button
                        className="plain-button"
                        disabled={busy || loading}
                        onClick={() => open({ kind: "allocate", payment })}
                      >
                        Other options
                      </button>
                    </div>
                  </>
                )}
                <div className="donation-footer">
                  {payment.source === "stripe" && (
                    <a
                      className="text-link"
                      href={`https://dashboard.stripe.com/payments/${payment.paymentIntentId || payment.stripeChargeId}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Open in Stripe
                    </a>
                  )}
                  {(payment.allocatedCents > 0 ||
                    payment.excludedCents > 0) && (
                    <button
                      className="plain-button"
                      disabled={busy || loading}
                      onClick={() => open({ kind: "reverse", payment })}
                    >
                      Reverse allocations
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
          {data.nextCursor && (
            <button
              className="btn outline"
              disabled={loading || busy}
              onClick={() => void load(true)}
            >
              Load more payments
            </button>
          )}
        </>
      )}
      {dialog?.kind === "manual" && (
        <ManualGiftDialog
          busy={busy}
          error={error}
          onClose={() => setDialog(null)}
          onSave={async (input) => {
            if (
              await execute((signal) =>
                fundraisingApi.manual(token, input, signal),
              )
            )
              setDialog(null);
          }}
        />
      )}
      {dialog?.kind === "goal" && data && (
        <GoalDialog
          goal={dialog.goal}
          busy={busy}
          error={error}
          onClose={() => setDialog(null)}
          onSave={async (input) => {
            if (
              await execute((signal) =>
                fundraisingApi.saveGoal(
                  token,
                  { ...input, expectedRevision: data.revision },
                  signal,
                ),
              )
            )
              setDialog(null);
          }}
        />
      )}
      {dialog?.kind === "allocate" && (
        <AllocationDialog
          payment={dialog.payment}
          goals={openGoals}
          busy={busy}
          error={error}
          onClose={() => setDialog(null)}
          onSave={async (action, extra) => {
            if (await approve(dialog.payment, action, extra)) setDialog(null);
          }}
        />
      )}
      {dialog?.kind === "reverse" && (
        <Modal
          title="Reverse this payment’s allocations?"
          busy={busy}
          onClose={() => setDialog(null)}
        >
          <p>
            This returns the gift to review and removes its approved amounts
            from the goal totals. The original entries and this correction
            remain in allocation history.
          </p>
          {error && <ErrorNotice>{error}</ErrorNotice>}
          <div className="button-row">
            <button
              className="btn outline"
              disabled={busy}
              onClick={() => setDialog(null)}
            >
              Keep allocations
            </button>
            <button
              className="btn"
              disabled={busy}
              onClick={async () => {
                if (await approve(dialog.payment, "reverse")) setDialog(null);
              }}
            >
              Confirm reversal
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function ManualGiftDialog({
  busy,
  error,
  onClose,
  onSave,
}: {
  busy: boolean;
  error: string;
  onClose: () => void;
  onSave: (input: {
    operationId: string;
    amountCents: number;
    source: string;
    donorName: string;
    message: string;
    receivedDate: string;
  }) => Promise<void>;
}) {
  const id = useRef(crypto.randomUUID());
  const [issue, setIssue] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIssue("");
    try {
      const form = new FormData(event.currentTarget);
      await onSave({
        operationId: id.current,
        amountCents: dollarsToCents(String(form.get("amount"))),
        source: String(form.get("source")),
        receivedDate: String(form.get("date")),
        donorName: String(form.get("donor")),
        message: String(form.get("message")),
      });
    } catch (failure) {
      setIssue(
        failure instanceof Error ? failure.message : "Check the gift details.",
      );
    }
  }
  return (
    <Modal title="Record a cash or other gift" busy={busy} onClose={onClose}>
      <p>
        Record the full amount received. The gift will appear in the inbox for
        approval.
      </p>
      <form className="details-form fundraising-form" onSubmit={submit}>
        <label>
          Amount (USD)
          <input
            name="amount"
            required
            type="number"
            min="0.01"
            step="0.01"
            disabled={busy}
          />
        </label>
        <label>
          Received by
          <select name="source" disabled={busy}>
            <option value="cash">Cash</option>
            <option value="check">Check</option>
            <option value="bank">Bank transfer</option>
            <option value="other">Other</option>
          </select>
        </label>
        <label>
          Date received
          <input
            name="date"
            type="date"
            required
            defaultValue={localDate()}
            disabled={busy}
          />
        </label>
        <label>
          Donor name (optional)
          <input name="donor" maxLength={200} disabled={busy} />
        </label>
        <label>
          Designation or note (optional)
          <textarea name="message" rows={3} maxLength={2000} disabled={busy} />
        </label>
        {(issue || error) && <ErrorNotice>{issue || error}</ErrorNotice>}
        <button className="btn" disabled={busy}>
          Record gift for review
        </button>
      </form>
    </Modal>
  );
}

function GoalDialog({
  goal,
  busy,
  error,
  onClose,
  onSave,
}: {
  goal?: FundraisingGoal;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSave: (input: {
    operationId: string;
    goalId?: string;
    title: string;
    targetCents: number;
    paused: boolean;
    visible: boolean;
  }) => Promise<void>;
}) {
  const id = useRef(crypto.randomUUID());
  const [issue, setIssue] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIssue("");
    try {
      const form = new FormData(event.currentTarget);
      await onSave({
        operationId: id.current,
        goalId: goal?.id,
        title: String(form.get("title")),
        targetCents: dollarsToCents(String(form.get("target"))),
        paused: form.get("paused") === "on",
        visible: form.get("visible") === "on",
      });
    } catch (failure) {
      setIssue(
        failure instanceof Error ? failure.message : "Check the goal details.",
      );
    }
  }
  return (
    <Modal
      title={goal ? "Edit fundraising goal" : "Add fundraising goal"}
      busy={busy}
      onClose={onClose}
    >
      <form className="details-form fundraising-form" onSubmit={submit}>
        <label>
          Goal title
          <input
            name="title"
            required
            maxLength={150}
            defaultValue={goal?.title || ""}
            disabled={busy}
          />
        </label>
        <label>
          Target (USD)
          <input
            name="target"
            type="number"
            min="0.01"
            step="0.01"
            required
            defaultValue={goal ? (goal.targetCents / 100).toFixed(2) : ""}
            disabled={busy}
          />
        </label>
        {goal && (
          <p>
            Raised: {giftMoney(goal.raisedCents)}. Record gifts or use
            allocation reversals to adjust this amount.
          </p>
        )}
        <label className="fundraising-checkbox">
          <input
            type="checkbox"
            name="paused"
            defaultChecked={goal?.paused}
            disabled={busy}
          />
          Close to new allocations
        </label>
        <label className="fundraising-checkbox">
          <input
            type="checkbox"
            name="visible"
            defaultChecked={goal?.visible !== false}
            disabled={busy}
          />
          Show on the public website
        </label>
        <p className="fundraising-meta">
          A goal at its target is automatically complete. Increasing its target
          opens it again unless it is closed above.
        </p>
        {(issue || error) && <ErrorNotice>{issue || error}</ErrorNotice>}
        <button className="btn" disabled={busy}>
          Save goal
        </button>
      </form>
    </Modal>
  );
}

function AllocationDialog({
  payment,
  goals,
  busy,
  error,
  onClose,
  onSave,
}: {
  payment: Donation;
  goals: FundraisingGoal[];
  busy: boolean;
  error: string;
  onClose: () => void;
  onSave: (
    action: AllocationRequest["action"],
    extra: Partial<AllocationRequest>,
  ) => Promise<void>;
}) {
  const [action, setAction] = useState<"custom" | "reservation" | "other">(
    payment.recurring ? "reservation" : "custom",
  );
  const [issue, setIssue] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIssue("");
    try {
      const form = new FormData(event.currentTarget);
      const lines =
        action === "custom"
          ? goals.flatMap((goal) => {
              const value = String(form.get(goal.id) || "").trim();
              return value && Number(value) !== 0
                ? [{ goalId: goal.id, amountCents: dollarsToCents(value) }]
                : [];
            })
          : undefined;
      await onSave(action, {
        amountCents:
          action === "custom"
            ? payment.remainingCents
            : dollarsToCents(String(form.get("amount"))),
        lines,
        note: String(form.get("note") || ""),
      });
    } catch (failure) {
      setIssue(
        failure instanceof Error ? failure.message : "Check the allocation.",
      );
    }
  }
  return (
    <Modal
      title="Allocate part or all of this gift"
      busy={busy}
      onClose={onClose}
    >
      <p>
        {giftMoney(payment.remainingCents)} remains available. Any amount you
        leave over stays in review.
      </p>
      <form className="details-form fundraising-form" onSubmit={submit}>
        <label>
          How should this amount be recorded?
          <select
            value={action}
            disabled={busy}
            onChange={(event) => setAction(event.target.value as typeof action)}
          >
            {!payment.recurring && (
              <option value="custom">Custom split between goals</option>
            )}
            <option value="reservation">Reservation balance</option>
            <option value="other">Other / outside fundraising</option>
          </select>
        </label>
        {action === "custom" ? (
          <>
            {goals.map((goal) => (
              <label key={goal.id}>
                {goal.title} ·{" "}
                {giftMoney(Math.max(0, goal.targetCents - goal.raisedCents))} to
                target
                <input
                  name={goal.id}
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="0.00"
                  disabled={busy}
                />
              </label>
            ))}
            <p className="fundraising-meta">
              Amounts exceeding a selected goal’s target remain in review.
            </p>
          </>
        ) : (
          <label>
            Amount (USD)
            <input
              name="amount"
              type="number"
              required
              min="0.01"
              step="0.01"
              defaultValue={(payment.remainingCents / 100).toFixed(2)}
              disabled={busy}
            />
          </label>
        )}
        <label>
          Admin note or reservation reference
          <textarea name="note" rows={3} maxLength={2000} disabled={busy} />
        </label>
        {(issue || error) && <ErrorNotice>{issue || error}</ErrorNotice>}
        <button className="btn" disabled={busy}>
          Approve allocation
        </button>
      </form>
    </Modal>
  );
}

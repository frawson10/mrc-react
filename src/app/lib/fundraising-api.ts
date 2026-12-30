import { siteConfig } from "./config";

export interface FundraisingGoal {
  id: string;
  title: string;
  targetCents: number;
  raisedCents: number;
  status: "open" | "closed" | "complete";
  openingCents?: number;
  paused?: boolean;
  visible?: boolean;
}
export interface Donation {
  id: string;
  source: string;
  sourceKind?: string;
  amountCents: number;
  refundedCents: number;
  currency: string;
  recurring: boolean;
  paymentStatus: string;
  disputed?: boolean;
  donorName: string;
  donorEmail: string;
  message: string;
  messageStatus: string;
  receivedDate: string;
  paidAt: string;
  revision: number;
  allocations: Record<string, number>;
  excludedCents: number;
  allocatedCents: number;
  remainingCents: number;
  adjustmentRequired: boolean;
  reviewState: string;
  splitPreview: Record<string, number>;
  paymentIntentId?: string;
  stripeChargeId?: string;
}
export interface AllocationEntry {
  id: string;
  paymentId: string;
  source: string;
  stripeChargeId: string;
  donorName: string;
  receivedDate: string;
  approvedAt: string;
  actorSessionId: string;
  action: string;
  allocations: Record<string, number>;
  excludedCents: number;
  note: string;
}
export interface DonationPage {
  items: Donation[];
  nextCursor: string | null;
  goals: FundraisingGoal[];
  revision: number;
  importStart: string;
  sync: {
    lastSuccessAt: string | null;
    incomplete: boolean;
    lastError: string | null;
  };
}
export interface HistoryPage {
  items: AllocationEntry[];
  nextCursor: string | null;
}
export interface AllocationRequest {
  paymentId: string;
  action: "equal" | "goal" | "custom" | "reservation" | "other" | "reverse";
  expectedRevision: number;
  expectedPaymentRevision: number;
  goalId?: string;
  amountCents?: number;
  lines?: { goalId: string; amountCents: number }[];
  note?: string;
  operationId: string;
}
export class FundraisingError extends Error {
  constructor(
    message: string,
    public sessionExpired = false,
    public conflict = false,
  ) {
    super(message);
  }
}
export const giftMoney = (cents: number, currency = "usd") =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(cents / 100);
export function dollarsToCents(value: string) {
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value.trim()))
    throw new Error("Enter an amount with no more than two decimal places.");
  const [whole, fraction = ""] = value.trim().split(".");
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 100000000000)
    throw new Error("Enter a valid amount greater than zero.");
  return amount;
}

export function createFundraisingApi(
  options: { baseUrl?: string; fetcher?: typeof fetch } = {},
) {
  const base = (options.baseUrl || siteConfig.reservationApiBase).replace(
    /\/$/,
    "",
  );
  const fetcher =
    options.fetcher || ((...args: Parameters<typeof fetch>) => fetch(...args));
  async function call<T>(
    name: string,
    data?: object,
    signal?: AbortSignal,
  ): Promise<T> {
    const timeout = AbortSignal.timeout(data ? 90000 : 15000);
    const response = await fetcher(`${base}/mrc-${name}`, {
      method: data ? "POST" : "GET",
      headers: {
        Accept: "application/json",
        ...(data ? { "Content-Type": "application/json" } : {}),
      },
      ...(data
        ? { body: JSON.stringify({ data }), cache: "no-store" as const }
        : {}),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!response.ok)
      throw new FundraisingError(
        "Fundraising is temporarily unavailable. Please try again.",
      );
    const envelope = await response.json();
    const result = envelope?.data;
    if (!result?.success)
      throw new FundraisingError(
        result?.error ||
          "The fundraising service could not complete this request.",
        result?.sessionExpired,
        result?.conflict,
      );
    return result as T;
  }
  const admin = <T>(
    name: string,
    sessionToken: string,
    data: object = {},
    signal?: AbortSignal,
  ) => call<T>(name, { ...data, sessionToken }, signal);
  return {
    goals: (signal?: AbortSignal) =>
      call<{ goals: FundraisingGoal[]; updatedAt: string }>(
        "getFundraisingGoals",
        undefined,
        signal,
      ),
    list: (
      token: string,
      data: { view?: string; cursor?: string | null } = {},
      signal?: AbortSignal,
    ) => admin<DonationPage>("getAdminDonations", token, data, signal),
    fetchNew: (token: string, signal?: AbortSignal) =>
      admin<{
        complete: boolean;
        imported: number;
        checked: number;
        message: string;
      }>("fetchDonations", token, {}, signal),
    manual: (
      token: string,
      data: {
        operationId: string;
        amountCents: number;
        source: string;
        receivedDate: string;
        donorName: string;
        message: string;
      },
      signal?: AbortSignal,
    ) => admin<{ message: string }>("addManualDonation", token, data, signal),
    approve: (token: string, data: AllocationRequest, signal?: AbortSignal) =>
      admin<{ message: string }>("approveDonation", token, data, signal),
    saveGoal: (
      token: string,
      data: {
        operationId: string;
        expectedRevision: number;
        goalId?: string;
        title: string;
        targetCents: number;
        paused: boolean;
        visible: boolean;
      },
      signal?: AbortSignal,
    ) => admin<{ message: string }>("saveFundraisingGoal", token, data, signal),
    history: (
      token: string,
      data: { cursor?: string | null; paymentId?: string } = {},
      signal?: AbortSignal,
    ) => admin<HistoryPage>("getDonationHistory", token, data, signal),
    media: (
      token: string,
      data: { cursor?: string | null; from?: string; to?: string } = {},
      signal?: AbortSignal,
    ) =>
      admin<HistoryPage & { openingCents: number; importStart: string }>(
        "getMediaDonationReport",
        token,
        data,
        signal,
      ),
  };
}
export const fundraisingApi = createFundraisingApi();

export function mediaCsv(
  entries: AllocationEntry[],
  openingCents: number,
  importStart: string,
) {
  const openingDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(importStart));
  const cell = (value: string | number) => {
    let text = String(value);
    if (typeof value === "string" && /^[\s]*[=+\-@\t\r]/.test(text))
      text = "'" + text;
    return `"${text.replace(/"/g, '""')}"`;
  };
  const rows: (string | number)[][] = [
    [
      "Gift date",
      "Approval time (UTC)",
      "Action",
      "Source",
      "Payment reference",
      "Donor",
      "Media amount (USD)",
      "Note",
    ],
    [
      `Before ${openingDate}`,
      "",
      "opening_balance",
      "migration",
      "",
      "",
      openingCents / 100,
      "Opening balance; not income within the selected approval period.",
    ],
    ...entries.map((entry) => [
      entry.receivedDate,
      entry.approvedAt,
      entry.action,
      entry.source,
      entry.stripeChargeId || entry.paymentId,
      entry.donorName,
      (entry.allocations.media || 0) / 100,
      entry.note,
    ]),
  ];
  return "\uFEFF" + rows.map((row) => row.map(cell).join(",")).join("\r\n");
}

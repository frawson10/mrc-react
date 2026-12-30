# Donation review and goal trackers

The Support page contains the managed **Fundraising Goals** block. `/admin` has a **Donations** view alongside the existing reservation views. Both use the site's existing typography, palette, cards, forms, and buttons.

## Agreed rules

- Import cutoff: **September 15, 2026, 00:00 America/Los_Angeles** (`2026-09-15T07:00:00.000Z`, inclusive). September uses Pacific daylight time. This is stored in the backend and is not calculated again on deployment. The admin page and CSV opening-balance label use the stored date.
- Start from the five old goals and balances: Driveway $3,000/$3,000; Chapel $4,414/$9,000; Water Truck $3,914/$13,500; Media $3,914/$16,400; Way of the Cross $914/$2,000.
- Every new payment stays in review until an administrator approves it, including recurring payments and manual cash entries.
- Count full received amounts before Stripe processing fees, less recorded refunds. Goals and allocations use integer USD cents.
- Equal splits use goals open **at approval**. Completed or manually closed goals do not participate. Filling a goal automatically completes it and redistributes equal-split overflow among the other open goals.
- A gift assigned to a specific goal is capped at that goal's remaining capacity. Its excess stays in review. If every goal is full, excess stays unallocated.
- Recurring donations can only be allocated with **Split evenly**. They can also be identified as payments outside fundraising if the transaction is not a donation.
- Website visits, admin login, refreshing saved records, exports, and approvals never query Stripe. Only **Fetch new donations** does. There is no scheduler or donation webhook.

## Administrator workflow

1. Log in at `/admin` with the existing monastery administrator password and choose **Donations**.
2. Click **Fetch new donations** to import Stripe payments. The inbox displays the original goal-field response when available. An unavailable field is distinguished from an empty response.
3. Approve each payment with **Split evenly**, an individual goal button, or **Reservation payment**. **Other options** allows a custom split, a partial reservation balance, or an amount outside fundraising. The remainder stays in review.
4. For cash, checks, bank transfers or other offline gifts, choose **Record cash or other gift**. Enter the full amount, received date and optional donor/note. Save, then approve its allocation in the inbox. Older received dates are allowed; the import cutoff applies to Stripe importing.
5. Use **All payments** to find a reviewed payment and **Reverse allocations** to correct it. This reverses its current allocations/exclusions and puts its remaining amount back in review. The original entries and signed correction remain in **Allocation history**. Goals completed by a reversed gift reopen if capacity becomes available.
6. **Goals** supports adding goals, changing their titles/targets, closing them to allocations, and hiding them from the public page. Hiding a goal does not close it; use the separate close checkbox. Goal edits preserve raised totals and opening balances. A full goal opens again after its target is increased, unless manually closed.
7. **Media report** shows the current Media total and exports signed allocation/reversal entries. Date filters apply to approval timestamps in Pacific time, including the entire selected end date. Each CSV labels the opening balance separately; it is not new income in the selected reporting period.

The shared-password login records an administrator session ID, not a verified person's name. Allocation actions affect tracker records; they do not issue Stripe refunds or transfers. Existing reservation payment/refund functions are unchanged.

## Payment importing and recovery

The importer uses date-filtered, paginated charges, refunds, disputes and recent payment events. It enriches each eligible payment with its Checkout Session and, for recurring installments, its invoice/subscription. A subscription that began before the cutoff can still contribute new installments after the cutoff. Checkout, charge and invoice representations resolve to the same charge-based record.

Each import holds a short server lease, fixes its upper timestamp at the start, and checkpoints completed pages. The last successful timestamp advances only after all phases complete. Subsequent fetches include a two-day overlap, with payment fingerprints avoiding repeated detail reads for unchanged payments. Known pending/disputed payments and pending refunds receive targeted rechecks. Stripe's event history only covers 30 days; object lists remain the recovery source for longer gaps. Late-success events can identify an older-created payment paid after the cutoff without importing all older donations.

The initial December 29 cutoff was corrected to September 15 to match the previous site's last donation update. Expanding the range resets only the import checkpoint and unfinished import cursor. Existing goals, approved allocations, gifts, and history are retained. The next manual Fetch loads the earlier months; existing charge IDs prevent duplicate gifts. Configuration migration waits for any active import lease to finish.

The browser continues bounded chunks only during the admin's Fetch action. Leaving the view/logging out stops subsequent chunks. A server request already in flight can finish its current chunk. Interrupted imports resume on the next Fetch click; a timed-out server lease expires after three minutes.

Payments in test mode are ignored. Pending/failed payments and unsupported currencies do not contribute to USD goals. A non-USD payment is visible in **All payments** and requires separate currency reconciliation; the application does not invent an exchange rate. A recorded refund/dispute that makes previous allocations exceed available funds flags the payment for correction. Reverse those allocations, then allocate the remaining eligible amount.

## Private data and Eidos

Private state lives at `mrcFundraising/MRC` with `payments`, immutable `entries`, and idempotent `operations` subcollections. Firestore client access is denied. Authenticated HTTP functions reuse the established `clients/MRC/adminSessions` validation. Donor names, emails, messages, records and journals never enter `pages.json`, Eidos, public summaries, or analytics. This operational namespace is independent of the Eidos/analytics organization ID `MRC2`.

The public `mrc-getFundraisingGoals` response contains only goal ID/title/raised/target/status and an update timestamp. It is cached for up to 30 seconds. The React block reads it at runtime, so approvals need no site rebuild. With no initialized ledger, the endpoint returns the approved opening balances without writing any records. The first authenticated fundraising request initializes the ledger transactionally and never resets an existing ledger.

Fundraising's Stripe reads use request-specific API version `2024-04-10`, compatible with the installed SDK's charge/invoice links. This does not change the reservation client's API version. Credentials remain in Secret Manager and are never sent to the browser.

## Deployment

The production backend was deployed on **December 29, 2026 (Pacific time)** to `symposio-9b1b2`. All eight fundraising functions are active, and all six new indexes are ready. Live checks verified the approved opening balances, the public response's field whitelist, administrator-session requirements, browser access from `https://mrcslo.com`, and denial of direct anonymous database reads. No Stripe donations were imported during deployment. The React update remains for the owner to publish.

The cutoff correction is also deployed: the live configuration now begins at `2026-09-15T07:00:00.000Z`. A version-checked update rewound the import checkpoint and verified that every other financial configuration field was preserved. Existing gift records and allocation history were not changed. The next administrator-triggered Fetch imports the expanded range. Publish the latest React source to make its date display and CSV opening-balance label follow this backend value.

For future backend deployments, run the following from `symposio-firebase/firebase2` before publishing the corresponding React change:

```sh
firebase deploy --project symposio-9b1b2 --only firestore:indexes,firestore:rules,functions:mrc-getFundraisingGoals,functions:mrc-getAdminDonations,functions:mrc-fetchDonations,functions:mrc-addManualDonation,functions:mrc-approveDonation,functions:mrc-saveFundraisingGoal,functions:mrc-getDonationHistory,functions:mrc-getMediaDonationReport
```

Review the shared rules/index changes with the normal backend deployment process; allow the new indexes to finish building before using donation lists/reports. Deploy only these new fundraising functions rather than the entire MRC reservation group. They use the existing live Stripe secret and administrator sessions. No Stripe webhook changes or new environment secrets are required.

Publish `mrc-react` through its existing production workflow. No changes to `eidos2` are needed. Preserve the new managed block and existing Quick Edit IDs; do not rerun the original mockup generator. The public reservation pause remains intact.

The first production check should load public totals and authenticated saved records, then let an administrator click Fetch and review a known donation's message and recurring status in the actual Stripe account. Development checks use mocked Stripe data; they do not establish that a live field is populated on every historical payment.

## Local verification

Backend: `npm run test:fundraising` from `firebase2/functions`. React: `npm test` and `npm run build:production` from `mrc-react`.

For an end-to-end synthetic preview, run `npm run preview:fundraising` from `firebase2/functions`, then from `mrc-react`:

```sh
VITE_RESERVATION_API_BASE_URL=http://127.0.0.1:8788 npm run dev -- --host 127.0.0.1 --port 5176 --strictPort
```

Open `http://127.0.0.1:5176/admin` and use the synthetic password `local-demo`. The fixture exercises the actual fundraising handlers and allocation store against transactional memory storage; it imports no Firebase or Stripe credentials. Three synthetic Stripe payments are available only after Fetch is clicked. All fixture records reset when its process stops. Do not deploy the preview service.

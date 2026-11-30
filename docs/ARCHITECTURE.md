# Inkan architecture

Inkan is private B2B invoicing on Midnight. An invoice's terms stay with the two parties; the
chain holds commitments to them and enforces Japan's qualified-invoice tax rules inside the
proof.

## Layers

```
Next.js interface (app/, components/midnight/)
        │  every chain call goes through lib/midnight/inkan.ts
        ▼
midnight-js 5 providers, built from the wallet (DApp Connector API 4.1)
  private state     encrypted in the browser's IndexedDB, keyed to the wallet
  proofs            built from the circuit's keys the page serves, via the wallet
  public data       the Preview indexer, read directly with no wallet
        │
        ▼
Midnight Preview (ledger 9)
  inkan.compact     invoices, payment, audit grants: five circuits
  test-yen.compact  tJPY, the shielded test token invoices are paid in
```

## Where data lives

| Data | Where |
|---|---|
| Amount, tax, total, due date, token, line-item, memo and order digests, tax groups, registration number, payout addresses | the parties' own browsers (private state), supplied to circuits as witnesses |
| The opening (terms and nonce) the buyer needs | the URL fragment of the share link; browsers never send a fragment to a server |
| Invoice id, status, the two party keys, the invoice hash, eleven field commitments and their root, the rule digest, the tax tag, the registration digest | the public ledger, per invoice |
| One grant per auditor: the hash of their key, the fields, the expiry | the public ledger, keyed by invoice and auditor |
| Invoices issued, paid and cancelled | the public ledger, three deployment-wide counters |

No ledger entry is keyed by a party, so a seller's invoice volume is not public.

## The contract

| Circuit | Who | What it does |
|---|---|---|
| `createInvoice` | seller | checks the terms (amount bounds, total, due date; for a qualified invoice the 10% and 8% groups, each tax rounded once to the yen, the breakdown adding up, a registration number) and records the commitments |
| `payInvoiceShielded` | buyer | proves the terms open the recorded commitment, then receives the buyer's shielded coin of the invoice's token and forwards it to the seller in the same call; records a settlement anchor |
| `cancelInvoice` | seller | cancels a pending invoice |
| `setAuditAuthorization` | seller | grants one auditor chosen fields of one invoice until a date |
| `revokeAuditAuthorization` | seller | withdraws one auditor's grant |

Identity is a key derived from a secret the user holds, never the wallet's own address. Every
time a caller claims is bounded to within an hour of the block.

## Audit

The seller hands the auditor a disclosure package: for each granted field, its value and the
salt that opens it, never the invoice nonce. The auditor's browser recomputes each field's
commitment with the contract's own pure circuits, checks it against the commitments the chain has
held since the invoice was created, and checks the grant on the ledger. Each field has its own
salt, so a disclosed field gives no help guessing the others. A tax auditor can be granted the
per-rate breakdown and the registration number alone.

The contract's documentation, including every design decision and its reason, is in
`contracts/midnight/inkan/README.md`.

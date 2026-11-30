# Inkan business flows

## 1. Create an invoice

1. The seller enters the buyer's Inkan ID, the net amount at each rate (10% standard, 8%
   reduced), how to round the tax (down, up or to nearest), the registration number, the due
   date, a description, a memo and an order reference.
2. The interface computes each rate's tax, rounded once, and the totals, draws a fresh nonce,
   and keeps the terms in the seller's private state. Free text enters the terms only as a
   SHA-256 digest.
3. `createInvoice` checks the terms inside the proof and records commitments to them. A
   qualified invoice is refused if a rate is not 10% or 8%, a tax is a yen or more away from
   its exact figure, the breakdown does not add up to the amount and tax, or there is no
   registration number.
4. The seller sends the buyer the share link. The opening travels in the link's fragment, so no
   server receives it.

Status: **pending**.

## 2. Pay

1. The buyer opens the link. Their browser checks the opening against the invoice hash on the
   chain before it shows a single figure.
2. `payInvoiceShielded` proves the buyer holds the terms the chain committed to, then moves a
   shielded coin of the invoice's token, for exactly the total, to the seller's payout address,
   inside the same transaction. The contract never holds the money.
3. A settlement anchor is recorded, so the buyer can later prove the payment to an auditor.

Status: **pending → paid**. A payment after the due date, of the wrong amount, in the wrong
token or to another address is refused.

On Preview the token is tJPY, minted from the account panel; one unit stands for one yen.

## 3. Cancel

The seller cancels a pending invoice. A paid invoice cannot be cancelled.

Status: **pending → cancelled**.

## 4. Audit

1. The seller enters the auditor's key hash, chooses the fields and an expiry, and records the
   grant with `setAuditAuthorization`. Only the hash of the auditor's key reaches the chain.
2. The seller downloads the disclosure package and gives it to the auditor.
3. On the verify page, with no wallet, the auditor checks each field against the chain and
   their key against the grant.
4. The seller can revoke a grant at any time; the auditor's check then finds none.

## Statuses

| Status | Meaning |
|---|---|
| pending | created, not yet paid |
| paid | settled in full |
| cancelled | withdrawn by the seller before payment |

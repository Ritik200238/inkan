# Inkan: the contracts

Private B2B invoicing on Midnight, with Japan's qualified-invoice tax rules checked inside the
proof, shielded settlement and selective audit. Licence: Apache-2.0.

Two contracts live here:

| | Source | Circuits |
|---|---|---|
| **Inkan** | `src/inkan.compact` | `createInvoice`, `payInvoiceShielded`, `cancelInvoice`, `setAuditAuthorization`, `revokeAuditAuthorization` |
| **tJPY** | `src/test-yen.compact` | `mint`: a shielded test token for paying invoices on test networks |

Both compile with Compact toolchain 0.36.1 (language 0.28) for ledger 9.

## What the chain can and cannot see

| | |
|---|---|
| Public, per invoice | the invoice identifier, the two parties as **pseudonymous keys**, the status, a commitment to the full terms, eleven per-field commitments and their root, a salted rule-result digest, a salted tax tag, a salted registration-number digest |
| Public, per grant | the invoice, the SHA-256 of the auditor's key, the fields granted, the expiry |
| Public, per deployment | invoices issued, paid and cancelled |
| Private | amount, tax, total, due date, the token, line-item and memo digests, order reference, tax groups, registration number, payout addresses, every commitment opening |

Nothing on the ledger is keyed by a party. An earlier version kept a per-seller invoice count,
which published each seller's volume under a stable pseudonym; it was replaced by the three
deployment-wide counters.

One property is weaker than it may sound: **party keys are stable.** A key is a hash of the
deployment salt and the user's secret, so it does not change between invoices, and an observer
can see that two invoices share a buyer. The amounts, dates and terms of those invoices stay
hidden.

## The tax rules

A qualified invoice (適格請求書) carries up to two groups, 10% standard and 8% reduced. In
`assertTermsValid` the contract requires:

- each group's rate is the one its slot is for: 10% in slot A, 8% in slot B, nothing else;
- each group's tax is within one yen of `net × rate`, which is what "rounded once" means. The
  seller may round down, up or to nearest, and the contract accepts all three. An exact rule
  would refuse most lawful invoices: ¥1,234 at 8% is ¥98.72;
- the group nets add up to the invoice's amount and the group taxes to its tax, so tax cannot be
  moved into the net column;
- at least one group is used, and there is a registration number.

The rule `tax * 10000 = net * rate` cannot be written with division, which Compact lacks, so
`taxRoundedOnce` states the band as products: `net·rate − 10000 < tax·10000 < net·rate + 10000`,
rearranged so nothing can underflow.

## Payment

`payInvoiceShielded` takes a shielded coin and forwards it to the seller in the same call, so
the contract never holds the money (the shape of OpenZeppelin's `ForwarderShielded`). The coin
must be exactly the invoice total, in **the token the invoice's terms name**, to the payout
address the terms name, and the caller must prove they hold terms that open the commitment on
the ledger.

The token is part of the private terms rather than fixed in the contract. NIGHT is Midnight's
unshielded token (`concepts/dual-component-tokenomics.mdx`, `concepts/keys-and-addresses.mdx`),
so no shielded NIGHT coin exists to pay with. An earlier version compared the coin against
`nativeToken()` and could never have settled on a network; the in-process simulator does not
apply that rule, so its tests passed. On test networks invoices name tJPY.

## tJPY

A faucet: anyone may mint up to ¥10,000,000 per call to their own shielded address, one unit
per yen. It exists so an invoice on a test network can be paid, and it is a separate contract so
that Inkan itself never mints, holds or prices anything. Its token type is `tokenType(domain(),
<address>)`; the TypeScript side derives the same value with ledger-v9's `rawTokenType`, and a
test pins the two against the coin the contract actually mints.

## Audit

The seller grants one auditor chosen fields of one invoice until a date. Grants are filed under
a key derived from the invoice and the auditor, so a second auditor never overwrites the first,
and `revokeAuditAuthorization` withdraws one. Eleven things can be granted: the nine plain fields,
the per-rate tax breakdown and the registration number.

The seller hands the auditor a package (`src/disclosure.ts`): each granted field's value and its
own salt, never the invoice nonce. The auditor recomputes each commitment with the contract's
pure circuits and compares it with the ledger. Each field has a salt derived from the nonce and
the field's tag, so a disclosed field gives no help guessing the others.

## Design decisions, and why

| Decision | Reason |
|---|---|
| Commitments on the ledger, openings in the parties' own state, supplied as witnesses | Midnight keeps private data off the chain; a circuit sees it only as a witness |
| Authority is a party key derived from a secret the caller proves they hold | never `ownPublicKey()`, which is prover-claimed (`compact/smart-contract-security.mdx`) |
| Terms and nonce are read from the witnesses once per call and passed through | two reads of a witness are two unrelated private inputs |
| `persistentHash` / `persistentCommit`, exported as pure circuits | the interface computes exactly what the chain computes |
| Every claimed time is bounded to within an hour of the block and never ahead of it | the language can compare against block time but cannot read it |
| One derived salt per field; the tax tag, registration digest and rule digest all salted | a round amount, a public registration number or a 16-value rule digest is easy to guess |
| Only reachable statuses are declared (pending, paid, cancelled) | nothing on the ledger can claim a state no circuit sets |

The rule bits R1 to R4 (and R5, the hash binding) are **recorded, not enforced**: the digest is
what an audit compares against. What is enforced is the list above.

## Tests

`npm test` runs the suite against the compiled contracts with `@midnight-ntwrk/compact-runtime`,
no node, no proof server: 136 tests, covering authorisation, every tax rule and the rounding band
edges, token and payee binding, lying provers, time bounds, per-auditor grants and revocation, the
disclosure package, and tJPY.

`npm run test:mutation` (inside WSL or on Linux) removes each rule in turn, recompiles and requires
a test to fail. It refuses to run unless every `assert` in both contracts has a mutant. The last
full run is in `mutation-report.json`.

The simulator does not apply every ledger rule (that a coin must be shielded, for example), so the
real evidence is the run on Preview: `scripts/flow.ts` deploys, mints, issues, grants, revokes,
cancels and pays with real proofs, reads each effect back through the public indexer, and writes
`docs/receipts/preview.json`.

## Run it

Needs Node 22 and, for compiling, the Compact toolchain 0.36.1 (inside WSL2 on Windows).

```
npm install
npm run compact:fast      # compile both contracts without proving keys, for the tests
npm test                  # 136 tests
npm run test:mutation     # break each rule, recompile, require a test to fail
npm run compact           # full compile with proving keys into build-zk/ and build-yen-zk/
```

To deploy to Midnight Preview you need a wallet funded from the faucet and registered for DUST, a
local proof server on port 6300, and the full compile:

```
INKAN_SEED_FILE=<a file outside this repository> npm run preview:deploy
```

The script refuses a seed that lives inside the repository and never prints it. With
`INKAN_SESSION=1` it keeps the synced wallet and re-runs `scripts/flow.ts` each time
`scripts/.run-flow` appears. `scripts/dry-run-call.ts` builds a call against a deployed contract
with no wallet and stops before proving.

## Layout

```
src/inkan.compact            the invoicing contract
src/test-yen.compact         tJPY, the test token
src/witnesses.ts             private state and the witnesses; the trust boundary
src/disclosure.ts            building and checking an auditor's disclosure package
src/test-yen.ts              tJPY's witness, compiled contract and token type
test/                        in-process tests (harness.ts drives the compiled contract)
scripts/mutation.mjs         the mutation sweep
scripts/preview-deploy.ts    deploy both contracts to Preview, then run scripts/flow.ts
scripts/flow.ts              the on-chain run that writes the receipts
scripts/lib/wallet.ts        wallet construction, sync and DUST registration
```

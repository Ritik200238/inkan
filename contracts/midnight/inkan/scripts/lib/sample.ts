// The invoice the network scripts issue.
//
// SPDX-License-Identifier: Apache-2.0
//
// Amounts are whole yen, paid in tJPY at one unit per yen. Both rate slots are
// used, and the reduced-rate tax has a fraction of a yen that is rounded down,
// so a run on a public network exercises the rounding rule and not only the
// arithmetic that divides evenly:
//
//   10% on 10,000 yen = 1,000 yen       (exact)
//    8% on  1,234 yen =    98.72 yen -> 98 yen (rounded down, once)
//   net 11,234 yen, tax 1,098 yen, total 12,332 yen

import type { InvoiceTerms } from '../../src/index.js';
import { randomBytes32 } from '../../src/util.js';

export const SAMPLE = {
  standardNet: 10_000n,
  standardTax: 1_000n,
  reducedNet: 1_234n,
  reducedTax: 98n,
} as const;

export const SAMPLE_AMOUNT = SAMPLE.standardNet + SAMPLE.reducedNet;
export const SAMPLE_TAX = SAMPLE.standardTax + SAMPLE.reducedTax;
export const SAMPLE_TOTAL = SAMPLE_AMOUNT + SAMPLE_TAX;

/** A registration number in the National Tax Agency's format (T + 13 digits), digits only. */
export const SAMPLE_REGISTRATION = 1234567890123n;

const nowSeconds = (): bigint => BigInt(Math.floor(Date.now() / 1000));

export const sampleTerms = (payout: Uint8Array, token: Uint8Array): InvoiceTerms => ({
  amount: SAMPLE_AMOUNT,
  taxAmount: SAMPLE_TAX,
  totalAmount: SAMPLE_TOTAL,
  dueDate: nowSeconds() + 30n * 86_400n,
  orderId: randomBytes32(),
  currency: token,
  itemsHash: randomBytes32(),
  memoHash: randomBytes32(),
  lineItemsSum: SAMPLE_AMOUNT,
  expectedTotal: SAMPLE_TOTAL,
  // Mixed rates have no single rate, so R1 reads false by design.
  taxRateBps: 0n,
  isJct: true,
  taxGroups: {
    groupA: { rateBps: 1000n, netSum: SAMPLE.standardNet, taxSum: SAMPLE.standardTax },
    groupB: { rateBps: 800n, netSum: SAMPLE.reducedNet, taxSum: SAMPLE.reducedTax },
  },
  jctNumber: SAMPLE_REGISTRATION,
  sellerPayout: payout,
  buyerPayout: payout,
});

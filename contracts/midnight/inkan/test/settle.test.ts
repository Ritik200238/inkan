// payInvoiceShielded and cancelInvoice: who may act, on what, and where the money goes.
//
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';

import { InvoiceStatus, pureCircuits } from '../build/contract/index.js';
import { randomBytes32, toHex } from '../src/util.js';
import {
  BUYER_SECRET,
  DAY,
  OTHER_COLOR,
  SELLER_PAYOUT,
  SELLER_SECRET,
  STRANGER_PAYOUT,
  STRANGER_SECRET,
  T0,
  actor,
  advance,
  coin,
  create,
  ctx,
  deploy,
  expectOk,
  expectThrows,
  led,
  payoutTo,
  plainTerms,
  stage,
  type Created,
  type InvoiceTerms,
} from './harness.js';

type Overrides = {
  /** Who calls. Defaults to the buyer. */
  as?: 'buyer' | 'seller' | 'stranger';
  /** Terms the CALLER believes they hold. Defaults to the real ones. */
  terms?: InvoiceTerms;
  nonce?: Uint8Array;
  payment?: Awaited<ReturnType<typeof coin>>;
  payoutTo?: Uint8Array;
  blockTime?: bigint;
  claimedTime?: bigint;
  salt?: Uint8Array;
};

const setup = async (terms: InvoiceTerms = plainTerms()) => {
  const d = await deploy();
  const seller = actor(d, SELLER_SECRET);
  const buyer = actor(d, BUYER_SECRET);
  const stranger = actor(d, STRANGER_SECRET);
  const created = await create(d, seller, buyer, { terms });
  return { created, seller, buyer, stranger };
};

const pay = async (c: Created, who: Awaited<ReturnType<typeof actor>>, o: Overrides = {}) => {
  const at = o.blockTime ?? T0 + DAY;
  const staged = stage(who.state, o.terms ?? c.terms, o.nonce ?? c.nonce, o.salt ?? randomBytes32());
  const result = await c.d.contract.impureCircuits.payInvoiceShielded(
    ctx('payInvoiceShielded', c.d, staged, at),
    c.invoiceId,
    o.payment ?? coin(c.terms.totalAmount),
    payoutTo(o.payoutTo ?? SELLER_PAYOUT),
    o.claimedTime ?? at,
  );
  return { result, d: advance(c.d, result) };
};

describe('payInvoiceShielded: the honest path', () => {
  it('marks the invoice paid', async () => {
    const { created, buyer } = await setup();
    const { d } = await pay(created, buyer);
    expect(led(d).invoiceStatus.lookup(created.invoiceId)).toBe(InvoiceStatus.paid);
    expect(led(d).invoicesPaid).toBe(1n);
  });

  it('forwards the coin to the seller in the same call and keeps nothing', async () => {
    const { created, buyer } = await setup();
    const { result } = await pay(created, buyer);
    const z = result.context.callContext.currentZswapLocalState as any;
    expect(z).toBeDefined();
    const toSeller = z.outputs.filter((o: any) => o.recipient.is_left);
    expect(toSeller).toHaveLength(1);
    expect(toHex(toSeller[0].recipient.left.bytes)).toBe(toHex(SELLER_PAYOUT));
    expect(toSeller[0].coinInfo.value).toBe(created.terms.totalAmount);
    // One input, and the two outputs are the deposit to the contract and the
    // forward to the seller: nothing is left in the contract's hands.
    expect(z.inputs).toHaveLength(1);
    expect(z.outputs).toHaveLength(2);
  });

  it('records a settlement anchor the payer can later reproduce for an auditor', async () => {
    const { created, buyer } = await setup();
    const salt = randomBytes32();
    const { d } = await pay(created, buyer, { salt });
    const anchor = pureCircuits.computePaymentAnchor(created.invoiceId, created.terms.totalAmount, salt);
    expect(led(d).paymentCommitments.member(anchor)).toBe(true);
    expect(toHex(led(d).paymentCommitments.lookup(anchor))).toBe(toHex(created.invoiceId));
  });

  it('does not let an anchor made with a different amount or salt open', async () => {
    const { created, buyer } = await setup();
    const salt = randomBytes32();
    const { d } = await pay(created, buyer, { salt });
    const wrongAmount = pureCircuits.computePaymentAnchor(created.invoiceId, created.terms.totalAmount - 1n, salt);
    const wrongSalt = pureCircuits.computePaymentAnchor(created.invoiceId, created.terms.totalAmount, randomBytes32());
    expect(led(d).paymentCommitments.member(wrongAmount)).toBe(false);
    expect(led(d).paymentCommitments.member(wrongSalt)).toBe(false);
  });

  it('writes no amount into public state', async () => {
    const { created, buyer } = await setup();
    const { d } = await pay(created, buyer);
    const dump = JSON.stringify(led(d).paymentCommitments, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    expect(dump).not.toContain(created.terms.totalAmount.toString());
  });

  it('accepts a payment on the due date itself', async () => {
    const { created, buyer } = await setup(plainTerms({ dueDate: T0 + DAY }));
    await expectOk(async () => await pay(created, buyer, { blockTime: T0 + DAY }));
  });
});

describe('payInvoiceShielded: who may pay', () => {
  it('refuses the seller', async () => {
    const { created, seller } = await setup();
    await expectThrows(async () => await pay(created, seller), 'caller is not the buyer');
  });

  it('refuses a stranger', async () => {
    const { created, stranger } = await setup();
    await expectThrows(async () => await pay(created, stranger), 'caller is not the buyer');
  });
});

describe('payInvoiceShielded: what must be true of the invoice', () => {
  it('refuses an unknown invoice', async () => {
    const { created, buyer } = await setup();
    const staged = stage(buyer.state, created.terms, created.nonce, randomBytes32());
    await expectThrows(
      async () =>
        await created.d.contract.impureCircuits.payInvoiceShielded(
          ctx('payInvoiceShielded', created.d, staged, T0 + DAY),
          randomBytes32(),
          coin(created.terms.totalAmount),
          payoutTo(SELLER_PAYOUT),
          T0 + DAY,
        ),
      'unknown invoice',
    );
  });

  it('refuses to pay twice', async () => {
    const { created, buyer } = await setup();
    const first = await pay(created, buyer);
    await expectThrows(async () => await pay({ ...created, d: first.d }, buyer), 'not open for payment');
  });

  it('refuses a cancelled invoice', async () => {
    const { created, seller, buyer } = await setup();
    const cancelled = await cancel(created, seller);
    await expectThrows(async () => await pay({ ...created, d: cancelled.d }, buyer), 'not open for payment');
  });

  it('refuses payment after the due date, and says nothing about the date', async () => {
    const { created, buyer } = await setup(plainTerms({ dueDate: T0 + DAY }));
    await expectThrows(
      async () => await pay(created, buyer, { blockTime: T0 + DAY + 1n }),
      'past its due date',
    );
  });

  it('takes the token to pay in from the invoice, so an invoice in another token wants that token', async () => {
    const { created, buyer } = await setup(plainTerms({ currency: OTHER_COLOR }));
    await expectOk(async () => await pay(created, buyer, { payment: coin(created.terms.totalAmount, OTHER_COLOR) }));
  });
});

describe('payInvoiceShielded: what must be true of the payment', () => {
  it('refuses one unit too little', async () => {
    const { created, buyer } = await setup();
    await expectThrows(
      async () => await pay(created, buyer, { payment: coin(created.terms.totalAmount - 1n) }),
      'does not equal the invoice total',
    );
  });

  it('refuses one unit too much', async () => {
    const { created, buyer } = await setup();
    await expectThrows(
      async () => await pay(created, buyer, { payment: coin(created.terms.totalAmount + 1n) }),
      'does not equal the invoice total',
    );
  });

  it('refuses the principal alone when there is tax on top', async () => {
    const { created, buyer } = await setup();
    await expectThrows(
      async () => await pay(created, buyer, { payment: coin(created.terms.amount) }),
      'does not equal the invoice total',
    );
  });

  it('refuses a payment in a token other than the one the invoice names', async () => {
    const { created, buyer } = await setup();
    await expectThrows(
      async () => await pay(created, buyer, { payment: coin(created.terms.totalAmount, OTHER_COLOR) }),
      "not in the invoice's token",
    );
  });

  it('refuses NIGHT, whose colour is all zeros, for an invoice in a shielded token', async () => {
    const { created, buyer } = await setup();
    await expectThrows(
      async () => await pay(created, buyer, { payment: coin(created.terms.totalAmount, new Uint8Array(32)) }),
      "not in the invoice's token",
    );
  });

  it('refuses a payment addressed to anyone but the seller the invoice names', async () => {
    const { created, buyer } = await setup();
    await expectThrows(
      async () => await pay(created, buyer, { payoutTo: STRANGER_PAYOUT }),
      'not addressed to the seller on this invoice',
    );
  });
});

describe('payInvoiceShielded: time', () => {
  it('refuses a claimed time ahead of the block', async () => {
    const { created, buyer } = await setup();
    await expectThrows(async () => await pay(created, buyer, { claimedTime: T0 + DAY + 1n }), 'timestamp is in the future');
  });

  it('refuses a claimed time further behind the block than the window', async () => {
    const { created, buyer } = await setup();
    const w = pureCircuits.TIMESTAMP_WINDOW();
    await expectThrows(
      async () => await pay(created, buyer, { claimedTime: T0 + DAY - w - 1n }),
      'timestamp is too far in the past',
    );
  });

  it('cannot be paid late by claiming an early time', async () => {
    // The due date is private, so the check is claimed-time against it. The claim
    // is held to the block's clock, which bounds how late a payment can be
    // disguised to one window.
    const { created, buyer } = await setup(plainTerms({ dueDate: T0 + DAY }));
    const w = pureCircuits.TIMESTAMP_WINDOW();
    await expectThrows(
      async () => await pay(created, buyer, { blockTime: T0 + DAY + w + 1n, claimedTime: T0 + DAY }),
      'timestamp is too far in the past',
    );
  });
});

describe('payInvoiceShielded: a prover that lies about the terms', () => {
  it('refuses terms with a smaller total, even with a coin to match', async () => {
    // The attack: prove nothing about the real invoice, claim it totals 1 unit,
    // and pay 1 unit. The terms must open the commitment the chain holds.
    const { created, buyer } = await setup();
    const lie = { ...created.terms, totalAmount: 1n, amount: 1n, taxAmount: 0n };
    await expectThrows(
      async () => await pay(created, buyer, { terms: lie, payment: coin(1n) }),
      'terms do not open the recorded commitment',
    );
  });

  it('refuses terms that redirect the seller payout', async () => {
    const { created, buyer } = await setup();
    const lie = { ...created.terms, sellerPayout: STRANGER_PAYOUT };
    await expectThrows(
      async () => await pay(created, buyer, { terms: lie, payoutTo: STRANGER_PAYOUT }),
      'terms do not open the recorded commitment',
    );
  });

  it('refuses terms that push the due date out', async () => {
    const { created, buyer } = await setup(plainTerms({ dueDate: T0 + DAY }));
    const lie = { ...created.terms, dueDate: T0 + 365n * DAY };
    await expectThrows(
      async () => await pay(created, buyer, { terms: lie, blockTime: T0 + 2n * DAY }),
      'terms do not open the recorded commitment',
    );
  });

  it('refuses terms that swap the token, so a buyer cannot pay in one they minted', async () => {
    const { created, buyer } = await setup();
    const lie = { ...created.terms, currency: OTHER_COLOR };
    await expectThrows(
      async () => await pay(created, buyer, { terms: lie }),
      'terms do not open the recorded commitment',
    );
  });

  it('refuses the right terms under a wrong nonce', async () => {
    const { created, buyer } = await setup();
    await expectThrows(
      async () => await pay(created, buyer, { nonce: randomBytes32() }),
      'terms do not open the recorded commitment',
    );
  });
});

const cancel = async (c: Created, who: Awaited<ReturnType<typeof actor>>) => {
  const result = await c.d.contract.impureCircuits.cancelInvoice(ctx('cancelInvoice', c.d, who.state), c.invoiceId);
  return { d: advance(c.d, result) };
};

describe('cancelInvoice', () => {
  it('lets the seller cancel a pending invoice', async () => {
    const { created, seller } = await setup();
    const { d } = await cancel(created, seller);
    expect(led(d).invoiceStatus.lookup(created.invoiceId)).toBe(InvoiceStatus.cancelled);
  });

  it('counts the cancellation in the deployment totals, and leaves issued alone', async () => {
    const { created, seller } = await setup();
    const { d } = await cancel(created, seller);
    expect(led(d).invoicesCancelled).toBe(1n);
    // Issued is a running total of everything ever created and stays.
    expect(led(d).invoicesIssued).toBe(1n);
    expect(led(d).invoicesPaid).toBe(0n);
  });

  it('refuses the buyer', async () => {
    const { created, buyer } = await setup();
    await expectThrows(async () => await cancel(created, buyer), 'caller is not the seller');
  });

  it('refuses a stranger', async () => {
    const { created, stranger } = await setup();
    await expectThrows(async () => await cancel(created, stranger), 'caller is not the seller');
  });

  it('refuses a paid invoice', async () => {
    const { created, seller, buyer } = await setup();
    const paid = await pay(created, buyer);
    await expectThrows(async () => await cancel({ ...created, d: paid.d }, seller), 'only a pending invoice can be cancelled');
  });

  it('refuses to cancel twice', async () => {
    const { created, seller } = await setup();
    const first = await cancel(created, seller);
    await expectThrows(async () => await cancel({ ...created, d: first.d }, seller), 'only a pending invoice can be cancelled');
  });

  it('refuses an unknown invoice', async () => {
    const { created, seller } = await setup();
    await expectThrows(
      async () => await created.d.contract.impureCircuits.cancelInvoice(ctx('cancelInvoice', created.d, seller.state), randomBytes32()),
      'unknown invoice',
    );
  });

  it('counts each of two cancellations once', async () => {
    const { created, seller, buyer } = await setup();
    const second = await create(created.d, seller, buyer);
    const a = await cancel({ ...created, d: second.d }, seller);
    const b = await cancel({ ...second, d: a.d }, seller);
    expect(led(b.d).invoicesCancelled).toBe(2n);
    expect(led(b.d).invoicesIssued).toBe(2n);
  });
});

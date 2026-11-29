// setAuditAuthorization: who may grant an auditor sight, of what, until when.
//
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';

import { pureCircuits } from '../build/contract/index.js';
import { randomBytes32, toHex } from '../src/util.js';
import {
  BUYER_SECRET,
  DAY,
  SELLER_SECRET,
  STRANGER_SECRET,
  T0,
  ZERO32,
  actor,
  advance,
  create,
  ctx,
  deploy,
  expectOk,
  expectThrows,
  led,
} from './harness.js';

const NONE = Array<boolean>(9).fill(false);
const only = (...slots: number[]) => NONE.map((_, i) => slots.includes(i));

const setup = async () => {
  const d = await deploy();
  const seller = actor(d, SELLER_SECRET);
  const buyer = actor(d, BUYER_SECRET);
  const stranger = actor(d, STRANGER_SECRET);
  return { created: await create(d, seller, buyer), seller, buyer, stranger };
};

type Options = {
  scopes?: boolean[];
  auditKeyHash?: Uint8Array;
  expiresAt?: bigint;
  claimedTime?: bigint;
  blockTime?: bigint;
  invoiceId?: Uint8Array;
};

const grant = async (
  c: Awaited<ReturnType<typeof setup>>['created'],
  who: Awaited<ReturnType<typeof actor>>,
  o: Options = {},
) => {
  const result = await c.d.contract.impureCircuits.setAuditAuthorization(
    ctx('setAuditAuthorization', c.d, who.state, o.blockTime ?? T0),
    o.invoiceId ?? c.invoiceId,
    o.auditKeyHash ?? randomBytes32(),
    o.scopes ?? only(0, 1),
    o.expiresAt ?? T0 + 7n * DAY,
    o.claimedTime ?? T0,
  );
  return { d: advance(c.d, result) };
};

describe('setAuditAuthorization', () => {
  it('records the hash of the key, the scopes, the expiry and the issuer', async () => {
    const { created, seller } = await setup();
    const auditKeyHash = randomBytes32();
    const { d } = await grant(created, seller, { auditKeyHash, scopes: only(0, 5, 8), expiresAt: T0 + 3n * DAY });
    const a = led(d).auditAuthorization.lookup(created.invoiceId);
    expect(toHex(a.auditKeyHash)).toBe(toHex(auditKeyHash));
    expect(a.scopes).toEqual(only(0, 5, 8));
    expect(a.expiresAt).toBe(T0 + 3n * DAY);
    expect(toHex(a.issuer)).toBe(toHex(seller.key));
  });

  it('keeps nine scope slots in the order the audit bitmask uses', async () => {
    // Slot i is bit i+1 of the off-chain scopes bitmask: amount, tax, due date, buyer,
    // seller, currency, items, memo, order id.
    const { created, seller } = await setup();
    const { d } = await grant(created, seller, { scopes: only(8) });
    const a = led(d).auditAuthorization.lookup(created.invoiceId);
    expect(a.scopes).toHaveLength(9);
    expect(a.scopes[8]).toBe(true);
    expect(a.scopes.slice(0, 8).every((s) => s === false)).toBe(true);
  });

  it('lets the seller replace an earlier authorization', async () => {
    const { created, seller } = await setup();
    const first = await grant(created, seller, { scopes: only(0) });
    const second = await grant({ ...created, d: first.d }, seller, { scopes: only(1) });
    expect(led(second.d).auditAuthorization.lookup(created.invoiceId).scopes).toEqual(only(1));
  });

  it('refuses the buyer', async () => {
    const { created, buyer } = await setup();
    await expectThrows(async () => await grant(created, buyer), 'caller is not the seller');
  });

  it('refuses a stranger', async () => {
    const { created, stranger } = await setup();
    await expectThrows(async () => await grant(created, stranger), 'caller is not the seller');
  });

  it('refuses an unknown invoice', async () => {
    const { created, seller } = await setup();
    await expectThrows(async () => await grant(created, seller, { invoiceId: randomBytes32() }), 'unknown invoice');
  });

  it('refuses an authorization that discloses nothing', async () => {
    const { created, seller } = await setup();
    await expectThrows(async () => await grant(created, seller, { scopes: NONE }), 'at least one field');
  });

  it('refuses a zero audit key hash, which any auditor could claim to hold', async () => {
    const { created, seller } = await setup();
    await expectThrows(async () => await grant(created, seller, { auditKeyHash: ZERO32 }), 'audit key hash must be set');
  });

  it('refuses an expiry that has already passed, and one equal to the block time', async () => {
    const { created, seller } = await setup();
    await expectThrows(async () => await grant(created, seller, { expiresAt: T0 - 1n }), 'must expire in the future');
    await expectThrows(async () => await grant(created, seller, { expiresAt: T0 }), 'must expire in the future');
    await expectOk(async () => await grant(created, seller, { expiresAt: T0 + 1n }));
  });

  it('judges the expiry against the chain, not against the claimed time', async () => {
    // Comparing the expiry with a time the same caller supplied would prove
    // nothing. Here a caller who claims a time long ago still cannot set an
    // expiry the block has already passed.
    const { created, seller } = await setup();
    await expectThrows(
      async () => await grant(created, seller, { expiresAt: T0 - DAY, claimedTime: T0 - 2n * DAY }),
      'must expire in the future',
    );
  });

  it('holds the claimed time to the block, both ways', async () => {
    const { created, seller } = await setup();
    const w = pureCircuits.TIMESTAMP_WINDOW();
    await expectThrows(async () => await grant(created, seller, { claimedTime: T0 + 1n }), 'timestamp is in the future');
    await expectThrows(async () => await grant(created, seller, { claimedTime: T0 - w - 1n }), 'timestamp is too far in the past');
  });

  it('can be granted on a paid or cancelled invoice', async () => {
    // Auditing is mostly about invoices that are already settled.
    const { created, seller } = await setup();
    const cancelled = await created.d.contract.impureCircuits.cancelInvoice(ctx('cancelInvoice', created.d, seller.state), created.invoiceId);
    await expectOk(async () => await grant({ ...created, d: advance(created.d, cancelled) }, seller));
  });
});

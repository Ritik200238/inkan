// setAuditAuthorization and revokeAuditAuthorization: who may grant an auditor
// sight, of what, until when, and how a grant is withdrawn.
//
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';

import { pureCircuits } from '../build/contract/index.js';
import { DISCLOSABLE } from '../src/disclosure.js';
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
  type Deployed,
} from './harness.js';

const SLOTS = 11;
const NONE = Array<boolean>(SLOTS).fill(false);
const only = (...slots: number[]) => NONE.map((_, i) => slots.includes(i));

const setup = async () => {
  const d = await deploy();
  const seller = actor(d, SELLER_SECRET);
  const buyer = actor(d, BUYER_SECRET);
  const stranger = actor(d, STRANGER_SECRET);
  return { created: await create(d, seller, buyer), seller, buyer, stranger };
};

type Created = Awaited<ReturnType<typeof setup>>['created'];
type Who = Awaited<ReturnType<typeof actor>>;

type Options = {
  scopes?: boolean[];
  auditKeyHash?: Uint8Array;
  expiresAt?: bigint;
  claimedTime?: bigint;
  blockTime?: bigint;
  invoiceId?: Uint8Array;
};

const grant = async (c: Created, who: Who, o: Options = {}) => {
  const auditKeyHash = o.auditKeyHash ?? randomBytes32();
  const result = await c.d.contract.impureCircuits.setAuditAuthorization(
    ctx('setAuditAuthorization', c.d, who.state, o.blockTime ?? T0),
    o.invoiceId ?? c.invoiceId,
    auditKeyHash,
    o.scopes ?? only(0, 1),
    o.expiresAt ?? T0 + 7n * DAY,
    o.claimedTime ?? T0,
  );
  return { d: advance(c.d, result), auditKeyHash };
};

const revoke = async (c: Created, d: Deployed, who: Who, auditKeyHash: Uint8Array, invoiceId = c.invoiceId) => {
  const result = await d.contract.impureCircuits.revokeAuditAuthorization(
    ctx('revokeAuditAuthorization', d, who.state),
    invoiceId,
    auditKeyHash,
  );
  return { d: advance(d, result) };
};

const grantOf = (d: Deployed, invoiceId: Uint8Array, auditKeyHash: Uint8Array) => {
  const key = pureCircuits.deriveAuditGrantKey(invoiceId, auditKeyHash);
  const map = led(d).auditAuthorization;
  return map.member(key) ? map.lookup(key) : undefined;
};

describe('setAuditAuthorization', () => {
  it('records the invoice, the hash of the key, the scopes, the expiry and the issuer', async () => {
    const { created, seller } = await setup();
    const auditKeyHash = randomBytes32();
    const { d } = await grant(created, seller, { auditKeyHash, scopes: only(0, 5, 8), expiresAt: T0 + 3n * DAY });
    const a = grantOf(d, created.invoiceId, auditKeyHash)!;
    expect(toHex(a.invoiceId)).toBe(toHex(created.invoiceId));
    expect(toHex(a.auditKeyHash)).toBe(toHex(auditKeyHash));
    expect(a.scopes).toEqual(only(0, 5, 8));
    expect(a.expiresAt).toBe(T0 + 3n * DAY);
    expect(toHex(a.issuer)).toBe(toHex(seller.key));
  });

  it('has one scope slot per disclosable field, ending with the tax breakdown and registration number', async () => {
    const { created, seller } = await setup();
    expect(DISCLOSABLE).toHaveLength(SLOTS);
    expect(DISCLOSABLE[9]).toBe('taxGroups');
    expect(DISCLOSABLE[10]).toBe('jctNumber');
    const { d, auditKeyHash } = await grant(created, seller, { scopes: only(10) });
    const a = grantOf(d, created.invoiceId, auditKeyHash)!;
    expect(a.scopes).toHaveLength(SLOTS);
    expect(a.scopes[10]).toBe(true);
    expect(a.scopes.slice(0, 10).every((s) => s === false)).toBe(true);
  });

  it('keeps one grant per auditor, so a second auditor does not overwrite the first', async () => {
    const { created, seller } = await setup();
    const tax = await grant(created, seller, { scopes: only(9, 10) });
    const bank = await grant({ ...created, d: tax.d }, seller, { scopes: only(0) });
    expect(grantOf(bank.d, created.invoiceId, tax.auditKeyHash)?.scopes).toEqual(only(9, 10));
    expect(grantOf(bank.d, created.invoiceId, bank.auditKeyHash)?.scopes).toEqual(only(0));
  });

  it('lets the seller replace the same auditor’s grant', async () => {
    const { created, seller } = await setup();
    const first = await grant(created, seller, { scopes: only(0) });
    const second = await grant({ ...created, d: first.d }, seller, { auditKeyHash: first.auditKeyHash, scopes: only(1) });
    expect(grantOf(second.d, created.invoiceId, first.auditKeyHash)?.scopes).toEqual(only(1));
  });

  it('files grants under a key bound to the invoice, so one auditor’s grants on two invoices are separate', async () => {
    const { created, seller, buyer } = await setup();
    const other = await create(created.d, seller, buyer);
    const auditKeyHash = randomBytes32();
    const a = await grant({ ...created, d: other.d }, seller, { auditKeyHash, scopes: only(0) });
    const b = await grant({ ...other, d: a.d }, seller, { auditKeyHash, scopes: only(2) });
    expect(grantOf(b.d, created.invoiceId, auditKeyHash)?.scopes).toEqual(only(0));
    expect(grantOf(b.d, other.invoiceId, auditKeyHash)?.scopes).toEqual(only(2));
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

  it('accepts a grant of any single slot, so no field is left out of the any-scope check', async () => {
    const { created, seller } = await setup();
    for (let slot = 0; slot < SLOTS; slot++) {
      await expectOk(async () => await grant(created, seller, { scopes: only(slot) }));
    }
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

describe('revokeAuditAuthorization', () => {
  it('removes the auditor’s grant from the ledger', async () => {
    const { created, seller } = await setup();
    const g = await grant(created, seller);
    expect(grantOf(g.d, created.invoiceId, g.auditKeyHash)).toBeDefined();
    const r = await revoke(created, g.d, seller, g.auditKeyHash);
    expect(grantOf(r.d, created.invoiceId, g.auditKeyHash)).toBeUndefined();
  });

  it('removes only that auditor’s grant', async () => {
    const { created, seller } = await setup();
    const a = await grant(created, seller, { scopes: only(0) });
    const b = await grant({ ...created, d: a.d }, seller, { scopes: only(1) });
    const r = await revoke(created, b.d, seller, a.auditKeyHash);
    expect(grantOf(r.d, created.invoiceId, a.auditKeyHash)).toBeUndefined();
    expect(grantOf(r.d, created.invoiceId, b.auditKeyHash)?.scopes).toEqual(only(1));
  });

  it('refuses the buyer and a stranger', async () => {
    const { created, seller, buyer, stranger } = await setup();
    const g = await grant(created, seller);
    await expectThrows(async () => await revoke(created, g.d, buyer, g.auditKeyHash), 'caller is not the seller');
    await expectThrows(async () => await revoke(created, g.d, stranger, g.auditKeyHash), 'caller is not the seller');
  });

  it('refuses a grant that does not exist, and a second revocation', async () => {
    const { created, seller } = await setup();
    const g = await grant(created, seller);
    await expectThrows(async () => await revoke(created, g.d, seller, randomBytes32()), 'no such authorization');
    const r = await revoke(created, g.d, seller, g.auditKeyHash);
    await expectThrows(async () => await revoke(created, r.d, seller, g.auditKeyHash), 'no such authorization');
  });

  it('refuses an unknown invoice', async () => {
    const { created, seller } = await setup();
    const g = await grant(created, seller);
    await expectThrows(async () => await revoke(created, g.d, seller, g.auditKeyHash, randomBytes32()), 'unknown invoice');
  });

  it('lets the seller grant the same auditor again after revoking', async () => {
    const { created, seller } = await setup();
    const g = await grant(created, seller, { scopes: only(0) });
    const r = await revoke(created, g.d, seller, g.auditKeyHash);
    const again = await grant({ ...created, d: r.d }, seller, { auditKeyHash: g.auditKeyHash, scopes: only(3) });
    expect(grantOf(again.d, created.invoiceId, g.auditKeyHash)?.scopes).toEqual(only(3));
  });
});

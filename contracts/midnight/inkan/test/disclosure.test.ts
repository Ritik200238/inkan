// Selective disclosure: a package built from an invoice's opening verifies against
// the commitments the contract stored, and only for the fields it covers.
//
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';

import {
  DISCLOSABLE,
  auditKeyHash,
  buildDisclosure,
  scopesFor,
  u64Bytes,
  readTaxGroups,
  verifyDisclosure,
  type DisclosurePackage,
  type OnChainInvoice,
} from '../src/disclosure.js';
import { fromHex, randomBytes32, toHex } from '../src/util.js';
import { BUYER_SECRET, DAY, SELLER_SECRET, T0, actor, create, deploy, jctTerms, led, plainTerms, type Deployed } from './harness.js';

const onChainOf = (d: Deployed, id: Uint8Array): OnChainInvoice => {
  const l = led(d);
  return {
    fields: l.invoiceFieldCommitments.lookup(id),
    taxTag: l.invoiceTaxTag.lookup(id),
    jctReg: l.invoiceJctReg.lookup(id),
  };
};

const setup = async () => {
  const d = await deploy();
  const seller = actor(d, SELLER_SECRET);
  const buyer = actor(d, BUYER_SECRET);
  const c = await create(d, seller, buyer, { terms: jctTerms() });
  return { c, seller, buyer, onChain: onChainOf(c.d, c.invoiceId) };
};

const pkgFor = (s: Awaited<ReturnType<typeof setup>>, fields = [...DISCLOSABLE]): DisclosurePackage =>
  buildDisclosure({
    network: 'preview',
    contract: '00'.repeat(32),
    invoiceId: toHex(s.c.invoiceId),
    auditKeyHash: 'ab'.repeat(32),
    expiresAt: T0 + 7n * DAY,
    terms: s.c.terms,
    nonce: s.c.nonce,
    sellerKey: s.seller.key,
    buyerKey: s.buyer.key,
    fields,
  });

describe('u64Bytes', () => {
  it('writes the least-significant byte first, as Compact casts a Field to Bytes', () => {
    expect(toHex(u64Bytes(0x0102n))).toBe('0201' + '00'.repeat(30));
    expect(toHex(u64Bytes(0n))).toBe('00'.repeat(32));
  });

  it('refuses values a Uint<64> cannot hold', () => {
    expect(() => u64Bytes(-1n)).toThrow();
    expect(() => u64Bytes(1n << 64n)).toThrow();
  });
});

describe('selective disclosure', () => {
  it('verifies every field against the commitments the contract stored', async () => {
    const s = await setup();
    const checks = verifyDisclosure(pkgFor(s), s.onChain, scopesFor([...DISCLOSABLE]));
    expect(checks).toHaveLength(11);
    for (const c of checks) expect(c.matches, c.field).toBe(true);
  });

  it('carries the figures as plain numbers an auditor can read', async () => {
    const s = await setup();
    const pkg = pkgFor(s, ['amount', 'taxAmount']);
    expect(pkg.fields.amount?.value).toBe(s.c.terms.amount.toString());
    expect(pkg.fields.taxAmount?.value).toBe(s.c.terms.taxAmount.toString());
    expect(pkg.fields.dueDate).toBeUndefined();
  });

  it('fails a field whose value was altered', async () => {
    const s = await setup();
    const pkg = pkgFor(s, ['amount']);
    const forged = { ...pkg, fields: { amount: { ...pkg.fields.amount!, value: (s.c.terms.amount - 1n).toString() } } };
    expect(verifyDisclosure(forged, s.onChain, undefined)[0]!.matches).toBe(false);
  });

  it('fails a field disclosed under another field\'s salt', async () => {
    // Each field has its own salt. Handing over one cannot open another.
    const s = await setup();
    const pkg = pkgFor(s, ['amount', 'taxAmount']);
    const swapped = { ...pkg, fields: { amount: { value: pkg.fields.amount!.value, salt: pkg.fields.taxAmount!.salt } } };
    expect(verifyDisclosure(swapped, s.onChain, undefined)[0]!.matches).toBe(false);
  });

  it('marks a field the seller did not authorise, even when its value is true', async () => {
    const s = await setup();
    const checks = verifyDisclosure(pkgFor(s, ['amount', 'memoHash']), s.onChain, scopesFor(['amount']));
    expect(checks.find((c) => c.field === 'amount')).toMatchObject({ matches: true, authorised: true });
    expect(checks.find((c) => c.field === 'memoHash')).toMatchObject({ matches: true, authorised: false });
  });

  it('does not verify against another invoice', async () => {
    const s = await setup();
    const other = await create(s.c.d, s.seller, s.buyer, { terms: jctTerms() });
    const otherOnChain = onChainOf(other.d, other.invoiceId);
    for (const c of verifyDisclosure(pkgFor(s), otherOnChain, undefined)) expect(c.matches, c.field).toBe(false);
  });

  it('orders scopes as the contract does: slot 0 is the amount, 8 the order id, 9 and 10 the tax fields', () => {
    expect(scopesFor(['amount'])).toEqual([true, ...Array<boolean>(10).fill(false)]);
    expect(scopesFor(['orderId'])[8]).toBe(true);
    expect(scopesFor(['taxGroups'])[9]).toBe(true);
    expect(scopesFor(['jctNumber'])[10]).toBe(true);
  });

  it('discloses the registration number as the number itself, checked against the salted digest', async () => {
    const s = await setup();
    const pkg = pkgFor(s, ['jctNumber']);
    expect(pkg.fields.jctNumber?.value).toBe(s.c.terms.jctNumber.toString());
    expect(verifyDisclosure(pkg, s.onChain, undefined)[0]).toMatchObject({ field: 'jctNumber', matches: true });
    const forged = { ...pkg, fields: { jctNumber: { ...pkg.fields.jctNumber!, value: (s.c.terms.jctNumber + 1n).toString() } } };
    expect(verifyDisclosure(forged, s.onChain, undefined)[0]!.matches).toBe(false);
  });

  it('discloses the per-rate tax breakdown, and fails one with a group altered', async () => {
    const s = await setup();
    const pkg = pkgFor(s, ['taxGroups']);
    expect(readTaxGroups(pkg.fields.taxGroups!.value)).toEqual(s.c.terms.taxGroups);
    expect(verifyDisclosure(pkg, s.onChain, undefined)[0]!.matches).toBe(true);
    const g = s.c.terms.taxGroups;
    const moved = `${g.groupA.rateBps}:${g.groupA.netSum + 1n}:${g.groupA.taxSum},${g.groupB.rateBps}:${g.groupB.netSum - 1n}:${g.groupB.taxSum}`;
    const forged = { ...pkg, fields: { taxGroups: { ...pkg.fields.taxGroups!, value: moved } } };
    expect(verifyDisclosure(forged, s.onChain, undefined)[0]!.matches).toBe(false);
  });

  it('fails a malformed value instead of throwing', async () => {
    const s = await setup();
    const pkg = pkgFor(s, ['amount', 'taxGroups']);
    const broken = {
      ...pkg,
      fields: { amount: { ...pkg.fields.amount!, value: 'twelve' }, taxGroups: { ...pkg.fields.taxGroups!, value: '1:2' } },
    };
    for (const c of verifyDisclosure(broken, s.onChain, undefined)) expect(c.matches, c.field).toBe(false);
  });

  it('refuses to build a tax disclosure for an invoice that is not qualified', async () => {
    const d = await deploy();
    const seller = actor(d, SELLER_SECRET);
    const buyer = actor(d, BUYER_SECRET);
    const c = await create(d, seller, buyer, { terms: plainTerms() });
    expect(() =>
      buildDisclosure({
        network: 'preview', contract: '00'.repeat(32), invoiceId: toHex(c.invoiceId), auditKeyHash: 'ab'.repeat(32),
        expiresAt: T0 + DAY, terms: c.terms, nonce: c.nonce, sellerKey: seller.key, buyerKey: buyer.key, fields: ['jctNumber'],
      }),
    ).toThrow('only a qualified invoice');
  });

  it('hashes an audit key with SHA-256', async () => {
    const key = fromHex('00'.repeat(32));
    expect(await auditKeyHash(key)).toBe('66687aadf862bd776c8fc18b8e9f8e20089714856ee233b3902a591d0d5f2925');
    expect(await auditKeyHash(randomBytes32())).toMatch(/^[0-9a-f]{64}$/);
  });
});

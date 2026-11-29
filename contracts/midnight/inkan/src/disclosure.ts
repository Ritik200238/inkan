// Selective disclosure: what a seller hands an auditor, and how the auditor checks it.
//
// SPDX-License-Identifier: Apache-2.0
//
// At creation the contract records one commitment per field, each under its own
// salt derived from the invoice nonce (`deriveFieldSalt`). To disclose a field the
// seller gives the auditor that field's value and its salt, never the nonce, so
// the auditor can test that one field against the ledger and learns nothing that
// helps with any other.
//
// The auditor recomputes each commitment with the contract's own pure circuit,
// `commitFieldWithSalt`, so there is no second implementation of the hash here to
// drift from the one the chain used. What has to be reproduced exactly is the
// byte encoding of a number, which the contract writes as `x as Field as
// Bytes<32>`: least-significant byte first (docs/compact/reference/compact-reference.mdx,
// "Casts of Bytes to and from Field and Uint"). A test pins it against
// `computeFieldCommitments`.

import { pureCircuits, type FieldCommitments, type InvoiceTerms } from '../build/contract/index.js';
import { fromHex, toHex } from './util.js';

/** `x as Field as Bytes<32>`: little-endian, zero-padded to 32 bytes. */
export const u64Bytes = (x: bigint): Uint8Array => {
  if (x < 0n || x >= 1n << 64n) throw new Error(`inkan: ${x} is not a Uint<64>`);
  const out = new Uint8Array(32);
  let v = x;
  for (let i = 0; v > 0n; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
};

/**
 * The nine disclosable fields, in the contract's scope order: slot i of
 * `AuditAuthorization.scopes` is the i-th entry here.
 */
export const DISCLOSABLE = [
  'amount',
  'taxAmount',
  'dueDate',
  'buyer',
  'seller',
  'currency',
  'itemsHash',
  'memoHash',
  'orderId',
] as const satisfies readonly (keyof FieldCommitments)[];

export type DisclosableField = (typeof DISCLOSABLE)[number];

const TAGS: Record<DisclosableField, () => Uint8Array> = {
  amount: pureCircuits.tagFieldAmount,
  taxAmount: pureCircuits.tagFieldTax,
  dueDate: pureCircuits.tagFieldDueDate,
  buyer: pureCircuits.tagFieldBuyer,
  seller: pureCircuits.tagFieldSeller,
  currency: pureCircuits.tagFieldCurrency,
  itemsHash: pureCircuits.tagFieldItems,
  memoHash: pureCircuits.tagFieldMemo,
  orderId: pureCircuits.tagFieldOrderId,
};

const NUMERIC = new Set<DisclosableField>(['amount', 'taxAmount', 'dueDate']);

/** The committed value of one field, as the contract encodes it. */
const fieldValue = (
  name: DisclosableField,
  terms: InvoiceTerms,
  sellerKey: Uint8Array,
  buyerKey: Uint8Array,
): Uint8Array => {
  switch (name) {
    case 'amount':
      return u64Bytes(terms.amount);
    case 'taxAmount':
      return u64Bytes(terms.taxAmount);
    case 'dueDate':
      return u64Bytes(terms.dueDate);
    case 'buyer':
      return buyerKey;
    case 'seller':
      return sellerKey;
    case 'currency':
      return terms.currency;
    case 'itemsHash':
      return terms.itemsHash;
    case 'memoHash':
      return terms.memoHash;
    case 'orderId':
      return terms.orderId;
  }
};

/** One disclosed field. Numbers travel as decimal strings, bytes as hex. */
export type DisclosedField = { readonly value: string; readonly salt: string };

/** What the seller hands the auditor. Plain JSON, safe to email or paste. */
export type DisclosurePackage = {
  readonly format: 'inkan-disclosure/1';
  readonly network: string;
  readonly contract: string;
  readonly invoiceId: string;
  /** SHA-256 of the auditor's key, as authorised on the ledger. */
  readonly auditKeyHash: string;
  readonly expiresAt: string;
  readonly fields: Partial<Record<DisclosableField, DisclosedField>>;
};

/** The on-chain scope vector for a set of fields. */
export const scopesFor = (fields: readonly DisclosableField[]): boolean[] =>
  DISCLOSABLE.map((name) => fields.includes(name));

export const buildDisclosure = (args: {
  network: string;
  contract: string;
  invoiceId: string;
  auditKeyHash: string;
  expiresAt: bigint;
  terms: InvoiceTerms;
  nonce: Uint8Array;
  sellerKey: Uint8Array;
  buyerKey: Uint8Array;
  fields: readonly DisclosableField[];
}): DisclosurePackage => ({
  format: 'inkan-disclosure/1',
  network: args.network,
  contract: args.contract,
  invoiceId: args.invoiceId,
  auditKeyHash: args.auditKeyHash,
  expiresAt: args.expiresAt.toString(),
  fields: Object.fromEntries(
    args.fields.map((name) => {
      const bytes = fieldValue(name, args.terms, args.sellerKey, args.buyerKey);
      const value = NUMERIC.has(name)
        ? (name === 'amount'
            ? args.terms.amount
            : name === 'taxAmount'
              ? args.terms.taxAmount
              : args.terms.dueDate
          ).toString()
        : toHex(bytes);
      return [name, { value, salt: toHex(pureCircuits.deriveFieldSalt(args.nonce, TAGS[name]())) }];
    }),
  ),
});

export type FieldCheck = {
  readonly field: DisclosableField;
  readonly value: string;
  /** The recomputed commitment equals the one on the ledger. */
  readonly matches: boolean;
  /** The seller's on-chain authorization covers this field. */
  readonly authorised: boolean;
};

/**
 * Check every disclosed field against the commitments the ledger has held since
 * the invoice was created, and against the scopes the seller authorised.
 */
export const verifyDisclosure = (
  pkg: DisclosurePackage,
  onChain: FieldCommitments,
  authorisedScopes: readonly boolean[] | undefined,
): FieldCheck[] =>
  DISCLOSABLE.flatMap((name, slot) => {
    const d = pkg.fields[name];
    if (d === undefined) return [];
    const bytes = NUMERIC.has(name) ? u64Bytes(BigInt(d.value)) : fromHex(d.value);
    const recomputed = pureCircuits.commitFieldWithSalt(TAGS[name](), bytes, fromHex(d.salt));
    return [
      {
        field: name,
        value: d.value,
        matches: toHex(recomputed) === toHex(onChain[name]),
        authorised: authorisedScopes?.[slot] === true,
      },
    ];
  });

/** SHA-256 of an auditor's key, the value an authorization names. */
export const auditKeyHash = async (key: Uint8Array): Promise<string> =>
  toHex(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new Uint8Array(key))));

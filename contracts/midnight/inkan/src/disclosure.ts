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
// Eleven things can be disclosed. Nine are plain fields, checked against
// `invoiceFieldCommitments`. The other two are what a tax auditor asks for first:
// the per-rate tax breakdown, checked against `invoiceTaxTag`, and the
// registration number, checked against `invoiceJctReg`.
//
// The auditor recomputes each commitment with the contract's own pure circuits
// (`commitFieldWithSalt`, `commitTaxGroupsWithSalt`), so there is no second
// implementation of the hash here to drift from the one the chain used. What has
// to be reproduced exactly is the byte encoding of a number, which the contract
// writes as `x as Field as Bytes<32>`: least-significant byte first
// (docs/compact/reference/compact-reference.mdx, "Casts of Bytes to and from Field
// and Uint"). A test pins it against `computeFieldCommitments`.

import { pureCircuits, type FieldCommitments, type InvoiceTerms, type TaxGroups } from '../build/contract/index.js';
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

/** The nine fields checked against `invoiceFieldCommitments`, in scope order. */
const PLAIN = [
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

type PlainField = (typeof PLAIN)[number];

/**
 * Everything a seller can disclose, in the contract's scope order: slot i of
 * `AuditAuthorization.scopes` is the i-th entry here.
 */
export const DISCLOSABLE = [...PLAIN, 'taxGroups', 'jctNumber'] as const;

export type DisclosableField = (typeof DISCLOSABLE)[number];

const PLAIN_TAGS: Record<PlainField, () => Uint8Array> = {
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

const NUMERIC = new Set<DisclosableField>(['amount', 'taxAmount', 'dueDate', 'jctNumber']);

/** The salt that opens one field, derived the way the contract derives it. */
const saltFor = (name: DisclosableField, nonce: Uint8Array): Uint8Array => {
  const tag =
    name === 'taxGroups'
      ? pureCircuits.tagFieldTaxTag()
      : name === 'jctNumber'
        ? pureCircuits.tagJct()
        : PLAIN_TAGS[name]();
  return pureCircuits.deriveFieldSalt(nonce, tag);
};

/** Tax groups as text: one "rateBps:net:tax" triple per slot, A then B. */
const encodeGroups = (g: TaxGroups): string =>
  [g.groupA, g.groupB].map((x) => `${x.rateBps}:${x.netSum}:${x.taxSum}`).join(',');

const decodeGroups = (text: string): TaxGroups => {
  const slots = text.split(',').map((slot) => {
    const parts = slot.split(':');
    if (parts.length !== 3 || parts.some((p) => !/^\d+$/.test(p))) {
      throw new Error('inkan: a tax breakdown is three whole numbers per slot');
    }
    const [rateBps, netSum, taxSum] = parts.map(BigInt) as [bigint, bigint, bigint];
    return { rateBps, netSum, taxSum };
  });
  if (slots.length !== 2) throw new Error('inkan: a tax breakdown has exactly two slots');
  return { groupA: slots[0]!, groupB: slots[1]! };
};

/** The value a field discloses, as the package carries it. */
const disclosedValue = (
  name: DisclosableField,
  terms: InvoiceTerms,
  sellerKey: Uint8Array,
  buyerKey: Uint8Array,
): string => {
  switch (name) {
    case 'amount':
      return terms.amount.toString();
    case 'taxAmount':
      return terms.taxAmount.toString();
    case 'dueDate':
      return terms.dueDate.toString();
    case 'jctNumber':
      return terms.jctNumber.toString();
    case 'taxGroups':
      return encodeGroups(terms.taxGroups);
    case 'buyer':
      return toHex(buyerKey);
    case 'seller':
      return toHex(sellerKey);
    case 'currency':
      return toHex(terms.currency);
    case 'itemsHash':
      return toHex(terms.itemsHash);
    case 'memoHash':
      return toHex(terms.memoHash);
    case 'orderId':
      return toHex(terms.orderId);
  }
};

/** One disclosed field. Numbers travel as decimal strings, bytes as hex. */
export type DisclosedField = { readonly value: string; readonly salt: string };

/** What the seller hands the auditor. Plain JSON, safe to email or paste. */
export type DisclosurePackage = {
  readonly format: 'inkan-disclosure/2';
  readonly network: string;
  readonly contract: string;
  readonly invoiceId: string;
  /** SHA-256 of the auditor's key, as authorised on the ledger. */
  readonly auditKeyHash: string;
  readonly expiresAt: string;
  readonly fields: Partial<Record<DisclosableField, DisclosedField>>;
};

/** What the ledger holds about one invoice that a disclosure is checked against. */
export type OnChainInvoice = {
  readonly fields: FieldCommitments;
  readonly taxTag: Uint8Array;
  readonly jctReg: Uint8Array;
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
}): DisclosurePackage => {
  if (!args.terms.isJct && args.fields.some((f) => f === 'taxGroups' || f === 'jctNumber')) {
    // A plain invoice stores zero in both places, so there is nothing to open.
    throw new Error('inkan: only a qualified invoice has a tax breakdown and registration number to disclose');
  }
  return {
    format: 'inkan-disclosure/2',
    network: args.network,
    contract: args.contract,
    invoiceId: args.invoiceId,
    auditKeyHash: args.auditKeyHash,
    expiresAt: args.expiresAt.toString(),
    fields: Object.fromEntries(
      args.fields.map((name) => [
        name,
        { value: disclosedValue(name, args.terms, args.sellerKey, args.buyerKey), salt: toHex(saltFor(name, args.nonce)) },
      ]),
    ),
  };
};

export type FieldCheck = {
  readonly field: DisclosableField;
  readonly value: string;
  /** The recomputed commitment equals the one on the ledger. */
  readonly matches: boolean;
  /** The seller's on-chain authorization covers this field. */
  readonly authorised: boolean;
};

/** Recompute one disclosed field's commitment, or null if the value is malformed. */
const recompute = (name: DisclosableField, d: DisclosedField): Uint8Array | null => {
  try {
    const salt = fromHex(d.salt);
    if (name === 'taxGroups') return pureCircuits.commitTaxGroupsWithSalt(decodeGroups(d.value), salt);
    if (name === 'jctNumber') return pureCircuits.commitFieldWithSalt(pureCircuits.tagJct(), u64Bytes(BigInt(d.value)), salt);
    const bytes = NUMERIC.has(name) ? u64Bytes(BigInt(d.value)) : fromHex(d.value);
    return pureCircuits.commitFieldWithSalt(PLAIN_TAGS[name](), bytes, salt);
  } catch {
    return null;
  }
};

const expected = (name: DisclosableField, onChain: OnChainInvoice): Uint8Array =>
  name === 'taxGroups' ? onChain.taxTag : name === 'jctNumber' ? onChain.jctReg : onChain.fields[name];

/**
 * Check every disclosed field against the commitments the ledger has held since
 * the invoice was created, and against the scopes the seller authorised. A
 * malformed value fails its check rather than throwing, because a package is
 * whatever the auditor was sent.
 */
export const verifyDisclosure = (
  pkg: DisclosurePackage,
  onChain: OnChainInvoice,
  authorisedScopes: readonly boolean[] | undefined,
): FieldCheck[] =>
  DISCLOSABLE.flatMap((name, slot) => {
    const d = pkg.fields[name];
    if (d === undefined) return [];
    const recomputed = recompute(name, d);
    return [
      {
        field: name,
        value: d.value,
        matches: recomputed !== null && toHex(recomputed) === toHex(expected(name, onChain)),
        authorised: authorisedScopes?.[slot] === true,
      },
    ];
  });

/** Read a tax breakdown that a disclosure carries. */
export const readTaxGroups = decodeGroups;

/** SHA-256 of an auditor's key, the value an authorization names. */
export const auditKeyHash = async (key: Uint8Array): Promise<string> =>
  toHex(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new Uint8Array(key))));

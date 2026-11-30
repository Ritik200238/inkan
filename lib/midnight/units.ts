// Amounts, tax and the share-link encoding of an invoice opening.
//
// SPDX-License-Identifier: Apache-2.0
//
// Invoices are in whole yen and are paid in tJPY, the shielded test token, at one
// unit per yen. NIGHT cannot pay an invoice: it is unshielded
// (docs/concepts/dual-component-tokenomics.mdx), and settlement moves a shielded
// coin.
//
// A qualified invoice states one tax per rate, rounded once to the yen, and the
// seller chooses how to round. The contract accepts any stated tax within one yen
// of the exact figure (`taxRoundedOnce`), so every rounding mode offered here is
// one it will accept; `taxOn` and the contract are pinned together in the tests.

export const STANDARD_RATE_BPS = 1000n;
export const REDUCED_RATE_BPS = 800n;
const BPS = 10_000n;

/** How the seller rounds each rate's tax to the yen. */
export type Rounding = 'down' | 'up' | 'nearest';

/** Parse "12,332" or "12332" yen. Whole yen only, up to 15 digits. */
export const parseYen = (text: string): bigint | null => {
  const t = text.trim().replace(/[,\s]/g, '');
  return /^\d{1,15}$/.test(t) ? BigInt(t) : null;
};

/** Yen with thousands separators: 12,332. */
export const formatYen = (yen: bigint): string => {
  const negative = yen < 0n;
  const digits = (negative ? -yen : yen).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${digits}`;
};

/** The tax on `net` yen at `rateBps`, rounded once the way the seller chose. */
export const taxOn = (net: bigint, rateBps: bigint, rounding: Rounding): bigint => {
  const exact = net * rateBps;
  const down = exact / BPS;
  const remainder = exact % BPS;
  if (remainder === 0n) return down;
  if (rounding === 'down') return down;
  if (rounding === 'up') return down + 1n;
  return remainder * 2n >= BPS ? down + 1n : down;
};

/**
 * SHA-256 of a text, as 32 bytes. Free text on an invoice (its description, memo
 * and order reference) enters the terms only as this digest, so the commitment
 * binds the words without the chain ever holding them.
 */
export const textDigest = async (text: string): Promise<Uint8Array> =>
  new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text.normalize('NFC'))));

/** Japan's qualified-invoice registration number: "T" and 13 digits. Returns the digits. */
export const parseRegistrationNumber = (text: string): bigint | null => {
  const m = /^T?(\d{13})$/.exec(text.trim().toUpperCase());
  return m ? BigInt(m[1]!) : null;
};

// ---------------------------------------------------------------------------
// Share links
//
// The seller hands the buyer the invoice's opening -- its terms and nonce -- in
// the fragment of a link. Browsers never send the fragment to a server, so the
// terms travel from one party's browser to the other's without passing through
// Inkan or anyone else. The buyer's page checks the opening against the
// commitment on the ledger before it trusts a single figure in it.
// ---------------------------------------------------------------------------

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

const toJson = (value: unknown): Json => {
  if (typeof value === 'bigint') return { $n: value.toString() };
  if (value instanceof Uint8Array) {
    return { $b: Array.from(value, (b) => b.toString(16).padStart(2, '0')).join('') };
  }
  if (Array.isArray(value)) return value.map(toJson);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toJson(v)]));
  }
  return value as Json;
};

const fromJson = (value: Json): unknown => {
  if (Array.isArray(value)) return value.map(fromJson);
  if (value !== null && typeof value === 'object') {
    if (typeof value.$n === 'string' && Object.keys(value).length === 1) return BigInt(value.$n);
    if (typeof value.$b === 'string' && Object.keys(value).length === 1) {
      return Uint8Array.from(value.$b.match(/../g) ?? [], (b) => Number.parseInt(b, 16));
    }
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fromJson(v)]));
  }
  return value;
};

const toBase64Url = (text: string): string =>
  btoa(String.fromCharCode(...new TextEncoder().encode(text)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

const fromBase64Url = (text: string): string => {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};

/** Encode any value holding bigints and byte arrays for a URL fragment. */
export const encodeForLink = (value: unknown): string => toBase64Url(JSON.stringify(toJson(value)));

/** Decode a value written by `encodeForLink`. Throws on anything malformed. */
export const decodeFromLink = <T>(text: string): T => fromJson(JSON.parse(fromBase64Url(text)) as Json) as T;

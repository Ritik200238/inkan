// Small byte helpers shared by the contract package, its tests and the web app.
//
// SPDX-License-Identifier: Apache-2.0
//
// Randomness comes from Web Crypto, which Node 22 and every browser provide as
// `globalThis.crypto`. `node:crypto` would tie this module to Node and keep the
// interface from importing the same helpers the tests use.

export const randomBytes32 = (): Uint8Array => globalThis.crypto.getRandomValues(new Uint8Array(32));

export const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export const fromHex = (hex: string): Uint8Array => {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(clean)) {
    throw new Error(`inkan: not a hex string: ${hex.slice(0, 20)}`);
  }
  return Uint8Array.from(clean.match(/../g) ?? [], (b) => Number.parseInt(b, 16));
};

export const isZero = (bytes: Uint8Array): boolean => bytes.every((b) => b === 0);

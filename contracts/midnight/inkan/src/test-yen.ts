// tJPY: the shielded test token Inkan invoices are paid in on test networks.
//
// SPDX-License-Identifier: Apache-2.0
//
// See `test-yen.compact` for why it exists. This module binds its one witness,
// gives midnight-js the compiled contract, and derives the token type a
// deployment mints, which is what an invoice payable in tJPY names as its
// `currency`.

import { rawTokenType } from '@midnightntwrk/ledger-v9';
import { CompiledContract } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-js';

import * as Compiled from '../build-yen/contract/index.js';
import { fromHex, randomBytes32 } from './util.js';

/** tJPY keeps no private state; its witness needs only fresh randomness. */
export type TestYenPrivateState = Record<string, never>;

export const testYenWitnesses = {
  mintNonce: ({ privateState }: { privateState: TestYenPrivateState }): [TestYenPrivateState, Uint8Array] => [
    privateState,
    randomBytes32(),
  ],
};

/** The tJPY contract in the form midnight-js deploys and calls. See `compiledInkanContract`. */
export const compiledTestYenContract = (assetDir: string) =>
  CompiledContract.make<Compiled.Contract<TestYenPrivateState>>(
    'TestYen',
    Compiled.Contract<TestYenPrivateState>,
  ).pipe(
    CompiledContract.withWitnesses(testYenWitnesses),
    CompiledContract.withCompiledFileAssets(assetDir),
  );

/**
 * The token type the tJPY deployment at `address` mints: `tokenType(domain(),
 * address)` in Compact, `rawTokenType` here. Returned as the 32 bytes an invoice
 * stores in `currency`.
 */
export const testYenColor = (address: string): Uint8Array =>
  fromHex(rawTokenType(Compiled.pureCircuits.domain(), address));

export const { Contract: TestYenContract, ledger: testYenLedger, pureCircuits: testYenPure } = Compiled;
export type TestYenLedger = Compiled.Ledger;

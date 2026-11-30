// tJPY: the faucet mints a shielded coin of one fixed token type, within a cap.
//
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';

import {
  createCircuitContext,
  createConstructorContext,
  dummyContractAddress,
} from '@midnight-ntwrk/compact-runtime';

import { TestYenContract, testYenColor, testYenLedger, testYenPure, testYenWitnesses } from '../src/test-yen.js';
import { toHex } from '../src/util.js';
import { COIN_PK, expectThrows } from './harness.js';

type Charged = Parameters<typeof testYenLedger>[0];

const deployYen = async () => {
  const contract = new TestYenContract(testYenWitnesses);
  const init = await contract.initialState(createConstructorContext({}, COIN_PK));
  return { contract, state: init.currentContractState.data as Charged };
};

const mint = async (y: Awaited<ReturnType<typeof deployYen>>, amount: bigint) => {
  const r = await y.contract.impureCircuits.mint(
    createCircuitContext({
      circuitId: 'mint',
      contractAddress: dummyContractAddress(),
      coinPublicKeyOrZswapState: COIN_PK,
      contractState: y.state,
      privateState: {},
      time: 0,
    }),
    amount,
  );
  return { r, state: r.context.callContext.currentQueryContext.state as Charged };
};

describe('tJPY', () => {
  it('mints a shielded coin of the requested value to the caller', async () => {
    const y = await deployYen();
    const { r } = await mint(y, 16_400n);
    const z = r.context.callContext.currentZswapLocalState as any;
    expect(z.outputs).toHaveLength(1);
    expect(z.outputs[0].coinInfo.value).toBe(16_400n);
    expect(z.outputs[0].recipient.is_left).toBe(true);
    expect(toHex(z.outputs[0].recipient.left.bytes)).toBe(COIN_PK);
  });

  it('mints the token type the off-chain derivation predicts, which is what an invoice names', async () => {
    const y = await deployYen();
    const { r } = await mint(y, 1n);
    const z = r.context.callContext.currentZswapLocalState as any;
    expect(toHex(z.outputs[0].coinInfo.color)).toBe(toHex(testYenColor(dummyContractAddress())));
  });

  it('gives every coin a fresh nonce, so two mints never collide', async () => {
    const y = await deployYen();
    const a = await mint(y, 5n);
    const b = await mint({ ...y, state: a.state }, 5n);
    const nonceOf = (m: typeof a) => toHex((m.r.context.callContext.currentZswapLocalState as any).outputs[0].coinInfo.nonce);
    expect(nonceOf(a)).not.toBe(nonceOf(b));
  });

  it('keeps a public count and supply', async () => {
    const y = await deployYen();
    const a = await mint(y, 300n);
    const b = await mint({ ...y, state: a.state }, 700n);
    const l = testYenLedger(b.state);
    expect(l.mints).toBe(2n);
    expect(l.supply).toBe(1_000n);
  });

  it('refuses zero, and anything above the per-call cap', async () => {
    const y = await deployYen();
    const cap = testYenPure.MINT_CAP();
    await expectThrows(async () => await mint(y, 0n), 'amount must be positive');
    await expectThrows(async () => await mint(y, cap + 1n), 'exceeds the per-call cap');
    const ok = await mint(y, cap);
    expect(testYenLedger(ok.state).supply).toBe(cap);
  });
});

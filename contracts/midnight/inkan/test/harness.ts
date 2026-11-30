// Test harness: drives the compiled Inkan contract in-process.
//
// SPDX-License-Identifier: Apache-2.0
//
// These tests exercise circuit LOGIC -- state transitions, assertions, the
// disclosure boundary and the token calls -- against the real compiled contract
// through `@midnight-ntwrk/compact-runtime`. No Docker, no node, no proof server,
// no network: a full run finishes in seconds, which is what makes it realistic to
// run them on every commit.
//
// Proof generation is deliberately out of scope here: it needs a proof server.
// `scripts/flow.ts` runs the same circuits with real proofs against a network,
// and is what catches the rules this simulator does not apply (for example, that
// a coin must be shielded at all).

import {
  createCircuitContext,
  createConstructorContext,
  dummyContractAddress,
} from '@midnight-ntwrk/compact-runtime';

import {
  Contract,
  ledger,
  pureCircuits,
  type FieldCommitments,
  type InvoiceTerms,
  type Ledger,
  type TaxGroups,
} from '../build/contract/index.js';

import {
  clearActive,
  emptyPrivateState,
  withActive,
  witnesses,
  type InkanPrivateState,
} from '../src/witnesses.js';
import { randomBytes32, toHex } from '../src/util.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** A Zswap coin public key, as the runtime wants it: 64 hex characters. */
export const COIN_PK = '0'.repeat(64);

/** Deterministic 32-byte value. Readable in failure output, unlike random ones. */
export const bytes32 = (fill: number): Uint8Array => new Uint8Array(32).fill(fill);

export const ZERO32 = new Uint8Array(32);

/** A non-zero instance salt, as the constructor demands. */
export const INSTANCE_SALT = bytes32(0x5a);

export const SELLER_SECRET = bytes32(0x11);
export const BUYER_SECRET = bytes32(0x22);
export const ARBITER_SECRET = bytes32(0x33);
export const STRANGER_SECRET = bytes32(0x44);

/**
 * Where each side of the fixture invoice is paid, as Zswap coin public keys.
 *
 * They go into the terms at creation and every paying circuit compares its
 * recipient against them, so a test that expects a payment to be refused passes a
 * different constant from this set rather than an anonymous byte fill.
 */
export const SELLER_PAYOUT = bytes32(0x77);
export const BUYER_PAYOUT = bytes32(0xb2);
export const STRANGER_PAYOUT = bytes32(0x99);

export const payoutTo = (key: Uint8Array): { readonly bytes: Uint8Array } => ({ bytes: key });

/**
 * The token type the fixture invoices are payable in, standing in for tJPY's
 * colour, and a second shielded token that is not it.
 */
export const TOKEN_COLOR = bytes32(0x7a);
export const OTHER_COLOR = bytes32(0xc0);

/** Fixed clock so time-dependent assertions read the same on every machine. */
export const T0 = 1_760_000_000n;
export const DAY = 86_400n;

/** One micro-unit scale, as the application uses: whole yen times 1,000,000. */
export const MICRO = 1_000_000n;

export type ChargedState = Parameters<typeof ledger>[0];

export type Deployed = {
  readonly contract: Contract<InkanPrivateState>;
  readonly contractState: ChargedState;
  readonly privateState: InkanPrivateState;
};

// compact-runtime 0.21 keeps the per-call state under `callContext`, because a
// circuit context can now span several contracts in one cross-contract call tree.
type CircuitResult = {
  context: {
    callContext: {
      currentQueryContext: { state: ChargedState };
      currentPrivateState: InkanPrivateState | undefined;
    };
  };
};

// ---------------------------------------------------------------------------
// Deployment and execution
// ---------------------------------------------------------------------------

// Since compact-runtime 0.21 (toolchain 0.36, ledger 9) the constructor and every
// impure circuit return a promise, so deployment and each call are awaited.
export const deploy = async (
  deployerSecret: Uint8Array = SELLER_SECRET,
  salt: Uint8Array = INSTANCE_SALT,
): Promise<Deployed> => {
  const contract = new Contract<InkanPrivateState>(witnesses);
  const privateState = emptyPrivateState(deployerSecret);
  const init = await contract.initialState(createConstructorContext(privateState, COIN_PK), salt);
  return {
    contract,
    contractState: init.currentContractState.data,
    privateState: init.currentPrivateState,
  };
};

export type CircuitName = keyof Contract<InkanPrivateState>['impureCircuits'];

/**
 * Build a circuit context for `circuitId`, optionally as a different actor and at
 * a set time. The runtime now records which circuit a context is for, so the
 * name is required rather than inferred.
 */
export const ctx = (
  circuitId: CircuitName,
  d: Deployed,
  privateState: InkanPrivateState = d.privateState,
  time: bigint = T0,
) =>
  createCircuitContext({
    circuitId,
    contractAddress: dummyContractAddress(),
    coinPublicKeyOrZswapState: COIN_PK,
    contractState: d.contractState,
    privateState,
    time: Number(time),
  });

/** Fold a circuit result back in so the next call sees the new state. */
export const advance = (d: Deployed, result: CircuitResult): Deployed => {
  const next = result.context.callContext;
  if (next.currentPrivateState === undefined) {
    throw new Error('the circuit returned no private state; the call context is not Inkan’s');
  }
  return {
    contract: d.contract,
    contractState: next.currentQueryContext.state,
    privateState: clearActive(next.currentPrivateState),
  };
};

export const led = (d: Deployed): Ledger => ledger(d.contractState);

// ---------------------------------------------------------------------------
// Actors
// ---------------------------------------------------------------------------

export type Actor = {
  readonly state: InkanPrivateState;
  readonly key: Uint8Array;
};

/**
 * Derive a party's key through the contract's own pure circuit rather than
 * recomputing the hash here, so a test can never disagree with the contract about
 * what a party key is.
 */
export const actor = (d: Deployed, secret: Uint8Array): Actor => ({
  state: emptyPrivateState(secret),
  key: pureCircuits.derivePartyKeyWith(led(d).instanceSalt, secret),
});

// ---------------------------------------------------------------------------
// Terms
// ---------------------------------------------------------------------------

export const NO_GROUPS: TaxGroups = {
  groupA: { rateBps: 0n, netSum: 0n, taxSum: 0n },
  groupB: { rateBps: 0n, netSum: 0n, taxSum: 0n },
};

/**
 * A plain invoice: 100 units at a single 10% rate. Every rule bit R1..R4 holds,
 * and `isJct` is false so the tax groups are not consulted.
 */
export const plainTerms = (overrides: Partial<InvoiceTerms> = {}): InvoiceTerms => ({
  amount: 100n * MICRO,
  taxAmount: 10n * MICRO,
  totalAmount: 110n * MICRO,
  dueDate: T0 + 30n * DAY,
  orderId: bytes32(0xa1),
  currency: TOKEN_COLOR,
  itemsHash: bytes32(0xa3),
  memoHash: bytes32(0xa4),
  lineItemsSum: 100n * MICRO,
  expectedTotal: 110n * MICRO,
  taxRateBps: 1000n,
  isJct: false,
  taxGroups: NO_GROUPS,
  jctNumber: 0n,
  sellerPayout: SELLER_PAYOUT,
  buyerPayout: BUYER_PAYOUT,
  ...overrides,
});

/**
 * A qualified invoice with both rate slots in use: 100 units at 10% and 50 at 8%.
 * Net 150, tax 14, total 164.
 */
export const jctTerms = (overrides: Partial<InvoiceTerms> = {}): InvoiceTerms =>
  plainTerms({
    amount: 150n * MICRO,
    taxAmount: 14n * MICRO,
    totalAmount: 164n * MICRO,
    lineItemsSum: 150n * MICRO,
    expectedTotal: 164n * MICRO,
    // Mixed rates have no single rate, so R1 is expected to read false here.
    taxRateBps: 0n,
    isJct: true,
    taxGroups: {
      groupA: { rateBps: 1000n, netSum: 100n * MICRO, taxSum: 10n * MICRO },
      groupB: { rateBps: 800n, netSum: 50n * MICRO, taxSum: 4n * MICRO },
    },
    jctNumber: 1234567890123n,
    ...overrides,
  });

// ---------------------------------------------------------------------------
// Staging and calling
// ---------------------------------------------------------------------------

export const stage = (
  state: InkanPrivateState,
  terms: InvoiceTerms,
  nonce: Uint8Array,
  settlementSalt?: Uint8Array,
): InkanPrivateState =>
  withActive(state, { terms, nonce, ...(settlementSalt === undefined ? {} : { settlementSalt }) });

export type Created = {
  readonly d: Deployed;
  readonly invoiceId: Uint8Array;
  readonly terms: InvoiceTerms;
  readonly nonce: Uint8Array;
  readonly seller: Actor;
  readonly buyer: Actor;
};

/** Create an invoice from `seller` to `buyer`. */
export const create = async (
  d: Deployed,
  seller: Actor,
  buyer: Actor,
  options: {
    terms?: InvoiceTerms;
    nonce?: Uint8Array;
    claimedTime?: bigint;
    blockTime?: bigint;
  } = {},
): Promise<Created> => {
  const terms = options.terms ?? plainTerms();
  const nonce = options.nonce ?? randomBytes32();
  const result = await d.contract.impureCircuits.createInvoice(
    ctx('createInvoice', d, stage(seller.state, terms, nonce), options.blockTime ?? T0),
    buyer.key,
    options.claimedTime ?? T0,
  );
  return { d: advance(d, result), invoiceId: result.result, terms, nonce, seller, buyer };
};

/**
 * Assert a call is refused, and that the message names the expected cause.
 * Awaits the call, so a circuit that rejects asynchronously is caught the same way
 * as one that throws before returning.
 */
export const expectThrows = async (fn: () => unknown, fragment: string): Promise<Error> => {
  try {
    await fn();
  } catch (error) {
    const err = error as Error;
    if (!err.message.includes(fragment)) {
      throw new Error(`expected an error mentioning "${fragment}", got: ${err.message}`);
    }
    return err;
  }
  throw new Error(`expected a failure mentioning "${fragment}", but the call succeeded`);
};

/** Assert a call succeeds. The async counterpart of `expect(fn).not.toThrow()`. */
export const expectOk = async <T>(fn: () => T | Promise<T>): Promise<T> => fn();

export const coin = (value: bigint, color: Uint8Array = TOKEN_COLOR) => ({
  nonce: randomBytes32(),
  color,
  value,
});

/** Everything the ledger holds about one invoice, flattened to text. */
export const publicRecord = (d: Deployed, invoiceId: Uint8Array): string => {
  const l = led(d);
  const pieces = [
    l.invoiceRegistry.lookup(invoiceId),
    l.invoiceStatus.lookup(invoiceId),
    l.invoiceParties.lookup(invoiceId),
    l.invoiceCommitment.lookup(invoiceId),
    l.invoiceFieldCommitments.lookup(invoiceId),
    l.invoiceRulesResult.lookup(invoiceId),
    l.invoiceTaxTag.lookup(invoiceId),
    l.invoiceJctReg.lookup(invoiceId),
  ];
  return JSON.stringify(pieces, (_k, v) => {
    if (typeof v === 'bigint') return v.toString();
    if (v instanceof Uint8Array) return toHex(v);
    return v;
  });
};

export type { FieldCommitments, InvoiceTerms };

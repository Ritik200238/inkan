// The sandbox: the real compiled Inkan contract, run in this page on a ledger that
// exists only in memory.
//
// SPDX-License-Identifier: Apache-2.0
//
// Every rule the sandbox enforces is the contract's own: each call goes through
// the compiled circuit's JavaScript, which runs the same assertions the proof
// would, and a refused call surfaces the contract's own error message. What it
// leaves out is what needs a network: no proof is built, no transaction is sent,
// no wallet is involved, and the "coins" are values the page makes up. That is
// said on the page, before anyone presses a button.
//
// The structure follows the contract's test harness
// (contracts/midnight/inkan/test/harness.ts), so the sandbox and the tests drive
// the circuits the same way.

import {
  createCircuitContext,
  createConstructorContext,
  dummyContractAddress,
} from '@midnight-ntwrk/compact-runtime';

import * as Compiled from '@inkan/contract-build/index.js';
import { buildDisclosure, scopesFor, verifyDisclosure, type DisclosableField, type FieldCheck } from '@inkan/contract/disclosure';
import { clearActive, emptyPrivateState, withActive, witnesses, type InkanPrivateState } from '@inkan/contract/witnesses';
import { randomBytes32, toHex } from '@inkan/contract/util';

import { REDUCED_RATE_BPS, STANDARD_RATE_BPS, taxOn } from './units';

const { Contract, ledger, pureCircuits } = Compiled;
type InvoiceTerms = Compiled.InvoiceTerms;
type Charged = Parameters<typeof ledger>[0];

/** A coin public key as the runtime wants it. The sandbox's wallet is imaginary. */
const COIN_PK = '0'.repeat(64);
const fill = (b: number) => new Uint8Array(32).fill(b);

/** The token the sandbox's invoices name, standing in for tJPY. */
export const SANDBOX_TOKEN = fill(0x7a);
/** NIGHT's colour: all zero bytes. */
const NIGHT_COLOR = new Uint8Array(32);
const SELLER_PAYOUT = fill(0x77);
const STRANGER_PAYOUT = fill(0x99);

export type Role = 'seller' | 'buyer' | 'stranger';

type Actor = { readonly state: InkanPrivateState; readonly key: Uint8Array };

type World = {
  contract: InstanceType<typeof Contract<InkanPrivateState>>;
  state: Charged;
  actors: Record<Role, Actor>;
  invoice?: { id: Uint8Array; terms: InvoiceTerms; nonce: Uint8Array; settlementSalt?: Uint8Array };
  auditorKeyHash?: Uint8Array;
  clock: bigint;
};

type Result = { context: { callContext: { currentQueryContext: { state: Charged }; currentPrivateState?: InkanPrivateState } } };

const now = (): bigint => BigInt(Math.floor(Date.now() / 1000));

export const newWorld = async (): Promise<World> => {
  const contract = new Contract<InkanPrivateState>(witnesses as never);
  const init = await contract.initialState(createConstructorContext(emptyPrivateState(randomBytes32()), COIN_PK), randomBytes32());
  const state = init.currentContractState.data as Charged;
  const salt = ledger(state).instanceSalt;
  const actor = (): Actor => {
    const secret = randomBytes32();
    return { state: emptyPrivateState(secret), key: pureCircuits.derivePartyKeyWith(salt, secret) };
  };
  return { contract, state, actors: { seller: actor(), buyer: actor(), stranger: actor() }, clock: now() };
};

const ctx = (w: World, circuitId: string, privateState: InkanPrivateState) =>
  createCircuitContext({
    circuitId: circuitId as never,
    contractAddress: dummyContractAddress(),
    coinPublicKeyOrZswapState: COIN_PK,
    contractState: w.state,
    privateState,
    time: Number(w.clock),
  });

const advance = (w: World, r: Result): void => {
  w.state = r.context.callContext.currentQueryContext.state;
};

const stage = (a: Actor, terms: InvoiceTerms, nonce: Uint8Array, settlementSalt?: Uint8Array) =>
  withActive(a.state, { terms, nonce, ...(settlementSalt ? { settlementSalt } : {}) });

// ---------------------------------------------------------------------------
// The invoice the sandbox issues: both rates, the 8% tax rounded down.
// ---------------------------------------------------------------------------

export const SAMPLE = { standardNet: 10_000n, reducedNet: 1_234n } as const;

export const sampleTerms = (overrides: Partial<InvoiceTerms> = {}): InvoiceTerms => {
  const taxA = taxOn(SAMPLE.standardNet, STANDARD_RATE_BPS, 'down');
  const taxB = taxOn(SAMPLE.reducedNet, REDUCED_RATE_BPS, 'down');
  const amount = SAMPLE.standardNet + SAMPLE.reducedNet;
  const tax = taxA + taxB;
  return {
    amount,
    taxAmount: tax,
    totalAmount: amount + tax,
    dueDate: now() + 30n * 86_400n,
    orderId: randomBytes32(),
    currency: SANDBOX_TOKEN,
    itemsHash: randomBytes32(),
    memoHash: randomBytes32(),
    lineItemsSum: amount,
    expectedTotal: amount + tax,
    taxRateBps: 0n,
    isJct: true,
    taxGroups: {
      groupA: { rateBps: STANDARD_RATE_BPS, netSum: SAMPLE.standardNet, taxSum: taxA },
      groupB: { rateBps: REDUCED_RATE_BPS, netSum: SAMPLE.reducedNet, taxSum: taxB },
    },
    jctNumber: 1234567890123n,
    sellerPayout: SELLER_PAYOUT,
    buyerPayout: fill(0xb2),
    ...overrides,
  };
};

// ---------------------------------------------------------------------------
// The honest path
// ---------------------------------------------------------------------------

export const createInvoice = async (w: World, terms: InvoiceTerms = sampleTerms(), as: Role = 'seller'): Promise<Uint8Array> => {
  const nonce = randomBytes32();
  const r = await w.contract.impureCircuits.createInvoice(ctx(w, 'createInvoice', stage(w.actors[as], terms, nonce)), w.actors.buyer.key, w.clock);
  advance(w, r as unknown as Result);
  w.invoice = { id: r.result, terms, nonce };
  return r.result;
};

const need = (w: World) => {
  if (!w.invoice) throw new Error('Issue the invoice first.');
  return w.invoice;
};

export const pay = async (
  w: World,
  o: { as?: Role; value?: bigint; color?: Uint8Array; payTo?: Uint8Array; terms?: InvoiceTerms } = {},
): Promise<void> => {
  const inv = need(w);
  const salt = randomBytes32();
  const coin = { nonce: randomBytes32(), color: o.color ?? inv.terms.currency, value: o.value ?? inv.terms.totalAmount };
  const r = await w.contract.impureCircuits.payInvoiceShielded(
    ctx(w, 'payInvoiceShielded', stage(w.actors[o.as ?? 'buyer'], o.terms ?? inv.terms, inv.nonce, salt)),
    inv.id,
    coin,
    { bytes: o.payTo ?? SELLER_PAYOUT },
    w.clock,
  );
  advance(w, r as unknown as Result);
  inv.settlementSalt = salt;
};

export const cancel = async (w: World, as: Role = 'seller'): Promise<void> => {
  const inv = need(w);
  const r = await w.contract.impureCircuits.cancelInvoice(ctx(w, 'cancelInvoice', clearActive(w.actors[as].state)), inv.id);
  advance(w, r as unknown as Result);
};

export const grantAuditor = async (w: World, fields: readonly DisclosableField[], as: Role = 'seller'): Promise<Uint8Array> => {
  const inv = need(w);
  const keyHash = w.auditorKeyHash ?? randomBytes32();
  const r = await w.contract.impureCircuits.setAuditAuthorization(
    ctx(w, 'setAuditAuthorization', clearActive(w.actors[as].state)),
    inv.id,
    keyHash,
    scopesFor(fields),
    w.clock + 7n * 86_400n,
    w.clock,
  );
  advance(w, r as unknown as Result);
  w.auditorKeyHash = keyHash;
  return keyHash;
};

export const revokeAuditor = async (w: World): Promise<void> => {
  const inv = need(w);
  if (!w.auditorKeyHash) throw new Error('Authorise an auditor first.');
  const r = await w.contract.impureCircuits.revokeAuditAuthorization(
    ctx(w, 'revokeAuditAuthorization', clearActive(w.actors.seller.state)),
    inv.id,
    w.auditorKeyHash,
  );
  advance(w, r as unknown as Result);
};

/**
 * The auditor's check: the seller hands over `disclosed`; the grant on the ledger
 * covers `granted`. Each field is recomputed and compared with the ledger.
 */
export const auditorCheck = (w: World, disclosed: readonly DisclosableField[]): FieldCheck[] => {
  const inv = need(w);
  const l = ledger(w.state);
  const pkg = buildDisclosure({
    network: 'sandbox',
    contract: 'sandbox',
    invoiceId: toHex(inv.id),
    auditKeyHash: toHex(w.auditorKeyHash ?? new Uint8Array(32)),
    expiresAt: w.clock + 7n * 86_400n,
    terms: inv.terms,
    nonce: inv.nonce,
    sellerKey: w.actors.seller.key,
    buyerKey: w.actors.buyer.key,
    fields: disclosed,
  });
  const key = w.auditorKeyHash ? pureCircuits.deriveAuditGrantKey(inv.id, w.auditorKeyHash) : undefined;
  const grant = key && l.auditAuthorization.member(key) ? l.auditAuthorization.lookup(key) : undefined;
  return verifyDisclosure(
    pkg,
    { fields: l.invoiceFieldCommitments.lookup(inv.id), taxTag: l.invoiceTaxTag.lookup(inv.id), jctReg: l.invoiceJctReg.lookup(inv.id) },
    grant?.scopes,
  );
};

// ---------------------------------------------------------------------------
// What each side can see
// ---------------------------------------------------------------------------

const STATUS = ['pending', 'paid', 'cancelled'] as const;

/** Everything the ledger holds about the invoice, as anyone reading the chain sees it. */
export const publicView = (w: World): Record<string, string> | null => {
  if (!w.invoice) return null;
  const l = ledger(w.state);
  const id = w.invoice.id;
  const parties = l.invoiceParties.lookup(id);
  return {
    invoiceId: toHex(id),
    status: STATUS[l.invoiceStatus.lookup(id)] ?? 'unknown',
    sellerKey: toHex(parties.sellerKey),
    buyerKey: toHex(parties.buyerKey),
    invoiceHash: toHex(l.invoiceRegistry.lookup(id)),
    commitmentRoot: toHex(l.invoiceCommitment.lookup(id)),
    taxTag: toHex(l.invoiceTaxTag.lookup(id)),
    registrationDigest: toHex(l.invoiceJctReg.lookup(id)),
    invoicesIssued: l.invoicesIssued.toString(),
    invoicesPaid: l.invoicesPaid.toString(),
    invoicesCancelled: l.invoicesCancelled.toString(),
  };
};

/** The terms only the two parties hold. */
export const privateView = (w: World): InvoiceTerms | null => w.invoice?.terms ?? null;

// ---------------------------------------------------------------------------
// Attempts the contract must refuse
// ---------------------------------------------------------------------------

export type Attempt = {
  readonly id: string;
  /** Run against a fresh world prepared by `setup`, so one attempt never affects another. */
  readonly setup: 'none' | 'issued' | 'paid';
  readonly run: (w: World) => Promise<unknown>;
};

const groupsWith = (a: { rateBps: bigint; netSum: bigint; taxSum: bigint }, b = sampleTerms().taxGroups.groupB) => ({ groupA: a, groupB: b });

export const ATTEMPTS: readonly Attempt[] = [
  {
    // A "qualified" invoice at a rate Japan does not have.
    id: 'rate37',
    setup: 'none',
    run: (w) => {
      const net = 10_000n;
      const tax = 3_700n;
      const b = sampleTerms().taxGroups.groupB;
      return createInvoice(
        w,
        sampleTerms({
          amount: net + b.netSum,
          taxAmount: tax + b.taxSum,
          totalAmount: net + b.netSum + tax + b.taxSum,
          lineItemsSum: net + b.netSum,
          expectedTotal: net + b.netSum + tax + b.taxSum,
          taxGroups: groupsWith({ rateBps: 3_700n, netSum: net, taxSum: tax }),
        }),
      );
    },
  },
  {
    // The 8% tax on 1,234 yen is 98.72; 97 is off by more than rounding allows.
    id: 'taxOffByTwo',
    setup: 'none',
    run: (w) => {
      const t = sampleTerms();
      const groupB = { ...t.taxGroups.groupB, taxSum: 97n };
      const tax = t.taxGroups.groupA.taxSum + 97n;
      return createInvoice(w, sampleTerms({ taxAmount: tax, totalAmount: t.amount + tax, expectedTotal: t.amount + tax, taxGroups: { ...t.taxGroups, groupB } }));
    },
  },
  {
    // The groups say one tax; the invoice states another, with the difference moved into the net.
    id: 'taxIntoNet',
    setup: 'none',
    run: (w) => {
      const t = sampleTerms();
      return createInvoice(w, sampleTerms({ amount: t.amount + 500n, taxAmount: t.taxAmount - 500n, lineItemsSum: t.amount + 500n }));
    },
  },
  { id: 'payShort', setup: 'issued', run: (w) => pay(w, { value: need(w).terms.totalAmount - 1n }) },
  { id: 'payNight', setup: 'issued', run: (w) => pay(w, { color: NIGHT_COLOR }) },
  { id: 'redirect', setup: 'issued', run: (w) => pay(w, { payTo: STRANGER_PAYOUT }) },
  { id: 'strangerPays', setup: 'issued', run: (w) => pay(w, { as: 'stranger' }) },
  {
    // The buyer claims a smaller total than the seller committed to.
    id: 'lieAboutTerms',
    setup: 'issued',
    run: (w) => {
      const t = need(w).terms;
      return pay(w, { terms: { ...t, totalAmount: t.totalAmount - 1_000n }, value: t.totalAmount - 1_000n });
    },
  },
  { id: 'payTwice', setup: 'paid', run: (w) => pay(w) },
  { id: 'buyerCancels', setup: 'issued', run: (w) => cancel(w, 'buyer') },
  { id: 'cancelPaid', setup: 'paid', run: (w) => cancel(w) },
  { id: 'strangerGrants', setup: 'issued', run: (w) => grantAuditor(w, ['amount'], 'stranger') },
];

/** Run one attempt in a world of its own. Returns the contract's refusal, or null if it was accepted. */
export const tryAttempt = async (a: Attempt): Promise<string | null> => {
  const w = await newWorld();
  if (a.setup !== 'none') await createInvoice(w);
  if (a.setup === 'paid') await pay(w);
  try {
    await a.run(w);
    return null;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const m = /inkan: [^\n]*/.exec(message);
    return m ? m[0] : message;
  }
};

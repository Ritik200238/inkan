// The interface's one door to the Inkan contract on Midnight.
//
// SPDX-License-Identifier: Apache-2.0
//
// Pages call the functions here and nothing else touches Midnight.js. Each call
// stages the invoice it is about in private state, runs the circuit in the page,
// has the wallet prove, balance, sign and submit, and returns once the indexer
// reports the transaction final (docs/guides/browser-dapp.mdx, "How the page and
// the wallet share the work").
//
// What leaves the browser: the transaction, which carries only commitments, party
// keys and a status. What never does: the terms, the nonce, the user's secret.

import { ContractState } from '@midnight-ntwrk/compact-runtime';
import { findDeployedContract } from '@midnight-ntwrk/midnight-js-contracts';
import {
  dappConnectorProofProvider,
  dappConnectorWalletProviders,
} from '@midnight-ntwrk/midnight-js-dapp-connector-proof-provider';
import { FetchZkConfigProvider } from '@midnight-ntwrk/midnight-js-fetch-zk-config-provider';
import { indexerPublicDataProvider } from '@midnight-ntwrk/midnight-js-indexer-public-data-provider';
import { levelPrivateStateProvider } from '@midnight-ntwrk/midnight-js-level-private-state-provider';
import { CompiledContract } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-js';
import { CostModel } from '@midnight-ntwrk/midnight-js-protocol/v9';
import { validatePassword } from '@midnight-ntwrk/midnight-js-utils';
import type { ConnectedAPI } from '@midnightntwrk/dapp-connector-api';

import * as Compiled from '@inkan/contract-build/index.js';
import { witnesses, type ActiveInvoice, type InkanPrivateState } from '@inkan/contract/witnesses';
import { fromHex, randomBytes32, toHex } from '@inkan/contract/util';
import {
  buildDisclosure,
  scopesFor,
  type DisclosableField,
  type DisclosurePackage,
  type OnChainInvoice,
} from '@inkan/contract/disclosure';
import { compiledTestYenContract, testYenColor } from '@inkan/contract/test-yen';

import { MIDNIGHT, hasContract, hasTestYen } from './config';

export const { InvoiceStatus, pureCircuits } = Compiled;
export type InvoiceTerms = Compiled.InvoiceTerms;
export type Ledger = Compiled.Ledger;

const PRIVATE_STATE_ID = 'inkanPrivateState';

/** One invoice this browser can act on: its opening, and which side we are. */
export type BookEntry = {
  readonly invoiceId: string;
  readonly role: 'seller' | 'buyer';
  readonly terms: InvoiceTerms;
  readonly nonce: Uint8Array;
  readonly counterpartyKey: string;
  readonly createdAt: number;
  readonly settlementSalt?: Uint8Array;
  readonly txHashes: Readonly<Record<string, string>>;
  /** The words behind the description, memo and order digests, if this browser has them. */
  readonly notes?: InvoiceNotes;
  /** Auditors this seller has authorised on the invoice, newest last. */
  readonly grants?: readonly AuditGrantRecord[];
};

/** What the seller's browser remembers about one grant it made. */
export type AuditGrantRecord = {
  readonly auditKeyHash: string;
  readonly fields: readonly DisclosableField[];
  readonly expiresAt: bigint;
  readonly grantTx: string;
  readonly revokeTx?: string;
};

export type InvoiceNotes = { readonly description: string; readonly memo: string; readonly orderRef: string };

/** What a share link carries: the opening, and the words behind its digests. */
export type SharedOpening = { readonly terms: InvoiceTerms; readonly nonce: Uint8Array; readonly notes?: InvoiceNotes };

/**
 * The private state the contract's witnesses read, plus this browser's book of
 * invoice openings. The witnesses read only `secret` and `active`, and return the
 * state they were given, so the book rides along unchanged through every call and
 * is stored, encrypted, by the same provider.
 */
export type BrowserPrivateState = InkanPrivateState & {
  readonly book: Readonly<Record<string, BookEntry>>;
};

const compiledInkan = CompiledContract.make<Compiled.Contract<BrowserPrivateState>>(
  'Inkan',
  Compiled.Contract<BrowserPrivateState>,
).pipe(
  CompiledContract.withWitnesses(witnesses as unknown as Compiled.Witnesses<BrowserPrivateState>),
  // The browser fetches the artifacts from the base URL given to
  // FetchZkConfigProvider; the contract type still requires a path here.
  CompiledContract.withCompiledFileAssets(MIDNIGHT.zkBasePath),
);

const publicData = () => indexerPublicDataProvider(MIDNIGHT.indexer, MIDNIGHT.indexerWS);

// ---------------------------------------------------------------------------
// Reading the ledger: no wallet needed
// ---------------------------------------------------------------------------

export class ContractNotFound extends Error {
  constructor() {
    super('The indexer does not know the Inkan contract this page is configured for.');
    this.name = 'ContractNotFound';
  }
}

/** The contract's whole public state, decoded with the contract's own runtime. */
export const readLedger = async (): Promise<Ledger> => {
  if (!hasContract()) throw new ContractNotFound();
  const read = await publicData().queryContractState(MIDNIGHT.contractAddress);
  if (read === null) throw new ContractNotFound();
  return Compiled.ledger(read.contractState.deserialize({ v9: ContractState }).data);
};

/** Everything the chain says about one invoice. `null` if it has no such invoice. */
export type PublicInvoice = {
  readonly invoiceId: string;
  readonly status: number;
  readonly sellerKey: string;
  readonly buyerKey: string;
  readonly invoiceHash: string;
  readonly commitmentRoot: string;
  readonly fields: Compiled.FieldCommitments;
  readonly taxTag: string;
  readonly jctReg: string;
};

/** The commitments an auditor's disclosure is checked against. */
export const onChainOf = (inv: PublicInvoice): OnChainInvoice => ({
  fields: inv.fields,
  taxTag: fromHex(inv.taxTag),
  jctReg: fromHex(inv.jctReg),
});

export const readInvoice = async (invoiceIdHex: string): Promise<PublicInvoice | null> => {
  const l = await readLedger();
  const id = fromHex(invoiceIdHex);
  if (!l.invoiceRegistry.member(id)) return null;
  const parties = l.invoiceParties.lookup(id);
  return {
    invoiceId: invoiceIdHex,
    status: l.invoiceStatus.lookup(id),
    sellerKey: toHex(parties.sellerKey),
    buyerKey: toHex(parties.buyerKey),
    invoiceHash: toHex(l.invoiceRegistry.lookup(id)),
    commitmentRoot: toHex(l.invoiceCommitment.lookup(id)),
    fields: l.invoiceFieldCommitments.lookup(id),
    taxTag: toHex(l.invoiceTaxTag.lookup(id)),
    jctReg: toHex(l.invoiceJctReg.lookup(id)),
  };
};

/**
 * One auditor's grant on one invoice, or `undefined` if there is none (never
 * granted, or revoked). Grants are filed under a key derived from both, so an
 * auditor finds their own without being told where.
 */
export const readGrant = async (
  invoiceIdHex: string,
  auditKeyHashHex: string,
): Promise<Compiled.AuditAuthorization | undefined> => {
  const l = await readLedger();
  const key = pureCircuits.deriveAuditGrantKey(fromHex(invoiceIdHex), fromHex(auditKeyHashHex));
  return l.auditAuthorization.member(key) ? l.auditAuthorization.lookup(key) : undefined;
};

/** Deployment-wide totals: the only counts the ledger keeps. */
export const readTotals = async (): Promise<{ issued: bigint; paid: bigint; cancelled: bigint }> => {
  const l = await readLedger();
  return { issued: l.invoicesIssued, paid: l.invoicesPaid, cancelled: l.invoicesCancelled };
};

/** The deployment salt every party key is derived with. */
export const instanceSalt = async (): Promise<Uint8Array> => (await readLedger()).instanceSalt;

/** A party key: what a seller needs from a buyer, and what the ledger records. */
export const partyKeyOf = (salt: Uint8Array, secret: Uint8Array): string =>
  toHex(pureCircuits.derivePartyKeyWith(salt, secret));

/**
 * Check that an opening someone handed us is the one the chain committed to.
 * Nothing in a share link is trusted until this holds.
 */
export const openingMatches = (
  onChain: PublicInvoice,
  terms: InvoiceTerms,
  nonce: Uint8Array,
): boolean =>
  toHex(
    pureCircuits.computeInvoiceHash(
      { sellerKey: fromHex(onChain.sellerKey), buyerKey: fromHex(onChain.buyerKey), terms },
      nonce,
    ),
  ) === onChain.invoiceHash;

// ---------------------------------------------------------------------------
// Acting: a connected wallet and an unlocked private state
// ---------------------------------------------------------------------------

export type Session = {
  readonly api: ConnectedAPI;
  readonly providers: any;
  readonly contract: any;
  readonly testYen: any | null;
  readonly payoutKey: Uint8Array;
  readonly salt: Uint8Array;
  state: BrowserPrivateState;
};

/**
 * Open a session: build the providers from the wallet, find the deployed
 * contract, and load (or create) this browser's private state.
 *
 * The password encrypts private state in IndexedDB. Midnight.js requires at least
 * 16 characters and three character classes (docs/guides/browser-dapp.mdx); it is
 * checked before anything is sent, because the store's first write would
 * otherwise happen only after a transaction had landed.
 */
export const openSession = async (api: ConnectedAPI, password: string): Promise<Session> => {
  validatePassword(password);
  if (!hasContract()) throw new ContractNotFound();

  const { unshieldedAddress } = await api.getUnshieldedAddress();
  const { shieldedCoinPublicKey } = await api.getShieldedAddresses();

  const zkConfigProvider = new FetchZkConfigProvider<string>(
    `${window.location.origin}${MIDNIGHT.zkBasePath}`,
    { fetchFunc: fetch.bind(window) },
  );
  const { walletProvider, midnightProvider } = await dappConnectorWalletProviders(api);
  const providers = {
    privateStateProvider: levelPrivateStateProvider<typeof PRIVATE_STATE_ID, BrowserPrivateState>({
      privateStoragePasswordProvider: () => password,
      accountId: unshieldedAddress,
    }),
    publicDataProvider: publicData(),
    zkConfigProvider,
    proofProvider: await dappConnectorProofProvider(api, zkConfigProvider, CostModel.initialCostModel()),
    walletProvider,
    midnightProvider,
    config: { networkId: MIDNIGHT.networkId, ttlSeconds: 3600 },
  };

  const states = providers.privateStateProvider.forContract(MIDNIGHT.contractAddress);
  const existing = (await states.get(PRIVATE_STATE_ID)) as BrowserPrivateState | null;
  const state: BrowserPrivateState = existing ?? { secret: randomBytes32(), book: {} };
  if (existing === null) await states.set(PRIVATE_STATE_ID, state);

  const contract = await findDeployedContract(providers as never, {
    compiledContract: compiledInkan as never,
    contractAddress: MIDNIGHT.contractAddress,
    privateStateId: PRIVATE_STATE_ID,
    initialPrivateState: state,
  });

  // tJPY is a separate contract with its own keys, served beside Inkan's.
  let testYen = null;
  if (hasTestYen()) {
    const yenZk = new FetchZkConfigProvider<string>(`${window.location.origin}${MIDNIGHT.testYenZkBasePath}`, {
      fetchFunc: fetch.bind(window),
    });
    const yenProviders = {
      ...providers,
      privateStateProvider: levelPrivateStateProvider<'testYenPrivateState', Record<string, never>>({
        privateStoragePasswordProvider: () => password,
        accountId: unshieldedAddress,
      }),
      zkConfigProvider: yenZk,
      proofProvider: await dappConnectorProofProvider(api, yenZk, CostModel.initialCostModel()),
    };
    testYen = await findDeployedContract(yenProviders as never, {
      compiledContract: compiledTestYenContract(MIDNIGHT.testYenZkBasePath) as never,
      contractAddress: MIDNIGHT.testYenAddress,
      privateStateId: 'testYenPrivateState',
      initialPrivateState: {},
    });
  }

  return {
    api,
    providers,
    contract,
    testYen,
    payoutKey: fromHex(shieldedCoinPublicKey),
    salt: await instanceSalt(),
    state,
  };
};

export const myPartyKey = (s: Session): string => partyKeyOf(s.salt, s.state.secret);

const save = async (s: Session, next: BrowserPrivateState): Promise<void> => {
  await s.providers.privateStateProvider.forContract(MIDNIGHT.contractAddress).set(PRIVATE_STATE_ID, next);
  s.state = next;
};

/**
 * Run one circuit with `active` staged, then store the state without it.
 * A stale staged invoice makes the next call prove against the wrong openings,
 * so the staging is cleared even when the call fails.
 */
const withStaged = async <T>(s: Session, active: ActiveInvoice | undefined, body: () => Promise<T>): Promise<T> => {
  const base: BrowserPrivateState = { secret: s.state.secret, book: s.state.book };
  await save(s, active === undefined ? base : { ...base, active });
  try {
    return await body();
  } finally {
    await save(s, { secret: s.state.secret, book: s.state.book });
  }
};

/** A timestamp the chain will corroborate: never ahead of the block, at most an hour behind. */
const claimedNow = (): bigint => BigInt(Math.floor(Date.now() / 1000)) - 90n;

export type TxResult = { readonly txHash: string; readonly blockHeight: number };

/** What midnight-js resolves a call to; only the receipt fields are read. */
type Called = { public: { txHash: string; blockHeight: number } };

const txResult = (called: Called): TxResult => ({
  txHash: called.public.txHash,
  blockHeight: called.public.blockHeight,
});

const remember = async (s: Session, entry: BookEntry): Promise<void> => {
  await save(s, { secret: s.state.secret, book: { ...s.state.book, [entry.invoiceId]: entry } });
};

/** Create an invoice to `buyerKeyHex`. The seller's own payout key goes into the terms. */
export const createInvoice = async (
  s: Session,
  buyerKeyHex: string,
  draft: Omit<InvoiceTerms, 'sellerPayout' | 'buyerPayout'>,
  notes?: InvoiceNotes,
): Promise<{ invoiceId: string; tx: TxResult; entry: BookEntry }> => {
  const terms: InvoiceTerms = { ...draft, sellerPayout: s.payoutKey, buyerPayout: new Uint8Array(32) };
  const nonce = randomBytes32();
  const invoiceId = toHex(pureCircuits.deriveInvoiceId(fromHex(myPartyKey(s)), nonce));
  const called = await withStaged<Called>(s, { terms, nonce }, () =>
    s.contract.callTx.createInvoice(fromHex(buyerKeyHex), claimedNow()),
  );
  const tx = txResult(called);
  const entry: BookEntry = {
    invoiceId,
    role: 'seller',
    terms,
    nonce,
    counterpartyKey: buyerKeyHex,
    createdAt: Date.now(),
    txHashes: { create: tx.txHash },
    notes,
  };
  await remember(s, entry);
  return { invoiceId, tx, entry };
};

/** Keep an opening received in a share link, once it has been checked against the chain. */
export const importOpening = async (
  s: Session,
  onChain: PublicInvoice,
  terms: InvoiceTerms,
  nonce: Uint8Array,
  notes?: InvoiceNotes,
): Promise<BookEntry> => {
  if (!openingMatches(onChain, terms, nonce)) {
    throw new Error('This link does not open the invoice recorded on the chain. It was altered or is for another invoice.');
  }
  const me = myPartyKey(s);
  const role = me === onChain.sellerKey ? 'seller' : me === onChain.buyerKey ? 'buyer' : null;
  if (role === null) throw new Error('This invoice is between two other parties. Your Inkan ID is on neither side.');
  const entry: BookEntry = s.state.book[onChain.invoiceId] ?? {
    invoiceId: onChain.invoiceId,
    role,
    terms,
    nonce,
    counterpartyKey: role === 'buyer' ? onChain.sellerKey : onChain.buyerKey,
    createdAt: Date.now(),
    txHashes: {},
    notes,
  };
  await remember(s, entry);
  return entry;
};

/**
 * Pay in the shielded token the invoice names. The coin is the buyer's to supply:
 * the wallet balances the transaction with a shielded input of this value and
 * token, and the contract forwards it to the seller's payout key inside the same
 * transaction, never holding it. The settlement salt blinds the payment anchor;
 * only the buyer keeps it, to hand an auditor later.
 */
export const payInvoice = async (s: Session, entry: BookEntry): Promise<TxResult> => {
  if (entry.role !== 'buyer') throw new Error('Only the buyer named on the invoice can pay it.');
  const settlementSalt = randomBytes32();
  const coin = { nonce: randomBytes32(), color: entry.terms.currency, value: entry.terms.totalAmount };
  const called = await withStaged<Called>(s, { terms: entry.terms, nonce: entry.nonce, settlementSalt }, () =>
    s.contract.callTx.payInvoiceShielded(fromHex(entry.invoiceId), coin, { bytes: entry.terms.sellerPayout }, claimedNow()),
  );
  const tx = txResult(called);
  await remember(s, { ...entry, settlementSalt, txHashes: { ...entry.txHashes, pay: tx.txHash } });
  return tx;
};

/**
 * Authorise an auditor, named by the SHA-256 of their key, to see `fields` of
 * this invoice until `expiresAt`. Returns the package to hand them: the value and
 * salt of each granted field, which they check on the verify page.
 */
export const grantAudit = async (
  s: Session,
  entry: BookEntry,
  auditorKeyHash: string,
  fields: readonly DisclosableField[],
  expiresAt: bigint,
): Promise<{ tx: TxResult; pkg: DisclosurePackage }> => {
  if (entry.role !== 'seller') throw new Error('Only the seller can authorise an auditor.');
  if (!/^[0-9a-f]{64}$/i.test(auditorKeyHash)) throw new Error('An auditor key hash is 64 hexadecimal characters.');
  if (fields.length === 0) throw new Error('Choose at least one field to disclose.');
  const called = await withStaged<Called>(s, undefined, () =>
    s.contract.callTx.setAuditAuthorization(
      fromHex(entry.invoiceId),
      fromHex(auditorKeyHash),
      scopesFor(fields),
      expiresAt,
      claimedNow(),
    ),
  );
  const tx = txResult(called);
  const sellerKey = fromHex(myPartyKey(s));
  const pkg = buildDisclosure({
    network: MIDNIGHT.networkId,
    contract: MIDNIGHT.contractAddress,
    invoiceId: entry.invoiceId,
    auditKeyHash: auditorKeyHash.toLowerCase(),
    expiresAt,
    terms: entry.terms,
    nonce: entry.nonce,
    sellerKey,
    buyerKey: fromHex(entry.counterpartyKey),
    fields,
  });
  const hash = auditorKeyHash.toLowerCase();
  const others = (entry.grants ?? []).filter((g) => g.auditKeyHash !== hash);
  await remember(s, {
    ...entry,
    txHashes: { ...entry.txHashes, audit: tx.txHash },
    grants: [...others, { auditKeyHash: hash, fields, expiresAt, grantTx: tx.txHash }],
  });
  return { tx, pkg };
};

/** Withdraw one auditor's grant. Their check then finds no authorization on the ledger. */
export const revokeAudit = async (s: Session, entry: BookEntry, auditorKeyHash: string): Promise<TxResult> => {
  if (entry.role !== 'seller') throw new Error('Only the seller can revoke an authorization.');
  const called = await withStaged<Called>(s, undefined, () =>
    s.contract.callTx.revokeAuditAuthorization(fromHex(entry.invoiceId), fromHex(auditorKeyHash)),
  );
  const tx = txResult(called);
  const hash = auditorKeyHash.toLowerCase();
  await remember(s, {
    ...entry,
    txHashes: { ...entry.txHashes, revoke: tx.txHash },
    grants: (entry.grants ?? []).map((g) => (g.auditKeyHash === hash ? { ...g, revokeTx: tx.txHash } : g)),
  });
  return tx;
};

/** The token type invoices on this deployment are paid in: tJPY's colour. */
export const invoiceToken = (): Uint8Array => {
  if (!hasTestYen()) throw new Error('No tJPY contract is configured for this page.');
  return testYenColor(MIDNIGHT.testYenAddress);
};

/** This wallet's shielded tJPY balance, as the wallet reports it. */
export const testYenBalance = async (s: Session): Promise<bigint> => {
  const balances = (await s.api.getShieldedBalances()) as Record<string, bigint>;
  return balances[toHex(invoiceToken())] ?? 0n;
};

/** Mint test yen to this wallet's shielded address. Test networks only. */
export const mintTestYen = async (s: Session, amount: bigint): Promise<TxResult> => {
  if (s.testYen === null) throw new Error('No tJPY contract is configured for this page.');
  return txResult((await s.testYen.callTx.mint(amount)) as Called);
};

export const cancelInvoice = async (s: Session, entry: BookEntry): Promise<TxResult> => {
  const called = await withStaged<Called>(s, undefined, () => s.contract.callTx.cancelInvoice(fromHex(entry.invoiceId)));
  const tx = txResult(called);
  await remember(s, { ...entry, txHashes: { ...entry.txHashes, cancel: tx.txHash } });
  return tx;
};

export { compiledInkan, PRIVATE_STATE_ID };

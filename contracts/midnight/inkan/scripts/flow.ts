// The business flow run against a deployed Inkan contract.
//
// SPDX-License-Identifier: Apache-2.0
//
// Kept apart from `preview-deploy.ts` on purpose. A wallet's first scan of a public
// chain takes the better part of an hour, so the process that holds the synced
// wallet stays alive and loads this file each time it is asked to, instead of
// scanning again for every correction. The flow can be fixed and re-run in
// seconds; the wallet is the expensive part.
//
// Each run starts from a fresh seller and buyer secret, so a run that failed
// part-way leaves nothing behind that the next run has to step around.
//
// What it does, in order, each step read back through the public indexer before
// it is recorded:
//
//   1. mint tJPY to the wallet's shielded address
//   2. create a qualified invoice (both rates, one tax rounded down)
//   3. authorise a tax auditor for the tax breakdown and registration number,
//      then verify that auditor's disclosure package against the served state
//   4. authorise a second auditor and revoke them
//   5. create a second invoice and cancel it
//   6. pay the first invoice with a shielded tJPY coin

import fs from 'node:fs';
import path from 'node:path';
import type { Logger } from 'pino';
import * as Rx from 'rxjs';

import { ContractState, encodeCoinPublicKey } from '@midnight-ntwrk/compact-runtime';

import { buildDisclosure, scopesFor, u64Bytes, verifyDisclosure } from '../src/disclosure.js';
import { InvoiceStatus, emptyPrivateState, ledger, pureCircuits, withActive, type InvoiceTerms } from '../src/index.js';
import { testYenColor, testYenLedger } from '../src/test-yen.js';
import { randomBytes32, toHex } from '../src/util.js';
import { SAMPLE_TOTAL, sampleTerms } from './lib/sample.js';
import type { WalletContext } from './lib/wallet.js';

/** The part of a finalized transaction a receipt records. */
export type TxReceipt = {
  txHash: string;
  txId: string;
  blockHeight: number;
  blockTimestamp: number;
  status: string;
};

/** One deployed contract as the host process hands it over. */
export type DeployedHandle = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  deployed: any;
  address: string;
  deployReceipt: TxReceipt;
};

/** What the host process hands to a run. */
export type Session = {
  ctx: WalletContext;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  providers: any;
  inkan: DeployedHandle;
  yen: DeployedHandle;
  payer: string;
  network: string;
  indexer: string;
  startedAt: string;
  repoRoot: string;
  toolchain: { compact: string; language: string; ledger: string; midnightJs: string };
  logger: Logger;
};

type Receipt = {
  step: string;
  contract: 'inkan' | 'tjpy';
  circuit: string;
  txHash: string;
  txId: string;
  blockHeight: number;
  blockTimestamp: string;
  status: string;
  effect: string;
  /** Pages where anyone can look this transaction up without trusting us. */
  explorers: { explorer: string; url: string }[];
};

/** The receipt fields of a midnight-js finalized-transaction record. */
const receiptOf = (pub: TxReceipt & { status: unknown }): TxReceipt => ({
  txHash: pub.txHash,
  txId: pub.txId,
  blockHeight: pub.blockHeight,
  blockTimestamp: pub.blockTimestamp,
  status: String(pub.status),
});

const assertOk = (condition: boolean, message: string): void => {
  if (!condition) throw new Error(`inkan: ${message}`);
};

const nowSeconds = (): bigint => BigInt(Math.floor(Date.now() / 1000));

/**
 * A timestamp the chain will corroborate. The contract refuses a claim ahead of the
 * block and one more than an hour behind it; this machine's clock and the chain's
 * can differ by seconds, so the claim leans safely into the past.
 */
const claimedNow = (): bigint => nowSeconds() - 90n;

/** Every bigint and every byte string inside a value, however deeply nested. */
const collect = (value: unknown, numbers: Set<string>, bytes: Set<string>): void => {
  if (typeof value === 'bigint') numbers.add(value.toString());
  else if (value instanceof Uint8Array) bytes.add(toHex(value));
  else if (Array.isArray(value)) value.forEach((v) => collect(v, numbers, bytes));
  else if (value !== null && typeof value === 'object') Object.values(value).forEach((v) => collect(v, numbers, bytes));
};

/**
 * Fail if any private figure appears in served state, as a number or as the
 * 32-byte little-endian encoding the contract uses for numbers. Checking only for
 * decimal text would miss a figure written as bytes.
 */
const assertNoFigure = (served: unknown, figures: readonly bigint[], where: string): void => {
  const numbers = new Set<string>();
  const bytes = new Set<string>();
  collect(served, numbers, bytes);
  for (const f of figures) {
    assertOk(!numbers.has(f.toString()), `a private figure (${f}) appears as a number in ${where}`);
    assertOk(!bytes.has(toHex(u64Bytes(f))), `a private figure (${f}) appears as bytes in ${where}`);
  }
};

export default async function runFlow(s: Session): Promise<void> {
  const { ctx, providers, inkan, yen, logger } = s;
  const net = s.network;
  const address = inkan.address;
  const privateStates = providers.privateStateProvider.forContract(address);
  const receipts: Receipt[] = [];
  const notRun: { step: string; reason: string }[] = [];

  // Explorer URL shapes were checked by hand against a Preview transaction on
  // 2026-10-19, before the relaunch. NOT VERIFIED again on the new chain; the
  // indexer read-back below is the evidence that does not depend on them.
  const explorerLinks = (txHash: string) => [
    { explorer: 'Midnight Explorer', url: `https://${net}.midnightexplorer.com/transactions/${txHash}` },
    { explorer: '1am', url: `https://explorer.1am.xyz/tx/${txHash}?network=${net}` },
  ];

  const writeReceipts = (summary: Record<string, unknown> = {}): void => {
    const out = {
      schemaVersion: '2',
      title: `Inkan on Midnight ${net}`,
      network: net,
      startedAt: s.startedAt,
      updatedAt: new Date().toISOString(),
      toolchain: s.toolchain,
      contracts: {
        inkan: {
          address: inkan.address,
          source: 'contracts/midnight/inkan/src/inkan.compact',
          explorer: `https://explorer.1am.xyz/contract/${inkan.address}?network=${net}`,
        },
        tjpy: {
          address: yen.address,
          source: 'contracts/midnight/inkan/src/test-yen.compact',
          tokenType: toHex(testYenColor(yen.address)),
          explorer: `https://explorer.1am.xyz/contract/${yen.address}?network=${net}`,
        },
      },
      payer: s.payer,
      indexer: s.indexer,
      steps: receipts,
      notRun,
      summary,
      note:
        'Every effect above was read back through the public indexer after the transaction landed, ' +
        'not taken from the local result of the call. After each step the run searches the state the ' +
        'indexer served for every private figure of the invoice, as a number and as the byte encoding ' +
        'the contract uses, and fails if any appears. Seller and buyer are two secrets in one wallet, so ' +
        'authorisation between parties is exercised here; payee binding to a different wallet is covered ' +
        'by the in-process suite.',
    };
    const dir = path.resolve(s.repoRoot, 'docs', 'receipts');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${net}.json`), `${JSON.stringify(out, null, 2)}\n`, 'utf8');
  };

  /**
   * Record a transaction. `effect` is written by the caller only after it has
   * re-read the state through the indexer, so a line in the receipt file is a claim
   * about the chain and not about what this process believed it had done. Written
   * after every step, so a failure part-way keeps the transactions that landed.
   */
  const record = (step: string, contract: Receipt['contract'], circuit: string, tx: TxReceipt, effect: string): void => {
    assertOk(tx.status === 'SUCCESS', `${step} did not succeed: ${tx.status}`);
    receipts.push({
      step,
      contract,
      circuit,
      txHash: tx.txHash,
      txId: tx.txId,
      blockHeight: tx.blockHeight,
      blockTimestamp: new Date(tx.blockTimestamp).toISOString(),
      status: tx.status,
      effect,
      explorers: explorerLinks(tx.txHash),
    });
    logger.info(`${step}: ${tx.txHash} in block ${tx.blockHeight} -- ${effect}`);
    writeReceipts();
  };

  // midnight-js 5 serves state as bytes tagged with a ledger era; it is decoded
  // here with this package's own runtime, the copy the contract was compiled with.
  const readState = async (at: string) => {
    const read = await providers.publicDataProvider.queryContractState(at);
    assertOk(read !== null, `the indexer does not know contract ${at}`);
    return read.contractState.deserialize({ v9: ContractState }).data;
  };
  const readLedger = async () => ledger(await readState(address));
  const readYen = async () => testYenLedger(await readState(yen.address));

  // The salt is read from the ledger rather than remembered, so a joined contract
  // and a fresh one are handled the same way.
  const start = await readLedger();
  const instanceSalt = start.instanceSalt;
  assertOk(instanceSalt.length === 32 && !instanceSalt.every((b: number) => b === 0), 'the ledger holds no instance salt');
  record('deploy-inkan', 'inkan', 'constructor', inkan.deployReceipt, `Inkan live at ${address}; instance salt on the ledger`);
  record('deploy-tjpy', 'tjpy', 'constructor', yen.deployReceipt, `tJPY live at ${yen.address}`);

  const sellerSecret = randomBytes32();
  const buyerSecret = randomBytes32();
  const sellerKey = pureCircuits.derivePartyKeyWith(instanceSalt, sellerSecret);
  const buyerKey = pureCircuits.derivePartyKeyWith(instanceSalt, buyerSecret);
  const payoutKey = encodeCoinPublicKey(ctx.provider.getCoinPublicKey());
  const token = testYenColor(yen.address);
  const tokenHex = toHex(token);

  // Circuits read their openings from private state rather than taking them as
  // arguments, so they are staged before a call and cleared after it.
  const asParty = async <T>(
    secret: Uint8Array,
    opening: { terms: InvoiceTerms; nonce: Uint8Array; settlementSalt?: Uint8Array } | undefined,
    body: () => Promise<T>,
  ): Promise<T> => {
    const base = emptyPrivateState(secret);
    await privateStates.set('inkanPrivateState', opening === undefined ? base : withActive(base, opening));
    try {
      return await body();
    } finally {
      await privateStates.set('inkanPrivateState', emptyPrivateState(secret));
    }
  };

  type Called = { public: TxReceipt & { status: unknown } };

  // ---- 1. mint tJPY ------------------------------------------------------------
  const shieldedOf = async (): Promise<bigint> => {
    const st = await Rx.firstValueFrom(ctx.wallet.state());
    return (st.shielded.balances as Record<string, bigint>)[tokenHex] ?? 0n;
  };
  const supplyBefore = (await readYen()).supply;
  const mintAmount = SAMPLE_TOTAL * 2n;
  logger.info(`minting ${mintAmount} tJPY`);
  const minted = (await yen.deployed.callTx.mint(mintAmount)) as Called;
  {
    const y = await readYen();
    assertOk(y.supply === supplyBefore + mintAmount, `tJPY supply ${supplyBefore} did not rise by ${mintAmount}`);
    record('mint', 'tjpy', 'mint', receiptOf(minted.public), `${mintAmount} tJPY minted as a shielded coin; supply ${supplyBefore} -> ${y.supply}`);
  }
  // The wallet sees the coin only once it has scanned the block that holds it.
  await Rx.firstValueFrom(
    ctx.wallet.state().pipe(
      Rx.filter((st) => ((st.shielded.balances as Record<string, bigint>)[tokenHex] ?? 0n) >= SAMPLE_TOTAL),
      Rx.timeout(900_000),
    ),
  );
  logger.info(`the wallet holds ${await shieldedOf()} tJPY, shielded`);

  // ---- 2. create an invoice ----------------------------------------------------
  const terms = sampleTerms(payoutKey, token);
  const figures = [terms.amount, terms.taxAmount, terms.totalAmount, terms.dueDate, terms.jctNumber];
  const nonce = randomBytes32();
  const invoiceId = pureCircuits.deriveInvoiceId(sellerKey, nonce);

  logger.info('creating a qualified invoice');
  const issuedBefore = start.invoicesIssued;
  const created = await asParty<Called>(sellerSecret, { terms, nonce }, () =>
    deployed().createInvoice(buyerKey, claimedNow()),
  );
  {
    const l = await readLedger();
    assertOk(l.invoiceStatus.member(invoiceId), 'the invoice is not on the ledger');
    assertOk(l.invoiceStatus.lookup(invoiceId) === InvoiceStatus.pending, 'status is not pending');
    assertOk(l.invoicesIssued === issuedBefore + 1n, 'the issued total did not advance');
    assertOk(
      toHex(l.invoiceRegistry.lookup(invoiceId)) === toHex(pureCircuits.computeInvoiceHash({ sellerKey, buyerKey, terms }, nonce)),
      'the recorded invoice hash is not the one the terms produce',
    );
    assertNoFigure(
      [
        l.invoiceRegistry.lookup(invoiceId),
        l.invoiceStatus.lookup(invoiceId),
        l.invoiceParties.lookup(invoiceId),
        l.invoiceCommitment.lookup(invoiceId),
        l.invoiceFieldCommitments.lookup(invoiceId),
        l.invoiceRulesResult.lookup(invoiceId),
        l.invoiceTaxTag.lookup(invoiceId),
        l.invoiceJctReg.lookup(invoiceId),
      ],
      figures,
      'the served invoice record',
    );
    record(
      'create',
      'inkan',
      'createInvoice',
      receiptOf(created.public),
      `invoice ${toHex(invoiceId).slice(0, 16)}… pending: 10% on 10,000 and 8% on 1,234 yen (tax 98.72 rounded down to 98) ` +
        'accepted in the proof; no amount, tax, total, due date or registration number in the served state',
    );
  }

  // ---- 3. a tax auditor, and their check ---------------------------------------
  const taxFields = ['taxGroups', 'jctNumber'] as const;
  const taxAuditor = randomBytes32();
  const expiresAt = nowSeconds() + 7n * 86_400n;
  logger.info('authorising a tax auditor for the tax breakdown and registration number');
  const granted = await asParty<Called>(sellerSecret, undefined, () =>
    deployed().setAuditAuthorization(invoiceId, taxAuditor, scopesFor([...taxFields]) as never, expiresAt, claimedNow()),
  );
  {
    const l = await readLedger();
    const key = pureCircuits.deriveAuditGrantKey(invoiceId, taxAuditor);
    assertOk(l.auditAuthorization.member(key), 'the grant is not on the ledger');
    const a = l.auditAuthorization.lookup(key);
    // What the auditor does: check the package against the state the indexer served.
    const pkg = buildDisclosure({
      network: net,
      contract: address,
      invoiceId: toHex(invoiceId),
      auditKeyHash: toHex(taxAuditor),
      expiresAt,
      terms,
      nonce,
      sellerKey,
      buyerKey,
      fields: [...taxFields],
    });
    const checks = verifyDisclosure(
      pkg,
      { fields: l.invoiceFieldCommitments.lookup(invoiceId), taxTag: l.invoiceTaxTag.lookup(invoiceId), jctReg: l.invoiceJctReg.lookup(invoiceId) },
      a.scopes,
    );
    assertOk(checks.length === 2 && checks.every((c) => c.matches && c.authorised), `the tax auditor's check failed: ${JSON.stringify(checks)}`);
    assertNoFigure(a, figures, 'the served grant');
    record(
      'audit-grant',
      'inkan',
      'setAuditAuthorization',
      receiptOf(granted.public),
      'tax auditor authorised for the tax breakdown and registration number; their disclosure package verified ' +
        'against the served commitments (2 of 2 fields match and are authorised)',
    );
  }

  // ---- 4. a second auditor, revoked --------------------------------------------
  const bankAuditor = randomBytes32();
  logger.info('authorising a second auditor, then revoking them');
  const second = await asParty<Called>(sellerSecret, undefined, () =>
    deployed().setAuditAuthorization(invoiceId, bankAuditor, scopesFor(['amount', 'dueDate']) as never, expiresAt, claimedNow()),
  );
  {
    const l = await readLedger();
    assertOk(l.auditAuthorization.member(pureCircuits.deriveAuditGrantKey(invoiceId, bankAuditor)), 'the second grant is missing');
    assertOk(l.auditAuthorization.member(pureCircuits.deriveAuditGrantKey(invoiceId, taxAuditor)), 'the second grant replaced the first');
    record('audit-grant-2', 'inkan', 'setAuditAuthorization', receiptOf(second.public), 'a second auditor authorised for amount and due date; the first grant is untouched');
  }
  const revoked = await asParty<Called>(sellerSecret, undefined, () => deployed().revokeAuditAuthorization(invoiceId, bankAuditor));
  {
    const l = await readLedger();
    assertOk(!l.auditAuthorization.member(pureCircuits.deriveAuditGrantKey(invoiceId, bankAuditor)), 'the revoked grant is still there');
    assertOk(l.auditAuthorization.member(pureCircuits.deriveAuditGrantKey(invoiceId, taxAuditor)), 'revoking removed the wrong grant');
    record('audit-revoke', 'inkan', 'revokeAuditAuthorization', receiptOf(revoked.public), 'the second auditor’s grant removed; the tax auditor’s grant remains');
  }

  // ---- 5. a second invoice, cancelled ------------------------------------------
  logger.info('creating and cancelling a second invoice');
  const terms2 = sampleTerms(payoutKey, token);
  const nonce2 = randomBytes32();
  const invoiceId2 = pureCircuits.deriveInvoiceId(sellerKey, nonce2);
  await asParty<Called>(sellerSecret, { terms: terms2, nonce: nonce2 }, () => deployed().createInvoice(buyerKey, claimedNow()));
  const cancelledBefore = (await readLedger()).invoicesCancelled;
  const cancelled = await asParty<Called>(sellerSecret, undefined, () => deployed().cancelInvoice(invoiceId2));
  {
    const l = await readLedger();
    assertOk(l.invoiceStatus.lookup(invoiceId2) === InvoiceStatus.cancelled, 'status is not cancelled');
    assertOk(l.invoicesCancelled === cancelledBefore + 1n, 'the cancelled total did not advance');
    record('cancel', 'inkan', 'cancelInvoice', receiptOf(cancelled.public), `second invoice pending -> cancelled; cancelled total ${cancelledBefore} -> ${l.invoicesCancelled}`);
  }

  // ---- 6. pay the first invoice in shielded tJPY ---------------------------------
  logger.info('paying the first invoice with a shielded tJPY coin');
  const paidBefore = (await readLedger()).invoicesPaid;
  const settlementSalt = randomBytes32();
  const payment = { nonce: randomBytes32(), color: token, value: terms.totalAmount };
  try {
    const pay = await asParty<Called>(buyerSecret, { terms, nonce, settlementSalt }, () =>
      deployed().payInvoiceShielded(invoiceId, payment, { bytes: payoutKey }, claimedNow()),
    );
    const l = await readLedger();
    assertOk(l.invoiceStatus.lookup(invoiceId) === InvoiceStatus.paid, 'status is not paid');
    assertOk(l.invoicesPaid === paidBefore + 1n, 'the paid total did not advance');
    const anchor = pureCircuits.computePaymentAnchor(invoiceId, terms.totalAmount, settlementSalt);
    assertOk(l.paymentCommitments.member(anchor), 'the payment anchor is not on the ledger');
    assertNoFigure([anchor, l.paymentCommitments.lookup(anchor), l.invoiceStatus.lookup(invoiceId)], figures, 'the served settlement');
    record(
      'pay',
      'inkan',
      'payInvoiceShielded',
      receiptOf(pay.public),
      `status pending -> paid; a shielded tJPY coin of the invoice total moved buyer -> contract -> seller in one transaction; ` +
        'settlement anchor recorded; the amount appears nowhere in served state',
    );
  } catch (error) {
    const reason = `the payment transaction failed: ${error instanceof Error ? error.message : String(error)}`;
    notRun.push({ step: 'pay', reason });
    logger.error(reason);
  }

  const end = await readLedger();
  writeReceipts({
    invoicesIssued: end.invoicesIssued.toString(),
    invoicesPaid: end.invoicesPaid.toString(),
    invoicesCancelled: end.invoicesCancelled.toString(),
    tjpySupply: (await readYen()).supply.toString(),
  });
  logger.info(`wrote docs/receipts/${net}.json with ${receipts.length} transactions${notRun.length === 0 ? '' : ` (${notRun.length} step not run)`}`);

  function deployed() {
    return inkan.deployed.callTx;
  }
}

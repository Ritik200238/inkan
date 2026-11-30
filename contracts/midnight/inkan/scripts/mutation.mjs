// Mutation sweep: revert each security rule, recompile, and require a test to fail.
//
// SPDX-License-Identifier: Apache-2.0
//
// A passing suite is evidence about the inputs it was given and nothing else. The
// only way to learn whether a test can fail is to make the thing it guards wrong
// and look. Each mutant below removes or weakens one rule in a contract (or in the
// witness boundary), recompiles with --skip-zk (seconds, not minutes), and runs the
// suite. A mutant the suite does not catch is a hole in the tests, and the script
// exits non-zero.
//
// Two checks keep the sweep honest about itself:
//   * a pattern that no longer matches the source is a harness error, not a pass;
//   * every `assert` in both contracts must be removed by at least one mutant, so
//     a new rule cannot be added without a test that shows it matters.
//
// Run inside WSL or on Linux (the Compact toolchain does not run on Windows):
//   node scripts/mutation.mjs            all mutants
//   node scripts/mutation.mjs "tax:"     only those whose name contains "tax:"
//
// Writes `mutation-report.json` beside package.json.

import { spawnSync } from 'node:child_process';
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONTRACT = resolve(root, 'src/inkan.compact');
const YEN = resolve(root, 'src/test-yen.compact');
const WITNESSES = resolve(root, 'src/witnesses.ts');
const BUILD_DIR = { [CONTRACT]: 'build', [YEN]: 'build-yen' };

const MUTANTS = [
  // ---- createInvoice
  { name: 'create: allow a seller to invoice themselves',
    find: '  assert(disclose(sellerKey) != buyer, "inkan: seller and buyer must differ");\n', replace: '' },
  { name: 'create: allow a zero amount',
    find: '  assert(terms.amount > 0, "inkan: amount must be positive");\n', replace: '' },
  { name: 'create: drop the amount cap',
    find: '  assert(terms.amount <= MAX_INVOICE_AMOUNT(), "inkan: amount exceeds the maximum");\n', replace: '' },
  { name: 'create: let total differ from amount plus tax',
    find: '  assert(terms.amount + terms.taxAmount == terms.totalAmount,\n         "inkan: total must equal amount plus tax");\n', replace: '' },
  { name: 'create: allow a due date in the past',
    find: '  assert(terms.dueDate >= now, "inkan: due date is in the past");\n', replace: '' },
  { name: 'create: allow an invoice id to be reused',
    find: '  assert(!invoiceRegistry.member(id), "inkan: invoice id already used");\n', replace: '' },
  { name: 'create: stop counting issued invoices',
    find: '  invoicesIssued.increment(1);\n', replace: '' },

  // ---- qualified-invoice tax rules
  { name: 'tax: skip the check on group A',
    find: '    assert(taxGroupValid(a, STANDARD_RATE_BPS()), "inkan: tax group A is inconsistent");\n', replace: '' },
  { name: 'tax: skip the check on group B',
    find: '    assert(taxGroupValid(b, REDUCED_RATE_BPS()), "inkan: tax group B is inconsistent");\n', replace: '' },
  { name: 'tax: check group A against the reduced rate',
    find: 'taxGroupValid(a, STANDARD_RATE_BPS())', replace: 'taxGroupValid(a, REDUCED_RATE_BPS())' },
  { name: 'tax: check group B against the standard rate',
    find: 'taxGroupValid(b, REDUCED_RATE_BPS())', replace: 'taxGroupValid(b, STANDARD_RATE_BPS())' },
  { name: 'tax: skip the nets-sum-to-amount check',
    find: '    assert(a.netSum + b.netSum == terms.amount,\n           "inkan: tax group nets do not add up to the amount");\n', replace: '' },
  { name: 'tax: skip the taxes-sum-to-tax check',
    find: '    assert(a.taxSum + b.taxSum == terms.taxAmount,\n           "inkan: tax group taxes do not add up to the tax");\n', replace: '' },
  { name: 'tax: allow a qualified invoice with no tax group',
    find: '    assert(a.rateBps != 0 || b.rateBps != 0, "inkan: a qualified invoice needs a tax group");\n', replace: '' },
  { name: 'tax: allow a qualified invoice with no registration number',
    find: '    assert(terms.jctNumber != 0, "inkan: a qualified invoice needs a registration number");\n', replace: '' },
  { name: 'tax: accept any tax for a used rate slot',
    find: ': (g.rateBps == rate && taxRoundedOnce(g.netSum, g.rateBps, g.taxSum));', replace: ': (g.rateBps == rate);' },
  { name: 'tax: accept any rate in a slot',
    find: ': (g.rateBps == rate && taxRoundedOnce(g.netSum, g.rateBps, g.taxSum));', replace: ': taxRoundedOnce(g.netSum, g.rateBps, g.taxSum);' },
  { name: 'tax: let an unused slot carry a value',
    find: '? (g.netSum == 0 && g.taxSum == 0)', replace: '? true' },
  { name: 'tax: validate the groups of an invoice that is not qualified',
    find: '  if (terms.isJct) {\n    const a = terms.taxGroups.groupA;', replace: '  if (true) {\n    const a = terms.taxGroups.groupA;' },
  { name: 'rounding: demand the exact tax, refusing lawful rounding',
    find: '  return stated + BPS() > exact && stated < exact + BPS();', replace: '  return stated == exact;' },
  { name: 'rounding: allow the tax to be off by more than one unit below',
    find: '  return stated + BPS() > exact && stated < exact + BPS();', replace: '  return stated + BPS() + BPS() > exact && stated < exact + BPS();' },
  { name: 'rounding: allow the tax to be off by more than one unit above',
    find: '  return stated + BPS() > exact && stated < exact + BPS();', replace: '  return stated + BPS() > exact && stated < exact + BPS() + BPS();' },
  { name: 'rounding: accept a tax exactly one unit below an exact figure',
    find: '  return stated + BPS() > exact && stated < exact + BPS();', replace: '  return stated + BPS() >= exact && stated < exact + BPS();' },
  { name: 'rules: record R1 as always true',
    find: 'const r1 = taxRoundedOnce(terms.amount, terms.taxRateBps, terms.taxAmount);', replace: 'const r1 = true;' },
  { name: 'rules: record R3 as always true',
    find: 'const r3 = terms.amount + terms.taxAmount == terms.expectedTotal;', replace: 'const r3 = true;' },
  { name: 'rules: record R4 as always true',
    find: 'const r4 = terms.lineItemsSum == terms.amount;', replace: 'const r4 = true;' },

  // ---- commitments and salts
  { name: 'commitments: stop salting the tax tag',
    find: '  return commitTaxGroupsWithSalt(groups, deriveFieldSalt(nonce, tagFieldTaxTag()));',
    replace: '  return commitTaxGroupsWithSalt(groups, default<Bytes<32>>);' },
  { name: 'commitments: stop salting the registration digest',
    find: '  return commitFieldWithSalt(tagJct(), u64Bytes(number), deriveFieldSalt(nonce, tagJct()));',
    replace: '  return commitFieldWithSalt(tagJct(), u64Bytes(number), default<Bytes<32>>);' },
  { name: 'rules: stop salting the rule digest',
    find: '], deriveFieldSalt(nonce, tagRules()));', replace: '], default<Bytes<32>>);' },
  { name: 'commitments: salt every field with the nonce itself',
    find: 'return commitFieldWithSalt(tag, value, deriveFieldSalt(nonce, tag));',
    replace: 'return commitFieldWithSalt(tag, value, nonce);' },
  { name: 'commitments: leave the payout addresses out of the committed terms',
    find: '  return persistentCommit<TermsFrame>(frame, nonce);',
    replace: '  return persistentCommit<TermsFrame>(TermsFrame { sellerKey: frame.sellerKey, buyerKey: frame.buyerKey, terms: InvoiceTerms { amount: frame.terms.amount, taxAmount: frame.terms.taxAmount, totalAmount: frame.terms.totalAmount, dueDate: frame.terms.dueDate, orderId: frame.terms.orderId, currency: frame.terms.currency, itemsHash: frame.terms.itemsHash, memoHash: frame.terms.memoHash, lineItemsSum: frame.terms.lineItemsSum, expectedTotal: frame.terms.expectedTotal, taxRateBps: frame.terms.taxRateBps, isJct: frame.terms.isJct, taxGroups: frame.terms.taxGroups, jctNumber: frame.terms.jctNumber, sellerPayout: default<Bytes<32>>, buyerPayout: default<Bytes<32>> } }, nonce);' },
  { name: 'commitments: leave the token out of the committed terms',
    find: '  return persistentCommit<TermsFrame>(frame, nonce);',
    replace: '  return persistentCommit<TermsFrame>(TermsFrame { sellerKey: frame.sellerKey, buyerKey: frame.buyerKey, terms: InvoiceTerms { amount: frame.terms.amount, taxAmount: frame.terms.taxAmount, totalAmount: frame.terms.totalAmount, dueDate: frame.terms.dueDate, orderId: frame.terms.orderId, currency: default<Bytes<32>>, itemsHash: frame.terms.itemsHash, memoHash: frame.terms.memoHash, lineItemsSum: frame.terms.lineItemsSum, expectedTotal: frame.terms.expectedTotal, taxRateBps: frame.terms.taxRateBps, isJct: frame.terms.isJct, taxGroups: frame.terms.taxGroups, jctNumber: frame.terms.jctNumber, sellerPayout: frame.terms.sellerPayout, buyerPayout: frame.terms.buyerPayout } }, nonce);' },

  // ---- payInvoiceShielded
  { name: 'pay: let anyone pay',
    find: '  assert(disclose(callerKey()) == parties.buyerKey, "inkan: caller is not the buyer");\n', replace: '' },
  { name: 'pay: let a paid invoice be paid again',
    find: '  assert(invoiceStatus.lookup(id) == InvoiceStatus.pending, "inkan: invoice is not open for payment");\n', replace: '' },
  { name: 'pay: accept an unknown invoice',
    find: '  assert(invoiceStatus.member(id), "inkan: unknown invoice");\n  assert(invoiceStatus.lookup(id) == InvoiceStatus.pending, "inkan: invoice is not open for payment");',
    replace: '  assert(invoiceStatus.lookup(id) == InvoiceStatus.pending, "inkan: invoice is not open for payment");' },
  { name: 'pay: believe whatever terms the payer claims',
    find: '  assert(computeInvoiceHash(frame, nonce) == invoiceRegistry.lookup(id),\n         "inkan: terms do not open the recorded commitment");\n', replace: '' },
  { name: 'pay: accept a zero-total invoice',
    // Not a hole in the tests. `createInvoice` refuses a zero amount and requires
    // total = amount + tax, so no invoice on the ledger has a zero total, and a
    // payer cannot claim one without failing the commitment check first.
    equivalent: 'unreachable: no invoice with a zero total can be created, and the terms must open the commitment',
    find: '  assert(terms.totalAmount > 0, "inkan: nothing to pay");\n', replace: '' },
  { name: 'pay: accept the wrong amount',
    find: '  assert(coin.value == terms.totalAmount, "inkan: payment does not equal the invoice total");\n', replace: '' },
  { name: 'pay: accept the wrong token',
    find: '  assert(coin.color == terms.currency, "inkan: payment is not in the invoice\'s token");\n', replace: '' },
  { name: 'pay: accept any recipient',
    find: '  assert(disclose(sellerPayout).bytes == terms.sellerPayout,\n         "inkan: payment is not addressed to the seller on this invoice");\n', replace: '' },
  { name: 'pay: accept payment after the due date',
    find: '  assert(at <= terms.dueDate, "inkan: invoice is past its due date");\n', replace: '' },
  { name: 'pay: keep the coin instead of forwarding it',
    find: '  sendImmediateShielded(\n    disclose(coin),\n    left<ZswapCoinPublicKey, ContractAddress>(disclose(sellerPayout)),\n    disclose(coin.value)\n  );\n', replace: '' },
  { name: 'pay: forget the settlement anchor',
    find: '  paymentCommitments.insert(\n    disclose(computePaymentAnchor(id, terms.totalAmount, settlementSalt())),\n    id\n  );\n', replace: '' },
  { name: 'pay: leave the invoice open after paying',
    find: '  invoiceStatus.insert(id, InvoiceStatus.paid);', replace: '' },
  { name: 'pay: stop counting paid invoices',
    find: '  invoicesPaid.increment(1);\n', replace: '' },

  // ---- the seller check shared by cancel, grant and revoke
  { name: 'seller: let anyone act as the seller',
    find: '  assert(disclose(callerKey()) == parties.sellerKey, "inkan: caller is not the seller");\n  return parties;',
    replace: '  return parties;' },
  { name: 'seller: accept an unknown invoice',
    find: 'circuit assertSeller(id: Bytes<32>): Parties {\n  assert(invoiceStatus.member(id), "inkan: unknown invoice");\n',
    replace: 'circuit assertSeller(id: Bytes<32>): Parties {\n' },

  // ---- cancelInvoice
  { name: 'cancel: let a paid invoice be cancelled',
    find: '  assert(invoiceStatus.lookup(id) == InvoiceStatus.pending, "inkan: only a pending invoice can be cancelled");\n', replace: '' },
  { name: 'cancel: stop counting cancellations',
    find: '  invoicesCancelled.increment(1);\n', replace: '' },

  // ---- setAuditAuthorization
  { name: 'audit: allow an authorization that discloses nothing',
    find: '  assert(anyScope(disclose(scopes)), "inkan: authorization must disclose at least one field");\n', replace: '' },
  { name: 'audit: forget the last scope slot in the any-scope check',
    find: ' || s[9] || s[10];', replace: ' || s[9];' },
  { name: 'audit: allow a zero audit key hash',
    find: '  assert(keyHash != default<Bytes<32>>, "inkan: audit key hash must be set");\n', replace: '' },
  { name: 'audit: allow an expiry already in the past',
    find: '  assert(blockTimeLt(disclose(expiresAt)), "inkan: authorization must expire in the future");\n', replace: '' },
  { name: 'audit: skip the bound on the claimed time',
    find: '  assertNearBlockTime(disclose(currentTime));\n\n  auditAuthorization.insert(', replace: '\n  auditAuthorization.insert(' },
  { name: 'audit: key every grant by the invoice alone, so a second auditor overwrites the first',
    find: '  auditAuthorization.insert(disclose(deriveAuditGrantKey(id, keyHash)), AuditAuthorization {',
    replace: '  auditAuthorization.insert(id, AuditAuthorization {' },
  { name: 'audit: forget to record the authorization',
    find: '  auditAuthorization.insert(disclose(deriveAuditGrantKey(id, keyHash)), AuditAuthorization {\n    invoiceId: id,\n    auditKeyHash: keyHash,\n    scopes: disclose(scopes),\n    expiresAt: disclose(expiresAt),\n    issuer: parties.sellerKey\n  });\n',
    replace: '' },

  // ---- revokeAuditAuthorization
  { name: 'revoke: allow revoking a grant that does not exist',
    find: '  assert(auditAuthorization.member(grant), "inkan: no such authorization");\n', replace: '' },
  { name: 'revoke: forget to remove the grant',
    find: '  auditAuthorization.remove(grant);\n', replace: '' },

  // ---- time
  { name: 'time: let a caller claim a time in the future',
    find: '  assert(blockTimeGte(t), "inkan: timestamp is in the future");\n', replace: '' },
  { name: 'time: drop the bound on how stale a claim may be',
    find: '  assert(!blockTimeGt((t + TIMESTAMP_WINDOW()) as Uint<64>),\n         "inkan: timestamp is too far in the past");\n', replace: '' },
  { name: 'time: widen the window to a year',
    find: 'export circuit TIMESTAMP_WINDOW(): Uint<64> { return 3600; }', replace: 'export circuit TIMESTAMP_WINDOW(): Uint<64> { return 31536000; }' },

  // ---- identity, deployment and the witness boundary
  { name: 'identity: derive a party key without the deployment salt',
    find: 'return persistentHash<Vector<3, Bytes<32>>>([tagParty(), salt, secret]);',
    replace: 'return persistentHash<Vector<3, Bytes<32>>>([tagParty(), default<Bytes<32>>, secret]);' },
  { name: 'deploy: accept a zero instance salt',
    find: '  assert(disclose(salt) != default<Bytes<32>>, "inkan: instance salt must be non-zero");\n', replace: '' },
  { name: 'witness: accept an all-zero secret', file: WITNESSES,
    find: 'if (isZero(bytes)) {', replace: 'if (false) {' },

  // ---- tJPY
  { name: 'tjpy: allow a zero mint', file: YEN,
    find: '  assert(value > 0, "tjpy: amount must be positive");\n', replace: '' },
  { name: 'tjpy: drop the per-call cap', file: YEN,
    find: '  assert(value <= MINT_CAP(), "tjpy: amount exceeds the per-call cap");\n', replace: '' },
  { name: 'tjpy: stop counting supply', file: YEN,
    find: '  supply = (supply + value) as Uint<128>;\n', replace: '' },
];

const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', shell: false, ...opts });

if (process.platform === 'win32') {
  console.error('Run this inside WSL or on Linux: the Compact toolchain does not run on Windows.');
  process.exit(2);
}

// Every assert must be removed by some mutant. A rule with no mutant is a rule
// nobody has shown a test for.
const uncovered = [];
for (const file of [CONTRACT, YEN]) {
  const source = readFileSync(file, 'utf8');
  const mine = MUTANTS.filter((m) => (m.file ?? CONTRACT) === file);
  for (const match of source.matchAll(/assert\([\s\S]*?\);/g)) {
    const text = match[0];
    if (!mine.some((m) => m.find.includes(text) || text.includes(m.find.trim()))) uncovered.push(`${file.split('/').pop()}: ${text.replace(/\s+/g, ' ')}`);
  }
}
if (uncovered.length > 0) {
  console.error('HARNESS ERROR: these asserts have no mutant:');
  for (const u of uncovered) console.error(`  ${u}`);
  process.exit(2);
}

const compile = (file) => {
  const out = BUILD_DIR[file];
  const r = run('bash', ['-lc', `cd ${root} && compact compile --skip-zk src/${file.split('/').pop()} ${out} 2>&1 | tail -5`]);
  return { ok: r.status === 0 && !/Exception|error/i.test(r.stdout), out: r.stdout };
};

// A mutant can make a test spin instead of fail, so a run is given a deadline. A
// run that exceeds it counts as caught but is reported as a timeout, because a
// hang is not the same evidence as an assertion going red. `--bail=1` stops at the
// first failure: one red test is the verdict, and it keeps memory flat.
const TEST_TIMEOUT_MS = 300_000;
const tests = () =>
  run('npx', ['vitest', 'run', '--bail=1', '--reporter=dot'], { cwd: root, timeout: TEST_TIMEOUT_MS, killSignal: 'SIGKILL' });

// A run killed part-way leaves a deliberately broken file behind and its backup
// beside it. Restoring any such backup first matters more than it looks: without
// it the next run would take the broken file as the original, and every pattern
// it then failed to find would read as a harness error.
for (const file of [CONTRACT, YEN, WITNESSES]) {
  const leftover = `${file}.mutation-backup`;
  try {
    copyFileSync(leftover, file);
    rmSync(leftover);
    console.log(`recovered ${file} from an interrupted run`);
  } catch {
    /* no leftover */
  }
}

const only = process.argv[2];
const backups = new Map();
const backup = (file) => {
  if (!backups.has(file)) {
    const copy = `${file}.mutation-backup`;
    copyFileSync(file, copy);
    backups.set(file, copy);
  }
};
const restoreAll = () => {
  for (const [file, copy] of backups) {
    copyFileSync(copy, file);
    rmSync(copy);
  }
  backups.clear();
};
process.on('exit', restoreAll);
process.on('SIGINT', () => process.exit(130));

const startedAt = new Date().toISOString();
const results = [];
const list = only ? MUTANTS.filter((m) => m.name.includes(only)) : MUTANTS;
for (const m of list) {
  const file = m.file ?? CONTRACT;
  backup(file);
  const original = readFileSync(backups.get(file), 'utf8');
  const count = original.split(m.find).length - 1;
  if (count !== 1) {
    console.error(`HARNESS ERROR: "${m.name}" pattern matched ${count} times (need exactly 1)`);
    process.exit(2);
  }
  writeFileSync(file, original.replace(m.find, () => m.replace));

  let verdict;
  if (file in BUILD_DIR) {
    const c = compile(file);
    if (!c.ok) { verdict = 'DID NOT COMPILE'; console.error(c.out); }
  }
  if (!verdict) {
    const t = tests();
    verdict = t.error?.code === 'ETIMEDOUT' ? 'timeout' : t.status === 0 ? 'SURVIVED' : 'killed';
    if (verdict === 'SURVIVED' && m.equivalent) verdict = 'equivalent';
  }
  copyFileSync(backups.get(file), file);
  if (file in BUILD_DIR) compile(file);
  results.push({ name: m.name, file: file.split('/').pop(), verdict });
  console.log(`${verdict.padEnd(16)} ${m.name}`);
}

// Leave the builds matching the real source.
restoreAll();
for (const file of [CONTRACT, YEN]) {
  const final = compile(file);
  if (!final.ok) { console.error(`final recompile of ${file} failed\n${final.out}`); process.exit(3); }
}

const survived = results.filter((r) => !['killed', 'timeout', 'equivalent'].includes(r.verdict));
const timeouts = results.filter((r) => r.verdict === 'timeout');
const equivalents = results.filter((r) => r.verdict === 'equivalent');
const caught = results.length - survived.length - equivalents.length;
const summary =
  `${caught} of ${results.length - equivalents.length} mutants caught` +
  (timeouts.length > 0 ? ` (${timeouts.length} by timeout)` : '') +
  (equivalents.length > 0 ? `; ${equivalents.length} equivalent, not counted` : '');
console.log(`\n${summary}`);
for (const q of equivalents) {
  const why = MUTANTS.find((x) => x.name === q.name)?.equivalent;
  console.log(`  equivalent: ${q.name} -- ${why}`);
}

if (!only) {
  const toolchain = run('bash', ['-lc', 'compact compile --version']).stdout.trim();
  writeFileSync(
    resolve(root, 'mutation-report.json'),
    `${JSON.stringify(
      {
        startedAt,
        finishedAt: new Date().toISOString(),
        toolchain,
        summary,
        caught,
        counted: results.length - equivalents.length,
        equivalent: equivalents.map((q) => ({ name: q.name, why: MUTANTS.find((x) => x.name === q.name)?.equivalent })),
        results,
      },
      null,
      2,
    )}\n`,
  );
}

if (survived.length > 0) {
  console.log('Not killed:');
  for (const s of survived) console.log(`  ${s.verdict}: ${s.name}`);
  process.exit(1);
}

'use client';

// Create an invoice on Midnight.
//
// SPDX-License-Identifier: Apache-2.0
//
// The figures typed here become witness data. The transaction carries only
// commitments to them; the share link at the end carries the opening to the
// buyer's browser in the URL fragment, which no server receives.

import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ExternalLink, Loader2, Send } from 'lucide-react';

import { AccountPanel, CopyValue } from '@/components/midnight/account-panel';
import { loadInkan, useMidnight } from '@/components/midnight/midnight-provider';
import { explorerTxUrl } from '@/lib/midnight/config';
import { describeWalletError } from '@/lib/midnight/wallet';
import {
  REDUCED_RATE_BPS,
  STANDARD_RATE_BPS,
  encodeForLink,
  formatYen,
  parseRegistrationNumber,
  parseYen,
  taxOn,
  textDigest,
  type Rounding,
} from '@/lib/midnight/units';

type Done = { invoiceId: string; txHash: string; link: string };

const todayPlus = (days: number) => {
  const d = new Date(Date.now() + days * 86_400_000);
  return d.toISOString().slice(0, 10);
};

export default function CreateInvoicePage() {
  const t = useTranslations('midnight.create');
  const locale = useLocale();
  const { session, phase, refresh } = useMidnight();

  const [buyer, setBuyer] = useState('');
  const [qualified, setQualified] = useState(true);
  const [netStandard, setNetStandard] = useState('');
  const [netReduced, setNetReduced] = useState('');
  const [plainAmount, setPlainAmount] = useState('');
  const [plainRate, setPlainRate] = useState<'1000' | '800' | '0'>('1000');
  const [rounding, setRounding] = useState<Rounding>('down');
  const [regNumber, setRegNumber] = useState('');
  const [due, setDue] = useState(todayPlus(30));
  const [description, setDescription] = useState('');
  const [memo, setMemo] = useState('');
  const [orderRef, setOrderRef] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);

  // Every figure is derived here, once, so what is shown is exactly what is sent.
  const figures = useMemo(() => {
    if (qualified) {
      const a = netStandard.trim() === '' ? 0n : parseYen(netStandard);
      const b = netReduced.trim() === '' ? 0n : parseYen(netReduced);
      if (a === null || b === null) return { ok: false as const, error: 'amountFormat' as const };
      if (a === 0n && b === 0n) return { ok: false as const, error: 'amountZero' as const };
      const taxA = taxOn(a, STANDARD_RATE_BPS, rounding);
      const taxB = taxOn(b, REDUCED_RATE_BPS, rounding);
      const amount = a + b;
      const tax = taxA + taxB;
      return { ok: true as const, amount, tax, total: amount + tax, groups: { a, b, taxA, taxB } };
    }
    const amount = parseYen(plainAmount);
    if (amount === null) return { ok: false as const, error: 'amountFormat' as const };
    if (amount === 0n) return { ok: false as const, error: 'amountZero' as const };
    const tax = taxOn(amount, BigInt(plainRate), rounding);
    return { ok: true as const, amount, tax, total: amount + tax, groups: null };
  }, [qualified, netStandard, netReduced, plainAmount, plainRate, rounding]);

  const registration = parseRegistrationNumber(regNumber);
  const buyerValid = /^[0-9a-f]{64}$/i.test(buyer.trim());
  const dueSeconds = BigInt(Math.floor(new Date(`${due}T23:59:59`).getTime() / 1000));
  const canSubmit =
    phase === 'ready' && buyerValid && figures.ok && (!qualified || registration !== null) && !busy;

  const submit = async () => {
    if (!session || !figures.ok) return;
    setBusy(true);
    setError(null);
    try {
      const inkan = await loadInkan();
      const notes = { description, memo, orderRef };
      const g = figures.groups;
      const draft = {
        amount: figures.amount,
        taxAmount: figures.tax,
        totalAmount: figures.total,
        dueDate: dueSeconds,
        orderId: await textDigest(orderRef),
        currency: inkan.invoiceToken(),
        itemsHash: await textDigest(description),
        memoHash: await textDigest(memo),
        lineItemsSum: figures.amount,
        expectedTotal: figures.total,
        // R1 compares the whole tax with one rate. A mixed-rate invoice has no
        // single rate, so it records R1 as false, which is what it is.
        taxRateBps: g ? (g.b === 0n ? STANDARD_RATE_BPS : g.a === 0n ? REDUCED_RATE_BPS : 0n) : BigInt(plainRate),
        isJct: qualified,
        taxGroups: g
          ? {
              groupA: g.a === 0n ? { rateBps: 0n, netSum: 0n, taxSum: 0n } : { rateBps: STANDARD_RATE_BPS, netSum: g.a, taxSum: g.taxA },
              groupB: g.b === 0n ? { rateBps: 0n, netSum: 0n, taxSum: 0n } : { rateBps: REDUCED_RATE_BPS, netSum: g.b, taxSum: g.taxB },
            }
          : { groupA: { rateBps: 0n, netSum: 0n, taxSum: 0n }, groupB: { rateBps: 0n, netSum: 0n, taxSum: 0n } },
        jctNumber: qualified && registration !== null ? registration : 0n,
      };
      const { invoiceId, tx, entry } = await inkan.createInvoice(session, buyer.trim().toLowerCase(), draft, notes);
      const fragment = encodeForLink({ terms: entry.terms, nonce: entry.nonce, notes });
      setDone({
        invoiceId,
        txHash: tx.txHash,
        link: `${window.location.origin}/${locale}/invoices/${invoiceId}#o=${fragment}`,
      });
      refresh();
    } catch (e) {
      setError(describeWalletError(e));
    } finally {
      setBusy(false);
    }
  };

  if (phase !== 'ready') {
    return (
      <div className="mx-auto max-w-2xl space-y-4">
        <p className="text-sm text-primary-600">{t('needAccount')}</p>
        <AccountPanel />
      </div>
    );
  }

  if (done) {
    return (
      <div className="mx-auto max-w-2xl space-y-4">
        <section className="surface-card p-6">
          <h2 className="text-lg font-semibold text-primary-900">{t('doneTitle')}</h2>
          <p className="mt-1 text-sm text-primary-600">{t('doneBody')}</p>
          <div className="mt-5 space-y-4">
            <div>
              <p className="mb-1 text-sm font-medium text-primary-800">{t('shareLink')}</p>
              <CopyValue value={done.link} label={t('shareLink')} />
              <p className="mt-1 text-xs text-primary-500">{t('shareLinkHelp')}</p>
            </div>
            <div>
              <p className="mb-1 text-sm font-medium text-primary-800">{t('invoiceId')}</p>
              <CopyValue value={done.invoiceId} label={t('invoiceId')} />
            </div>
            <a className="inline-flex items-center gap-1 text-sm font-medium text-accent-600 underline" href={explorerTxUrl(done.txHash)} target="_blank" rel="noreferrer">
              {t('viewTx')} <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        </section>
      </div>
    );
  }

  const row = 'grid gap-2 sm:grid-cols-[12rem_minmax(0,1fr)] sm:items-center';
  const label = 'text-sm font-medium text-primary-800';

  return (
    <form
      className="mx-auto max-w-3xl space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <section className="surface-card space-y-5 p-6">
        <div className={row}>
          <label className={label} htmlFor="buyer">{t('buyer')}</label>
          <div>
            <input id="buyer" className="input-field w-full font-mono text-xs" value={buyer} onChange={(e) => setBuyer(e.target.value)} placeholder="64 hex characters" spellCheck={false} />
            <p className="mt-1 text-xs text-primary-500">{t('buyerHelp')}</p>
            {buyer.trim() !== '' && !buyerValid && <p className="mt-1 text-xs text-red-700">{t('buyerInvalid')}</p>}
          </div>
        </div>

        <fieldset className={row}>
          <legend className={label}>{t('kind')}</legend>
          <div className="flex flex-wrap gap-4 text-sm text-primary-800">
            <label className="inline-flex items-center gap-2">
              <input type="radio" name="kind" checked={qualified} onChange={() => setQualified(true)} /> {t('kindQualified')}
            </label>
            <label className="inline-flex items-center gap-2">
              <input type="radio" name="kind" checked={!qualified} onChange={() => setQualified(false)} /> {t('kindPlain')}
            </label>
          </div>
        </fieldset>

        {qualified ? (
          <>
            <div className={row}>
              <label className={label} htmlFor="reg">{t('registration')}</label>
              <div>
                <input id="reg" className="input-field w-full font-mono" value={regNumber} onChange={(e) => setRegNumber(e.target.value)} placeholder="T1234567890123" />
                <p className="mt-1 text-xs text-primary-500">{t('registrationHelp')}</p>
              </div>
            </div>
            <div className={row}>
              <label className={label} htmlFor="net10">{t('netStandard')}</label>
              <input id="net10" inputMode="numeric" className="input-field w-full tabular-nums" value={netStandard} onChange={(e) => setNetStandard(e.target.value)} placeholder="0" />
            </div>
            <div className={row}>
              <label className={label} htmlFor="net8">{t('netReduced')}</label>
              <input id="net8" inputMode="numeric" className="input-field w-full tabular-nums" value={netReduced} onChange={(e) => setNetReduced(e.target.value)} placeholder="0" />
            </div>
            <div className={row}>
              <label className={label} htmlFor="rounding">{t('rounding')}</label>
              <div>
                <select id="rounding" className="input-field w-full" value={rounding} onChange={(e) => setRounding(e.target.value as Rounding)}>
                  <option value="down">{t('roundDown')}</option>
                  <option value="up">{t('roundUp')}</option>
                  <option value="nearest">{t('roundNearest')}</option>
                </select>
                <p className="mt-1 text-xs text-primary-500">{t('roundingHelp')}</p>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className={row}>
              <label className={label} htmlFor="amount">{t('amount')}</label>
              <input id="amount" inputMode="numeric" className="input-field w-full tabular-nums" value={plainAmount} onChange={(e) => setPlainAmount(e.target.value)} placeholder="0" />
            </div>
            <div className={row}>
              <label className={label} htmlFor="rate">{t('rate')}</label>
              <select id="rate" className="input-field w-full" value={plainRate} onChange={(e) => setPlainRate(e.target.value as typeof plainRate)}>
                <option value="1000">10%</option>
                <option value="800">8%</option>
                <option value="0">0%</option>
              </select>
            </div>
          </>
        )}

        <div className={row}>
          <label className={label} htmlFor="due">{t('due')}</label>
          <input id="due" type="date" className="input-field w-full" value={due} min={todayPlus(0)} onChange={(e) => setDue(e.target.value)} />
        </div>
        <div className={row}>
          <label className={label} htmlFor="desc">{t('description')}</label>
          <input id="desc" className="input-field w-full" value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className={row}>
          <label className={label} htmlFor="order">{t('orderRef')}</label>
          <input id="order" className="input-field w-full" value={orderRef} onChange={(e) => setOrderRef(e.target.value)} />
        </div>
        <div className={row}>
          <label className={label} htmlFor="memo">{t('memo')}</label>
          <input id="memo" className="input-field w-full" value={memo} onChange={(e) => setMemo(e.target.value)} />
        </div>
        <p className="text-xs text-primary-500">{t('textsHelp')}</p>
      </section>

      <section className="surface-card-muted p-6">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-primary-600">{t('summary')}</h2>
        {!figures.ok ? (
          <p className="mt-3 text-sm text-primary-600">{t(figures.error)}</p>
        ) : (
          <dl className="mt-3 grid grid-cols-2 gap-y-2 text-sm">
            {figures.groups && figures.groups.a > 0n && (
              <>
                <dt className="text-primary-600">{t('groupLine', { rate: '10%', net: formatYen(figures.groups.a) })}</dt>
                <dd className="text-right tabular-nums text-primary-900">{formatYen(figures.groups.taxA)}</dd>
              </>
            )}
            {figures.groups && figures.groups.b > 0n && (
              <>
                <dt className="text-primary-600">{t('groupLine', { rate: '8%', net: formatYen(figures.groups.b) })}</dt>
                <dd className="text-right tabular-nums text-primary-900">{formatYen(figures.groups.taxB)}</dd>
              </>
            )}
            <dt className="text-primary-600">{t('net')}</dt>
            <dd className="text-right tabular-nums text-primary-900">{formatYen(figures.amount)}</dd>
            <dt className="text-primary-600">{t('tax')}</dt>
            <dd className="text-right tabular-nums text-primary-900">{formatYen(figures.tax)}</dd>
            <dt className="font-semibold text-primary-900">{t('total')}</dt>
            <dd className="text-right font-semibold tabular-nums text-primary-900">¥{formatYen(figures.total)} <span className="text-xs font-normal text-primary-500">tJPY</span></dd>
          </dl>
        )}
        <p className="mt-4 text-xs text-primary-500">{t('privacyNote')}</p>
      </section>

      {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}

      <div className="flex items-center gap-3">
        <button type="submit" className="btn-primary gap-2" disabled={!canSubmit}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          {busy ? t('submitting') : t('submit')}
        </button>
        {busy && <p className="text-xs text-primary-500">{t('submittingHelp')}</p>}
      </div>
    </form>
  );
}

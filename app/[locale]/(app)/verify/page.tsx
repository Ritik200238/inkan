'use client';

// The verify page: for an auditor, or anyone, with no wallet.
//
// SPDX-License-Identifier: Apache-2.0
//
// It reads the ledger through the public indexer and recomputes every check in
// this browser with the contract's own pure circuits. Nothing here trusts the
// seller: a disclosure package passes only if each field recomputes to the
// commitment the chain has held since the invoice was created, the seller's
// on-chain authorisation covers it, and the auditor holds the key the
// authorisation names.

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { CheckCircle2, KeyRound, Loader2, Search, XCircle } from 'lucide-react';

import { CopyValue } from '@/components/midnight/account-panel';
import { StatusPill } from '@/components/midnight/invoice-book';
import { loadInkan } from '@/components/midnight/midnight-provider';
import { describeWalletError } from '@/lib/midnight/wallet';
import { formatYen } from '@/lib/midnight/units';
import type { PublicInvoice } from '@/lib/midnight/inkan';
import type { DisclosurePackage, FieldCheck } from '@inkan/contract/disclosure';

const NUMBER_FIELDS = new Set(['amount', 'taxAmount']);

/** A disclosed value as a person reads it. */
const readable = (field: string, value: string, tf: (k: string) => string): string => {
  if (NUMBER_FIELDS.has(field)) return `¥${formatYen(BigInt(value))}`;
  if (field === 'dueDate') return new Date(Number(value) * 1000).toLocaleDateString();
  if (field === 'jctNumber') return `T${value.padStart(13, '0')}`;
  if (field === 'taxGroups') {
    return value
      .split(',')
      .map((slot) => slot.split(':'))
      .filter(([rate]) => rate !== '0')
      .map(([rate, net, tax]) => `${Number(rate) / 100}%: ${tf('net')} ¥${formatYen(BigInt(net!))}, ${tf('tax')} ¥${formatYen(BigInt(tax!))}`)
      .join(' / ');
  }
  return value;
};

type Verdict = {
  invoice: PublicInvoice;
  checks: FieldCheck[];
  keyMatches: boolean | null;
  expired: boolean;
  hashMatchesChain: boolean;
};

export default function VerifyPage() {
  const t = useTranslations('midnight.verify');
  const tf = useTranslations('midnight.fields');

  const [lookupId, setLookupId] = useState('');
  const [found, setFound] = useState<PublicInvoice | null | undefined>(undefined);
  const [lookupBusy, setLookupBusy] = useState(false);

  const [myKey, setMyKey] = useState<{ key: string; hash: string } | null>(null);

  const [pkgText, setPkgText] = useState('');
  const [auditorKey, setAuditorKey] = useState('');
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lookup = async () => {
    setLookupBusy(true);
    setError(null);
    try {
      const inkan = await loadInkan();
      setFound(await inkan.readInvoice(lookupId.trim().toLowerCase()));
    } catch (e) {
      setError(describeWalletError(e));
    } finally {
      setLookupBusy(false);
    }
  };

  const makeKey = async () => {
    const { auditKeyHash } = await import('@inkan/contract/disclosure');
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(32));
    const key = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    setMyKey({ key, hash: await auditKeyHash(bytes) });
    setAuditorKey(key);
  };

  const verify = async () => {
    setVerifyBusy(true);
    setError(null);
    setVerdict(null);
    try {
      const pkg = JSON.parse(pkgText) as DisclosurePackage;
      if (pkg.format !== 'inkan-disclosure/2') throw new Error(t('badFormat'));
      const inkan = await loadInkan();
      const { verifyDisclosure, auditKeyHash } = await import('@inkan/contract/disclosure');
      const invoice = await inkan.readInvoice(pkg.invoiceId.toLowerCase());
      if (invoice === null) throw new Error(t('noInvoice'));
      // The grant is looked up under the key hash the package names. A package
      // naming someone else's hash finds their grant, so the key check below is
      // what ties the package to the person holding it.
      const grant = /^[0-9a-f]{64}$/i.test(pkg.auditKeyHash) ? await inkan.readGrant(invoice.invoiceId, pkg.auditKeyHash.toLowerCase()) : undefined;
      const checks = verifyDisclosure(pkg, inkan.onChainOf(invoice), grant?.scopes);
      const chainHash = grant ? Array.from(grant.auditKeyHash, (b) => b.toString(16).padStart(2, '0')).join('') : '';
      let keyMatches: boolean | null = null;
      if (auditorKey.trim() !== '') {
        const bytes = Uint8Array.from(auditorKey.trim().match(/../g) ?? [], (b) => Number.parseInt(b, 16));
        keyMatches = (await auditKeyHash(bytes)) === chainHash;
      }
      setVerdict({
        invoice,
        checks,
        keyMatches,
        expired: grant ? Number(grant.expiresAt) * 1000 < Date.now() : true,
        hashMatchesChain: chainHash !== '' && chainHash === pkg.auditKeyHash.toLowerCase(),
      });
    } catch (e) {
      setError(e instanceof SyntaxError ? t('badJson') : describeWalletError(e));
    } finally {
      setVerifyBusy(false);
    }
  };

  const allGood =
    verdict !== null &&
    verdict.checks.length > 0 &&
    verdict.checks.every((c) => c.matches && c.authorised) &&
    verdict.hashMatchesChain &&
    !verdict.expired &&
    verdict.keyMatches !== false;

  const Mark = ({ ok }: { ok: boolean }) =>
    ok ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : <XCircle className="h-4 w-4 text-red-600" />;

  return (
    <div className="space-y-6">
      <section className="surface-card p-6">
        <h2 className="text-lg font-semibold text-primary-900">{t('lookupTitle')}</h2>
        <p className="mt-1 text-sm text-primary-600">{t('lookupBody')}</p>
        <form
          className="mt-4 flex flex-col gap-3 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            void lookup();
          }}
        >
          <input className="input-field flex-1 font-mono text-xs" value={lookupId} onChange={(e) => setLookupId(e.target.value)} placeholder={t('lookupPlaceholder')} spellCheck={false} />
          <button type="submit" className="btn-primary gap-2" disabled={lookupBusy || !/^[0-9a-f]{64}$/i.test(lookupId.trim())}>
            {lookupBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} {t('lookup')}
          </button>
        </form>
        {found === null && <p className="mt-3 text-sm text-primary-600">{t('noInvoice')}</p>}
        {found && (
          <dl className="mt-4 grid gap-2 text-xs sm:grid-cols-[10rem_minmax(0,1fr)]">
            <dt className="text-primary-500">{t('status')}</dt>
            <dd><StatusPill status={found.status} /></dd>
            <dt className="text-primary-500">{t('seller')}</dt>
            <dd className="truncate font-mono">{found.sellerKey}</dd>
            <dt className="text-primary-500">{t('buyer')}</dt>
            <dd className="truncate font-mono">{found.buyerKey}</dd>
            <dt className="text-primary-500">{t('commitment')}</dt>
            <dd className="truncate font-mono">{found.commitmentRoot}</dd>
            <dt className="text-primary-500">{t('notPublic')}</dt>
            <dd className="text-primary-700">{t('notPublicList')}</dd>
          </dl>
        )}
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="surface-card p-6">
          <div className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-accent-600" />
            <h2 className="text-lg font-semibold text-primary-900">{t('keyTitle')}</h2>
          </div>
          <p className="mt-1 text-sm text-primary-600">{t('keyBody')}</p>
          <button type="button" className="btn-secondary mt-4" onClick={() => void makeKey()}>{t('makeKey')}</button>
          {myKey && (
            <div className="mt-4 space-y-3">
              <div>
                <p className="mb-1 text-sm font-medium text-primary-800">{t('keyHash')}</p>
                <CopyValue value={myKey.hash} label={t('keyHash')} />
                <p className="mt-1 text-xs text-primary-500">{t('keyHashHelp')}</p>
              </div>
              <div>
                <p className="mb-1 text-sm font-medium text-primary-800">{t('keySecret')}</p>
                <CopyValue value={myKey.key} label={t('keySecret')} />
                <p className="mt-1 text-xs text-primary-500">{t('keySecretHelp')}</p>
              </div>
            </div>
          )}
        </section>

        <section className="surface-card p-6">
          <h2 className="text-lg font-semibold text-primary-900">{t('pkgTitle')}</h2>
          <p className="mt-1 text-sm text-primary-600">{t('pkgBody')}</p>
          <textarea className="input-field mt-4 h-40 w-full font-mono text-xs" value={pkgText} onChange={(e) => setPkgText(e.target.value)} placeholder='{ "format": "inkan-disclosure/1", … }' spellCheck={false} />
          <label className="mt-3 block text-sm font-medium text-primary-800" htmlFor="akey">{t('yourKey')}</label>
          <input id="akey" className="input-field w-full font-mono text-xs" value={auditorKey} onChange={(e) => setAuditorKey(e.target.value)} spellCheck={false} />
          <button type="button" className="btn-primary mt-4 gap-2" disabled={verifyBusy || pkgText.trim() === ''} onClick={() => void verify()}>
            {verifyBusy && <Loader2 className="h-4 w-4 animate-spin" />} {t('verify')}
          </button>
        </section>
      </div>

      {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}

      {verdict && (
        <section className={`surface-card p-6 ${allGood ? 'ring-1 ring-emerald-200' : 'ring-1 ring-red-200'}`}>
          <h2 className="text-lg font-semibold text-primary-900">{allGood ? t('verdictPass') : t('verdictFail')}</h2>
          <ul className="mt-4 space-y-2 text-sm">
            <li className="flex items-center gap-2"><Mark ok={verdict.hashMatchesChain} /> {t('checkAuthorised')}</li>
            <li className="flex items-center gap-2"><Mark ok={!verdict.expired} /> {t('checkExpiry')}</li>
            {verdict.keyMatches !== null && <li className="flex items-center gap-2"><Mark ok={verdict.keyMatches} /> {t('checkKey')}</li>}
          </ul>
          <table className="mt-5 w-full text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-primary-500">
              <tr>
                <th className="py-2 font-medium">{t('colField')}</th>
                <th className="py-2 font-medium">{t('colValue')}</th>
                <th className="py-2 font-medium">{t('colCommitment')}</th>
                <th className="py-2 font-medium">{t('colScope')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-primary-100">
              {verdict.checks.map((c) => (
                <tr key={c.field}>
                  <td className="py-2 text-primary-800">{tf(c.field)}</td>
                  <td className="max-w-[16rem] truncate py-2 font-mono text-xs">
                    {readable(c.field, c.value, (k) => tf(k as never))}
                  </td>
                  <td className="py-2"><Mark ok={c.matches} /></td>
                  <td className="py-2"><Mark ok={c.authorised} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

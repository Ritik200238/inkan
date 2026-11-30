'use client';

// One invoice: what the chain says about it, what this browser knows about it,
// and the actions the user's side of it allows.
//
// SPDX-License-Identifier: Apache-2.0
//
// A share link carries the invoice's opening in its fragment. Nothing in it is
// trusted until it has been checked against the commitment on the ledger, and
// that check needs no wallet: anyone holding the link can confirm it opens the
// invoice the chain recorded.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { CheckCircle2, Download, ExternalLink, Loader2, ShieldAlert, XCircle } from 'lucide-react';

import { AccountPanel } from '@/components/midnight/account-panel';
import { StatusPill } from '@/components/midnight/invoice-book';
import { loadInkan, useMidnight } from '@/components/midnight/midnight-provider';
import { explorerTxUrl } from '@/lib/midnight/config';
import { decodeFromLink, formatYen, textDigest } from '@/lib/midnight/units';
import { describeWalletError } from '@/lib/midnight/wallet';
import type { AuditGrantRecord, BookEntry, PublicInvoice, SharedOpening } from '@/lib/midnight/inkan';
import { DISCLOSABLE, type DisclosableField, type DisclosurePackage } from '@inkan/contract/disclosure';

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const PENDING = 0;

function Check({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2 text-sm">
      {ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />}
      <span className={ok ? 'text-primary-800' : 'text-red-800'}>{children}</span>
    </li>
  );
}

export default function InvoicePage() {
  const t = useTranslations('midnight.invoice');
  const tf = useTranslations('midnight.fields');
  const { id } = useParams<{ id: string }>();
  const invoiceId = (id ?? '').toLowerCase();
  const { session, phase, refresh, version } = useMidnight();

  const [onChain, setOnChain] = useState<PublicInvoice | null | undefined>(undefined);
  const [readError, setReadError] = useState<string | null>(null);
  const [shared, setShared] = useState<SharedOpening | null>(null);
  const [linkValid, setLinkValid] = useState<boolean | null>(null);
  const [notesValid, setNotesValid] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastTx, setLastTx] = useState<string | null>(null);
  const [pkg, setPkg] = useState<DisclosurePackage | null>(null);

  const [auditorHash, setAuditorHash] = useState('');
  const [auditFields, setAuditFields] = useState<DisclosableField[]>(['taxGroups', 'jctNumber']);
  const [auditDays, setAuditDays] = useState('30');

  const reload = useCallback(async () => {
    try {
      const inkan = await loadInkan();
      setOnChain(await inkan.readInvoice(invoiceId));
      setReadError(null);
    } catch (e) {
      setReadError(describeWalletError(e));
    }
  }, [invoiceId]);

  useEffect(() => {
    void reload();
  }, [reload, version]);

  // Read the opening from the fragment once, and never send it anywhere.
  useEffect(() => {
    const m = /(?:^#|&)o=([A-Za-z0-9_-]+)/.exec(window.location.hash);
    if (!m) return;
    try {
      setShared(decodeFromLink<SharedOpening>(m[1]!));
    } catch {
      setLinkValid(false);
    }
  }, []);

  // Check the shared opening against the chain, and each text against its digest.
  useEffect(() => {
    if (!shared || !onChain) return;
    void (async () => {
      const inkan = await loadInkan();
      setLinkValid(inkan.openingMatches(onChain, shared.terms, shared.nonce));
      if (shared.notes) {
        setNotesValid({
          description: hex(await textDigest(shared.notes.description)) === hex(shared.terms.itemsHash),
          memo: hex(await textDigest(shared.notes.memo)) === hex(shared.terms.memoHash),
          orderRef: hex(await textDigest(shared.notes.orderRef)) === hex(shared.terms.orderId),
        });
      }
    })();
  }, [shared, onChain]);

  // Once unlocked, keep a verified opening in this browser's encrypted book.
  useEffect(() => {
    if (!session || !shared || !onChain || linkValid !== true || session.state.book[invoiceId]) return;
    void (async () => {
      try {
        const inkan = await loadInkan();
        await inkan.importOpening(session, onChain, shared.terms, shared.nonce, shared.notes);
        refresh();
      } catch (e) {
        setActionError(describeWalletError(e));
      }
    })();
  }, [session, shared, onChain, linkValid, invoiceId, refresh]);

  const entry: BookEntry | undefined = session?.state.book[invoiceId];
  const terms = entry?.terms ?? (linkValid ? shared?.terms : undefined);
  const notes = entry?.notes ?? (linkValid ? shared?.notes : undefined);

  const run = async (name: string, action: () => Promise<{ txHash: string }>) => {
    setBusy(name);
    setActionError(null);
    try {
      const tx = await action();
      setLastTx(tx.txHash);
      refresh();
      await reload();
    } catch (e) {
      setActionError(describeWalletError(e));
    } finally {
      setBusy(null);
    }
  };

  const groups = useMemo(() => {
    if (!terms?.isJct) return [];
    const g = [];
    if (terms.taxGroups.groupA.rateBps > 0n) g.push({ rate: '10%', ...terms.taxGroups.groupA });
    if (terms.taxGroups.groupB.rateBps > 0n) g.push({ rate: '8%', ...terms.taxGroups.groupB });
    return g;
  }, [terms]);

  if (onChain === undefined && !readError) {
    return <Loader2 className="mx-auto mt-16 h-6 w-6 animate-spin text-primary-400" aria-label={t('loading')} />;
  }
  if (readError) {
    return <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{readError}</p>;
  }
  if (onChain === null) {
    return (
      <section className="surface-card p-6">
        <h2 className="text-lg font-semibold text-primary-900">{t('notFoundTitle')}</h2>
        <p className="mt-1 text-sm text-primary-600">{t('notFoundBody')}</p>
      </section>
    );
  }
  const chain = onChain!;
  const pending = chain.status === PENDING;

  return (
    <div className="space-y-6">
      <section className="surface-card p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-primary-900">{t('publicTitle')}</h2>
          <StatusPill status={chain.status} />
        </div>
        <p className="mt-1 text-sm text-primary-600">{t('publicBody')}</p>
        <dl className="mt-4 grid gap-3 text-xs sm:grid-cols-[10rem_minmax(0,1fr)]">
          <dt className="text-primary-500">{t('invoiceId')}</dt>
          <dd className="truncate font-mono text-primary-800">{chain.invoiceId}</dd>
          <dt className="text-primary-500">{t('seller')}</dt>
          <dd className="truncate font-mono text-primary-800">{chain.sellerKey}</dd>
          <dt className="text-primary-500">{t('buyer')}</dt>
          <dd className="truncate font-mono text-primary-800">{chain.buyerKey}</dd>
          <dt className="text-primary-500">{t('commitment')}</dt>
          <dd className="truncate font-mono text-primary-800">{chain.commitmentRoot}</dd>
        </dl>
      </section>

      {shared && (
        <section className="surface-card p-6">
          <h2 className="text-base font-semibold text-primary-900">{t('linkTitle')}</h2>
          <ul className="mt-3 space-y-2">
            {linkValid === null ? (
              <li className="text-sm text-primary-500">{t('checking')}</li>
            ) : (
              <Check ok={linkValid}>{linkValid ? t('linkMatches') : t('linkMismatch')}</Check>
            )}
            {linkValid &&
              Object.entries(notesValid).map(([k, ok]) => (
                <Check key={k} ok={ok}>{t(ok ? 'noteMatches' : 'noteMismatch', { field: t(`note_${k}`) })}</Check>
              ))}
          </ul>
        </section>
      )}

      {terms ? (
        <section className="surface-card p-6">
          <h2 className="text-lg font-semibold text-primary-900">{t('termsTitle')}</h2>
          <p className="mt-1 text-sm text-primary-600">{t('termsBody')}</p>
          <dl className="mt-4 grid grid-cols-2 gap-y-2 text-sm">
            {groups.map((g) => (
              <div key={g.rate} className="contents">
                <dt className="text-primary-600">{t('groupLine', { rate: g.rate, net: formatYen(g.netSum) })}</dt>
                <dd className="text-right tabular-nums">{formatYen(g.taxSum)}</dd>
              </div>
            ))}
            <dt className="text-primary-600">{t('net')}</dt>
            <dd className="text-right tabular-nums">{formatYen(terms.amount)}</dd>
            <dt className="text-primary-600">{t('tax')}</dt>
            <dd className="text-right tabular-nums">{formatYen(terms.taxAmount)}</dd>
            <dt className="font-semibold">{t('total')}</dt>
            <dd className="text-right font-semibold tabular-nums">{formatYen(terms.totalAmount)} tJPY</dd>
            <dt className="text-primary-600">{t('due')}</dt>
            <dd className="text-right">{new Date(Number(terms.dueDate) * 1000).toLocaleDateString()}</dd>
            {terms.isJct && (
              <>
                <dt className="text-primary-600">{t('registration')}</dt>
                <dd className="text-right font-mono">T{terms.jctNumber.toString().padStart(13, '0')}</dd>
              </>
            )}
            {notes?.description && (
              <>
                <dt className="text-primary-600">{t('note_description')}</dt>
                <dd className="text-right">{notes.description}</dd>
              </>
            )}
            {notes?.orderRef && (
              <>
                <dt className="text-primary-600">{t('note_orderRef')}</dt>
                <dd className="text-right">{notes.orderRef}</dd>
              </>
            )}
            {notes?.memo && (
              <>
                <dt className="text-primary-600">{t('note_memo')}</dt>
                <dd className="text-right">{notes.memo}</dd>
              </>
            )}
          </dl>
        </section>
      ) : (
        <section className="surface-card-muted p-6 text-sm text-primary-600">{t('noOpening')}</section>
      )}

      {phase !== 'ready' && (linkValid || entry) && <AccountPanel />}

      {entry && (
        <section className="surface-card space-y-5 p-6">
          <h2 className="text-lg font-semibold text-primary-900">{t('actionsTitle', { role: t(`role_${entry.role}`) })}</h2>

          {entry.role === 'buyer' && pending && (
            <div>
              <p className="text-sm text-primary-600">{t('payBody', { total: formatYen(entry.terms.totalAmount) })}</p>
              <button
                type="button"
                className="btn-primary mt-3 gap-2"
                disabled={busy !== null}
                onClick={async () => run('pay', async () => (await loadInkan()).payInvoice(session!, entry))}
              >
                {busy === 'pay' && <Loader2 className="h-4 w-4 animate-spin" />}
                {busy === 'pay' ? t('working') : t('pay', { total: formatYen(entry.terms.totalAmount) })}
              </button>
            </div>
          )}

          {entry.role === 'seller' && pending && (
            <div>
              <p className="text-sm text-primary-600">{t('cancelBody')}</p>
              <button
                type="button"
                className="btn-secondary mt-3 gap-2"
                disabled={busy !== null}
                onClick={async () => run('cancel', async () => (await loadInkan()).cancelInvoice(session!, entry))}
              >
                {busy === 'cancel' && <Loader2 className="h-4 w-4 animate-spin" />}
                {busy === 'cancel' ? t('working') : t('cancel')}
              </button>
            </div>
          )}

          {entry.role === 'seller' && (
            <form
              className="space-y-3 border-t border-primary-100 pt-5"
              onSubmit={(e) => {
                e.preventDefault();
                void run('audit', async () => {
                  const inkan = await loadInkan();
                  const expires = BigInt(Math.floor(Date.now() / 1000) + Number(auditDays) * 86_400);
                  const r = await inkan.grantAudit(session!, entry, auditorHash.trim().toLowerCase(), auditFields, expires);
                  setPkg(r.pkg);
                  return r.tx;
                });
              }}
            >
              <h3 className="text-base font-semibold text-primary-900">{t('auditTitle')}</h3>
              <p className="text-sm text-primary-600">{t('auditBody')}</p>
              <label className="block text-sm font-medium text-primary-800" htmlFor="auditor">{t('auditorHash')}</label>
              <input id="auditor" className="input-field w-full font-mono text-xs" value={auditorHash} onChange={(e) => setAuditorHash(e.target.value)} spellCheck={false} />
              <fieldset>
                <legend className="text-sm font-medium text-primary-800">{t('auditFields')}</legend>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {DISCLOSABLE.filter((f) => entry.terms.isJct || (f !== 'taxGroups' && f !== 'jctNumber')).map((f) => (
                    <label key={f} className="inline-flex items-center gap-2 text-sm text-primary-800">
                      <input
                        type="checkbox"
                        checked={auditFields.includes(f)}
                        onChange={(e) => setAuditFields((cur) => (e.target.checked ? [...cur, f] : cur.filter((x) => x !== f)))}
                      />
                      {tf(f)}
                    </label>
                  ))}
                </div>
              </fieldset>
              <label className="block text-sm font-medium text-primary-800" htmlFor="days">{t('auditDays')}</label>
              <input id="days" type="number" min={1} max={365} className="input-field w-32" value={auditDays} onChange={(e) => setAuditDays(e.target.value)} />
              <div>
                <button type="submit" className="btn-primary gap-2" disabled={busy !== null || !/^[0-9a-f]{64}$/i.test(auditorHash.trim()) || auditFields.length === 0}>
                  {busy === 'audit' && <Loader2 className="h-4 w-4 animate-spin" />}
                  {busy === 'audit' ? t('working') : t('auditSubmit')}
                </button>
              </div>
            </form>
          )}

          {entry.role === 'seller' && (entry.grants ?? []).length > 0 && (
            <GrantList
              invoiceId={entry.invoiceId}
              grants={entry.grants ?? []}
              busy={busy}
              onRevoke={(hash) => run('revoke', async () => (await loadInkan()).revokeAudit(session!, entry, hash))}
            />
          )}

          {pkg && (
            <div className="space-y-2 rounded-xl border border-accent-200 bg-accent-50/60 p-4">
              <p className="text-sm font-medium text-primary-900">{t('packageReady')}</p>
              <p className="text-xs text-primary-600">{t('packageHelp')}</p>
              <button
                type="button"
                className="btn-secondary gap-2"
                onClick={() => {
                  const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });
                  const a = document.createElement('a');
                  a.href = URL.createObjectURL(blob);
                  a.download = `inkan-disclosure-${pkg.invoiceId.slice(0, 12)}.json`;
                  a.click();
                  URL.revokeObjectURL(a.href);
                }}
              >
                <Download className="h-4 w-4" /> {t('download')}
              </button>
            </div>
          )}

          {!pending && entry.role === 'buyer' && <p className="text-sm text-primary-600">{t('closed')}</p>}
        </section>
      )}

      {lastTx && (
        <p className="text-sm text-primary-700">
          {t('txDone')}{' '}
          <a className="inline-flex items-center gap-1 font-medium text-accent-600 underline" href={explorerTxUrl(lastTx)} target="_blank" rel="noreferrer">
            {lastTx.slice(0, 16)}… <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </p>
      )}
      {actionError && (
        <p role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" /> {actionError}
        </p>
      )}
      {entry?.txHashes && Object.keys(entry.txHashes).length > 0 && (
        <section className="surface-card-muted p-6">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-primary-600">{t('history')}</h2>
          <ul className="mt-3 space-y-2">
            {Object.entries(entry.txHashes).map(([step, h]) => (
              <li key={step} className="flex items-center gap-3 text-sm">
                <span className="w-20 text-primary-600">{t(`step_${step}`)}</span>
                <a className="font-mono text-xs text-accent-600 underline" href={explorerTxUrl(h)} target="_blank" rel="noreferrer">{h.slice(0, 20)}…</a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/**
 * The auditors this seller has authorised, each checked against the ledger: a
 * grant the chain no longer holds (revoked, or replaced elsewhere) says so
 * rather than trusting this browser's memory.
 */
function GrantList({
  invoiceId,
  grants,
  busy,
  onRevoke,
}: {
  invoiceId: string;
  grants: readonly AuditGrantRecord[];
  busy: string | null;
  onRevoke: (auditKeyHash: string) => void;
}) {
  const t = useTranslations('midnight.invoice');
  const tf = useTranslations('midnight.fields');
  const [live, setLive] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let stop = false;
    void (async () => {
      const inkan = await loadInkan();
      const next: Record<string, boolean> = {};
      for (const g of grants) next[g.auditKeyHash] = (await inkan.readGrant(invoiceId, g.auditKeyHash)) !== undefined;
      if (!stop) setLive(next);
    })();
    return () => {
      stop = true;
    };
  }, [invoiceId, grants]);

  return (
    <div className="space-y-3 border-t border-primary-100 pt-5">
      <h3 className="text-base font-semibold text-primary-900">{t('grantsTitle')}</h3>
      <ul className="space-y-2">
        {grants.map((g) => {
          const onChain = live[g.auditKeyHash];
          const expired = Number(g.expiresAt) * 1000 < Date.now();
          return (
            <li key={g.auditKeyHash} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary-100 px-3 py-2">
              <div className="min-w-0">
                <p className="truncate font-mono text-xs text-primary-700">{g.auditKeyHash}</p>
                <p className="text-xs text-primary-500">
                  {g.fields.map((f) => tf(f)).join(', ')} · {t('grantUntil', { date: new Date(Number(g.expiresAt) * 1000).toLocaleDateString() })}
                </p>
              </div>
              <div className="flex items-center gap-3 text-xs">
                <span className={onChain ? 'text-emerald-700' : 'text-primary-500'}>
                  {onChain === undefined ? t('checking') : onChain ? (expired ? t('grantExpired') : t('grantActive')) : t('grantRevoked')}
                </span>
                {onChain && (
                  <button type="button" className="btn-secondary gap-2 px-3 py-1 text-xs" disabled={busy !== null} onClick={() => onRevoke(g.auditKeyHash)}>
                    {busy === 'revoke' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {t('revoke')}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

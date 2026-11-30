'use client';

// The invoices this browser holds openings for, with their status as the chain
// reports it now rather than as this browser last saw it.
//
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { FilePlus, Loader2 } from 'lucide-react';

import { Link } from '@/i18n/navigation';
import { loadInkan, useMidnight } from '@/components/midnight/midnight-provider';
import { formatYen } from '@/lib/midnight/units';
import type { BookEntry } from '@/lib/midnight/inkan';

const STATUS_KEYS = ['pending', 'paid', 'cancelled'] as const;

export function StatusPill({ status }: { status: number | null }) {
  const t = useTranslations('midnight.status');
  if (status === null) return <span className="text-xs text-primary-400">{t('unknown')}</span>;
  const key = STATUS_KEYS[status] ?? 'pending';
  const tone =
    key === 'paid'
      ? 'bg-emerald-50 text-emerald-800 ring-emerald-200'
      : key === 'cancelled'
        ? 'bg-primary-100 text-primary-700 ring-primary-200'
        : 'bg-amber-50 text-amber-800 ring-amber-200';
  return <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ${tone}`}>{t(key)}</span>;
}

export function InvoiceBook() {
  const t = useTranslations('midnight.book');
  const { session, version } = useMidnight();
  const [statuses, setStatuses] = useState<Record<string, number | null>>({});
  const [loading, setLoading] = useState(false);

  const entries: BookEntry[] = session ? Object.values(session.state.book).sort((a, b) => b.createdAt - a.createdAt) : [];

  useEffect(() => {
    if (!session || entries.length === 0) return;
    let live = true;
    setLoading(true);
    void (async () => {
      const inkan = await loadInkan();
      const l = await inkan.readLedger();
      const next: Record<string, number | null> = {};
      for (const e of entries) {
        const id = Uint8Array.from(e.invoiceId.match(/../g) ?? [], (b) => Number.parseInt(b, 16));
        next[e.invoiceId] = l.invoiceStatus.member(id) ? l.invoiceStatus.lookup(id) : null;
      }
      if (live) {
        setStatuses(next);
        setLoading(false);
      }
    })().catch(() => live && setLoading(false));
    return () => {
      live = false;
    };
    // entries is derived from session and version
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, version]);

  if (!session) return null;

  return (
    <section className="surface-card p-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-primary-900">{t('title')}</h2>
          <p className="mt-1 text-sm text-primary-600">{t('body')}</p>
        </div>
        {loading && <Loader2 className="h-4 w-4 animate-spin text-primary-400" aria-label={t('loading')} />}
      </div>

      {entries.length === 0 ? (
        <div className="mt-6 rounded-xl border border-dashed border-primary-200 p-6 text-center">
          <p className="text-sm text-primary-600">{t('empty')}</p>
          <Link href="/invoices/create" className="btn-primary mt-4 gap-2">
            <FilePlus className="h-4 w-4" />
            {t('create')}
          </Link>
        </div>
      ) : (
        <ul className="mt-5 divide-y divide-primary-100">
          {entries.map((e) => (
            <li key={e.invoiceId}>
              <Link href={`/invoices/${e.invoiceId}`} className="flex items-center gap-4 py-3 hover:bg-primary-50/60">
                <span className="w-16 shrink-0 text-xs font-medium uppercase tracking-wide text-primary-500">{t(e.role)}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-primary-700">{e.invoiceId.slice(0, 16)}…</span>
                <span className="text-sm font-semibold tabular-nums text-primary-900">{formatYen(e.terms.totalAmount)} tJPY</span>
                <StatusPill status={statuses[e.invoiceId] ?? null} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

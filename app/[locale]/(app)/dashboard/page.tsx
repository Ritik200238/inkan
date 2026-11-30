'use client';

// The account page: connect, unlock, share your Inkan ID, and see the invoices
// this browser can act on.
//
// SPDX-License-Identifier: Apache-2.0

import { useTranslations } from 'next-intl';
import { FilePlus, ShieldCheck } from 'lucide-react';

import { Link } from '@/i18n/navigation';
import { AccountPanel } from '@/components/midnight/account-panel';
import { InvoiceBook } from '@/components/midnight/invoice-book';

export default function DashboardPage() {
  const t = useTranslations('midnight.dashboard');
  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <AccountPanel />
        <section className="surface-card-muted p-6">
          <h2 className="text-base font-semibold text-primary-900">{t('howTitle')}</h2>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-primary-700">
            <li>{t('how1')}</li>
            <li>{t('how2')}</li>
            <li>{t('how3')}</li>
            <li>{t('how4')}</li>
          </ol>
          <div className="mt-5 flex flex-wrap gap-3">
            <Link href="/invoices/create" className="btn-primary gap-2">
              <FilePlus className="h-4 w-4" />
              {t('create')}
            </Link>
            <Link href="/verify" className="btn-secondary gap-2">
              <ShieldCheck className="h-4 w-4" />
              {t('verify')}
            </Link>
          </div>
        </section>
      </div>
      <InvoiceBook />
    </div>
  );
}

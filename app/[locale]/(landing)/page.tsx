'use client';

// The landing page. Every claim on it is one the repository can show: the
// contract, its tests and the transactions on Midnight Preview.
//
// SPDX-License-Identifier: Apache-2.0

import NextLink from 'next/link';
import { useTranslations } from 'next-intl';
import { ArrowRight, EyeOff, FileCheck2, Landmark, Scale } from 'lucide-react';

import LanguageSwitcher from '@/components/language-switcher';
import { Link } from '@/i18n/navigation';
import { MIDNIGHT, explorerContractUrl, hasContract } from '@/lib/midnight/config';

const REPO = 'https://github.com/Ritik200238/inkan';

export default function LandingPage() {
  const t = useTranslations('midnight.landing');

  const publicRows = ['pub1', 'pub2', 'pub3'] as const;
  const privateRows = ['priv1', 'priv2', 'priv3', 'priv4'] as const;
  const steps = [
    { icon: FileCheck2, key: 'step1' },
    { icon: Scale, key: 'step2' },
    { icon: EyeOff, key: 'step3' },
    { icon: Landmark, key: 'step4' },
  ] as const;

  return (
    <div className="min-h-screen bg-primary-950 text-primary-100">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-6 py-6">
        <span className="text-lg font-bold tracking-tight text-white">Inkan</span>
        <div className="flex items-center gap-4">
          <LanguageSwitcher />
          <Link href="/dashboard" className="rounded-xl bg-accent-500 px-4 py-2 text-sm font-semibold text-white hover:bg-accent-600">
            {t('open')}
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6">
        <section className="py-16 md:py-24">
          <p className="text-sm font-medium uppercase tracking-widest text-accent-300">{t('kicker')}</p>
          <h1 className="mt-4 max-w-3xl text-4xl font-bold leading-tight text-white md:text-5xl">{t('title')}</h1>
          <p className="mt-6 max-w-2xl text-lg text-primary-300">{t('lead')}</p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href="/invoices/create" className="inline-flex items-center gap-2 rounded-xl bg-accent-500 px-6 py-3 text-sm font-semibold text-white hover:bg-accent-600">
              {t('ctaCreate')} <ArrowRight className="h-4 w-4" />
            </Link>
            <Link href="/verify" className="inline-flex items-center gap-2 rounded-xl border border-white/15 px-6 py-3 text-sm font-semibold text-white hover:bg-white/5">
              {t('ctaVerify')}
            </Link>
          </div>
        </section>

        <section className="grid gap-6 border-t border-white/10 py-14 md:grid-cols-2">
          <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-6">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-primary-400">{t('publicTitle')}</h2>
            <ul className="mt-4 space-y-2 text-sm text-primary-200">
              {publicRows.map((k) => (
                <li key={k}>{t(k)}</li>
              ))}
            </ul>
          </div>
          <div className="rounded-2xl border border-accent-500/30 bg-accent-500/[0.06] p-6">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-accent-300">{t('privateTitle')}</h2>
            <ul className="mt-4 space-y-2 text-sm text-primary-100">
              {privateRows.map((k) => (
                <li key={k}>{t(k)}</li>
              ))}
            </ul>
          </div>
        </section>

        <section className="border-t border-white/10 py-14">
          <h2 className="text-2xl font-bold text-white">{t('howTitle')}</h2>
          <ol className="mt-8 grid gap-6 md:grid-cols-4">
            {steps.map(({ icon: Icon, key }, i) => (
              <li key={key} className="rounded-2xl border border-white/10 p-5">
                <div className="flex items-center gap-3">
                  <span className="text-xs font-semibold text-primary-500">0{i + 1}</span>
                  <Icon className="h-5 w-5 text-accent-400" />
                </div>
                <h3 className="mt-3 font-semibold text-white">{t(`${key}Title`)}</h3>
                <p className="mt-2 text-sm text-primary-300">{t(`${key}Body`)}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="border-t border-white/10 py-14">
          <h2 className="text-2xl font-bold text-white">{t('jctTitle')}</h2>
          <p className="mt-4 max-w-3xl text-primary-300">{t('jctBody')}</p>
          <pre className="mt-6 overflow-x-auto rounded-xl border border-white/10 bg-black/40 p-4 text-xs leading-relaxed text-primary-200">
{`assert(taxGroupValid(a, STANDARD_RATE_BPS()), "tax group A is inconsistent");   // 10%
assert(taxGroupValid(b, REDUCED_RATE_BPS()),  "tax group B is inconsistent");   // 8%
assert(a.netSum + b.netSum == terms.amount,   "nets do not add up to the amount");
assert(a.taxSum + b.taxSum == terms.taxAmount, "taxes do not add up to the tax");
// each group: tax * 10000 == net * rate, exactly — Compact has no division`}
          </pre>
        </section>

        <section className="border-t border-white/10 py-14">
          <h2 className="text-2xl font-bold text-white">{t('proofTitle')}</h2>
          <ul className="mt-6 grid gap-4 text-sm text-primary-200 md:grid-cols-3">
            <li className="rounded-xl border border-white/10 p-4">{t('proof1')}</li>
            <li className="rounded-xl border border-white/10 p-4">{t('proof2')}</li>
            <li className="rounded-xl border border-white/10 p-4">
              {hasContract() ? (
                <>
                  {t('proof3')}{' '}
                  <a className="font-mono text-accent-300 underline" href={explorerContractUrl(MIDNIGHT.contractAddress)} target="_blank" rel="noreferrer">
                    {MIDNIGHT.contractAddress.slice(0, 10)}…
                  </a>
                </>
              ) : (
                t('proof3Pending')
              )}
            </li>
          </ul>
        </section>
      </main>

      <footer className="border-t border-white/10">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-8 text-xs text-primary-500">
          <span>{t('footer')}</span>
          <NextLink href={REPO} className="underline hover:text-primary-300" target="_blank" rel="noreferrer">
            {t('source')}
          </NextLink>
        </div>
      </footer>
    </div>
  );
}

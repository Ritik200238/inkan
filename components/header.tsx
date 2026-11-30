'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMidnight } from '@/components/midnight/midnight-provider';
import LanguageSwitcher from '@/components/language-switcher';
import { Menu } from 'lucide-react';
import { useSidebar } from '@/components/sidebar-context';
import { locales, type Locale } from '@/i18n/config';

function stripLocalePrefix(pathname: string): string {
  const segments = pathname.split('/');
  if (segments.length > 1 && locales.includes(segments[1] as Locale)) {
    return '/' + segments.slice(2).join('/') || '/';
  }
  return pathname;
}

type PageTitleKeys = {
  titleKey: string;
  subtitleKey?: string;
};

const pageTitleKeys: Record<string, PageTitleKeys> = {
  '/': { titleKey: 'midnight.titles.account' },
  '/dashboard': { titleKey: 'midnight.titles.account' },
  '/invoices/create': { titleKey: 'midnight.titles.create' },
  '/verify': { titleKey: 'midnight.titles.verify' },
  '/try': { titleKey: 'midnight.titles.try' },
  '/docs': { titleKey: 'nav.documentation' },
};

function resolvePageTitleKeys(pathname: string): PageTitleKeys {
  if (pageTitleKeys[pathname]) return pageTitleKeys[pathname];
  if (pathname.startsWith('/invoices/')) return { titleKey: 'midnight.titles.invoice' };
  if (pathname.startsWith('/docs')) return { titleKey: 'nav.documentation' };
  return { titleKey: 'midnight.titles.account' };
}

export default function Header() {
  const pathname = usePathname();
  const cleanPath = stripLocalePrefix(pathname);
  const keys = resolvePageTitleKeys(cleanPath);
  const { toggle } = useSidebar();

  const t = useTranslations();
  const title = t(keys.titleKey);

  return (
    <header className="sticky top-4 z-30 flex h-14 items-center justify-between rounded-2xl border border-primary-200/80 bg-white px-4 shadow-[0_1px_2px_rgba(15,27,34,0.05),0_14px_30px_-22px_rgba(15,27,34,0.28)] md:top-6 md:h-16 md:px-6">
      <div className="flex items-center gap-3">
        <button
          onClick={toggle}
          className="rounded-lg p-1.5 text-primary-500 transition-colors hover:bg-primary-100/70 hover:text-primary-700 md:hidden"
        >
          <Menu className="h-5 w-5" />
        </button>
        <h1 className="text-lg font-semibold text-primary-900">{title}</h1>
      </div>

      <div className="flex items-center gap-3">
        <LanguageSwitcher />

        <WalletChip />
      </div>
    </header>
  );
}

function WalletChip() {
  const t = useTranslations('nav');
  const { phase, address } = useMidnight();
  const short = address ? `${address.slice(0, 14)}…${address.slice(-4)}` : null;
  return (
    <span
      className="hidden items-center gap-2 rounded-xl border border-primary-200 px-3 py-1.5 text-xs text-primary-700 sm:inline-flex"
      title={address ?? undefined}
    >
      <span className={phase === 'ready' ? 'h-2 w-2 rounded-full bg-accent-500' : 'h-2 w-2 rounded-full bg-primary-300'} aria-hidden />
      {short ?? t(`wallet_${phase}`)}
    </span>
  );
}

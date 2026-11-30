'use client';

import NextLink from 'next/link';
import Image from 'next/image';
import { Link, usePathname } from '@/i18n/navigation';
import { cn } from '@/lib/utils';
import { useTranslations } from 'next-intl';
import { LayoutDashboard, FilePlus, ShieldCheck, BookOpen, FlaskConical, X } from 'lucide-react';
import { useSidebar } from '@/components/sidebar-context';
import { useMidnight } from '@/components/midnight/midnight-provider';
import { MIDNIGHT } from '@/lib/midnight/config';

// What runs on Midnight today. Escrow, disputes, receipts and credit proofs are
// not in the contract yet, so they are not offered.
const navItems = [
  { titleKey: 'dashboard' as const, href: '/dashboard', icon: LayoutDashboard },
  { titleKey: 'createInvoice' as const, href: '/invoices/create', icon: FilePlus },
  { titleKey: 'verify' as const, href: '/verify', icon: ShieldCheck },
  { titleKey: 'try' as const, href: '/try', icon: FlaskConical },
  { titleKey: 'documentation' as const, href: '/docs', icon: BookOpen },
];

export default function Sidebar() {
  const pathname = usePathname();
  const { isOpen, close } = useSidebar();
  const t = useTranslations('nav');
  const { phase } = useMidnight();

  return (
    <>
      {/* Mobile overlay backdrop */}
      {isOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 md:hidden"
          onClick={close}
        />
      )}

      <aside
        className={cn(
          'fixed left-0 top-0 z-50 h-screen w-64 border-r border-white/5 bg-gradient-to-b from-primary-950 via-primary-900 to-primary-950 transition-transform duration-300 ease-in-out',
          // Desktop: always visible; Mobile: slide in/out
          'md:z-40 md:translate-x-0',
          isOpen ? 'translate-x-0' : '-translate-x-full'
        )}
      >
        <div className="flex h-full flex-col">
          {/* Logo - Click to go to homepage */}
          <NextLink
            href="/"
            className="flex h-16 items-center gap-3 border-b border-white/5 px-6 transition-colors hover:bg-white/5 cursor-pointer"
          >
            {/* Mobile close button */}
            <button
              onClick={(e) => {
                e.preventDefault();
                close();
              }}
              className="absolute right-3 top-4 rounded-lg p-1 text-primary-400 hover:text-white md:hidden"
            >
              <X className="h-5 w-5" />
            </button>
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/10">
            <Image
              src="/images/mascot/mascot-shield.png"
              alt="Inkan logo"
              width={28}
              height={28}
              className="object-contain"
            />
          </div>
          <div>
            <span className="text-lg font-bold text-white">Inkan</span>
          </div>
        </NextLink>

        {/* Navigation */}
        <nav className="flex-1 space-y-1 px-3 py-6">
          <div className="mb-2 px-3 text-xs font-semibold uppercase tracking-wider text-primary-400">
            Menu
          </div>
          {navItems.map((item) => {
            const isActive =
              item.href === '/docs'
                ? pathname.startsWith('/docs')
                : item.href === '/dashboard'
                  ? pathname === '/dashboard' || (pathname.startsWith('/invoices/') && pathname !== '/invoices/create')
                  : pathname === item.href;
            const Icon = item.icon;

            return (
              <Link
                key={item.href}
                href={item.href}
                className={cn(
                  'flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-all cursor-pointer',
                  isActive
                    ? 'bg-gradient-to-r from-accent-600 to-accent-500/90 text-white shadow-lg shadow-accent-900/30'
                    : 'text-primary-300 hover:bg-white/5 hover:text-white'
                )}
              >
                <Icon className="h-5 w-5" />
                <span className="flex-1">{t(item.titleKey)}</span>
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-white/5 p-4">
          <div className="flex items-center gap-3 rounded-xl bg-white/5 px-3 py-2.5">
            <span
              className={cn('h-2 w-2 rounded-full', phase === 'ready' ? 'bg-accent-400' : phase === 'idle' ? 'bg-primary-500' : 'bg-amber-400')}
              aria-hidden
            />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-white">Midnight {MIDNIGHT.networkId}</p>
              <p className="truncate text-[11px] text-primary-400">{t(`wallet_${phase}`)}</p>
            </div>
          </div>
        </div>
      </div>
      </aside>
    </>
  );
}

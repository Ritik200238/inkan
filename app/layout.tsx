import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import Providers from '@/components/providers';
import { Toaster } from 'sonner';
import './globals.css';

export const metadata: Metadata = {
  title: 'Inkan',
  description: 'Private invoices on Midnight: the terms stay with the parties, the proof is public.',
};

export default function RootLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-screen bg-primary-50 text-foreground antialiased bg-[radial-gradient(60%_40%_at_10%_0%,rgba(15,118,110,0.07),transparent),radial-gradient(50%_35%_at_90%_10%,rgba(71,99,120,0.07),transparent)]">
        <Providers>
          <Toaster
            position="top-right"
            richColors
            toastOptions={{
              classNames: {
                toast: 'bg-white border border-primary-200 shadow-lg rounded-xl',
                title: 'text-primary-900 font-semibold',
                description: 'text-primary-600',
              },
            }}
          />
          {children}
        </Providers>
      </body>
    </html>
  );
}

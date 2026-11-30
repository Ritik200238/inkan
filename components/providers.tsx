'use client';

// App-wide providers.
//
// SPDX-License-Identifier: Apache-2.0
//
// The interface talks to Midnight through a DApp Connector wallet such as Lace.
// The provider only discovers and connects the wallet; Midnight.js itself loads
// when a page first needs it.

import type { ReactNode } from 'react';

import { MidnightProvider } from '@/components/midnight/midnight-provider';

export default function Providers({ children }: { children: ReactNode }) {
  return <MidnightProvider>{children}</MidnightProvider>;
}

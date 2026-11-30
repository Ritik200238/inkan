'use client';

// Connect a Midnight wallet, unlock this browser's private state, and show the
// Inkan ID a seller needs to invoice this user.
//
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, Coins, Copy, ExternalLink, KeyRound, Loader2, Wallet } from 'lucide-react';

import { loadInkan, useMidnight } from '@/components/midnight/midnight-provider';
import { MIDNIGHT, explorerContractUrl, explorerTxUrl, hasContract, hasTestYen } from '@/lib/midnight/config';
import { formatYen } from '@/lib/midnight/units';
import { describeWalletError } from '@/lib/midnight/wallet';

/** What one press of the mint button gives: enough for a few test invoices. */
const MINT_AMOUNT = 50_000n;

/**
 * The buyer's test money. Invoices are paid in tJPY, a shielded token minted by a
 * faucet contract on this test network, so a judge with a fresh wallet can fund a
 * payment from here instead of hunting for a token.
 */
function TestYenWallet() {
  const t = useTranslations('midnight.account');
  const { session } = useMidnight();
  const [balance, setBalance] = useState<bigint | null>(null);
  const [busy, setBusy] = useState(false);
  const [tx, setTx] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(async () => {
    if (!session) return;
    try {
      setBalance(await (await loadInkan()).testYenBalance(session));
    } catch {
      setBalance(null);
    }
  }, [session]);

  useEffect(() => {
    void read();
  }, [read]);

  if (!hasTestYen() || !session) return null;
  return (
    <div className="mt-5 space-y-2 border-t border-primary-100 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-primary-800">{t('tjpyTitle')}</p>
          <p className="text-xs text-primary-500">
            {balance === null ? t('tjpyUnknown') : t('tjpyBalance', { amount: formatYen(balance) })}
          </p>
        </div>
        <button
          type="button"
          className="btn-secondary gap-2"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              const r = await (await loadInkan()).mintTestYen(session, MINT_AMOUNT);
              setTx(r.txHash);
              await read();
            } catch (e) {
              setError(describeWalletError(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Coins className="h-4 w-4" />}
          {busy ? t('tjpyMinting') : t('tjpyMint', { amount: formatYen(MINT_AMOUNT) })}
        </button>
      </div>
      <p className="text-xs text-primary-500">{t('tjpyHelp')}</p>
      {tx && (
        <a className="inline-flex items-center gap-1 text-xs font-medium text-accent-600 underline" href={explorerTxUrl(tx)} target="_blank" rel="noreferrer">
          {t('tjpyMinted')} <ExternalLink className="h-3 w-3" />
        </a>
      )}
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    </div>
  );
}

export function CopyValue({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const t = useTranslations('midnight.common');
  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded-lg bg-primary-100 px-3 py-2 font-mono text-xs text-primary-800" title={value}>
        {value}
      </code>
      <button
        type="button"
        aria-label={`${t('copy')} ${label}`}
        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-primary-200 text-primary-600 hover:bg-primary-100"
        onClick={async () => {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? <Check className="h-4 w-4 text-accent-500" /> : <Copy className="h-4 w-4" />}
      </button>
    </div>
  );
}

export function AccountPanel() {
  const t = useTranslations('midnight.account');
  const { wallets, phase, address, partyKey, error, connect, unlock } = useMidnight();
  const [password, setPassword] = useState('');

  if (!hasContract()) {
    return (
      <section className="surface-card p-6">
        <h2 className="text-lg font-semibold text-primary-900">{t('noContractTitle')}</h2>
        <p className="mt-2 text-sm text-primary-600">{t('noContractBody')}</p>
      </section>
    );
  }

  return (
    <section className="surface-card p-6" aria-live="polite">
      <div className="flex items-start gap-4">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent-50 ring-1 ring-accent-100">
          {phase === 'ready' ? <KeyRound className="h-5 w-5 text-accent-600" /> : <Wallet className="h-5 w-5 text-accent-600" />}
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold text-primary-900">
            {phase === 'ready' ? t('readyTitle') : t('title')}
          </h2>
          <p className="mt-1 text-sm text-primary-600">
            {phase === 'ready' ? t('readyBody') : t('body', { network: MIDNIGHT.networkId })}
          </p>
        </div>
      </div>

      {(phase === 'idle' || phase === 'connecting') && (
        <div className="mt-5">
          {wallets.length === 0 ? (
            <p className="text-sm text-primary-600">
              {t('noWallet')}{' '}
              <a className="font-medium text-accent-600 underline" href="https://www.lace.io/" target="_blank" rel="noreferrer">
                Lace
              </a>
            </p>
          ) : (
            <div className="flex flex-wrap gap-3">
              {wallets.map((w) => (
                <button
                  key={w.rdns + w.name}
                  type="button"
                  className="btn-primary gap-2"
                  disabled={phase === 'connecting'}
                  onClick={() => connect(w)}
                >
                  {phase === 'connecting' ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  {t('connectWith', { wallet: w.name })}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {(phase === 'connected' || phase === 'unlocking') && (
        <form
          className="mt-5 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void unlock(password);
          }}
        >
          <p className="text-xs text-primary-500">{t('connectedAs', { address: address ?? '' })}</p>
          <label className="block text-sm font-medium text-primary-800" htmlFor="inkan-password">
            {t('passwordLabel')}
          </label>
          <input
            id="inkan-password"
            type="password"
            autoComplete="current-password"
            className="input-field w-full"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <p className="text-xs text-primary-500">{t('passwordHelp')}</p>
          <button type="submit" className="btn-primary gap-2" disabled={phase === 'unlocking' || password.length === 0}>
            {phase === 'unlocking' ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {phase === 'unlocking' ? t('unlocking') : t('unlock')}
          </button>
        </form>
      )}

      {phase === 'ready' && partyKey && (
        <div className="mt-5 space-y-2">
          <p className="text-sm font-medium text-primary-800">{t('yourId')}</p>
          <CopyValue value={partyKey} label={t('yourId')} />
          <p className="text-xs text-primary-500">{t('yourIdHelp')}</p>
        </div>
      )}

      {phase === 'ready' && <TestYenWallet />}

      {error && (
        <p role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          {error === 'no-wallet' ? t('noWallet') : error}
        </p>
      )}

      <p className="mt-5 border-t border-primary-100 pt-3 text-xs text-primary-500">
        {t('contractLine')}{' '}
        <a className="font-mono text-accent-600 underline" href={explorerContractUrl(MIDNIGHT.contractAddress)} target="_blank" rel="noreferrer">
          {MIDNIGHT.contractAddress.slice(0, 12)}…{MIDNIGHT.contractAddress.slice(-6)}
        </a>
      </p>
    </section>
  );
}

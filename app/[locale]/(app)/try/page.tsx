'use client';

// Try Inkan with no wallet: the compiled contract, run in this tab on a ledger
// that exists only here.
//
// SPDX-License-Identifier: Apache-2.0
//
// The page says before anything else what it is and is not: the contract's own
// rules and messages, with no proof, no network and no real coins.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CheckCircle2, FlaskConical, Loader2, RotateCcw, ShieldAlert, XCircle } from 'lucide-react';

import { formatYen } from '@/lib/midnight/units';
import type { FieldCheck } from '@inkan/contract/disclosure';

type Sandbox = typeof import('@/lib/midnight/sandbox');
type World = Awaited<ReturnType<Sandbox['newWorld']>>;
type Step = 'issue' | 'grant' | 'pay' | 'revoke';

const STEPS: readonly Step[] = ['issue', 'grant', 'pay', 'revoke'];
const STEP_KEY = { issue: 'stepIssue', grant: 'stepGrant', pay: 'stepPay', revoke: 'stepRevoke' } as const;
const AUDIT_FIELDS = ['taxGroups', 'jctNumber', 'amount'] as const;

const short = (hex: string) => (hex.length > 20 ? `${hex.slice(0, 10)}…${hex.slice(-6)}` : hex);

export default function TryPage() {
  const t = useTranslations('midnight.try');
  const sb = useRef<Sandbox | null>(null);
  const world = useRef<World | null>(null);

  const [ready, setReady] = useState(false);
  const [done, setDone] = useState<Step[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [stepError, setStepError] = useState<string | null>(null);
  const [publicView, setPublicView] = useState<Record<string, string> | null>(null);
  const [checks, setChecks] = useState<FieldCheck[] | null>(null);
  const [attempts, setAttempts] = useState<Record<string, string | null>>({});

  const reset = useCallback(async () => {
    const s = sb.current ?? (sb.current = await import('@/lib/midnight/sandbox'));
    world.current = await s.newWorld();
    setDone([]);
    setPublicView(null);
    setChecks(null);
    setStepError(null);
    setReady(true);
  }, []);

  useEffect(() => {
    void reset();
  }, [reset]);

  const refresh = () => {
    const s = sb.current!;
    const w = world.current!;
    setPublicView(s.publicView(w));
    setChecks(w.auditorKeyHash ? s.auditorCheck(w, AUDIT_FIELDS) : null);
  };

  const runStep = async (step: Step) => {
    const s = sb.current!;
    const w = world.current!;
    setBusy(step);
    setStepError(null);
    try {
      if (step === 'issue') await s.createInvoice(w);
      if (step === 'grant') await s.grantAuditor(w, ['taxGroups', 'jctNumber']);
      if (step === 'pay') await s.pay(w);
      if (step === 'revoke') await s.revokeAuditor(w);
      setDone((d) => [...d, step]);
      refresh();
    } catch (e) {
      setStepError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const runAttempt = async (id: string) => {
    const s = sb.current!;
    const a = s.ATTEMPTS.find((x) => x.id === id)!;
    setBusy(id);
    try {
      const refusal = await s.tryAttempt(a);
      setAttempts((cur) => ({ ...cur, [id]: refusal }));
    } finally {
      setBusy(null);
    }
  };

  const terms = world.current && sb.current ? sb.current.privateView(world.current) : null;
  const nextStep = STEPS.find((s) => !done.includes(s));

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <section className="surface-card p-6">
        <div className="flex items-start gap-4">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent-50 ring-1 ring-accent-100">
            <FlaskConical className="h-5 w-5 text-accent-600" />
          </div>
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-primary-900">{t('title')}</h2>
            <p className="mt-1 text-sm leading-relaxed text-primary-600">{t('honesty')}</p>
          </div>
        </div>
      </section>

      {!ready ? (
        <p className="flex items-center gap-2 text-sm text-primary-600">
          <Loader2 className="h-4 w-4 animate-spin" /> {t('loading')}
        </p>
      ) : (
        <>
          <section className="surface-card p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-primary-900">{t('pathTitle')}</h2>
              <button type="button" className="btn-secondary gap-2 px-3 py-1.5 text-xs" onClick={() => void reset()}>
                <RotateCcw className="h-3.5 w-3.5" /> {t('reset')}
              </button>
            </div>
            <p className="mt-1 text-sm text-primary-600">{t('pathBody')}</p>
            <ol className="mt-4 space-y-2">
              {STEPS.map((step) => {
                const isDone = done.includes(step);
                const isNext = step === nextStep;
                return (
                  <li key={step} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary-100 px-3 py-2">
                    <span className={`text-sm ${isDone ? 'text-primary-500' : 'text-primary-800'}`}>{t(STEP_KEY[step])}</span>
                    {isDone ? (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                        <CheckCircle2 className="h-4 w-4" /> {t('done')}
                      </span>
                    ) : (
                      <button type="button" className="btn-primary gap-2 px-4 py-1.5 text-xs" disabled={!isNext || busy !== null} onClick={() => void runStep(step)}>
                        {busy === step && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        {t('run')}
                      </button>
                    )}
                  </li>
                );
              })}
            </ol>
            {stepError && (
              <p role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 font-mono text-xs text-red-800">
                {t('refused', { message: stepError })}
              </p>
            )}
          </section>

          {publicView && terms && (
            <div className="grid gap-6 lg:grid-cols-2">
              <section className="surface-card p-6">
                <h3 className="text-base font-semibold text-primary-900">{t('publicTitle')}</h3>
                <p className="mt-1 text-xs text-primary-500">{t('publicBody')}</p>
                <dl className="mt-4 grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
                  {Object.entries(publicView).map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt className="text-primary-500">{t(`field.${k}` as never)}</dt>
                      <dd className="truncate font-mono text-primary-800" title={v}>{short(v)}</dd>
                    </div>
                  ))}
                </dl>
              </section>
              <section className="surface-card p-6">
                <h3 className="text-base font-semibold text-primary-900">{t('privateTitle')}</h3>
                <p className="mt-1 text-xs text-primary-500">{t('privateBody')}</p>
                <dl className="mt-4 grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
                  <dt className="text-primary-500">{t('field.amount')}</dt>
                  <dd className="tabular-nums text-primary-800">¥{formatYen(terms.amount)}</dd>
                  <dt className="text-primary-500">{t('field.taxAmount')}</dt>
                  <dd className="tabular-nums text-primary-800">¥{formatYen(terms.taxAmount)}</dd>
                  <dt className="text-primary-500">{t('field.totalAmount')}</dt>
                  <dd className="tabular-nums text-primary-800">¥{formatYen(terms.totalAmount)}</dd>
                  <dt className="text-primary-500">{t('field.groups')}</dt>
                  <dd className="tabular-nums text-primary-800">
                    10%: ¥{formatYen(terms.taxGroups.groupA.netSum)} → ¥{formatYen(terms.taxGroups.groupA.taxSum)} · 8%: ¥{formatYen(terms.taxGroups.groupB.netSum)} → ¥{formatYen(terms.taxGroups.groupB.taxSum)}
                  </dd>
                  <dt className="text-primary-500">{t('field.dueDate')}</dt>
                  <dd className="text-primary-800">{new Date(Number(terms.dueDate) * 1000).toLocaleDateString()}</dd>
                  <dt className="text-primary-500">{t('field.jctNumber')}</dt>
                  <dd className="font-mono text-primary-800">T{terms.jctNumber.toString().padStart(13, '0')}</dd>
                </dl>
              </section>
            </div>
          )}

          {checks && (
            <section className="surface-card p-6">
              <h3 className="text-base font-semibold text-primary-900">{t('auditorTitle')}</h3>
              <p className="mt-1 text-sm text-primary-600">{t('auditorBody')}</p>
              <table className="mt-4 w-full text-left text-sm">
                <thead className="text-xs text-primary-500">
                  <tr>
                    <th className="py-1 font-medium">{t('colField')}</th>
                    <th className="py-1 font-medium">{t('colMatches')}</th>
                    <th className="py-1 font-medium">{t('colGranted')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-primary-100">
                  {checks.map((c) => (
                    <tr key={c.field}>
                      <td className="py-2 text-primary-800">{t(`field.${c.field === 'taxGroups' ? 'groups' : c.field}` as never)}</td>
                      <td className="py-2">{c.matches ? t('yes') : t('no')}</td>
                      <td className={`py-2 ${c.authorised ? 'text-emerald-700' : 'text-red-700'}`}>{c.authorised ? t('yes') : t('no')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          <section className="surface-card p-6">
            <h2 className="text-base font-semibold text-primary-900">{t('cheatTitle')}</h2>
            <p className="mt-1 text-sm text-primary-600">{t('cheatBody')}</p>
            <ul className="mt-4 space-y-2">
              {(sb.current?.ATTEMPTS ?? []).map((a) => {
                const has = a.id in attempts;
                const refusal = attempts[a.id];
                return (
                  <li key={a.id} className="rounded-lg border border-primary-100 px-3 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <span className="text-sm text-primary-800">{t(`attempt.${a.id}` as never)}</span>
                      <button type="button" className="btn-secondary gap-2 px-3 py-1 text-xs" disabled={busy !== null} onClick={() => void runAttempt(a.id)}>
                        {busy === a.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        {t('tryIt')}
                      </button>
                    </div>
                    {has && (
                      <p className={`mt-2 flex items-start gap-2 font-mono text-xs ${refusal ? 'text-primary-700' : 'text-red-700'}`}>
                        {refusal ? <ShieldAlert className="h-4 w-4 shrink-0 text-accent-600" /> : <XCircle className="h-4 w-4 shrink-0" />}
                        {refusal ?? t('accepted')}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}

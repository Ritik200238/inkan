'use client';

// The handbook: how to use Inkan on Midnight Preview, step by step.
//
// SPDX-License-Identifier: Apache-2.0

import Link from 'next/link';
import {
  ArrowLeft,
  Coins,
  FilePlus,
  KeyRound,
  Link2,
  Lock,
  Scale,
  ShieldCheck,
  Wallet,
  Calculator,
  Eye,
  Undo2,
} from 'lucide-react';

const steps = [
  {
    icon: Wallet,
    title: '1. Set up a wallet on Preview',
    description:
      'Install Lace and switch it to the Preview network. Request tNIGHT from the Preview faucet (faucet.preview.midnight.network) and register it for DUST in Lace: DUST pays every transaction fee, and it accrues from registered NIGHT.',
  },
  {
    icon: KeyRound,
    title: '2. Connect and unlock',
    description:
      'Connect Lace from the account page and choose a password. It encrypts your Inkan key and your invoices’ openings in this browser. Your Inkan ID, shown once you are unlocked, is what a seller needs to invoice you; it is derived from a secret this browser holds, not from your wallet address.',
  },
  {
    icon: Coins,
    title: '3. Get test yen',
    description:
      'Invoices are paid in tJPY, a shielded test token with no value, one unit per yen. Press “Mint” in the account panel to mint some to your wallet’s shielded address. NIGHT cannot pay an invoice, because NIGHT is unshielded.',
  },
  {
    icon: FilePlus,
    title: '4. Issue an invoice',
    description:
      'Enter the buyer’s Inkan ID, the net at each rate, how to round the tax, your registration number and a due date. The proof checks the tax rules before anything is recorded; the chain receives only commitments.',
  },
  {
    icon: Link2,
    title: '5. Send the link',
    description:
      'Send the buyer the share link. The invoice’s opening is in the part of the link after #, which browsers never send to a server. The buyer’s page checks it against the chain before showing a figure.',
  },
  {
    icon: ShieldCheck,
    title: '6. Pay',
    description:
      'The buyer pays the exact total in tJPY. The contract receives the coin and forwards it to the seller in the same transaction, and the invoice is marked paid.',
  },
  {
    icon: Eye,
    title: '7. Authorise an auditor',
    description:
      'On a paid or open invoice, enter the auditor’s key hash (they generate it on the verify page), choose the fields, and set an expiry. Download the disclosure package and give it to them. They check it on the verify page with no wallet.',
  },
];

const faqs = [
  {
    icon: Lock,
    question: 'What does the chain see?',
    answer:
      'For each invoice: its id, two pseudonymous party keys, its status and commitments. Across the deployment: how many invoices were issued, paid and cancelled. Never an amount, a due date, a registration number or a payout address.',
  },
  {
    icon: Calculator,
    question: 'How is the tax checked?',
    answer:
      'A qualified invoice may carry a 10% group and an 8% group. Each group’s tax must be within one yen of net × rate, so it is rounded once, and the groups must add up to the invoice’s amount and tax. Any other rate is refused.',
  },
  {
    icon: Scale,
    question: 'Which rounding should I choose?',
    answer:
      'Whichever your books use. The rules allow rounding each rate’s tax down, up or to nearest, once per invoice; the contract accepts all three.',
  },
  {
    icon: Undo2,
    question: 'Can I take an auditor’s access back?',
    answer:
      'Yes: revoke their grant on the invoice page. Their check then finds no authorisation on the chain. Revoking cannot make them forget values they were already given.',
  },
  {
    icon: KeyRound,
    question: 'What if I clear my browser data?',
    answer:
      'Your Inkan key and your invoices’ openings live only in this browser, encrypted. Clearing site data removes them, and the invoices on the chain can no longer be acted on from here. Keep the share links you sent: they hold each invoice’s opening.',
  },
  {
    icon: Coins,
    question: 'Is any of this real money?',
    answer:
      'No. Preview is a test network: tNIGHT, DUST and tJPY have no value. The contract does not mint or price anything; tJPY is a separate faucet contract that exists only so invoices on a test network can be paid.',
  },
];

export default function HandbookPage() {
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Link
          href="/docs"
          className="flex h-9 w-9 items-center justify-center rounded-lg border border-primary-200 bg-white/80 text-primary-500 transition-colors hover:bg-primary-50 hover:text-primary-700"
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <h1 className="text-xl font-semibold text-primary-900">Handbook</h1>
      </div>

      {/* Quick Start Guide */}
      <div className="surface-card p-6 md:p-8">
        <h2 className="mb-1 text-lg font-semibold text-primary-900">Quick Start Guide</h2>
        <p className="mb-6 text-sm text-primary-500">
          From a fresh wallet to an audited, paid invoice on Midnight Preview
        </p>

        <div className="space-y-5">
          {steps.map((step) => {
            const Icon = step.icon;
            return (
              <div key={step.title} className="flex gap-4">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-accent-100">
                  <Icon className="h-5 w-5 text-accent-600" />
                </div>
                <div>
                  <h3 className="mb-1 font-semibold text-primary-800">{step.title}</h3>
                  <p className="text-sm leading-relaxed text-primary-500">{step.description}</p>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Important Notes & FAQ */}
      <div className="surface-card p-6 md:p-8">
        <h2 className="mb-1 text-lg font-semibold text-primary-900">Important Notes & FAQ</h2>
        <p className="mb-6 text-sm text-primary-500">
          Common questions and things to keep in mind
        </p>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {faqs.map((faq) => {
            const Icon = faq.icon;
            return (
              <div
                key={faq.question}
                className="rounded-xl border border-primary-200/60 bg-primary-50/50 p-4"
              >
                <div className="mb-2 flex items-center gap-2">
                  <Icon className="h-4 w-4 text-primary-500" />
                  <h3 className="text-sm font-semibold text-primary-800">{faq.question}</h3>
                </div>
                <p className="text-sm leading-relaxed text-primary-500">{faq.answer}</p>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

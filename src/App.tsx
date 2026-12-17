import React, { useEffect, useState } from 'react';
import { PageBanner } from './components/PageBanner.js';
import { PageFooter } from './components/PageFooter.js';
import { Campaign } from './components/Campaign.js';
import { Terms } from './components/Terms.js';
import { FormScreen } from './components/FormScreen.js';
import { ThankYou } from './components/ThankYou.js';
import { Closed, type ClosedReason } from './components/Closed.js';
import { normaliseReferralCode } from '../lib/validation/normalise.js';

type Step = 'loading' | 'campaign' | 'terms' | 'form' | 'thanks' | 'closed';

/** Pages that show the top banner. The campaign page carries its own branding
 *  inside the campaign visual. Decided page by page. */
const SHOW_BANNER: Record<Step, boolean> = {
  loading: false,
  campaign: false,
  terms: true,
  form: true,
  thanks: true,
  closed: true,
};

/** A group's link carries its referral code, `/?code=…`, so the form starts with it filled in and locked. */
const LINK_CODE = normaliseReferralCode(new URLSearchParams(window.location.search).get('code') ?? '');

interface Config {
  closed: boolean;
  /** Every voucher code has a person waiting for it. */
  fullyClaimed?: boolean;
  turnstileSiteKey: string | null;
}

/**
 * Campaign → Terms → Form → Thank you. Steps live in memory and in history
 * state, so the phone's back button moves between them; a reload starts at the
 * campaign page.
 */
export default function App() {
  const [step, setStep] = useState<Step>('loading');
  const [config, setConfig] = useState<Config>({ closed: false, turnstileSiteKey: null });
  const [closedReason, setClosedReason] = useState<ClosedReason>('ended');
  const [submittedEmail, setSubmittedEmail] = useState('');
  const [termsRead, setTermsRead] = useState(false);

  const go = (next: Step) => {
    setStep(next);
    window.history.pushState({ step: next }, '');
    window.scrollTo({ top: 0 });
  };

  useEffect(() => {
    fetch('/api/config')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((c: Config) => {
        setConfig(c);
        if (c.closed || c.fullyClaimed) setClosedReason(c.closed ? 'ended' : 'full');
        setStep(c.closed || c.fullyClaimed ? 'closed' : 'campaign');
      })
      .catch((err) => {
        // The form shows its own "security check unavailable" message.
        console.error('Failed to load config:', err);
        setStep('campaign');
      });

    window.history.replaceState({ step: 'campaign' }, '');
    const onPop = (e: PopStateEvent) => {
      const s = e.state?.step as Step | undefined;
      // Back from thank-you → a fresh, empty form; anything else steps back normally.
      setStep(s === 'terms' || s === 'form' ? s : 'campaign');
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  return (
    <div className="min-h-screen bg-white text-[#1d1d1f] flex flex-col items-center font-sans">
      {/* 672px of content on desktop/tablet (+16px gutters); full width on phones. */}
      <div
        className={`w-full max-w-[704px] flex flex-col flex-1 ${step === 'campaign' ? '' : 'pb-12'}`}
      >
        {SHOW_BANNER[step] && <PageBanner />}
        <main className="w-full flex-1 flex flex-col">
          {step === 'loading' && (
            <p className="py-24 text-center text-[14px] text-[#86868b] animate-pulse">Loading…</p>
          )}
          {step === 'campaign' && <Campaign onParticipate={() => go('terms')} />}
          {step === 'terms' && (
            <Terms
              alreadyRead={termsRead}
              onAgree={() => {
                setTermsRead(true);
                go('form');
              }}
            />
          )}
          {step === 'form' && (
            <FormScreen
              turnstileSiteKey={config.turnstileSiteKey}
              initialCode={LINK_CODE}
              onSubmitted={(email) => {
                setSubmittedEmail(email);
                go('thanks');
              }}
              onClosed={(reason) => {
                setClosedReason(reason);
                go('closed');
              }}
            />
          )}
          {step === 'thanks' && <ThankYou email={submittedEmail} />}
          {step === 'closed' && <Closed reason={closedReason} />}
        </main>
      </div>

      <PageFooter />
    </div>
  );
}

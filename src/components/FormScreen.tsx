import React, { useState } from 'react';
import {
  SubmissionSchema,
  toFieldErrors,
  type FieldErrors,
  type SubmissionInput,
} from '../../lib/validation/form.js';
import { useTurnstile } from '../useTurnstile.js';
import { PrimaryButton } from './PrimaryButton.js';

interface FormScreenProps {
  turnstileSiteKey: string | null;
  onSubmitted: (email: string) => void;
  /** The campaign ended, or every voucher has been claimed, while the form was open. */
  onClosed: (reason: 'ended' | 'full') => void;
  /** Referral code from the link the person opened. Blank if they must type it. */
  initialCode: string;
}

type TextField = 'referralCode' | 'fullName' | 'phone' | 'email' | 'companyName';

const FIELDS: Array<{
  name: TextField;
  label: string;
  type: string;
  placeholder: string;
  autoComplete: string;
  inputMode?: React.HTMLAttributes<HTMLInputElement>['inputMode'];
}> = [
  { name: 'referralCode', label: 'Referral Code', type: 'text', placeholder: 'From your email or message', autoComplete: 'off' },
  { name: 'fullName', label: 'Full Name', type: 'text', placeholder: 'Ahmad Farhan', autoComplete: 'name' },
  { name: 'phone', label: 'Phone No.', type: 'tel', placeholder: '012-345 6789', autoComplete: 'tel', inputMode: 'tel' },
  { name: 'email', label: 'Email', type: 'email', placeholder: 'name@company.com', autoComplete: 'email', inputMode: 'email' },
  { name: 'companyName', label: 'Company Name', type: 'text', placeholder: 'Company Sdn Bhd', autoComplete: 'organization' },
];

const EMPTY: Record<TextField, string> = {
  referralCode: '',
  fullName: '',
  phone: '',
  email: '',
  companyName: '',
};

/** Page 2 — the campaign form. */
export const FormScreen: React.FC<FormScreenProps> = ({
  turnstileSiteKey,
  onSubmitted,
  onClosed,
  initialCode,
}) => {
  const [values, setValues] = useState({ ...EMPTY, referralCode: initialCode });
  // A code from a link can't be edited, unless it turns out to be wrong: then the person must be able to fix it.
  const [codeLocked, setCodeLocked] = useState(initialCode !== '');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const turnstile = useTurnstile(turnstileSiteKey);

  const clearError = (name: keyof FieldErrors) => {
    if (!fieldErrors[name]) return;
    const next = { ...fieldErrors };
    delete next[name];
    setFieldErrors(next);
    if (Object.keys(next).length === 0) setGeneralError(null);
  };

  const showErrors = (errors: FieldErrors) => {
    setFieldErrors(errors);
    if (errors.referralCode) setCodeLocked(false);
    const first = FIELDS.map((f) => f.name).find((n) => errors[n]);
    if (first) document.getElementById(`field-${first}`)?.focus();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoading) return;

    // The form is only reachable after "I Agree" on the T&C page.
    const input: SubmissionInput = { ...values, termsAccepted: true };
    const parsed = SubmissionSchema.safeParse(input);
    if (!parsed.success) {
      const errors = toFieldErrors(parsed.error);
      showErrors(errors);
      setGeneralError('Please check the highlighted fields.');
      return;
    }

    if (!turnstile.token) {
      setGeneralError('Please wait a moment while we verify your browser, then try again.');
      return;
    }

    setIsLoading(true);
    setGeneralError(null);
    setFieldErrors({});

    try {
      const res = await fetch('/api/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...input, turnstileToken: turnstile.token }),
      });
      const data = await res.json().catch(() => ({}));

      if (res.ok) {
        onSubmitted(parsed.data.email);
        return;
      }

      turnstile.reset();

      if (res.status === 410) {
        onClosed(data.code === 'FULLY_CLAIMED' ? 'full' : 'ended');
        return;
      }
      if (res.status === 400 && data.fields) {
        showErrors(data.fields);
      }
      setGeneralError(data.error || 'Something went wrong. Please try again.');
    } catch {
      turnstile.reset();
      setGeneralError('Connection problem. Please check your internet and try again.');
    } finally {
      setIsLoading(false);
    }
  };

  const verifying = !!turnstileSiteKey && !turnstile.token && !turnstile.failed;
  const unavailable = !turnstileSiteKey || turnstile.failed;

  return (
    <div className="w-full px-4 py-2">
      <div className="text-center mb-8">
        <h1 className="text-[28px] font-bold tracking-tight mb-2 leading-tight">Your Details</h1>
        <p className="text-[15px] text-[#86868b] leading-relaxed max-w-[380px] mx-auto">
          Fill in your details below. Your ZUS Coffee voucher will be sent to the email you provide.
        </p>
      </div>

      <form onSubmit={handleSubmit} noValidate className="space-y-5">
        {FIELDS.map((field) => {
          const error = fieldErrors[field.name];
          const locked = field.name === 'referralCode' && codeLocked;
          return (
            <div key={field.name}>
              <label htmlFor={`field-${field.name}`} className="block text-[13px] font-medium mb-1.5">
                {field.label}
              </label>
              <input
                id={`field-${field.name}`}
                name={field.name}
                type={field.type}
                inputMode={field.inputMode}
                autoComplete={field.autoComplete}
                autoCapitalize={field.name === 'referralCode' ? 'characters' : undefined}
                value={values[field.name]}
                readOnly={locked}
                onChange={(e) => {
                  setValues({ ...values, [field.name]: e.target.value });
                  clearError(field.name);
                }}
                placeholder={field.placeholder}
                aria-invalid={!!error}
                aria-describedby={error ? `error-${field.name}` : undefined}
                className={`w-full h-[48px] px-3.5 text-[16px] border rounded-[12px] focus:outline-none transition ${
                  locked
                    ? 'bg-[#e8e8ed] text-[#515154] font-medium cursor-default'
                    : 'bg-[#f5f5f7] focus:bg-white focus:border-[#1d1d1f]'
                } ${error ? 'border-[#d70015]' : 'border-[#e5e5e7]'}`}
              />
              {error && (
                <p id={`error-${field.name}`} className="mt-1 text-[12px] text-[#d70015] font-medium">
                  {error}
                </p>
              )}
            </div>
          );
        })}

        {/* Turnstile renders here; invisible unless a challenge is needed. */}
        <div ref={turnstile.containerRef} className="flex justify-center empty:hidden" />

        {unavailable && (
          <p role="alert" className="text-center text-[13px] text-[#d70015]">
            We couldn't load the security check. Please refresh the page, or turn off any content
            blocker and try again.
          </p>
        )}

        {generalError && (
          <div
            role="alert"
            className="p-3 bg-[#fff2f2] border border-[#ffcccc] rounded-[12px] text-center text-[14px] text-[#d70015] font-medium"
          >
            {generalError}
          </div>
        )}

        <PrimaryButton type="submit" disabled={isLoading || verifying || unavailable}>
          {isLoading ? 'Submitting…' : verifying ? 'Verifying…' : 'Submit'}
        </PrimaryButton>
      </form>
    </div>
  );
};


import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { SubmissionSchema, toFieldErrors } from '../lib/validation/form.js';
import { getDataAdapter, type DataAdapter, type DataEnv } from '../lib/data/adapter.js';
import { verifyTurnstile } from '../lib/security/turnstile.js';

/**
 * API for the campaign form. Static assets (the React app) are served by
 * Workers Assets; only `/api/*` reaches this Worker (see `run_worker_first`
 * in wrangler.jsonc).
 */
interface Env extends DataEnv {
  SUBMIT_LIMITER: RateLimit;
  CAMPAIGN_END_ISO?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
}

const app = new Hono<{ Bindings: Env }>();

/**
 * The same email + phone within this window is treated as a repeat of the
 * same entry (double tap, back-and-resubmit) and not stored again. Genuine
 * repeats outside it are kept for the team to review in submissions_export.
 */
const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;

const INVALID_REFERRAL_CODE =
  "That referral code isn't valid. Please check your invitation email or message and enter it exactly as shown.";

app.use('/api/*', secureHeaders());

/**
 * Closed when now ≥ CAMPAIGN_END_ISO. Blank means no closing date. An
 * unparseable value fails closed — a typo should be noticed on the first page
 * load after deploy, not discovered after the campaign was meant to end.
 */
function isClosed(env: Env): boolean {
  const raw = env.CAMPAIGN_END_ISO?.trim();
  if (!raw) return false;
  const endsAt = Date.parse(raw);
  if (Number.isNaN(endsAt)) {
    console.error(`CAMPAIGN_END_ISO is not a valid date: "${raw}". Treating campaign as closed.`);
    return true;
  }
  return Date.now() >= endsAt;
}

/**
 * True once every active group is full, which closes the site for everyone. One
 * full group alone does not: the form cannot know a visitor's group until they
 * submit, and `enterCampaign` stops that group then. A failed check leaves the
 * form open: if the database is down the entry fails anyway, and a working form
 * must never be closed by a glitch.
 */
async function isFullyClaimed(store: DataAdapter): Promise<boolean> {
  try {
    return await store.allGroupsFull();
  } catch (err) {
    console.error('Voucher capacity check failed:', err);
    return false;
  }
}

app.get('/api/config', async (c) => {
  c.header('Cache-Control', 'no-store');
  const closed = isClosed(c.env);
  return c.json({
    closed,
    fullyClaimed: closed ? false : await isFullyClaimed(getDataAdapter(c.env)),
    turnstileSiteKey: c.env.TURNSTILE_SITE_KEY || null,
  });
});

app.post('/api/submit', async (c) => {
  if (isClosed(c.env)) {
    return c.json({ code: 'CLOSED', error: 'This campaign has ended.' }, 410);
  }

  // Set by Cloudflare's edge; a client cannot spoof it on a Worker.
  const ip = c.req.header('cf-connecting-ip') || 'unknown';

  const { success: withinLimit } = await c.env.SUBMIT_LIMITER.limit({ key: ip });
  if (!withinLimit) {
    return c.json(
      { code: 'RATE_LIMITED', error: 'Too many attempts. Please wait a minute and try again.' },
      429
    );
  }

  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return c.json({ code: 'BAD_REQUEST', error: 'Invalid request.' }, 400);
  }

  // Validate before Turnstile: tokens are single-use, so a typo in the email
  // should not burn one.
  const parsed = SubmissionSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        code: 'INVALID_FIELDS',
        error: 'Please check the highlighted fields.',
        fields: toFieldErrors(parsed.error),
      },
      400
    );
  }

  if (!c.env.TURNSTILE_SECRET_KEY) {
    console.error('TURNSTILE_SECRET_KEY is not set. Refusing submissions.');
    return c.json({ code: 'SERVER_ERROR', error: 'Something went wrong. Please try again later.' }, 500);
  }

  const human = await verifyTurnstile(
    (body as Record<string, unknown>).turnstileToken,
    c.env.TURNSTILE_SECRET_KEY,
    ip === 'unknown' ? undefined : ip
  );
  if (!human) {
    return c.json(
      { code: 'BOT_CHECK_FAILED', error: 'We could not verify you are human. Please try again.' },
      403
    );
  }

  const data = parsed.data;
  const now = new Date().toISOString();
  const store = getDataAdapter(c.env);

  try {
    const since = new Date(Date.now() - DUPLICATE_WINDOW_MS).toISOString();
    if (await store.hasRecentSubmission(data.email, data.phone, since)) {
      // Same answer as a fresh entry: the person sees the thank-you page either way.
      return c.json({ ok: true }, 201);
    }

    // After Turnstile, so bots cannot try codes freely. Wrong codes are not stored.
    const result = await store.enterCampaign({
      referral_code: data.referralCode,
      full_name: data.fullName,
      phone: data.phone,
      email: data.email,
      company_name: data.companyName,
      // `termsAccepted` is literal `true` in the schema; the server stamps the time.
      terms_accepted_at: now,
    });

    if (result === 'INVALID_CODE') {
      return c.json(
        {
          code: 'INVALID_REFERRAL_CODE',
          error: 'Please check the highlighted fields.',
          fields: { referralCode: INVALID_REFERRAL_CODE },
        },
        400
      );
    }
    if (result === 'FULL') {
      return c.json({ code: 'FULLY_CLAIMED', error: 'All vouchers have been claimed.' }, 410);
    }
  } catch (err) {
    console.error('Submission insert failed:', err);
    return c.json({ code: 'SERVER_ERROR', error: 'Something went wrong. Please try again.' }, 500);
  }

  return c.json({ ok: true }, 201);
});

app.all('/api/*', (c) => c.json({ code: 'NOT_FOUND', error: 'Not found.' }, 404));

export default {
  fetch: app.fetch,

  /**
   * Daily cron (see `triggers` in wrangler.jsonc). Supabase pauses free
   * projects after a period without activity; one tiny read a day prevents
   * the form from failing because the database went to sleep.
   */
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(
      getDataAdapter(env)
        .ping()
        .then(() => console.log('Keep-alive ping OK'))
        .catch((err) => console.error('Keep-alive ping failed:', err))
    );
  },
} satisfies ExportedHandler<Env>;

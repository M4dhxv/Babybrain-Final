import { NextResponse } from 'next/server';
import { Resend } from 'resend';
import { createClient } from '@supabase/supabase-js';
import { renderEmail } from '@/lib/emails/render';
import { rateLimited, clientIp } from '@/lib/rate-limit';
import { guardOperationalRecipients } from '@/lib/deployment-guard';

/**
 * Contact form on /contact — stores the message, then emails the support inbox.
 *
 * QA: "Bottom of contact page… could we add a contact form here which sends to
 * the e-mail?" Open to signed-out visitors by design, so it's rate-limited per
 * IP and the reply-to is set to the sender so support can just hit reply.
 *
 * QA round 3: the form failed with "We couldn't send that just now". Resend was
 * rejecting the send because EMAIL_FROM is still its shared testing sender
 * (`onboarding@resend.dev`), which may only deliver to the Resend account
 * owner's own address — so nothing reached hello@babybrain.sg, and the real
 * reason was swallowed. Now every message is written to `contact_messages`
 * first, so a delivery failure can never lose a parent's enquiry, and the
 * underlying Resend error is logged instead of discarded.
 */

const SUPPORT_INBOX = process.env.SUPPORT_EMAIL ?? 'hello@babybrain.sg';

// Small in-memory throttle: 5 messages per IP per 10 minutes. Good enough to
// stop casual abuse on a single instance; swap for a shared store if we scale
// the API out horizontally.
const WINDOW_SECONDS = 10 * 60;
const MAX_PER_WINDOW = 5;

export async function POST(request: Request) {
  const ip = clientIp(request);

  // Shared, serverless-safe rate limit (migration 00080). The old in-process
  // Map reset per instance, so it barely throttled a distributed caller on
  // Vercel. Requires the service role; if it isn't configured, fall through
  // (the store below is unavailable too, so nothing is amplified).
  const storeUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const storeKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const admin = storeUrl && storeKey ? createClient(storeUrl, storeKey, { auth: { persistSession: false } }) : null;
  if (admin && (await rateLimited(admin, `contact:${ip}`, MAX_PER_WINDOW, WINDOW_SECONDS))) {
    return NextResponse.json(
      { error: "You've sent a few messages already — please email hello@babybrain.sg directly." },
      { status: 429 }
    );
  }

  const { name, email, subject, message } = (await request.json().catch(() => ({}))) as {
    name?: string;
    email?: string;
    subject?: string;
    message?: string;
  };

  if (!name?.trim() || !message?.trim()) {
    return NextResponse.json({ error: 'Name and message are required' }, { status: 400 });
  }
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) {
    return NextResponse.json({ error: 'A valid email address is required' }, { status: 400 });
  }
  if (message.length > 5000) {
    return NextResponse.json({ error: 'That message is too long' }, { status: 400 });
  }

  // Record it before attempting delivery, so the message survives an email
  // outage. Service role because `contact_messages` is deliberately unreadable
  // and unwritable by anon/authenticated. Reuses the `admin` client built above.
  let storedId: string | null = null;
  if (admin) {
    const { data, error: storeErr } = await admin
      .from('contact_messages')
      .insert({
        name: name.trim(),
        email: email.trim(),
        subject: subject?.trim() || null,
        message: message.trim(),
      })
      .select('id')
      .single();
    if (storeErr) {
      console.error('[contact] could not store message:', storeErr.message);
    } else {
      storedId = (data as { id: string }).id;
    }
  }

  const markSent = async (emailed: boolean, emailError?: string) => {
    if (!storedId || !admin) return;
    await admin
      .from('contact_messages')
      .update({ emailed, email_error: emailError ?? null })
      .eq('id', storedId);
  };

  if (!process.env.RESEND_API_KEY) {
    console.error('[contact] RESEND_API_KEY is not set — message stored only.');
    await markSent(false, 'RESEND_API_KEY not set');
    // The message is safely stored, so don't make the parent retype it.
    if (storedId) return NextResponse.json({ sent: true, delivered: false });
    return NextResponse.json(
      { error: 'Email is not configured — please write to hello@babybrain.sg.' },
      { status: 503 }
    );
  }

  // On a non-production deployment (e.g. the test project), never deliver to
  // a real inbox even if SUPPORT_EMAIL is misconfigured to point at one — see
  // lib/deployment-guard.ts.
  const [guardedInbox] = guardOperationalRecipients([SUPPORT_INBOX]);
  if (!guardedInbox) {
    console.error(`[contact] blocked send — SUPPORT_EMAIL resolves to a production-only inbox on a non-production deployment (VERCEL_URL=${process.env.VERCEL_URL})`);
    await markSent(false, 'blocked: production-only recipient on non-prod deployment');
    if (storedId) return NextResponse.json({ sent: true, delivered: false });
    return NextResponse.json({ error: 'Email is not configured for this environment.' }, { status: 503 });
  }

  const resend = new Resend(process.env.RESEND_API_KEY);
  // Branded like every other BabyBrain email — this used to go out as a bare
  // unstyled block, which is what QA saw arriving in the inbox.
  // babybrain.sg is a "coming soon" placeholder, not the deployed app — see
  // scripts/stripe/setup-stripe-portal.mjs. Falls back to the known-working host.
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'https://babybrain-final.vercel.app';
  const rendered = renderEmail(
    'contact_received',
    {
      subject: subject?.trim() || null,
      from_name: name.trim(),
      from_email: email.trim(),
      message: message.trim(),
    },
    { appUrl }
  )!;
  const { error } = await resend.emails.send({
    from: process.env.EMAIL_FROM ?? 'BabyBrain <hello@updates.babybrain.sg>',
    to: guardedInbox,
    replyTo: email.trim(),
    subject: rendered.subject,
    html: rendered.html,
  });

  if (error) {
    // Log the real reason. A generic 502 here is what made this undiagnosable:
    // the usual cause is an unverified sending domain, and that never surfaced.
    console.error(
      `[contact] Resend rejected the send from "${process.env.EMAIL_FROM ?? '(default)'}" ` +
        `to "${guardedInbox}": ${error.name ?? 'error'} — ${error.message}`
    );
    await markSent(false, `${error.name ?? 'error'}: ${error.message}`);
    // Stored safely, so the parent has done their bit — don't show a failure
    // and lose what they typed. It's in the admin inbox either way.
    if (storedId) return NextResponse.json({ sent: true, delivered: false });
    return NextResponse.json(
      { error: "We couldn't send that just now — please email hello@babybrain.sg." },
      { status: 502 }
    );
  }

  await markSent(true);
  return NextResponse.json({ sent: true, delivered: true });
}

/**
 * BabyBrain branded transactional email templates (per the "E-mail Flows" spec).
 *
 * Each notification `type` maps to a template that produces { subject, html }
 * from the notification's `data` payload. The webhook
 * (app/api/webhooks/notifications) looks the type up here and sends via Resend;
 * unknown types fall back to a generic layout so nothing ever fails to send.
 *
 * Format (from the spec): white background, Fredoka Light 300 / 18px / #767676,
 * centred logo, left-aligned copy, footer with wordmark + Instagram + profile /
 * unsubscribe links. Sender "Katie from BabyBrain <hello@babybrain.sg>",
 * reply-to hello@babybrain.sg (set by the sender, not here).
 */

import { isSitePath } from '@/lib/notification-links';

const IG_URL = process.env.EMAIL_INSTAGRAM_URL ?? 'https://www.instagram.com/babybrainsg';
const PINK = '#FA5D93';

export type EmailData = Record<string, unknown>;
export interface EmailCtx {
  appUrl: string;
  recipientName?: string | null;
  /** Which app the footer's "Update your profile" / "Unsubscribe" links point
   *  into. renderEmail() sets this from the template type (every `provider_*`
   *  key is a vendor template) — callers don't need to pass it themselves. */
  audience?: 'parent' | 'provider';
  /** 'events' = the launch-event footer: Instagram, Sign up, Explore activities (no profile /
   *  unsubscribe links - registrants usually don't have an account).
   *  'auth' = account emails (confirm, reset, log-in link): the standard footer. They went
   *  Instagram-only on 13 Oct; the unsubscribe link is back because mail providers treat a
   *  message without one as more likely junk. */
  footer?: 'events' | 'auth';
}
export interface RenderedEmail {
  subject: string;
  html: string;
}

// ---- helpers ----
/** HTML-escape an untrusted value for interpolation into an email body. Exported
 *  so callers assembling their own fallback HTML (e.g. the notifications webhook)
 *  escape user-supplied fields the same way every template here already does. */
export const esc = (v: unknown): string =>
  String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

const str = (d: EmailData, k: string): string | undefined => {
  const v = d[k];
  return v == null || v === '' ? undefined : String(v);
};

/** What a make-up token notification is worth, e.g. "$25.00" (00276); undefined for one sent before tokens carried an amount. */
const tokenAmount = (d: EmailData): string | undefined => {
  const c = Number(d.amount_cents);
  return Number.isFinite(c) && c > 0 ? `${(c / 100).toFixed(2)}` : undefined;
};

const greet = (name?: string | null) => `Hi ${name ? esc(name) : 'there'} 👋`;
const p = (html: string) => `<p style="margin:0 0 16px">${html}</p>`;
const bold = (t: string) => `<strong style="color:#4a4a4a">${esc(t)}</strong>`;
const sign = `<p style="margin:24px 0 0">All the best,<br/>Katie<br/>Founder, BabyBrain</p>`;

// `path` is normally a root-relative path ("/activity?slug=…#reviews") that the
// notification producer supplies; prefix it with the app origin. If a caller
// (or a stale `data` payload) hands us a full URL, use it as-is rather than
// concatenating a second origin in front of it. Anything else ("@host",
// "//host") would make `${appUrl}${path}` another site, so it falls back to the
// home page. Escaped, so a quote in the data can't break out of the attribute.
const absUrl = (ctx: EmailCtx, path: string) =>
  esc(/^https?:\/\//i.test(path) ? path : isSitePath(path) ? `${ctx.appUrl}${path}` : `${ctx.appUrl}/`);
/** Where a vendor changes one session's capacity: that session's Manage schedule (vendor Activities ?session=).
 *  Derived from session_id, so it also fixes notifications stored with an older, less exact link. */
const manageSessionUrl = (d: EmailData): string => {
  const id = str(d, 'session_id');
  return id && /^[0-9a-f-]{36}$/i.test(id) ? `/vendor/#/activities?session=${id}` : str(d, 'url') ?? '/vendor';
};
const link = (ctx: EmailCtx, path: string, label: string) =>
  `<a href="${absUrl(ctx, path)}" style="color:${PINK};font-weight:400;text-decoration:underline">${esc(label)}</a>`;

/** Bold activity name + date/time / duration / address block, when present.
 *  `includeType` adds the provider's business name as a trailing line — the
 *  email-flows spec doesn't call for it on every template that uses this
 *  block (e.g. booking_confirmed lists just name/date/duration/address). */
function details(d: EmailData, includeType = true): string {
  const rows = [
    str(d, 'activity_name') ? bold(str(d, 'activity_name')!) : null,
    str(d, 'date_time'),
    str(d, 'duration'),
    str(d, 'address'),
    includeType ? str(d, 'type') : null,
  ].filter(Boolean).map((r) => (r!.startsWith('<strong') ? r : esc(r!)));
  return rows.length ? `<p style="margin:0 0 16px">${rows.join('<br/>')}</p>` : '';
}

/** Accent-rail activity card for suggested_activities — a pink-tinted fill
 *  with a solid left rail, chosen (option B of 4) over a plain detail list
 *  so a multi-activity digest reads as distinct picks rather than one long
 *  block of text. */
function activityCard(ctx: EmailCtx, a: EmailData): string {
  const name = str(a, 'activity_name');
  const metaLine = [str(a, 'date_time'), str(a, 'duration')].filter(Boolean).join(' · ');
  const metaRows = [metaLine, str(a, 'address'), str(a, 'type')].filter(Boolean).map((r) => esc(r!));
  const href = absUrl(ctx, str(a, 'url') ?? '/explore');
  return `<div style="background:#FCEFF4;border-left:4px solid ${PINK};border-radius:4px 10px 10px 4px;padding:16px 20px 18px 18px;margin:0 0 12px">
    ${name ? `<h3 style="margin:0 0 8px;font-size:16.5px;font-weight:600;color:#3a3a3a;font-family:'Fredoka','Helvetica Neue',Arial,sans-serif">${esc(name)}</h3>` : ''}
    ${metaRows.length ? `<div style="font-size:14.5px;color:#767676;line-height:1.75">${metaRows.join('<br/>')}</div>` : ''}
    <a href="${href}" style="display:inline-block;margin-top:10px;color:${PINK};font-weight:600;font-size:14.5px;text-decoration:none">Book now →</a>
  </div>`;
}

function layout(ctx: EmailCtx, inner: string): string {
  const { appUrl } = ctx;
  // The vendor portal is a HashRouter SPA under /vendor/ — a plain
  // /vendor/settings 404s. Mirrors vendorPageUrl() in lib/cors.ts, which
  // can't be reused here directly since it needs a Request to read the
  // origin from, and this layout only has the already-resolved appUrl.
  const [profileHref, unsubscribeHref] =
    ctx.audience === 'provider'
      ? [`${appUrl}/vendor/#/settings`, `${appUrl}/vendor/#/settings?unsubscribe=1`]
      : [`${appUrl}/profile`, `${appUrl}/profile?unsubscribe=1`];
  return `<div style="background:#FFFFFF;margin:0;padding:0">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;font-family:'Fredoka','Helvetica Neue',Arial,sans-serif;font-weight:300;font-size:18px;line-height:1.6;color:#767676">
    <div style="text-align:center;margin-bottom:28px">
      <img src="${appUrl}/assets/brand/logo-stacked.png" alt="BabyBrain" width="150" style="max-width:150px;height:auto" />
    </div>
    <div style="text-align:left">${inner}</div>
    <div style="text-align:center;margin-top:40px;padding-top:24px;border-top:1px solid #eee">
      <img src="${appUrl}/assets/brand/logo-horizontal.png" alt="BabyBrain" width="132" style="max-width:132px;height:auto;margin-bottom:12px" /><br/>
      <a href="${IG_URL}" style="color:#767676;text-decoration:none;font-size:14px">Follow us on Instagram <img src="${appUrl}/assets/brand/instagram.png" alt="Instagram" width="15" height="15" style="width:15px;height:15px;vertical-align:-2px;border:0" /></a>
      ${ctx.footer === 'events'
        ? `<div style="margin-top:10px;font-size:14px;color:#9a9a9a">
        <a href="${appUrl}/onboarding" style="color:#767676;text-decoration:none">Sign up</a> &nbsp;·&nbsp;
        <a href="${appUrl}/explore" style="color:#767676;text-decoration:none">Explore activities</a>
      </div>`
        : `<div style="margin-top:10px;font-size:13px;color:#9a9a9a">
        <a href="${profileHref}" style="color:#9a9a9a">Update your profile</a> &nbsp;·&nbsp;
        <a href="${unsubscribeHref}" style="color:#9a9a9a">Unsubscribe</a>
      </div>`}
    </div>
  </div>
</div>`;
}

// A subject line is plain text, not HTML: templates that pass a name through
// esc() would otherwise show "Inspire Mum &amp; Baby" in the inbox. Undo the
// escaping here so every template's subject reads correctly.
const plainSubject = (s: string): string =>
  s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[e as string] as string));

const wrap = (ctx: EmailCtx, subject: string, inner: string): RenderedEmail => ({ subject: plainSubject(subject), html: layout(ctx, inner) });

// Benefit bullet list used across welcome/nudge emails.
const bullets = (items: string[]) =>
  `<ul style="margin:0 0 16px;padding-left:20px">${items.map((i) => `<li style="margin:0 0 6px">${esc(i)}</li>`).join('')}</ul>`;

// Weekly suggested activities used to be listed here, but they ship on the free
// plan now, so naming them as a reason to upgrade no longer made sense.
const PARENT_UPGRADE_BENEFITS = [
  'Packages & make-up tokens booked through BabyBrain saved in one place',
  'Messaging other parents booked on the same activity and subscribed vendors',
  'And more!',
];

/** Big pink call-to-action button, for the auth emails. */
const cta = (href: string, label: string) =>
  `<p style="margin:0 0 20px"><a href="${esc(href)}" style="display:inline-block;background:${PINK};color:#ffffff;font-weight:600;font-size:16px;text-decoration:none;padding:14px 28px;border-radius:11px">${esc(label)}</a></p>`;

/** "Add to calendar" button for a confirmed booking. Points at the public
 *  .ics endpoint (a plain link that iOS, Android and desktop calendars all open
 *  directly), built from the same fields the parent already sees. Empty when
 *  the payload has no real start time. */
function calendarButton(d: EmailData, ctx: EmailCtx): string {
  const start = str(d, 'starts_at');
  const title = str(d, 'activity_name');
  if (!start || !title || Number.isNaN(new Date(start).getTime())) return '';
  const q = new URLSearchParams({ t: title, s: start });
  if (str(d, 'ends_at')) q.set('e', str(d, 'ends_at')!);
  const venue = str(d, 'calendar_venue') ?? str(d, 'address');
  if (venue) q.set('v', venue);
  const href = `${ctx.appUrl}/api/public/calendar?${q.toString()}`;
  return `<p style="margin:0 0 20px"><a href="${esc(href)}" style="display:inline-block;background:${PINK};color:#ffffff;font-weight:600;font-size:16px;text-decoration:none;padding:14px 28px;border-radius:11px">📅 Add to calendar</a></p>`;
}

/** Every class of a term in one calendar link: base64url JSON for
 *  /api/public/calendar?d= (60 events, 8000 characters at most). The venue is
 *  dropped, then later classes, if the link would be too long. */
function termCalendarButton(d: EmailData, ctx: EmailCtx): string {
  const sessions = Array.isArray(d.sessions) ? (d.sessions as { s?: string; e?: string }[]) : [];
  const title = [str(d, 'activity_name'), str(d, 'term_name')].filter(Boolean).join(' · ');
  if (!title || sessions.length === 0) return '';
  const venue = str(d, 'calendar_venue') ?? str(d, 'address');
  const encode = (list: typeof sessions, withVenue: boolean) =>
    Buffer.from(JSON.stringify(list.map((x) => ({ t: title, s: x.s, e: x.e, ...(withVenue && venue ? { v: venue } : {}) }))), 'utf8').toString('base64url');
  let list = sessions.slice(0, 60);
  let enc = encode(list, true);
  if (enc.length > 8000) enc = encode(list, false);
  while (enc.length > 8000 && list.length > 1) {
    list = list.slice(0, Math.floor(list.length * 0.8));
    enc = encode(list, false);
  }
  const href = `${ctx.appUrl}/api/public/calendar?d=${enc}`;
  return `<p style="margin:0 0 20px"><a href="${esc(href)}" style="display:inline-block;background:${PINK};color:#ffffff;font-weight:600;font-size:16px;text-decoration:none;padding:14px 28px;border-radius:11px">📅 Add all ${list.length} classes to calendar</a></p>`;
}

/** A term's first to last class ("Sat 7 Nov to Sat 23 Jan 2027"), from the notification's `sessions`. */
function termDateRange(d: EmailData): string | undefined {
  const starts = (Array.isArray(d.sessions) ? (d.sessions as { s?: string }[]) : [])
    .map((x) => (x?.s ? new Date(x.s) : null))
    .filter((x): x is Date => !!x && !Number.isNaN(x.getTime()))
    .sort((a, b) => a.getTime() - b.getTime());
  if (starts.length === 0) return undefined;
  const fmt = (x: Date, year: boolean) =>
    x.toLocaleDateString('en-GB', { timeZone: 'Asia/Singapore', weekday: 'short', day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) }).replace(',', '');
  const first = starts[0];
  const last = starts[starts.length - 1];
  const sameYear = first.toLocaleDateString('en-GB', { timeZone: 'Asia/Singapore', year: 'numeric' }) === last.toLocaleDateString('en-GB', { timeZone: 'Asia/Singapore', year: 'numeric' });
  return starts.length === 1 ? fmt(first, true) : `${fmt(first, !sameYear)} to ${fmt(last, true)}`;
}

const fallbackLink = (href: string) =>
  `<p style="margin:0 0 16px;font-size:14px;color:#9a9a9a">Or paste this into your browser:<br/><span style="word-break:break-all">${esc(href)}</span></p>`;

/** Shared by package_expiry_changed / make_up_token_expiry_changed. */
function expiryChanged(d: EmailData, ctx: EmailCtx, kind: string, subject: string, label: string, fallbackUrl: string): RenderedEmail {
  const name = str(d, 'activity_name') ?? str(d, 'package_name');  // package notices carry neither today; the sentence just reads without it
  const until = str(d, 'expires_on');
  const url = str(d, 'url') ?? fallbackUrl;
  return wrap(ctx, `${subject} 👶🧠`,
    p(greet(ctx.recipientName)) +
    p(`${bold(str(d, 'provider_name') ?? 'Your provider')} has updated the validity of your ${kind}${name ? ` for ${bold(name)}` : ''}${until ? `. It is now valid until ${bold(until)}` : ''}.`) +
    cta(/^https?:\/\//i.test(url) ? url : `${ctx.appUrl}${url}`, label) +
    sign);
}

/** The launch-event confirmation (copy agreed with Aman): used for a registration that was confirmed
 *  straight away and, with an `intro`, for a waitlisted party that has just been promoted. */
function launchConfirmation(d: EmailData, ctx: EmailCtx, intro?: string): RenderedEmail {
  const c: EmailCtx = { ...ctx, footer: 'events' };
  const slot = str(d, 'slot_label');
  const others = str(d, 'others');
  const rsvp = str(d, 'rsvp_href');
  const when = [
    `${esc(str(d, 'date_text') ?? '')}${slot ? `, ${bold(slot)}` : ''}`,
    esc(str(d, 'duration') ?? '1 hour'),
    str(d, 'venue') ? esc(str(d, 'venue')!) : null,
    str(d, 'address') ? esc(str(d, 'address')!) : null,
    others ? `Other attendees: ${bold(others)}` : null,
  ].filter(Boolean).join('<br/>');
  return wrap(c, 'BabyBrain Launch Event Confirmation',
    p(`Hi ${bold(ctx.recipientName ?? 'there')}👋`) +
    (intro ? p(esc(intro)) : '') +
    p('We are delighted to confirm your place at the BabyBrain Launch Event:') +
    p(when) +
    calendarButton(d, c) +
    p('Please do bring grip socks for anyone other than pre-walking babies (including adults), these are mandatory for entry to The Artground.') +
    p(`If you or some of your party are no longer able to attend, please do ${rsvp
      ? `<a href="${esc(rsvp)}" style="color:${PINK};font-weight:600;text-decoration:underline">update the RSVP</a>`
      : bold('update the RSVP')} so we can free up space for others who wish to attend.`) +
    p('We look forward to seeing you!') +
    sign);
}

// ---- template registry ----
type Template = (d: EmailData, ctx: EmailCtx) => RenderedEmail;

const T: Record<string, Template> = {
  // ————————————————— Account / auth —————————————————
  // These replace Supabase's default unbranded auth emails; they are sent by
  // app/api/auth/send-email (the Supabase "Send Email" auth hook).
  auth_confirm_signup: (d, ctx) =>
    wrap({ ...ctx, footer: 'auth' }, 'Confirm your email 👶🧠',
      p(greet(ctx.recipientName)) +
      // Same order as the Supabase-rendered template in
      // scripts/accounts/brand-supabase-auth-emails.mjs: the code first, the link as backup.
      (str(d, 'token')
        ? p('Welcome to BabyBrain! Just one step to go. Enter this code in BabyBrain to confirm your email and your profile is ready:') +
          `<p style="margin:0 0 20px;font-size:30px;font-weight:700;letter-spacing:5px;color:#4a4a4a">${esc(str(d, 'token') as string)}</p>` +
          p('Or confirm with the button instead:')
        : p('Welcome to BabyBrain! Just one step to go — confirm your email address and your profile is ready.')) +
      cta(str(d, 'action_url') ?? ctx.appUrl, 'Confirm my email') +
      p('The code and link are valid for 24 hours. If you didn’t create a BabyBrain account you can safely ignore this email.') +
      fallbackLink(str(d, 'action_url') ?? ctx.appUrl) +
      sign),

  auth_recovery: (d, ctx) =>
    wrap({ ...ctx, footer: 'auth' }, 'Reset your password 👶🧠',
      p(greet(ctx.recipientName)) +
      p('We received a request to reset the password on your BabyBrain account.') +
      cta(str(d, 'action_url') ?? ctx.appUrl, 'Set a new password') +
      p('This link is valid for one hour. If you didn’t ask for this, nothing has changed — you can ignore this email.') +
      fallbackLink(str(d, 'action_url') ?? ctx.appUrl) +
      sign),

  auth_magic_link: (d, ctx) =>
    wrap({ ...ctx, footer: 'auth' }, 'Your BabyBrain log-in link 👶🧠',
      p(greet(ctx.recipientName)) +
      p('Here’s your link to log in — no password needed.') +
      cta(str(d, 'action_url') ?? ctx.appUrl, 'Log in to BabyBrain') +
      p('This link is valid for one hour and can only be used once.') +
      fallbackLink(str(d, 'action_url') ?? ctx.appUrl) +
      sign),

  auth_email_change: (d, ctx) =>
    wrap({ ...ctx, footer: 'auth' }, 'Confirm your new email 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`Please confirm ${bold(str(d, 'new_email') ?? 'your new email address')} so we can use it for your BabyBrain account.`) +
      cta(str(d, 'action_url') ?? ctx.appUrl, 'Confirm new email') +
      p('If you didn’t request this change, please contact us at hello@babybrain.sg straight away.') +
      fallbackLink(str(d, 'action_url') ?? ctx.appUrl) +
      sign),

  auth_invite: (d, ctx) =>
    wrap({ ...ctx, footer: 'auth' }, 'You’re invited to BabyBrain 👶🧠',
      p(greet(ctx.recipientName)) +
      p('You’ve been invited to join BabyBrain — activities for little ones across Singapore, in one place.') +
      cta(str(d, 'action_url') ?? ctx.appUrl, 'Accept the invitation') +
      fallbackLink(str(d, 'action_url') ?? ctx.appUrl) +
      sign),

  // ————————————————————— Consumers —————————————————————
  parent_welcome_free: (d, ctx) =>
    wrap(ctx, 'Welcome to BabyBrain 👶🧠',
      p(greet()) +
      p('Welcome to BabyBrain!') +
      p('Our mission is to make it easier, simpler and faster for parents in Singapore to find &amp; book activities for their children.') +
      p(`If you haven’t already, you can start discovering what is available for your family’s specific needs and ${link(ctx, '/explore', 'booking activities here')}.`) +
      p(`You can ${link(ctx, '/pricing', 'upgrade your plan')} at any time, to benefit from:`) +
      bullets(PARENT_UPGRADE_BENEFITS) +
      p('If you have any questions or requests, please do not hesitate to reply to this email and we will be sure to get back to you.') +
      p('We look forward to helping you create meaningful experiences for your little ones!') +
      sign),

  parent_welcome_paid: (d, ctx) =>
    wrap(ctx, 'Welcome to BabyBrain 👶🧠',
      p(greet(ctx.recipientName)) +
      p('Welcome to BabyBrain!') +
      p('Our mission is to make it easier, simpler and faster for parents in Singapore to find &amp; book activities for their children.') +
      p(`If you haven’t already, you can start discovering what is available for your family’s specific needs and ${link(ctx, '/explore', 'booking activities here')}.`) +
      p('If you have any questions or requests, please do not hesitate to reply to this email and we will be sure to get back to you.') +
      p('We look forward to helping you create meaningful experiences for your little ones!') +
      sign),

  booking_confirmed: (d, ctx) =>
    wrap(ctx, 'Your booking is confirmed 👶🧠',
      p(greet(ctx.recipientName)) +
      p('Your booking is confirmed as follows:') +
      details(d, false) +
      calendarButton(d, ctx) +
      p(`Want a heads-up before it starts? <a href="${esc(ctx.appUrl)}/profile?tab=settings" style="color:${PINK}">Turn on notifications</a> and we will remind you.`) +
      p('If you have any questions regarding the activity, please reach out to the provider directly. If you do not know how to do that, please reply to this email and we will be happy to help.') +
      p('We hope your family enjoys the activity when it comes!') +
      sign),

  // One email for a whole term enrolment (00244), listing every class, with a
  // single "add all to calendar" link (the bulk form of /api/public/calendar).
  term_enrolled: (d, ctx) => {
    const term = str(d, 'term_name') ?? 'the term';
    const child = str(d, 'child_name');
    const dates = Array.isArray(d.dates) ? (d.dates as unknown[]).map(String) : [];
    // Sheet 3 Dec, row 81: the date line is the term's date range, not the first session's date and time.
    const range = termDateRange(d);
    return wrap(ctx, `${child ? `${child} is` : 'You are'} enrolled in ${term} 👶🧠`,
      p(greet(ctx.recipientName)) +
      p(`${child ? bold(child) + ' is' : 'Your child is'} enrolled in ${bold(term)}. Here are the details:`) +
      details(range ? { ...d, date_time: range } : d, false) +
      (dates.length
        ? p(`<strong>All ${dates.length} classes</strong><br/>${dates.map((x) => esc(x)).join('<br/>')}`)
        : '') +
      termCalendarButton(d, ctx) +
      // Sheet 3 Dec, row 83: not every term lets a family withdraw.
      p(`You can see the term, and manage where vendor policy allows, under ${link(ctx, '/profile?tab=bookings', 'Bookings')}.`) +
      p('If you have any questions regarding the activity, please reach out to the provider directly. If you do not know how to do that, please reply to this email and we will be happy to help.') +
      sign);
  },

  term_reenrol_open: (d, ctx) => {
    const url = str(d, 'url') ?? '/explore';
    return wrap(ctx, `Re-enrol for ${str(d, 'term_name') ?? 'the next term'} 👶🧠`,
      p(greet(ctx.recipientName)) +
      p(`The next term of ${bold(str(d, 'activity_name') ?? 'your class')} is open, and places are held for families already in the class until ${bold(str(d, 'priority_until') ?? 'the end of the week')}.`) +
      cta(/^https?:\/\//i.test(url) ? url : `${ctx.appUrl}${url}`, 'Re-enrol now') +
      p('After that, enrolment opens to everyone.') +
      sign);
  },

  // Joined a full term group's waitlist (join_term_waitlist, 00260). The
  // mid-term line states the vendor's own rule: a waitlisted family pays what
  // any family joining that day pays, so this never promises a lower price.
  term_waitlist_joined: (d, ctx) => {
    const term = str(d, 'term_name') ?? 'the term';
    const child = str(d, 'child_name');
    const first = str(d, 'first_session');
    const reduceBy = Number(d.reduce_by_cents ?? 0);
    return wrap(ctx, `You're on the waitlist for ${term} 👶🧠`,
      p(greet(ctx.recipientName)) +
      p(`${child ? bold(child) + ' is' : 'You are'} on the waitlist for ${bold(term)}${str(d, 'activity_name') ? ` (${esc(str(d, 'activity_name')!)})` : ''}${first ? `, the group starting ${esc(first)}` : ''}.`) +
      p('We will email you when a place comes free. Everyone waiting is told at the same time, and the first family to enrol gets the place. Joining the waitlist is free.') +
      p(reduceBy > 0
        ? `If a place opens after the term has started, the price is ${bold(`$${(reduceBy / 100).toFixed(reduceBy % 100 ? 2 : 0)}`)} less for each session already run.`
        : 'The term costs the same whenever you join.') +
      p(`You can leave the waitlist at any time under ${link(ctx, '/profile?tab=bookings', 'Bookings')}.`) +
      sign);
  },

  // A whole place has come free in a term group (offer_term_place, 00260).
  term_waitlist_place_open: (d, ctx) => {
    const term = str(d, 'term_name') ?? 'the term';
    const url = str(d, 'url') ?? '/profile?tab=bookings';
    const left = str(d, 'sessions_left');
    const cents = Number(d.price_cents ?? NaN);
    const price = Number.isFinite(cents) ? `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}` : null;
    const first = str(d, 'first_session');
    return wrap(ctx, `A place is free in ${term} 👶🧠`,
      p(greet(ctx.recipientName)) +
      p(`A place has come free in ${bold(term)}${str(d, 'activity_name') ? ` (${esc(str(d, 'activity_name')!)})` : ''}, which you are on the waitlist for.`) +
      (left || price
        ? p([left ? `${esc(left)} sessions${first ? ` from ${esc(first)}` : ''}` : null, price ? `${bold(price)} today` : null].filter(Boolean).join(', ') + '.')
        : '') +
      cta(`${ctx.appUrl}${url}`, 'Enrol now') +
      p('Everyone on the waitlist has been told, and the first family to enrol gets the place. Being on the waitlist is free — you haven’t been charged anything.') +
      sign);
  },

  // The provider offered this family a place, which may go over capacity
  // (vendor_offer_term_place, 00261). Personal: nobody else was told.
  term_waitlist_offer: (d, ctx) => {
    const term = str(d, 'term_name') ?? 'the term';
    const who = str(d, 'provider_name') ?? 'The provider';
    const child = str(d, 'child_name');
    const url = str(d, 'url') ?? '/profile?tab=bookings';
    const left = str(d, 'sessions_left');
    const cents = Number(d.price_cents ?? NaN);
    const price = Number.isFinite(cents) ? `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}` : null;
    const first = str(d, 'first_session');
    return wrap(ctx, `You've been offered a place in ${term} 👶🧠`,
      p(greet(ctx.recipientName)) +
      p(`${bold(who)} has offered ${child ? bold(child) : 'your child'} a place in ${bold(term)}${str(d, 'activity_name') ? ` (${esc(str(d, 'activity_name')!)})` : ''}.`) +
      (left || price
        ? p([left ? `${esc(left)} sessions${first ? ` from ${esc(first)}` : ''}` : null, price ? bold(price) : null].filter(Boolean).join(', ') + '.')
        : '') +
      cta(`${ctx.appUrl}${url}`, 'Enrol now') +
      p('The place is yours once you enrol and pay.') +
      sign);
  },

  // ---- Monthly billing (00268). Each is fired by monthly_billing_daily() or a monthly_* function. ----
  // Invoice issued on the 1st for last month's sessions.
  monthly_invoice_issued: (d, ctx) => {
    const act = str(d, 'activity_name') ?? 'your class';
    return wrap(ctx, `Your ${str(d, 'month') ?? 'monthly'} invoice for ${act} is ready 👶🧠`,
      p(greet(ctx.recipientName)) +
      p(`Your invoice for ${bold(act)}${str(d, 'provider_name') ? ` with ${bold(str(d, 'provider_name')!)}` : ''} is ready: ${bold(str(d, 'amount') ?? '')} for ${esc(str(d, 'sessions') ?? '')} ${Number(d.sessions) === 1 ? 'session' : 'sessions'} in ${esc(str(d, 'month') ?? 'last month')}.`) +
      p(`Please pay by the end of ${bold(str(d, 'due_date') ?? 'the 5th')}. After that you won’t be able to book more sessions until it is paid.`) +
      cta(`${ctx.appUrl}${str(d, 'url') ?? '/profile?tab=monthly'}`, 'Pay now') +
      sign);
  },

  monthly_invoice_reminder: (d, ctx) => {
    const act = str(d, 'activity_name') ?? 'your class';
    return wrap(ctx, `Payment due soon for ${act} 👶🧠`,
      p(greet(ctx.recipientName)) +
      p(`A quick reminder that your ${esc(str(d, 'month') ?? '')} invoice of ${bold(str(d, 'amount') ?? '')} for ${bold(act)} is due by the end of ${bold(str(d, 'due_date') ?? 'the 5th')}.`) +
      p('After that, you won’t be able to book more sessions until it is paid.') +
      cta(`${ctx.appUrl}${str(d, 'url') ?? '/profile?tab=monthly'}`, 'Pay now') +
      sign);
  },

  monthly_invoice_overdue: (d, ctx) => {
    const act = str(d, 'activity_name') ?? 'your class';
    return wrap(ctx, `Your payment for ${act} is overdue 👶🧠`,
      p(greet(ctx.recipientName)) +
      p(`Your ${esc(str(d, 'month') ?? '')} invoice of ${bold(str(d, 'amount') ?? '')} for ${bold(act)} was due on the 5th and hasn’t been paid yet.`) +
      p('Until it is paid you can’t book more sessions in this class. Sessions you have already booked are not affected.') +
      cta(`${ctx.appUrl}${str(d, 'url') ?? '/profile?tab=monthly'}`, 'Pay now') +
      p('If you have already paid, or there is a problem, just reply to this email.') +
      sign);
  },

  monthly_invoice_paid: (d, ctx) =>
    wrap(ctx, 'Payment received — thank you 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`Thank you! We have received ${bold(str(d, 'amount') ?? 'your payment')} for ${bold(str(d, 'activity_name') ?? 'your class')} (${esc(str(d, 'month') ?? '')}).`) +
      p(`You can see all your invoices ${link(ctx, str(d, 'url') ?? '/profile?tab=monthly', 'here')}.`) +
      sign),

  monthly_notice_given: (d, ctx) =>
    wrap(ctx, 'We have your notice 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`We have your notice for ${bold(str(d, 'activity_name') ?? 'your class')}. Your last day is ${bold(str(d, 'last_day') ?? '')}.`) +
      p('Sessions up to then are billed as usual, and your final invoice arrives on the 1st of next month.') +
      (Number(d.cancelled_sessions) > 0
        ? p(`${esc(String(d.cancelled_sessions))} ${Number(d.cancelled_sessions) === 1 ? 'session' : 'sessions'} you had booked after that date ${Number(d.cancelled_sessions) === 1 ? 'was' : 'were'} cancelled, at no charge.`)
        : '') +
      p(`Changed your mind? You can take your notice back any time before then, from ${link(ctx, str(d, 'url') ?? '/profile?tab=monthly', 'your account')}.`) +
      sign),

  monthly_enrolment_ended: (d, ctx) =>
    wrap(ctx, `Your enrolment in ${str(d, 'activity_name') ?? 'your class'} has ended 👶🧠`,
      p(greet(ctx.recipientName)) +
      p(`Thank you for being part of ${bold(str(d, 'activity_name') ?? 'the class')}. Your enrolment has now ended.`) +
      p('Any sessions you attended this month are on your final invoice, issued on the 1st.') +
      sign),

  // The provider took this family off a term waitlist (00261).
  term_waitlist_removed: (d, ctx) => {
    const term = str(d, 'term_name') ?? 'the term';
    const reason = str(d, 'reason');
    return wrap(ctx, `You're no longer on the waitlist for ${term} 👶🧠`,
      p(greet(ctx.recipientName)) +
      p(`${bold(str(d, 'provider_name') ?? 'The provider')} has taken ${str(d, 'child_name') ? bold(str(d, 'child_name')!) : 'your child'} off the waitlist for ${bold(term)}${str(d, 'activity_name') ? ` (${esc(str(d, 'activity_name')!)})` : ''}.`) +
      (reason ? p(`They said: ${esc(reason)}`) : '') +
      p('You haven’t been charged anything.') +
      p(`If you are looking for something similar, you can ${link(ctx, '/explore', 'explore other activities here')}.`) +
      sign);
  },

  // The term stopped taking new families before a place opened (00262).
  term_waitlist_closed: (d, ctx) => {
    const term = str(d, 'term_name') ?? 'the term';
    const singles = d.singles === true;
    const url = str(d, 'url') ?? '/explore';
    return wrap(ctx, `${term} has closed to new families 👶🧠`,
      p(greet(ctx.recipientName)) +
      p(`No place opened in ${bold(term)}${str(d, 'activity_name') ? ` (${esc(str(d, 'activity_name')!)})` : ''} before it closed to new families, so you are no longer on its waitlist. You haven’t been charged anything.`) +
      (singles
        ? cta(`${ctx.appUrl}${url}`, 'Book a single session')
        : p(`You can ${link(ctx, url, 'see the activity')} for other times, or ${link(ctx, '/explore', 'explore other activities')}.`)) +
      p('If the provider runs another term, we will let you know when it opens.') +
      sign);
  },

  // A trial or single session's booking window closed with the family still
  // waiting for it (00262).
  term_session_waitlist_closed: (d, ctx) =>
    wrap(ctx, 'The waitlist for your session has closed 👶🧠',
      p(greet(ctx.recipientName)) +
      p('No place came free on this session before booking closed, so you are no longer on its waitlist:') +
      details(d, false) +
      p('You haven’t been charged anything.') +
      p(`You can ${link(ctx, '/explore', 'explore other activities here')}.`) +
      sign),

  // The next term opened to everyone; this family was waiting on the one
  // before (00262, decision 6).
  term_next_open: (d, ctx) => {
    const term = str(d, 'term_name') ?? 'The next term';
    const url = str(d, 'url') ?? '/explore';
    return wrap(ctx, `${term} is open 👶🧠`,
      p(greet(ctx.recipientName)) +
      p(`You were on the waitlist for the last term of ${bold(str(d, 'activity_name') ?? 'this class')}. Enrolment for ${bold(term)} is now open to everyone.`) +
      cta(`${ctx.appUrl}${url}`, 'Enrol now') +
      sign);
  },

  // The provider moved an enrolled family to another slot of the same group
  // (vendor_swap_term_slot, 00264). Remaining sessions moved with them.
  term_slot_changed: (d, ctx) => {
    const term = str(d, 'term_name') ?? 'your term';
    const moved = Number(d.sessions_moved ?? NaN);
    return wrap(ctx, `Your slot in ${term} has changed 👶🧠`,
      p(greet(ctx.recipientName)) +
      p(`${bold(str(d, 'provider_name') ?? 'The provider')} has moved ${str(d, 'child_name') ? bold(str(d, 'child_name')!) : 'your child'} to a different slot in ${bold(term)}${str(d, 'activity_name') ? ` (${esc(str(d, 'activity_name')!)})` : ''}.`) +
      p(`${Number.isFinite(moved) && moved > 0 ? `Their remaining ${moved} session${moved === 1 ? ' has' : 's have'}` : 'Their remaining sessions have'} moved with them. There is nothing more to pay.`) +
      p(`You can see the new days and times under ${link(ctx, str(d, 'url') ?? '/profile?tab=bookings', 'Bookings')}. If that does not work for your family, please reply to this email or message the provider.`) +
      sign);
  },

  // A trial waitlist place closed because the child's trial with this provider
  // is now used (00269). Never charged; points to the next best step.
  term_trial_waitlist_closed: (d, ctx) => {
    const url = str(d, 'url') ?? '/explore';
    const singles = d.singles_offered === true;
    return wrap(ctx, 'Your trial waitlist place has closed 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`Your child has now used their trial with this provider, so the trial waitlist place${str(d, 'activity_name') ? ` for ${bold(str(d, 'activity_name')!)}` : ''} has closed. You haven’t been charged anything.`) +
      (singles
        ? p('You can still book that session as a single session instead:') + cta(`${ctx.appUrl}${url}`, 'Book a single session')
        : p(`${esc(str(d, 'term_name') ?? 'This term')} doesn’t offer single sessions, but you can enrol in the whole term:`) + cta(`${ctx.appUrl}${url}`, 'See the term')) +
      sign);
  },

  // The same, for a session the vendor marked as a trial outside a term (00292).
  trial_waitlist_closed: (d, ctx) => {
    const url = str(d, 'url') ?? '/explore';
    return wrap(ctx, 'Your trial waitlist place has closed 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`Your child has now had their trial with this provider, so the trial waitlist place${str(d, 'activity_name') ? ` for ${bold(str(d, 'activity_name')!)}` : ''} has closed. You haven’t been charged anything.`) +
      p('You can still book one of their other dates:') + cta(`${ctx.appUrl}${url}`, 'See other dates') +
      sign);
  },

  // A family withdrew from a term under the vendor's policy (00274). What
  // happens to the money depends on the outcome the database recorded.
  term_withdrawn: (d, ctx) => {
    const term = str(d, 'activity_title') ?? str(d, 'term_name') ?? 'the term';
    const money = (k: string) => {
      const c = Number(d[k] ?? NaN);
      return Number.isFinite(c) && c > 0 ? `$${(c / 100).toFixed(c % 100 ? 2 : 0)}` : null;
    };
    const status = str(d, 'status');
    const credit = money('credit_cents');
    const days = Number(d.credit_days ?? NaN);
    const outcome =
      status === 'refund_due'
        ? p('Your refund is the amount you paid less the payment processing fee. It is processed by hand, and we will email you again once it has gone back to your original payment method.')
        : status === 'credit_issued'
          // Sheet 3 Dec, rows 84/88: the credit is make-up credit (00286), for any of the provider's activities.
          ? p(`${credit ? `You now have a ${bold(credit)} credit` : 'You now have a credit'} with the provider, which you can use on any activity of theirs${Number.isFinite(days) && days > 0 ? `, valid for ${days} days` : ''}. You can see this under ${link(ctx, '/profile?tab=makeup', 'make-up tokens')} if you are on a Plus subscription or alternatively it will be available at checkout.`)
          : status === 'no_refund'
            ? p('This term is non-refundable, so there is nothing to refund.')
            : p('Nothing had been paid, so there is nothing to refund.');
    return wrap(ctx, `You have withdrawn from ${term} 👶🧠`,
      p(greet(ctx.recipientName)) +
      p(`You have withdrawn from ${bold(term)}. Your remaining sessions have been cancelled.`) +
      outcome +
      p(`${status === 'credit_issued' ? '' : `You can see this under ${link(ctx, '/profile?tab=bookings', 'Bookings')}. `}If you have any questions, reply to this email and we will be happy to help.`) +
      sign);
  },

  // The provider marked a withdrawal refund as paid (vendor_mark_term_refund, 00274).
  term_refund_processed: (d, ctx) => {
    const term = str(d, 'activity_title') ?? 'the term';
    const c = Number(d.refund_cents ?? NaN);
    const amount = Number.isFinite(c) && c > 0 ? `$${(c / 100).toFixed(c % 100 ? 2 : 0)}` : null;
    return wrap(ctx, 'Your refund has been processed 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`Your refund${amount ? ` of ${bold(amount)}` : ''} for ${bold(term)} has gone back to your original payment method.`) +
      p('It can take a few working days to show on your statement, depending on your bank.') +
      sign);
  },

  booking_reminder: (d, ctx) =>
    wrap(ctx, 'You have an upcoming booking 👶🧠',
      p(greet(ctx.recipientName)) +
      p('Reminding you that your booking is coming up as follows:') +
      details(d, false) +
      p('If you have any questions regarding the activity, please reach out to the provider directly. If you do not know how to do that, please reply to this email and we will be happy to help.') +
      p('We hope your family enjoys the activity!') +
      sign),

  // The parent moved their own booking to another session: reschedule_booking
  // (00160) carries session_email_details for the new session, the Wix
  // reschedule route the name and new time. This type had no template, so the
  // email went out in the webhook's plain fallback (no logo, no footer).
  booking_rescheduled: (d, ctx) => {
    const bookingId = str(d, 'booking_id');
    const href = bookingId ? `/profile?tab=bookings&highlight=${encodeURIComponent(bookingId)}` : str(d, 'url') ?? '/profile?tab=bookings';
    const newDetails = details(d, false);
    return wrap(ctx, 'Your booking has been moved 👶🧠',
      p(greet(ctx.recipientName)) +
      (newDetails
        ? p('Your booking has been moved. Here are the new details:') + newDetails
        : p('Your booking has been moved to its new date and time.')) +
      p(`You can see it any time in ${link(ctx, href, 'your bookings')}.`) +
      p('If you have any questions regarding the activity, please reach out to the provider directly. If you do not know how to do that, please reply to this email and we will be happy to help.') +
      p('We hope your family enjoys the activity!') +
      sign);
  },

  // A vendor "Promote" links to the parent's bookings (that's where the Pay now
  // for the offered seat lives, 00100); add ?highlight= so that exact booking
  // flashes instead of the parent hunting through the list. Other offers link
  // straight to the /book page and are left alone.
  waitlist_available: (d, ctx) => {
    const url = str(d, 'url') ?? '/profile?tab=bookings';
    const bookingId = str(d, 'booking_id');
    const href = bookingId && url.startsWith('/profile?tab=bookings') && !url.includes('highlight=')
      ? `${url}&highlight=${encodeURIComponent(bookingId)}`
      : url;
    return wrap(ctx, 'A spot has become available - book now! 👶🧠',
      p(greet(ctx.recipientName)) +
      p('A spot has come available for the following activity which you joined the waitlist for:') +
      details(d, false) +
      p(`${link(ctx, href, 'Book now')}, before someone else does!`) +
      p('Everyone on the waitlist has been told, and the first to book gets the spot. Being on the waitlist is free — you haven’t been charged anything.') +
      p('If you have any questions regarding the activity, please reach out to the provider directly. If you do not know how to do that, please reply to this email and we will be happy to help.') +
      p(`We hope you secure the spot and enjoy the activity with your family! If it is no longer available, remember you can ${link(ctx, '/explore', 'explore other activities here')}.`) +
      sign);
  },

  // A vendor added this parent to one session and asked them to pay on BabyBrain (00300).
  booking_payment_request: (d, ctx) => {
    const bookingId = str(d, 'booking_id');
    const href = `${ctx.appUrl}/profile?tab=bookings${bookingId ? `&highlight=${encodeURIComponent(bookingId)}` : ''}`;
    const child = str(d, 'child_name');
    const amount = str(d, 'amount');
    return wrap(ctx, 'Pay to confirm your place 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`${bold(str(d, 'provider_name') ?? 'Your provider')} has added ${child ? bold(child) : 'you'} to the following activity:`) +
      details(d, false) +
      p(`${amount ? `The price is ${bold(`$${amount}`)}. ` : ''}The place is confirmed once you have paid.`) +
      cta(href, 'Pay now') +
      p('If you weren’t expecting this, you can ignore this email: you haven’t been charged anything. For questions about the activity, please reach out to the provider directly.') +
      sign);
  },

  waitlist_confirmed: (d, ctx) => {
    // Same ?highlight= as the other booking emails, so the bookings page marks
    // the booking that just got its place.
    const url = str(d, 'url') ?? '/profile?tab=bookings';
    const bookingId = str(d, 'booking_id');
    const href = bookingId && url.startsWith('/profile?tab=bookings') && !url.includes('highlight=')
      ? `${url}&highlight=${encodeURIComponent(bookingId)}`
      : url;
    return wrap(ctx, 'You’re off the waitlist — you’re in! 👶🧠',
      p(greet(ctx.recipientName)) +
      p('Good news — a spot opened up on the following activity and, as it was already paid for, your place is now confirmed:') +
      details(d) +
      p(`You can see it any time in ${link(ctx, href, 'your bookings')}.`) +
      p('If you have any questions regarding the activity, please reach out to the provider directly. If you do not know how to do that, please reply to this email and we will be happy to help.') +
      p('We hope your family enjoys it!') +
      sign);
  },

  // Fired when a VENDOR cancels a booking (public.notify_booking_cancelled,
  // gated on cancelled_by is not null) — the only cancellation that emails the
  // parent; their own cancel keeps an in-app notice but sends no email. Names
  // the child (child_name) when the seat had one.
  class_cancelled: (d, ctx) => {
    // Cancelled bookings live under Past activities, which also shows how it
    // was made good (refund withheld / make-up token / package credit).
    const bookingId = str(d, 'booking_id');
    const href = bookingId ? `/profile?tab=past&highlight=${encodeURIComponent(bookingId)}` : '/profile?tab=past';
    // A vendor withdrawing a family from a term sends one of these for the whole term (00281).
    const term = str(d, 'term_name');
    if (term) {
      const sessions = Number(d.sessions ?? 0);
      const credit = Number(d.credit_cents ?? 0);
      const reason = str(d, 'reason');
      return wrap(ctx, 'Your place in the term has been cancelled 👶🧠',
        p(greet(ctx.recipientName)) +
        p(`${bold(str(d, 'provider_name') ?? 'The provider')} has cancelled ${str(d, 'child_name') ? `${bold(str(d, 'child_name') as string)}'s place` : 'your place'} in ${bold(term)} (${bold(str(d, 'activity_name') ?? 'your class')}). ${sessions === 1 ? '1 session has' : `${sessions} sessions have`} been cancelled.`) +
        (reason ? p(`Reason given: ${bold(reason)}`) : '') +
        (credit > 0
          ? p(`${bold(`$${(credit / 100).toFixed(2)}`)} of make-up token has been added with this provider.`)
          : str(d, 'refund_mode') === 'none'
            ? p('No refund or make-up token was issued. If you have a question about this, please contact the provider.')
            : '') +
        p(`You can see the details in ${link(ctx, href, 'your past activities')}.`) +
        p('As always, if you have any questions or feedback, please do not hesitate to reply to this email.') +
        sign);
    }
    return wrap(ctx, 'Unfortunately your session has been cancelled 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`Unfortunately ${bold(str(d, 'activity_name') ?? 'your session')} has been cancelled${str(d, 'child_name') ? ` for ${bold(str(d, 'child_name') as string)}` : ''}. Any refund or make up token issuance follows the policy of ${bold(str(d, 'provider_name') ?? 'the provider')}.`) +
      p(`You can see the details in ${link(ctx, href, 'your past activities')}.`) +
      p('As always, if you have any questions or feedback, please do not hesitate to reply to this email.') +
      sign);
  },

  // A paid Wix Events ticket the organiser's Wix has not accepted yet (lib/wix/finalize-event-checkout).
  // The parent has been charged and has no ticket, so tell them - briefly and without alarm.
  event_ticket_pending: (d, ctx) =>
    wrap(ctx, 'Your payment went through - we are confirming your place 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`Thank you - your payment for ${bold(str(d, 'activity_name') ?? 'your event')} went through. We are just finishing confirming your place with ${bold(str(d, 'provider_name') ?? 'the organiser')}, which has not completed yet.`) +
      p('There is nothing you need to do. As soon as it is confirmed you will get your booking confirmation, and your ticket will appear under Bookings. If we are unable to confirm your place, we will let you know and refund you.') +
      p('If you have any questions, just reply to this email.') +
      sign),

  // An admin refunded a Wix Events ticket in full.
  event_ticket_refunded: (d, ctx) =>
    wrap(ctx, 'We have refunded your payment 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`We have refunded your payment${str(d, 'amount') ? ` of ${bold(str(d, 'amount') as string)}` : ''} for ${bold(str(d, 'activity_name') ?? 'your event')}. It can take a few days to appear on your statement, depending on your bank.`) +
      p('We are sorry it did not work out this time. If you have any questions, just reply to this email.') +
      sign),

  // Fired right after a package_purchases row is created (Stripe webhook /
  // /api/stripe/reconcile, lib/notify-package-purchased.ts). Free-tier
  // parents can't see Packages on /profile (PlusLock), so this is their only
  // way to know what they bought and how to use it.
  package_purchased: (d, ctx) =>
    wrap(ctx, 'Your package is ready to use 👶🧠',
      p(greet(ctx.recipientName)) +
      // `credits` is what's LEFT: a pack bought from a class's booking page
      // books that class and spends one, so the email must not claim the full
      // pack (lib/notify-package-purchased.ts).
      (str(d, 'booked_activity')
        ? p(`Thanks for your purchase! Your ${bold(str(d, 'package_name') ?? 'package')} with ${bold(str(d, 'provider_name') ?? 'your provider')} is ready, and we’ve booked you onto ${bold(str(d, 'booked_activity') as string)}, which used one credit. ${Number(d.credits) > 0 ? `You have ${bold(str(d, 'credits') ?? '0')} session ${Number(d.credits) === 1 ? 'credit' : 'credits'} left to use.` : 'That was your only credit.'}`) +
          (Number(d.credits) > 0 ? p(`${link(ctx, str(d, 'url') ?? '/explore', 'Book your next session')} whenever you’re ready.`) : '')
        : p(`Thanks for your purchase! Your ${bold(str(d, 'package_name') ?? 'package')} with ${bold(str(d, 'provider_name') ?? 'your provider')} is ready — you have ${bold(str(d, 'credits') ?? 'your')} session credits to use.`) +
          p(`${link(ctx, str(d, 'url') ?? '/explore', 'Book your first session')} whenever you’re ready.`)) +
      p('As always, if you have any questions or feedback, please do not hesitate to reply to this email.') +
      sign),

  // Fired by compensate_cancelled_booking()'s "Path 2" (migration 00081+,
  // url updated in 00126 to deep-link straight to booking rather than the
  // Plus-gated /profile?tab=makeup) whenever a paid/expired-pack booking is
  // cancelled and a make-up token is issued as compensation.
  // A vendor changed the expiry of a package / make-up token the parent holds.
  // `body` (the notification's own sentence) already says what changed and the
  // new date; the button goes to that exact package / token.
  package_expiry_changed: (d, ctx) =>
    expiryChanged(d, ctx, 'package', 'Your package validity has been updated', 'View my package', '/profile?tab=packages'),

  make_up_token_expiry_changed: (d, ctx) =>
    expiryChanged(d, ctx, 'make-up token', 'Your make-up token validity has been updated', 'View my make-up token', '/profile?tab=makeup'),

  make_up_token_issued: (d, ctx) =>
    wrap(ctx, 'Your make-up token is ready 👶🧠',
      p(greet(ctx.recipientName)) +
      // `manual` is set by notify_manual_make_up_token() (migration 00150): the
      // provider issued it by hand, so it may carry an expiry and isn't
      // necessarily a replacement for a cancelled booking.
      // `reason: 'waitlist_race'` (lib/confirm-paid-booking-seats.ts): two
      // waitlisted parents paid for the same freed seat and this one lost.
      // No cash refunds, so the payment became a token.
      (d.reason === 'waitlist_race'
        ? p(`Someone else claimed the spot on ${bold(str(d, 'activity_name') ?? 'the session')} a moment before your payment went through. Your payment has been turned into a make-up token for ${bold(str(d, 'provider_name') ?? 'the provider')}, so you haven’t lost anything. It doesn’t expire, and you’re still on the waitlist.`)
        : d.manual
        // Sheet 3 Dec, row 87: the provider's own wording for a token they issued.
        ? p(`${bold(str(d, 'provider_name') ?? 'Your provider')} has issued you a make-up token${tokenAmount(d) ? ` to the value of ${bold('$' + (tokenAmount(d) as string))}` : ''}. ${str(d, 'expires_on') ? `Use it before ${bold(str(d, 'expires_on') as string)}.` : 'It has no expiry date. If the provider sets one, we’ll email you.'}`)
        // Sheet 4 Dec, row 74 (00288): a provider can now set an expiry on an automatic token later (the
        // family is emailed the date), so this no longer promises it never expires.
        : p(`Your cancelled booking for ${bold(str(d, 'activity_name') ?? 'a session')} is now ${tokenAmount(d) ? bold('$' + (tokenAmount(d) as string)) + ' of ' : ''}make-up token with ${bold(str(d, 'provider_name') ?? 'the provider')}. ${str(d, 'expires_on') ? `Use it before ${bold(str(d, 'expires_on') as string)}.` : 'It has no expiry date. If the provider sets one, we’ll email you.'}`)) +
      // A make-up token is a balance with that provider (00276): it pays for anything they offer, with the card covering any difference.
      // Sheet 3 Dec, rows 84/87: any activity of the provider's, and any amount left over stays usable.
      p(`You can use it on any activity offered by ${bold(str(d, 'provider_name') ?? 'the provider')}. If it doesn’t cover everything, you only pay the difference. If you have something left over, you can use that towards another activity.`) +
      p(`${link(ctx, str(d, 'url') ?? '/profile?tab=makeup', 'Book with your make-up token')} whenever suits you.`) +
      p('As always, if you have any questions or feedback, please do not hesitate to reply to this email.') +
      sign),

  // Fired by compensate_cancelled_booking()'s "Path 0" when a booking made by
  // redeeming a make-up token is itself later cancelled — the token is
  // reinstated so it can be used again.
  make_up_token_returned: (d, ctx) =>
    wrap(ctx, 'Your make-up token is available again 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`${tokenAmount(d) ? bold(tokenAmount(d) as string) + ' of your ' : 'Your '}make-up token for ${bold(str(d, 'provider_name') ?? 'the provider')} is back — the booking it paid for has been cancelled, so it’s in your balance again.`) +
      p(`${link(ctx, str(d, 'url') ?? '/profile?tab=makeup', 'Book another session with it')} whenever suits you.`) +
      p('As always, if you have any questions or feedback, please do not hesitate to reply to this email.') +
      sign),

  // Fired by compensate_cancelled_booking()'s "Path 1" when a booking made
  // against a package credit is cancelled and the credit is returned.
  package_credit_returned: (d, ctx) =>
    wrap(ctx, 'Your package credit is back 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`Your credit for ${bold(str(d, 'activity_name') ?? 'a session')} is back on your ${bold(str(d, 'provider_name') ?? 'provider')} package — the booking it was used on has been cancelled.`) +
      p(`${link(ctx, str(d, 'url') ?? '/profile?tab=packages', 'Book another session with it')} whenever suits you.`) +
      p('As always, if you have any questions or feedback, please do not hesitate to reply to this email.') +
      sign),

  // notify_session_rescheduled (migration 00044/00126) fires when a vendor
  // changes a booked session's date/time or location (and 00202 for a
  // Wix-linked venue move). Since 00209 the notification also carries
  // `changes` ([{label, old, new}]), so the email shows what moved in a
  // highlighted box above the booking, and links to that booking with
  // ?highlight= so the bookings page flashes it. Older notifications, and
  // ones with no `changes` (service removed), keep the original wording.
  session_rescheduled: (d, ctx) => {
    const bookingId = str(d, 'booking_id');
    const href = bookingId ? `/profile?tab=bookings&highlight=${encodeURIComponent(bookingId)}` : str(d, 'url') ?? '/profile?tab=bookings';
    const changes = (Array.isArray(d.changes) ? (d.changes as EmailData[]) : []).filter((c) => str(c, 'label') && str(c, 'new'));
    const changedBox = changes.length
      ? `<div style="background:#FFF1B8;border-radius:10px;padding:14px 16px;margin:0 0 12px;color:#5a4a00;font-size:16px;line-height:1.6">
          <div style="font-weight:600;margin-bottom:4px">What changed</div>
          ${changes
            .map((c) => {
              const was = str(c, 'old');
              return `<div>${esc(str(c, 'label'))}: ${was ? `<span style="text-decoration:line-through;color:#8a7a3a">${esc(was)}</span> → ` : ''}<strong style="font-weight:600">${esc(str(c, 'new'))}</strong></div>`;
            })
            .join('')}
        </div>`
      : '';
    const bookingRows = [str(d, 'activity_name') ? bold(str(d, 'activity_name')!) : null, str(d, 'date_time') ? esc(str(d, 'date_time')!) : null, str(d, 'address') ? esc(str(d, 'address')!) : null].filter(Boolean);
    const bookingBox = changes.length
      ? `<div style="background:#FCEFF4;border-radius:10px;padding:16px 18px;margin:0 0 16px;font-size:16px;line-height:1.7">
          ${bookingRows.join('<br/>')}
          <div style="margin-top:8px">${link(ctx, href, 'View this booking →')}</div>
        </div>`
      : '';
    // 00249: the provider moved this one booking to another session (vendor_reschedule_booking) —
    // same email, opening with who moved it.
    const movedBy = d.moved_by_provider ? str(d, 'provider_name') ?? 'Your provider' : null;
    return wrap(ctx, 'There has been a change to an activity you have booked 👶🧠',
      p(greet(ctx.recipientName)) +
      (movedBy
        ? p(`${esc(movedBy)} has moved your ${bold(str(d, 'activity_name') ?? 'activity')} booking to a different session. Please make sure you review the details ${link(ctx, href, 'here')}.`)
        : p(`There has been some changes to your ${bold(str(d, 'activity_name') ?? 'activity')} booking. Please make sure you review the details ${link(ctx, href, 'here')}.`)) +
      changedBox +
      bookingBox +
      p('As always, if you have any questions or feedback, please do not hesitate to reply to this email.') +
      sign);
  },

  post_activity_checkin: (d, ctx) => {
    // The daily send_class_followups() cron writes `activity_name` (migration
    // 00090); name the session when it's there, and read naturally when it
    // isn't rather than falling back to a bare "your activity".
    const name = str(d, 'activity_name');
    return wrap(ctx, 'How was it? 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`We hope you enjoyed ${name ? bold(name) : 'your session'}! If you would like to leave a review, you can do so ${link(ctx, str(d, 'url') ?? '/explore', 'here')}.`) +
      p(`If you loved the activity, do ${link(ctx, str(d, 'rebook_url') ?? '/explore', 're-book')} or if you’d like to try something new, you can ${link(ctx, '/explore', 'explore more activities here')}.`) +
      p('As always, if you have any questions or feedback, please do not hesitate to reply to this email.') +
      sign);
  },

  missed_activity: (d, ctx) =>
    wrap(ctx, 'You were missed! 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`We understand you missed ${bold(str(d, 'activity_name') ?? 'your activity')} so we wanted to check in and see if everything is ok.`) +
      sign),

  suggested_activities: (d, ctx) => {
    const list = Array.isArray(d.activities) ? (d.activities as EmailData[]) : [];
    const blocks = list.map((a) => activityCard(ctx, a)).join('');
    return wrap(ctx, 'Here are your curated activities 👶🧠',
      p(greet(ctx.recipientName)) +
      p('Below are some options for activities with availability in the next week that we think you’d love:') +
      (blocks || p('Log in to see this week’s suggestions.')) +
      p('As always, if you have any questions or feedback, please do not hesitate to reply to this email.') +
      sign);
  },

  package_token_reminder: (d, ctx) =>
    wrap(ctx, 'Don’t forget you have passes to use 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`As a reminder you have active passes which you can use to book activities. Take a look at what you have ${link(ctx, '/profile', 'here')}.`) +
      p('If you are unsure how to use these passes, please don’t hesitate to send us an email and we’d be happy to help.') +
      sign),

  message_response: (d, ctx) =>
    wrap(ctx, 'You’ve got a message 👶🧠',
      p(greet(ctx.recipientName)) +
      // The conversation itself (data.url): signed-out parents are sent to log in first and come back to it.
      p(`You have a response to a message you sent, ${link(ctx, str(d, 'url') ?? '/profile?tab=messages', 'log in')} to view it.`) +
      sign),

  // Parent side of the class group chat email; see provider_class_group_message.
  class_group_message: (d, ctx) =>
    wrap(ctx, 'New messages in your session group chat 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`There are new messages in the ${bold(str(d, 'group_name') ?? 'session')} group chat. ${link(ctx, str(d, 'url') ?? '/profile?tab=messages', 'Open the chat')} to read and reply.`) +
      sign),

  // Footer without "Update your profile" / "Unsubscribe": both open an account that no longer exists.
  unsubscribe_response: (d, ctx) =>
    wrap({ ...ctx, footer: 'events' }, 'We are sad to see you go 👶🧠',
      p(greet(ctx.recipientName)) +
      p('We are sad to see that you have decided to unsubscribe from BabyBrain. If you have a moment, we’d love if you could reply to this email sharing the reason behind this so that we can ensure we are continually improving the service we offer to parents in Singapore.') +
      // Sent after account deletion, so the account is gone: the way back is a fresh
      // sign-up, not the plans page (whose "Manage subscription" needs a live account).
      p(`If you have deleted your account by accident, you can ${link(ctx, '/onboarding', 'sign up again here')}.`) +
      p('Wishing you and your family all the best,<br/>Katie<br/>Founder, BabyBrain')),

  downgrade_response: (d, ctx) =>
    wrap(ctx, 'We are sad you have downgraded 👶🧠',
      p(greet(ctx.recipientName)) +
      p('We are sad to see that you have decided to downgrade your BabyBrain plan. If you have a moment, we’d love if you could reply to this email sharing the reason behind this so that we can ensure we are continually improving the service we offer to parents in Singapore.') +
      p(`If you have downgraded by accident, you can ${link(ctx, '/pricing', 'resubscribe here')}.`) +
      sign),

  upgrade_nudge: (d, ctx) =>
    wrap(ctx, 'We have more to offer! 👶🧠',
      p(greet()) +
      p(`Did you know that if you ${link(ctx, '/pricing', 'upgrade your plan')} you could benefit from:`) +
      bullets(PARENT_UPGRADE_BENEFITS) +
      p('We’d love to know if there is something else you would like to see. Drop us an email and we’ll let you know if we are already working on it or can add it to our to-do list!') +
      sign),

  providers_added: (d, ctx) =>
    wrap(ctx, 'We’ve added more vendors! 👶🧠',
      p(greet()) +
      p(`We’ve added more vendors to BabyBrain. ${link(ctx, '/explore', 'Check them out here')}.`) +
      p('Is there a provider you’d like to see who is currently not listed on BabyBrain? Reply to this email to let us know and we will look into it.') +
      sign),

  package_rebook: (d, ctx) =>
    wrap(ctx, 'Would you like to re-book your package? 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`We hope you loved your package with ${bold(str(d, 'provider_name') ?? 'your provider')}. If you would like to re-book you can do so ${link(ctx, str(d, 'url') ?? '/explore', 'here')}.`) +
      p(`If this activity no longer meets your little ones needs or you’d simply like to try something different, you can ${link(ctx, '/explore', 'explore other options here')}.`) +
      p('As always, if you have any questions or feedback, please do not hesitate to reply to this email.') +
      sign),

  // ————————————————————— Providers —————————————————————
  provider_welcome_free: (d, ctx) =>
    wrap(ctx, 'Welcome to BabyBrain 👶🧠',
      p(greet()) +
      p('Welcome to BabyBrain!') +
      p('Our mission is to make it easier, simpler and faster for you to manage and grow your business.') +
      p(`If you haven’t already, you can start adding more information and photos to your ${link(ctx, '/vendor', 'listing now')}.`) +
      p(`Want to increase the volume of bookings you receive? Research has shown that if a user is able to complete a transaction without leaving your website, they are more likely to book. ${link(ctx, '/vendor', 'Upgrade your plan')} at any time, to benefit from:`) +
      bullets(['Integrated availability, booking & waitlist management', 'Payment processing', 'Package and make-up token allocation', 'And more!']) +
      p('If you have any questions or requests, please do not hesitate to reply to this email and we will be sure to get back to you.') +
      sign),

  provider_welcome_growth: (d, ctx) =>
    wrap(ctx, 'Welcome to BabyBrain 👶🧠',
      p(greet(ctx.recipientName)) +
      p('Welcome to BabyBrain!') +
      p('Our mission is to make it easier, simpler and faster for you to manage and grow your business.') +
      p(`If you haven’t already, you can start adding more information and photos to your ${link(ctx, '/vendor', 'listing now')}.`) +
      p(`Want to increase the volume of bookings you receive? ${link(ctx, '/vendor', 'Upgrade your plan')} at any time, to benefit from:`) +
      bullets(['Bi-weekly emails to target customers with availability prompting to book', 'Direct to user messaging', 'And more!']) +
      p('If you have any questions or requests, please do not hesitate to reply to this email and we will be sure to get back to you.') +
      sign),

  provider_welcome_pro: (d, ctx) =>
    wrap(ctx, 'Welcome to BabyBrain 👶🧠',
      p(greet(ctx.recipientName)) +
      p('Welcome to BabyBrain!') +
      p('Our mission is to make it easier, simpler and faster for you to manage and grow your business.') +
      p(`If you haven’t already, you can start adding more information and photos to your ${link(ctx, '/vendor', 'listing now')}.`) +
      p(`Want to increase the volume of bookings you receive? ${link(ctx, '/vendor', 'Upgrade your plan')} at any time, to benefit from:`) +
      bullets(['Priority ranking', 'Featured placement', 'Performance analytics', 'And more!']) +
      p('If you have any questions or requests, please do not hesitate to reply to this email and we will be sure to get back to you.') +
      sign),

  provider_welcome_premium: (d, ctx) =>
    wrap(ctx, 'Welcome to BabyBrain 👶🧠',
      p(greet(ctx.recipientName)) +
      p('Welcome to BabyBrain!') +
      p('Our mission is to make it easier, simpler and faster for you to manage and grow your business.') +
      p(`If you haven’t already, you can start adding more information and photos to your ${link(ctx, '/vendor', 'listing now')}.`) +
      p('If you have any questions or requests, please do not hesitate to reply to this email and we will be sure to get back to you.') +
      sign),

  provider_staff_invite: (d, ctx) =>
    wrap(ctx, `You’ve been invited to ${esc(str(d, 'business_name') ?? 'a business')} on BabyBrain 👶🧠`,
      p(greet(ctx.recipientName)) +
      p(`${bold(str(d, 'business_name') ?? 'A business')} has added you to their BabyBrain vendor account as ${esc(str(d, 'role') ?? 'a team member')}.`) +
      (str(d, 'set_password_url')
        ? cta(str(d, 'set_password_url')!, 'Set your password') +
          p('This link expires in 24 hours. If it lapses, use “Forgot password?” on the sign-in page with this email address.') +
          fallbackLink(str(d, 'set_password_url')!)
        : cta(str(d, 'sign_in_url') ?? ctx.appUrl, 'Sign in to the vendor portal')) +
      sign),

  // Sent by scripts/accounts/prepare-vendor-handover.mjs --send-reset when an account we
  // built is handed to its real owner. `set_password_url` is a token_hash link
  // spent only on the owner's Continue press, so mail scanners can't burn it.
  provider_account_handover: (d, ctx) =>
    wrap(ctx, `Your BabyBrain account for ${esc(str(d, 'business_name') ?? 'your business')} is ready 👶🧠`,
      p(greet(ctx.recipientName)) +
      p(`We’ve set up ${bold(str(d, 'business_name') ?? 'your business')} on BabyBrain — your profile, venues and classes are in place. It’s over to you to take the keys.`) +
      cta(str(d, 'set_password_url') ?? ctx.appUrl, 'Set your password') +
      p('Then accept the vendor terms and connect Stripe so payouts go straight to your bank — it takes a few minutes.') +
      p(`If the link has expired, use “Forgot password?” on the ${link(ctx, str(d, 'sign_in_url') ?? '/vendor', 'sign-in page')} with this email address.`) +
      fallbackLink(str(d, 'set_password_url') ?? ctx.appUrl) +
      sign),

  provider_message_response: (d, ctx) =>
    wrap(ctx, 'You’ve got a message 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`You have a response to a message you sent, ${link(ctx, str(d, 'url') ?? '/vendor', 'log in')} to view it.`) +
      sign),

  // Class group chat (class-/session- channels), sent 4h after a message the
  // recipient still hasn't read. At most one pending per person per group
  // (app/api/webhooks/stream), so a busy group sends one email, not dozens.
  provider_class_group_message: (d, ctx) =>
    wrap(ctx, 'New messages in your class group chat 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`There are new messages in the ${bold(str(d, 'group_name') ?? 'class')} group chat. ${link(ctx, str(d, 'url') ?? '/vendor', 'Log in')} to read and reply.`) +
      sign),

  provider_unsubscribe_response: (d, ctx) =>
    wrap(ctx, 'We are sad to see you go 👶🧠',
      p(greet(ctx.recipientName)) +
      p('We are sad to see that you have decided to unsubscribe from BabyBrain. If you have a moment, we’d love if you could reply to this email sharing the reason behind this so that we can ensure we are continually improving the service we offer to providers in Singapore.') +
      p(`If you have unsubscribed by accident, you can ${link(ctx, '/vendor', 'resubscribe here')}.`) +
      sign),

  provider_downgrade_response: (d, ctx) =>
    wrap(ctx, 'We are sad you have downgraded 👶🧠',
      p(greet(ctx.recipientName)) +
      p('We are sad to see that you have decided to downgrade your BabyBrain plan. If you have a moment, we’d love if you could reply to this email sharing the reason behind this so that we can ensure we are continually improving the service we offer to providers in Singapore.') +
      p(`If you have downgraded by accident, you can ${link(ctx, '/vendor', 're-sign up here')}.`) +
      sign),

  provider_upgrade_free_to_growth: (d, ctx) =>
    wrap(ctx, 'We have more to offer! 👶🧠',
      p(greet()) +
      p(`Did you know that if you ${link(ctx, '/vendor', 'upgrade your plan')} you could benefit from:`) +
      bullets(['Integrated availability, booking & waitlist management', 'Payment processing', 'Package and make-up token allocation', 'And more!']) +
      p('We’d love to know if there is something else you would like to see. Drop us an email and we’ll let you know if we are already working on it or can add it to our to-do list!') +
      sign),

  provider_upgrade_growth_to_pro: (d, ctx) =>
    wrap(ctx, 'We have more to offer! 👶🧠',
      p(greet()) +
      p(`Did you know that if you ${link(ctx, '/vendor', 'upgrade your plan')} you could benefit from:`) +
      bullets(['Bi-weekly emails to target customers with availability prompting to book', 'Direct to user messaging', 'And more!']) +
      p('We’d love to know if there is something else you would like to see. Drop us an email and we’ll let you know if we are already working on it or can add it to our to-do list!') +
      sign),

  provider_upgrade_pro_to_premium: (d, ctx) =>
    wrap(ctx, 'We have more to offer! 👶🧠',
      p(greet()) +
      p(`Did you know that if you ${link(ctx, '/vendor', 'upgrade your plan')} you could benefit from:`) +
      bullets(['Priority ranking', 'Featured placement', 'Performance analytics', 'And more!']) +
      p('We’d love to know if there is something else you would like to see. Drop us an email and we’ll let you know if we are already working on it or can add it to our to-do list!') +
      sign),

  // `spaces_left` is absent for a session with no capacity cap (unlimited) —
  // omit the line entirely rather than misreport it as "0 available spaces".
  provider_booking_received: (d, ctx) =>
    wrap(ctx, 'You’ve received a booking 👶🧠',
      p(greet(ctx.recipientName)) +
      p('You have received a booking for the following activity:') +
      details(d, false) +
      (str(d, 'spaces_left') !== undefined
        ? p(`You have ${bold(str(d, 'spaces_left')!)} available spaces left for this activity.`)
        : '') +
      sign),

  provider_activity_full: (d, ctx) =>
    wrap(ctx, 'Could you extend your capacity? 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`Great news - ${bold(str(d, 'activity_name') ?? 'your activity')} is fully booked! Would you like to ${link(ctx, manageSessionUrl(d), 'extend the capacity')}?`) +
      p('If you are having any issues extending your capacity, please don’t hesitate to reach out for support.') +
      sign),

  // 00247: a family joined a session's waitlist. Raising the capacity tells everyone waiting a
  // place is free (00197/00204), so the ask is to extend it if they can.
  provider_waitlist_joined: (d, ctx) => {
    const waiting = Number(str(d, 'waiting_count') ?? 0);
    const who = str(d, 'child_name') ?? 'A family';
    return wrap(ctx, 'Someone joined your waitlist 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`${bold(who)} has joined the waitlist for the following activity:`) +
      details(d, false) +
      (waiting > 0
        ? p(`There ${waiting === 1 ? 'is' : 'are'} now ${bold(String(waiting))} ${waiting === 1 ? 'family' : 'families'} on the waitlist for this session.`)
        : '') +
      p(`If you can take more, would you like to ${link(ctx, manageSessionUrl(d), 'increase the capacity for this session')}? Everyone on the waitlist is told straight away that a place is available, and whoever books first gets it.`) +
      p('If you are having any issues extending your capacity, please don’t hesitate to reach out for support.') +
      sign);
  },

  // 00288 (sheet 4 Dec, row 70): one email for a whole term enrolment, listing every date, instead of a
  // "You've received a booking" for its first session.
  provider_term_enrolled: (d, ctx) => {
    const term = str(d, 'term_name') ?? 'your term';
    const child = str(d, 'child_name');
    const parent = str(d, 'parent_name');
    const dates = Array.isArray(d.dates) ? (d.dates as unknown[]).map(String) : [];
    return wrap(ctx, `${child ? `${child} has` : 'A child has'} enrolled in ${term} 👶🧠`,
      p(greet(ctx.recipientName)) +
      p(`${child ? bold(child) : 'A child'}${parent ? ` (${esc(parent)}'s family)` : ''} has enrolled in ${bold(term)}${str(d, 'activity_name') ? ` (${esc(str(d, 'activity_name')!)})` : ''}, with bookings for these dates:`) +
      (dates.length ? p(dates.map((x) => esc(x)).join('<br/>')) : '') +
      p(`You can see everyone enrolled on ${link(ctx, str(d, 'url') ?? '/vendor/#/term-enrolments', 'Term enrolments')}.`) +
      sign);
  },

  // A family joined a full term group's waitlist (00261), one email per
  // family per group.
  provider_term_waitlist_joined: (d, ctx) => {
    const waiting = Number(str(d, 'waiting_count') ?? 0);
    const who = str(d, 'child_name') ?? 'A family';
    const term = str(d, 'term_name') ?? 'your term';
    return wrap(ctx, 'Someone joined your term waitlist 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`${bold(who)} is waiting for a place in ${bold(term)}${str(d, 'activity_name') ? ` (${esc(str(d, 'activity_name')!)})` : ''}.`) +
      (waiting > 0
        ? p(`There ${waiting === 1 ? 'is' : 'are'} now ${bold(String(waiting))} ${waiting === 1 ? 'child' : 'children'} waiting for this group.`)
        : '') +
      p(`If you can take more, raise the group's places on ${link(ctx, str(d, 'url') ?? '/vendor', 'your term')}: everyone waiting is told straight away, and the first family to enrol gets the place. You can also offer one family a place from the term's waitlist, even when the group is full.`) +
      sign);
  },

  // ---- Monthly billing, vendor side (00268) ----
  provider_monthly_invoice_overdue: (d, ctx) =>
    wrap(ctx, 'A monthly invoice is overdue 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`${bold(str(d, 'parent_name') ?? 'A parent')} hasn’t paid their ${esc(str(d, 'month') ?? '')} invoice of ${bold(str(d, 'amount') ?? '')} for ${bold(str(d, 'activity_name') ?? 'your class')}. It was due on the 5th.`) +
      p('They can’t book more sessions in this class until it is paid. Sessions they already booked are not affected.') +
      p(`You can see who owes what, and mark an invoice as paid if they settled it another way, on ${link(ctx, str(d, 'url') ?? '/vendor', 'your Monthly billing page')}.`) +
      sign),

  provider_monthly_notice_given: (d, ctx) =>
    wrap(ctx, 'A parent is leaving a monthly class 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`${bold(str(d, 'parent_name') ?? 'A parent')} has given 14 days’ notice for ${bold(str(d, 'activity_name') ?? 'your class')}. Their last day is ${bold(str(d, 'last_day') ?? '')}.`) +
      p(`Sessions up to then are billed as usual. See ${link(ctx, str(d, 'url') ?? '/vendor', 'Monthly billing')} for the details.`) +
      sign),

  provider_add_activities: (d, ctx) =>
    wrap(ctx, 'Time to add to your schedule 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`Your schedule is looking a little light, please consider adding to it ${link(ctx, '/vendor', 'here')}.`) +
      p('If you are having any issues adding to your listing, please don’t hesitate to reach out for support.') +
      sign),

  // Inbound contact-form message, delivered to the BabyBrain inbox. It used to
  // be sent as a bare unstyled block; it now carries the same branding as every
  // other BabyBrain email. Reply-to is set to the sender by the route, so
  // replying from the inbox goes straight back to the parent.
  /* QA 21/08: "when claiming business, verification code e-mail is not
     BabyBrain branded — any customer facing e-mails need to be BabyBrain
     branded." The claim route hand-rolled its own HTML, so it was the one
     transactional email with no logo, no footer and the wrong typeface. */
  provider_claim_code: (d, ctx) =>
    wrap(ctx, `Your BabyBrain verification code: ${esc(str(d, 'code') ?? '')}`,
      p(greet(ctx.recipientName)) +
      p(`Enter this code on BabyBrain to confirm you manage ${bold(str(d, 'business_name') ?? 'this business')}:`) +
      `<p style="font-size:34px;font-weight:400;letter-spacing:7px;color:${PINK};margin:0 0 16px">${esc(str(d, 'code') ?? '')}</p>` +
      p(`The code expires in ${esc(str(d, 'expires_in_minutes') ?? '15')} minutes.`) +
      p('If you didn’t request this, you can ignore this email — nothing changes.') +
      sign),

  // Launch event emails, sent by lib/launch-event-notify.ts (only when Resend is configured, RESEND_API_KEY, and LAUNCH_EVENT_EMAILS is not "off").
  event_registration_confirmed: (d, ctx) => launchConfirmation(d, ctx),
  event_waitlist_promoted: (d, ctx) => launchConfirmation(d, ctx, 'Good news - a spot has opened up!'),

  event_registration_waitlisted: (d, ctx) =>
    wrap({ ...ctx, footer: 'events' }, 'You’re on the waitlist 👶🧠',
      p(greet(ctx.recipientName)) +
      p(`Thank you for your interest in the ${esc(str(d, 'event_title') ?? 'BabyBrain launch event')}. That session is full right now, so ${bold('you are on the waitlist')}.`) +
      p([
        str(d, 'date_text') ? bold(str(d, 'date_text')!) : null,
        str(d, 'slot_label') ? esc(str(d, 'slot_label')!) : null,
      ].filter(Boolean).join('<br/>')) +
      (str(d, 'party_text') ? p(`Your party: ${esc(str(d, 'party_text')!)}.`) : '') +
      p('We will email you as soon as a spot becomes available - there is nothing more you need to do.') +
      sign),

  contact_received: (d, ctx) =>
    wrap(ctx, `[Contact] ${str(d, 'subject') ?? 'New contact form message'}`,
      p(bold(str(d, 'subject') ?? 'New contact form message')) +
      p(`<strong style="color:#4a4a4a">From:</strong> ${esc(str(d, 'from_name') ?? '')} ` +
        `&lt;${esc(str(d, 'from_email') ?? '')}&gt;<br/>` +
        `<strong style="color:#4a4a4a">Sent via:</strong> babybrain.sg contact form`) +
      `<div style="white-space:pre-wrap;border-left:3px solid ${PINK};padding-left:12px;margin:0 0 16px">${esc(str(d, 'message') ?? '')}</div>`),
};

/** Aliases so existing DB-trigger type names resolve to the new templates. */
const ALIASES: Record<string, string> = {
  welcome: 'parent_welcome_free',
  class_followup: 'post_activity_checkin',
  // The DB now distinguishes the two waitlist outcomes (migration 00083): a
  // seat that is free to book (`waitlist_available`, its own type) versus one
  // the parent has already paid for and is simply now confirmed on
  // (`waitlist_promoted`). Before 00083 everything came through as
  // `waitlist_promoted` and got the "book now" copy even though the booking
  // had already been auto-confirmed, which read as a mistake to the parent.
  waitlist_promoted: 'waitlist_confirmed',
  support_message: 'message_response',
  // A reply on a parent↔provider chat (app/api/webhooks/stream/route.ts)
  // inserts this type for the parent — it had no template or alias at all,
  // so it silently fell through to the generic unbranded fallback email
  // instead of "You've got a message" like every other reply notification.
  provider_message: 'message_response',
};

/** Returns the branded email for a notification type, or null if unmapped. */
export function renderEmail(type: string, data: EmailData, ctx: EmailCtx): RenderedEmail | null {
  // Resolve the alias first: `provider_message` (who sent it) aliases to the
  // parent-facing `message_response` (who receives it) — the footer's
  // audience must follow the resolved key, not the raw notification type.
  const resolvedType = type in T ? type : (ALIASES[type] ?? type);
  const tpl = T[resolvedType];
  if (!tpl) return null;
  const audience: EmailCtx['audience'] = ctx.audience ?? (resolvedType.startsWith('provider_') ? 'provider' : 'parent');
  return tpl(data, { ...ctx, audience });
}

export const EMAIL_TYPES = Object.keys(T);

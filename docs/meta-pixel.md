# Meta Pixel

Tells Meta what visitors do on the parent site after tapping a Facebook or Instagram ad.
Code: `frontends/parent/src/lib/metaPixel.ts`. Pixel ID: `1224899506579781` (public, not a secret).

**Status: on, for visitors from Facebook and Instagram only** (`VITE_META_PIXEL_AUDIENCE=meta` in
`frontends/parent/.env.production`). Aman's decision, 2027-01-01: do not share all customers' data with Meta.
The privacy wording below is **not published yet**.

A visitor counts as "from Meta" when their link carries `fbclid` (Meta adds it to links tapped in Facebook and
Instagram, paid or not) or `utm_source=facebook` / `instagram`. It is remembered in that browser for 7 days.
For everyone else the site never contacts Meta.

Put `?utm_source=facebook&utm_campaign=<name>` on every ad link, so Admin > Parents shows the source too.

## Testing it

1. In Events Manager, open the Pixel > **Test Events**, and choose to test browser / website events.
2. Enter `https://babybrain.sg/?pixeltest=1` and open the site from there.
3. In that same tab: open an activity, go to another page, sign up or start a payment.
4. Each action should appear in Test Events under the names in the table below.

Turn off ad blockers, which stop Pixel. Test events are real data in the Pixel, so a test `Purchase` counts
as a sale in Meta's totals.

`?pixeltest=1` turns Pixel on for that tab, on the live or the test site, until the tab is closed.

## What is sent

| Event | When |
|---|---|
| `PageView` | Each page, except login, password and profile pages |
| `ViewContent` | An activity page opens (with the activity's slug) |
| `CompleteRegistration` | The sign-up form is accepted (before the email code is entered) |
| `InitiateCheckout` | A parent is sent to Stripe to pay |
| `Purchase` | Back from Stripe with the payment received: class, term, pack, event ticket, extra people, monthly invoice. Carries the amount charged |
| `Subscribe` | The same, for Plus |

Never sent by our code: names, emails, children's details, medical notes, class dates, venues, Stripe ids.
Page addresses are cut down to the path, the activity slug and ad-campaign parameters.

Free bookings, and bookings paid fully with credits, are not counted. A parent who pays and never returns
from Stripe is missed too. Admin stays the true record of bookings and sales.

## Still to do

1. Get the privacy wording below approved, then publish it (`frontends/parent/src/data/legalDocs.ts`, and its
   `updated` date).
2. Settle whether parents must consent first. If so, a consent prompt has to be built.
3. In Events Manager > the Pixel > Settings, keep **Automatic advanced matching** off.
   It collects emails and phone numbers typed into forms.

## Changing who is tracked

Set `VITE_META_PIXEL_AUDIENCE=everyone` for all visitors to babybrain.sg, or `testers` for testers only, or empty `VITE_META_PIXEL_ID` (completely off), and deploy.

## Draft privacy wording (not published, needs legal / PDPA review)

Section 15, retitled **Cookies, analytics and advertising**. New item in the list:

> **Advertising cookies** from Meta Platforms (Facebook and Instagram). We use the Meta Pixel to measure how
> well our advertising works and to show our ads to people who may find them relevant. When you visit our
> Platform from Facebook or Instagram, Meta may receive information such as your IP address, device and browser type, the pages and
> activities you view, and whether you created an account, started a payment or completed a purchase,
> including its amount. Meta may link this to your Facebook or Instagram account. We do not send Meta your
> child's details, or any medical, allergy or dietary information.

New paragraph after the list:

> Meta uses this information under its own Privacy Policy. You can manage how it is used for advertising in
> your Facebook or Instagram settings under Ad preferences and "Your activity off Meta technologies", or block
> these cookies in your browser.

Section 5, new purpose: *"Measure and improve our advertising, including on third-party platforms such as Meta;"*

Section 8, new disclosure: *"**To advertising partners** such as Meta, as described in Section 15;"*

Questions for the reviewer:

- Is notice enough, or must parents agree before the Pixel runs?
- Some activities are therapy or physiotherapy. Meta would learn that a visitor viewed that activity's page.
  Should those pages be excluded?
- Section 8 says "We do not sell your personal data". Does that still read correctly beside this?

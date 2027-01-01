# Meta Pixel

Tells Meta what visitors do on the parent site after tapping a Facebook or Instagram ad.
Code: `frontends/parent/src/lib/metaPixel.ts`. Pixel ID: `1224899506579781` (public, not a secret).

**Status: built, switched off.** `VITE_META_PIXEL_ID` is empty in `frontends/parent/.env.production`.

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

## Switching it on

1. Get the privacy wording below approved, and decide whether consent must be asked for first.
   If it must, a consent prompt has to be built before this step.
2. In Events Manager > the Pixel > Settings, keep **Automatic advanced matching** off.
   It collects emails and phone numbers typed into forms.
3. Publish the privacy wording (`frontends/parent/src/data/legalDocs.ts`, and its `updated` date).
4. Set `VITE_META_PIXEL_ID=1224899506579781` in `frontends/parent/.env.production` and deploy.
5. Open the live site through Events Manager > Test Events and check that the events arrive.

It only runs on babybrain.sg, so the test site and local copies never report practice bookings.
To allow another hostname, set `VITE_META_PIXEL_HOSTS`.

To switch it off again, empty the ID and deploy.

## Draft privacy wording (not published, needs legal / PDPA review)

Section 15, retitled **Cookies, analytics and advertising**. New item in the list:

> **Advertising cookies** from Meta Platforms (Facebook and Instagram). We use the Meta Pixel to measure how
> well our advertising works and to show our ads to people who may find them relevant. When you visit our
> Platform, Meta may receive information such as your IP address, device and browser type, the pages and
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

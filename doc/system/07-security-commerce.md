# 7. Security & Commerce Model

## Public Security Narrative

The site positions BDS around:

- passkey authentication
- Stripe-hosted checkout
- Ed25519-signed admin actions
- private infrastructure segmentation
- fail-closed governance

These are presented most clearly on the homepage, `security.html`, and `docs/store_security_architecture_v_1.md`.

## Commerce Implementation: ForgeCustomer

Customer identity, commerce, licensing, entitlements, installations, and usage
are owned by **ForgeCustomer** (Rust/Axum), not by this website. The site is a
pure customer-surface client that renders ForgeCustomer state and never holds
commercial truth. The full integration is documented in
`§9 ForgeCustomer Integration`.

Key boundaries enforced in code:

- All ForgeCustomer calls go through this site's server-side BFF proxy
  (`server/forge.ts`); the browser never calls ForgeCustomer directly (it has no
  CORS layer). The proxy forwards the signed-in user's own Supabase access token.
- An explicit allowlist blocks every non-customer route, including `/v1/admin/*`.
- No Supabase service-role key, Stripe secret, or operator credential is present
  in the website or its client bundles. Stripe Checkout is hosted; no card data
  touches the site.
- Entitlements activate from Stripe's webhook-driven projection, never from a
  browser redirect — the checkout success page polls `GET /v1/subscriptions`
  until `grants_cloud: true`.
- Checkout is paused until AuthorForge is released: the BFF answers
  `POST /v1/checkout` with `503 CHECKOUT_PAUSED` (`server/forge.ts` `CHECKOUT_OPEN`),
  and the pricing page shows the paid plan as "Not yet available".
- Product status and links in `src/lib/products/products.json` are published by
  Forge_Command (Fleet → Website Publish). Prices live in ForgeCustomer plan
  versions and Stripe. Neither is authored in this repository.
- Self-service subscription changes use Stripe's hosted **Customer Portal**:
  `POST /v1/billing-portal` mints a portal session (origin-locked `return_url`); the
  cancel/switch result reprojects via webhook. The website never holds a cancel/plan-change
  surface of its own.
- Checkout `success_url`/`cancel_url` and portal `return_url` are origin-locked to the
  canonical website domain (`https://bds-digitalsolutions.com`, plus `www.`) or a
  loopback dev origin, and to one exact path each. The former website domain
  (`boswelldigitalsolutions.com`) no longer resolves and is not accepted.

## Canonical Website Domain

The canonical public website is `https://bds-digitalsolutions.com`
(BDS-WEB-PR-v0.1 CP1). All `rel=canonical`, `og:url`, `og:image`, `twitter:image`,
`/apps` generated canonicals, and the `security.txt` `Policy`/`Canonical` fields use
it. The in-code host allowlist (`DEFAULT_ALLOWED_HOSTS`), the origin fallback in
`server/security/http.ts`, and `render.yaml` `BDS_ALLOWED_HOSTS` name the same host.

Public email uses the website domain. Both addresses are aliases of the main
mailbox (operator, 2026-12-17, chat):

- `Charles@bds-digitalsolutions.com`: the business email on every public page
  (contact, media, security, `security.txt`, legal pages).
- `support@bds-digitalsolutions.com`: customer questions only (refund requests,
  the support HUD fallback, the customer-support line on the contact page).

Mailbox addresses are not website URLs.

`tools/qc/canonical-domain.ts` (part of `bun run qc:security` and CI) fails on any
former-domain web host in the repository outside `docs/`, and exempts `@`-prefixed
mailbox values.

Login reuses Supabase; ForgeCustomer validates JWTs from the same project.

## Content Security Policy

`buildCsp()` in `server/security/http.ts` builds the policy. The server sends it as
`Content-Security-Policy-Report-Only`, so the browser reports a violation but blocks nothing.
Fonts, styles and scripts are allowed only from this origin.
Do not write a `<style>` block or a `style` attribute in a page or a script. A script can set
`element.style`. `tests/headers.test.ts` checks this.

`upgrade-insecure-requests` is not in the policy. Browsers ignore it in a report-only
policy and log a console error. Add it when the policy is enforced.

## Still Documentation, Not Code

The following remain positioning statements rather than checked-in website
behavior:

- passkey registration/authentication (the website uses Supabase login today)
- signed admin gateway verification logic (lives in Forge Command, not here)

## Public Intake Boundary

The public contact page now submits consultation requests to the Rust intake service over HTTPS. That gives the marketing site a real inquiry lane without exposing ForgeCommand's admin surface directly from the website.

- website contact form posts to the public intake endpoint
- intake persistence and triage happen outside this static website repo
- operator review still belongs in ForgeCommand rather than the marketing surface

## Commerce Posture

The public store posture is intentionally bounded:

- licensed software and services only
- no card handling on the website itself
- legal terms already scaffolded
- the AuthorForge Pro lane routes buyers through `pricing.html` into ForgeCustomer-driven Stripe Checkout; the one-time Standard license still uses contact-based coordination

The store page now links the Pro lane to `pricing.html`, where checkout is started against ForgeCustomer.

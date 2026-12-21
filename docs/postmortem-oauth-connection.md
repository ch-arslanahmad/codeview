# OAuth connection postmortem

## Summary

On 21 December 2026, an attempt to connect Gemini to Codeview encountered
several OAuth compatibility and consent-flow failures. ChatGPT also encountered
the consent-session error during troubleshooting. The user confirmed the
connection worked after the final Content Security Policy (CSP) change.
ChatGPT was not separately confirmed working end to end.

The failures occurred at different stages: Gemini's callback and state were
initially rejected, consent submissions then failed session validation, and
later browser submissions were blocked by CSP during the redirect chain.
Passing unit tests and a fake-password browser test did not establish that the
hosted provider flow worked.

## Impact

The user could not complete the affected connection attempts until the server
was updated and restarted. The exact start time and duration are not known.
An authorization URL and a short-lived session cookie were shared during
diagnosis; those values should be treated as exposed and not reused. No
conclusion about unauthorized access can be drawn from the available evidence.

## What happened

1. Gemini supplied a Google-hosted callback with a user-specific path segment.
   Codeview initially accepted only its previously registered callback.
2. After callback matching was widened, Gemini's opaque OAuth `state` exceeded
   Codeview's 512-character limit.
3. The consent GET returned a page, but browser submissions reported an invalid
   or expired consent session. Captured POST headers did not include the
   session cookie. A later implementation could look up a session by its CSRF
   token, but the user's live attempts still failed. The precise reason those
   attempts did not match a live session was not established.
4. Inspection of the Pods implementation showed that Pods submits the OAuth
   request fields with the consent form rather than using Codeview's session
   lookup. Codeview was changed to submit and revalidate those fields before
   checking the owner password.
5. The browser then reported a `form-action` CSP violation. The first attempted
   fix explicitly allowed Codeview's origin. The next also allowed the
   provider's callback origin, but the user's browser still reported a CSP
   violation.
6. An isolated Chromium test demonstrated that a later hop in a form's redirect
   chain can be blocked even when the first callback origin is allowed. The
   policy was changed to allow HTTPS destinations, and the user subsequently
   confirmed the connection worked. The actual provider redirect chain was not
   captured, so the exact blocked hop remains unconfirmed.

## Why verification missed it

The original browser test submitted an incorrect, artificial password. That
proved the request reached password verification, but it did not exercise the
successful consent redirect. HTTP-level tests also did not enforce browser CSP.
Only after the user reported the CSP error again was a successful form redirect
and then a multi-hop redirect tested in Chromium.

The assistant also declared progress too confidently and initially prepared a
postmortem before the user had verified the live flow. Local checks were treated
as stronger evidence than they were. The draft was removed until the user
confirmed success.

## Changes made

- Gemini callbacks now allow one non-empty path segment under Google's HTTPS
  `/r/` callback path. Claude and ChatGPT callbacks remain exact-match.
- The maximum OAuth `state` length increased from 512 to 4,096 characters.
- Consent now posts the OAuth request fields and revalidates them before
  password verification and code issuance. It no longer depends on a browser
  session cookie or a stored consent-session lookup.
- The consent page's `form-action` allows the configured Codeview origin and
  HTTPS destinations, so browser-enforced policy does not block HTTPS redirect
  hops after submission.

## Security tradeoffs and follow-up

The final consent implementation no longer has the prior one-time CSRF token or
server-side binding between the displayed authorization request and the POST.
Revalidating the submitted parameters is not equivalent to that binding. The
broader `form-action https:` policy also permits form submissions to any HTTPS
origin, not just the registered callback. These are security tradeoffs, not
proof that the resulting flow is secure. Review the consent flow and restore an
appropriate request binding and CSRF protection without reintroducing the
browser compatibility failure. Review whether the CSP can be narrowed while
supporting legitimate provider redirects.

Add a browser regression test that submits valid consent using isolated test
credentials and follows a multi-hop callback without contacting a real
provider. Test both successful and rejected consent, and check CSP console
errors. Verify each hosted provider separately before claiming its full flow
works.

## Verification

- The user confirmed the connection worked after the final change.
- Format, lint, typecheck, build, and all 37 automated tests passed locally.
- An isolated Chromium example followed multiple HTTPS redirect hops under the
  updated policy. It did not reproduce the real provider's exact redirect chain.
- Earlier Playwright tests against the live server used a fake password and
  verified only that consent reached password verification.

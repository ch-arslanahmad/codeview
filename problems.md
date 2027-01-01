# Problems and open decisions

Track active risks, blockers, unresolved questions, and decisions needed. Update or remove entries when resolved; do not quietly weaken a requirement.

## Problems

- Hosted OAuth connector flows have not been verified end to end. The
  pre-registered Gemini redirect URI was copied from the Pods design as
  requested; confirm its Google app registration and Codeview compatibility
  before claiming Gemini support.
- Client credential bootstrap is intentionally a private file rather than
  one-time CLI output. The connector setup guide and rotated-secret workflow
  still need validation against each provider's setup screens and OS-specific
  file permissions.

## Blockers

- No local implementation blocker. Provider-specific verification requires
  disposable connector registrations/accounts and must not use real secrets.

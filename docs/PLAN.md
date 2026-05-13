# Plan

## Phase 0: Repository skeleton

- Create a GitHub-ready repository structure.
- Add docs for architecture, threat model, and development plan.
- Add deterministic redaction core and tests.
- Add OpenClaw plugin / hook skeleton.

## Phase 1: Rule-based MVP

- Detect common sensitive data:
  - phone numbers
  - emails
  - Chinese ID numbers
  - likely bank-card numbers
  - project-specific custom patterns
- Replace findings with stable placeholders.
- Produce token maps.
- Restore only policy-approved placeholders.
- Block outbound replies that contain fresh sensitive values.

## Phase 2: OpenClaw integration

- Verify exact OpenClaw hook contracts against OpenClaw `2026.5.4`.
- Sanitize inbound WeCom messages in `reply_dispatch` before default agent dispatch continues.
- Add an egress guard through `message_sending` before WeCom outbound send.
- Add plugin config for channel allowlist, restore policy, and audit destination.

## Phase 3: Persistence and audit

- Add a token-vault interface.
- Implement SQLite/Postgres storage adapter.
- Encrypt raw values at rest.
- Add retention policy.
- Add append-only audit log for:
  - inbound raw message hash
  - sanitized text
  - token map id
  - outbound draft
  - final outbound text
  - blocked leakage events

## Phase 4: Business action guard

- Define safe action schema.
- Add intent allowlist.
- Validate action parameters against token map and business rules.
- Require manual approval for risky operations.

## Phase 5: Publishable package

- Add npm package metadata.
- Add OpenClaw install notes.
- Add CI for tests and linting.
- Add examples for WeCom, generic webhook, and standalone service use.

## Open questions

- Which OpenClaw version and WeCom channel plugin will be the first supported target?
- Should raw token maps be stored locally, in the customer DB, or in a separate trust DB?
- What exact field classes matter for Yelopack first: phone, address, customer name, order number, price, contract, invoice, or all of them?
- Which outbound placeholders are allowed to restore automatically, and which need human approval?

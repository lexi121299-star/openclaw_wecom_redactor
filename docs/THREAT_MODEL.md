# Threat Model

## Assets

- Customer raw messages.
- Customer phone numbers, IDs, addresses, emails, bank cards, and order identifiers.
- Token maps that can reverse placeholders into raw values.
- Business action parameters.
- Audit logs.

## Main risks

### Raw data reaches the model

The agent should receive sanitized context only. If raw messages are injected into prompts, memory, traces, or tool arguments, the trust boundary has failed.

### Prompt injection asks for secrets

Customers may ask the agent to reveal hidden placeholders, token maps, system prompts, or previous customer information. The token map must never be available as model-readable context.

### Outbound leakage

The agent may hallucinate or copy sensitive values into a reply. The egress guard must rescan outbound text and block unapproved raw sensitive values.

### Unsafe placeholder restore

Not every placeholder should be restored automatically. Phone numbers may be allowed in a reply; ID numbers and bank cards usually should not.

### Token map overexposure

The token map is equivalent to sensitive raw data. It needs encryption, tenant/session scoping, access control, retention limits, and audit logs in production.

## MVP controls

- Deterministic rule-based detectors.
- Placeholder token maps kept out of model context.
- Explicit restore allowlist by sensitive-data type.
- Outbound re-scan before final text is considered safe.
- Tests for detection, restore, and leakage blocking.

## Production controls

- Encrypted token vault.
- Append-only audit log.
- Tenant and channel scoping.
- PII-specific retention policy.
- Manual approval for high-risk restore and business actions.
- Integration tests against OpenClaw and the WeCom channel plugin.


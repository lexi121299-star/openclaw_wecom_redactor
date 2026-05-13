# Architecture

## Goal

Protect sensitive customer information before it reaches an OpenClaw agent, while still allowing approved replies and actions to use the original values when needed.

## Recommended shape

```text
WeCom inbound
  -> redaction ingress
  -> sanitized context
  -> OpenClaw agent runtime
  -> reply/action draft
  -> egress guard
  -> WeCom outbound or business API
```

This repository implements the redaction and guard pieces first.

## Components

### Redaction core

The core is a runtime-independent JavaScript module:

- `sanitizeText(text, options)` detects sensitive spans and replaces them with placeholders.
- `restorePlaceholders(text, tokenMap, options)` restores only placeholders that policy allows.
- `guardOutboundReply(reply, tokenMap, options)` restores allowed placeholders and blocks newly leaked sensitive values.

### Token map

The token map records what each placeholder means:

```json
{
  "[[PII_PHONE_1]]": {
    "type": "phone",
    "value": "13800138000",
    "confidence": 0.95
  }
}
```

The MVP exposes this as an in-memory interface. Production deployments should store it in a controlled database with encryption, retention, access logs, and tenant scoping.

### OpenClaw adapter

OpenClaw should stay channel-agnostic. The adapter should not replace the WeCom channel plugin; it should sit as a policy layer around message flow.

MVP adapter:

- `message:preprocessed` hook sanitizes `context.bodyForAgent` before the agent sees it.
- outbound audit hook records delivered message risk.
- native plugin entry is a compatibility shell for deeper OpenClaw plugin hooks such as pre-reply guards.

Production adapter:

- inbound sanitizer before prompt/context construction
- egress guard before message delivery
- action guard before business API calls
- audit logs for every raw-to-sanitized and draft-to-final transition

## Why not only a WeCom plugin?

If this is implemented only inside the WeCom channel plugin, the privacy boundary becomes tied to one transport. The better reusable boundary is a trust layer:

- WeCom plugin owns login, message polling, media, and outbound delivery.
- Redactor plugin owns privacy policy, token maps, and guardrails.
- OpenClaw owns agent orchestration.

This follows the same ownership principle as Yelopack v2: Agent understands and drafts; Trust sanitizes, validates, restores, and audits.


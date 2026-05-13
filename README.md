# OpenClaw WeCom Redactor

Enterprise WeChat / WeCom sensitive-data redaction for OpenClaw agents.

This repository starts from the Yelopack v2 trust-service idea: never send raw customer messages directly to an agent. Inbound content is sanitized first, placeholder mappings are stored in a controlled vault, and outbound replies are checked before delivery.

## Is this a plugin?

Yes, but not only a plugin.

The safest reusable shape is:

1. A small redaction core that can run anywhere.
2. An OpenClaw plugin / hook adapter that wires the core into OpenClaw message flow.
3. Optional storage adapters for token maps and audit logs.

This keeps the privacy logic independent from WeCom and OpenClaw. If another team wants to use it with Feishu, Slack, a customer-service console, or a plain webhook gateway, they can reuse the same core.

## Target GitHub shape

The target is similar to a reusable OpenClaw channel plugin repository: npm-installable package, `openclaw.plugin.json`, public docs, selfcheck scripts, tests, and CI.

The important difference is that this package should not replace a WeCom channel plugin. It should compose with one. For example, a user can install a WeCom channel plugin for transport, then install this plugin as the privacy/trust layer around agent context and replies.

## Current scope

- Detect and replace common sensitive fields in Chinese business chat:
  - Mainland China mobile numbers
  - Email addresses
  - Chinese resident ID numbers
  - Likely bank-card numbers that pass Luhn validation
  - Configurable custom patterns
- Produce stable placeholders like `[[PII_PHONE_1]]`.
- Return a token map for controlled restore.
- Guard outbound replies by restoring only allowed placeholders and blocking fresh leaks.
- Provide an OpenClaw `2026.5.4` native plugin adapter.

## OpenClaw runtime alignment

This repository is currently aligned against:

- OpenClaw `2026.5.4`
- `@wecom/wecom-openclaw-plugin` `2026.5.7`
- WeCom channel id `wecom`

Lifecycle hooks used:

- `reply_dispatch` sanitizes mutable inbound `BodyForAgent` before the default agent path continues.
- `message_sending` restores approved placeholders or cancels unsafe outbound messages.
- `message_sent` audits delivered content.
- `before_tool_call` optionally blocks sensitive tool parameters.

## Repository layout

```text
.
├── docs/
│   ├── ARCHITECTURE.md
│   ├── PLAN.md
│   └── THREAT_MODEL.md
├── hooks/
│   ├── wecom-sanitize-inbound/
│   └── wecom-audit-outbound/
├── src/
│   ├── core/
│   └── openclaw/
├── test/
├── openclaw.plugin.json
└── package.json
```

## Quick start

```bash
npm test
```

Run a quick local redaction:

```bash
node examples/redact-message.mjs
```

Run the package selfcheck:

```bash
npm run redactor:selfcheck
```

## OpenClaw config example

```json
{
  "plugins": {
    "allow": ["wecom-openclaw-plugin", "wecom-redactor"],
    "entries": {
      "wecom-openclaw-plugin": {
        "enabled": true,
        "config": {}
      },
      "wecom-redactor": {
        "enabled": true,
        "config": {
          "channelIds": ["wecom"],
          "restoreAllowedTypes": ["phone", "email"],
          "blockOutboundLeaks": true,
          "blockToolLeaks": false
        }
      }
    }
  }
}
```

## Example

```js
import { sanitizeText, guardOutboundReply } from "./src/index.js";

const inbound = sanitizeText("客户张三，电话 13800138000，邮箱 zhangsan@example.com");

console.log(inbound.sanitizedText);
// 客户张三，电话 [[PII_PHONE_1]]，邮箱 [[PII_EMAIL_1]]

const outbound = guardOutboundReply("已记录 [[PII_PHONE_1]]，稍后联系。", inbound.tokenMap, {
  restoreAllowedTypes: ["phone"],
});

console.log(outbound.safeText);
// 已记录 13800138000，稍后联系。
```

## Design notes

This project intentionally avoids using an LLM as the primary detector. Rules are deterministic, testable, and auditable. An LLM can later help classify ambiguous business text, but it should not own the security boundary.

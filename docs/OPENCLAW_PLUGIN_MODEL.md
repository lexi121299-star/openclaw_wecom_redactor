# OpenClaw Plugin Model

## Target

This project should feel reusable in the same way as `OpenClaw-Wechat`: installable, documented, configurable, testable, and diagnosable.

The difference is ownership:

- `OpenClaw-Wechat` owns the WeCom channel.
- `openclaw-wecom-redactor` owns the privacy and trust layer.

That means this project should not duplicate WeCom login, callbacks, long connection, media upload, group policy, or delivery retries. Those remain the channel plugin's job.

## Package shape

Minimum reusable package:

```text
openclaw-wecom-redactor
├── openclaw.plugin.json
├── package.json
├── src/openclaw/index.js
├── src/core/
├── scripts/redactor-selfcheck.mjs
├── docs/
├── test/
└── .github/workflows/test.yml
```

Future full package:

```text
openclaw-wecom-redactor
├── packages/openclaw-wecom-redactor-cli/
├── src/storage/
├── src/audit/
├── src/action-guard/
└── tests/e2e/
```

## Install goal

The final user experience should be close to:

```bash
openclaw plugins install openclaw-wecom-redactor
openclaw config set plugins.entries.wecom-redactor.enabled true
openclaw gateway restart
npm run redactor:selfcheck
```

For local development:

```json
{
  "plugins": {
    "enabled": true,
    "allow": ["wecom-redactor"],
    "load": {
      "paths": ["/path/to/openclaw-wecom-redactor"]
    },
    "entries": {
      "wecom-redactor": {
        "enabled": true,
        "restoreAllowedTypes": ["phone", "email"],
        "blockOutboundLeaks": true
      }
    }
  }
}
```

## Compatibility target

The first supported runtime target should be:

- OpenClaw plugin loading via `openclaw.plugin.json` and `package.json#openclaw.extensions`
- WeCom channel id `wecom`
- OpenClaw `2026.5.4`
- `@wecom/wecom-openclaw-plugin` `2026.5.7`, plugin id `wecom-openclaw-plugin`

## Runtime hooks

For OpenClaw `2026.5.4`, the primary native-plugin lifecycle hooks are:

- `reply_dispatch`: mutate the mutable dispatch context before the default agent path runs. This is where inbound WeCom `BodyForAgent` is sanitized.
- `message_sending`: modify or cancel outbound messages before channel delivery. This is where placeholder restore and fresh-leak blocking run.
- `message_sent`: audit delivered content.
- `before_tool_call`: optional action guard for tools such as `wecom_mcp`.

`message_received` is useful for observation, but it is a void hook and should not be treated as the security boundary for inbound redaction.

## What makes it GitHub-reusable

- Clear README with install, config, and examples.
- Stable public exports for standalone use.
- `openclaw.plugin.json` with config schema.
- `redactor:selfcheck` command for local diagnosis.
- Node built-in tests with no heavy dependency install.
- CI that runs syntax checks and tests.
- Roadmap that separates MVP, OpenClaw integration, storage, audit, and action guard.

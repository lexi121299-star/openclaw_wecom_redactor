# OpenClaw Runtime Alignment

## Local runtime used for alignment

- OpenClaw: `2026.5.4`
- WeCom plugin: `@wecom/wecom-openclaw-plugin` `2026.5.7`
- WeCom plugin id: `wecom-openclaw-plugin`
- Channel id: `wecom`
- Active WeCom account in the user's config: `xiaoyuzhou`

Sensitive values from the local `openclaw.json` are intentionally not copied into this repository.

## Real hook behavior in OpenClaw 2026.5.4

### `message_received`

Observation hook. It receives message content but runs as a void hook, so it cannot safely replace inbound text before the model sees it.

### `reply_dispatch`

Claiming hook that receives the mutable OpenClaw dispatch context as `event.ctx`. If a handler returns `{ handled: true }`, it owns the reply path. This plugin does not claim the dispatch; it mutates `event.ctx.BodyForAgent` and returns `undefined`, allowing the default agent path to continue with sanitized text.

### `before_prompt_build`

Prompt mutation hook. It can prepend/append context and system context, but it does not replace the raw user prompt. It is useful for instructions, not as the primary privacy boundary.

### `message_sending`

Sequential modifying hook. It can return:

```js
{ content: "replacement outbound text" }
{ cancel: true }
```

This plugin uses it for approved placeholder restoration and fresh-leak blocking.

### `message_sent`

Void audit hook after delivery. This plugin uses it for warning logs only.

### `before_tool_call`

Sequential modifying hook. It can return:

```js
{ params: { ...modifiedParams } }
{ block: true, blockReason: "..." }
```

This plugin currently exposes a conservative optional tool guard through `blockToolLeaks`.

## Required OpenClaw config

Add the plugin id to `plugins.allow`, then enable the entry:

```json
{
  "plugins": {
    "allow": [
      "wecom-openclaw-plugin",
      "wecom-redactor"
    ],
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

For local development, OpenClaw also needs to discover this repository path. The exact mechanism depends on how the repository is installed:

- npm install path under OpenClaw plugin npm root
- plugin source root configured by OpenClaw
- future published npm package `openclaw-wecom-redactor`

## Current limitation

The token vault is in memory. It is enough to validate lifecycle placement, but production use should move token mappings to a controlled Trust DB with encryption, retention, and audit logs.


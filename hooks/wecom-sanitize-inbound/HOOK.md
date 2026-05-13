---
name: wecom-sanitize-inbound
description: "Sanitize inbound WeCom messages before OpenClaw agent context is built."
metadata:
  { "openclaw": { "events": ["message:preprocessed"], "requires": { "bins": ["node"] } } }
---

# WeCom Sanitize Inbound

Replaces sensitive inbound text with placeholders before the message body is handed to the agent.


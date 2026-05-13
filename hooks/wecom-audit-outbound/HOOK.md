---
name: wecom-audit-outbound
description: "Audit outbound WeCom messages for sensitive-data exposure after delivery."
metadata:
  { "openclaw": { "events": ["message:sent"], "requires": { "bins": ["node"] } } }
---

# WeCom Audit Outbound

Audits delivered outbound messages for sensitive content. This is not a delivery blocker; production deployments should use a pre-send plugin hook for blocking.


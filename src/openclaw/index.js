import { createInMemoryTokenVault, guardOutboundReply, sanitizeText } from "../core/index.js";

const vault = createInMemoryTokenVault();

export default function registerWeComRedactor(api) {
  if (!api || typeof api.registerHook !== "function") {
    return;
  }

  api.registerHook("message:preprocessed", async (event) => {
    sanitizeOpenClawInbound(event, api.config?.plugins?.entries?.["wecom-redactor"] ?? {});
  });

  api.registerHook("before_agent_reply", async (event) => {
    guardOpenClawReply(event, api.config?.plugins?.entries?.["wecom-redactor"] ?? {});
  });
}

export function sanitizeOpenClawInbound(event, config = {}) {
  if (!isConfiguredChannel(event?.context?.channelId, config)) {
    return event;
  }

  const original = event.context.bodyForAgent ?? event.context.content;
  if (typeof original !== "string" || original.length === 0) {
    return event;
  }

  const result = sanitizeText(original, {
    customPatterns: config.customPatterns,
  });
  const scope = event.sessionKey ?? event.context.from ?? "unknown-session";
  const messageId = event.context.messageId ?? event.timestamp ?? String(Date.now());
  vault.save({
    scope,
    messageId,
    tokenMap: result.tokenMap,
    metadata: {
      channelId: event.context.channelId,
      riskScore: result.riskScore,
      findingCount: result.findings.length,
    },
  });

  if ("bodyForAgent" in event.context) {
    event.context.bodyForAgent = result.sanitizedText;
  } else {
    event.context.content = result.sanitizedText;
  }
  event.context.redaction = {
    messageId,
    riskScore: result.riskScore,
    findingCount: result.findings.length,
  };

  return event;
}

export function guardOpenClawReply(event, config = {}) {
  if (!isConfiguredChannel(event?.context?.channelId, config)) {
    return event;
  }

  const reply = event.context?.replyDraft ?? event.context?.content;
  if (typeof reply !== "string" || reply.length === 0) {
    return event;
  }

  const scope = event.sessionKey ?? event.context.to ?? "unknown-session";
  const messageId = event.context?.redaction?.messageId ?? event.context?.messageId;
  const vaultEntry = messageId ? vault.get({ scope, messageId }) : null;
  const result = guardOutboundReply(reply, vaultEntry?.tokenMap ?? {}, {
    blockOutboundLeaks: config.blockOutboundLeaks ?? true,
    customPatterns: config.customPatterns,
    restoreAllowedTypes: config.restoreAllowedTypes ?? ["phone", "email"],
  });

  if (result.blocked) {
    event.context.blocked = true;
    event.context.blockReason = "Outbound reply contains unapproved sensitive data.";
    event.context.redactionFindings = result.findings;
    return event;
  }

  if ("replyDraft" in event.context) {
    event.context.replyDraft = result.safeText;
  } else {
    event.context.content = result.safeText;
  }
  return event;
}

function isConfiguredChannel(channelId, config) {
  const channelIds = config.channelIds ?? ["openclaw-weixin", "wecom"];
  return !channelId || channelIds.includes(channelId);
}


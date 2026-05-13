import { createInMemoryTokenVault, guardOutboundReply, sanitizeText } from "../core/index.js";

const PLUGIN_ID = "wecom-redactor";
const DEFAULT_CHANNEL_IDS = ["wecom"];
const DEFAULT_RESTORE_ALLOWED_TYPES = ["phone", "email"];
const DEFAULT_TEXT_FIELDS = ["BodyForAgent", "Body", "BodyStripped"];
const DEFAULT_TOOL_GUARD_NAMES = ["wecom_mcp"];

const vault = createInMemoryTokenVault();

const plugin = {
  id: PLUGIN_ID,
  name: "WeCom Redactor",
  description: "Sanitize WeCom customer messages before OpenClaw agents see them and guard outbound replies.",
  configSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      channelIds: {
        type: "array",
        items: { type: "string" },
        default: DEFAULT_CHANNEL_IDS,
      },
      restoreAllowedTypes: {
        type: "array",
        items: { type: "string" },
        default: DEFAULT_RESTORE_ALLOWED_TYPES,
      },
      blockOutboundLeaks: {
        type: "boolean",
        default: true,
      },
      textFields: {
        type: "array",
        items: { type: "string" },
        default: DEFAULT_TEXT_FIELDS,
      },
      blockToolLeaks: {
        type: "boolean",
        default: false,
      },
      toolGuardNames: {
        type: "array",
        items: { type: "string" },
        default: DEFAULT_TOOL_GUARD_NAMES,
      },
      customPatterns: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["type", "pattern"],
          properties: {
            type: { type: "string" },
            pattern: { type: "string" },
            flags: { type: "string", default: "g" },
            confidence: { type: "number", minimum: 0, maximum: 1 },
          },
        },
        default: [],
      },
    },
  },
  register(api) {
    const getConfig = () => resolvePluginConfig(api);

    api.on("reply_dispatch", (event, ctx) => {
      sanitizeReplyDispatchContext(event, ctx, getConfig(), api);
    }, { priority: 1000 });

    api.on("message_sending", (event, ctx) => {
      return guardMessageSending(event, ctx, getConfig(), api);
    }, { priority: 1000 });

    api.on("message_sent", (event, ctx) => {
      auditMessageSent(event, ctx, getConfig(), api);
    });

    api.on("before_tool_call", (event, ctx) => {
      return guardToolCall(event, ctx, getConfig(), api);
    }, { priority: 1000 });
  },
};

export default plugin;

export function sanitizeReplyDispatchContext(event, hookContext = {}, config = {}, api = {}) {
  const ctx = event?.ctx;
  const channelId = hookContext.channelId ?? ctx?.Provider ?? ctx?.Surface ?? ctx?.OriginatingChannel;
  if (!ctx || !isConfiguredChannel(channelId, config)) {
    return undefined;
  }

  const original = firstString(ctx.BodyForAgent, ctx.BodyStripped, ctx.Body, ctx.CommandBody, ctx.RawBody);
  if (!original) {
    return undefined;
  }

  const result = sanitizeText(original, {
    customPatterns: config.customPatterns,
  });
  if (result.findings.length === 0) {
    return undefined;
  }

  const fields = Array.isArray(config.textFields) && config.textFields.length > 0
    ? config.textFields
    : DEFAULT_TEXT_FIELDS;
  for (const field of fields) {
    if (typeof ctx[field] === "string" && ctx[field] === original) {
      ctx[field] = result.sanitizedText;
    }
  }
  ctx.BodyForAgent = result.sanitizedText;
  ctx.WeComRedactor = {
    findingCount: result.findings.length,
    riskScore: result.riskScore,
  };

  const messageId = resolveInboundMessageId(ctx);
  const scopes = resolveScopes({
    sessionKey: event.sessionKey ?? ctx.SessionKey ?? hookContext.sessionKey,
    channelId,
    accountId: hookContext.accountId ?? ctx.AccountId,
    conversationId: hookContext.conversationId ?? ctx.To ?? ctx.From,
  });
  for (const scope of scopes) {
    vault.save({
      scope,
      messageId,
      tokenMap: result.tokenMap,
      metadata: {
        messageId,
        channelId,
        accountId: hookContext.accountId ?? ctx.AccountId,
        conversationId: hookContext.conversationId ?? ctx.To ?? ctx.From,
        findingCount: result.findings.length,
        riskScore: result.riskScore,
      },
    });
  }

  api.logger?.info?.(
    `${PLUGIN_ID}: sanitized inbound ${channelId ?? "unknown"} message (${result.findings.length} finding(s))`,
  );
  return undefined;
}

export function guardMessageSending(event, hookContext = {}, config = {}, api = {}) {
  if (!isConfiguredChannel(hookContext.channelId, config)) {
    return undefined;
  }

  const content = event?.content;
  if (typeof content !== "string" || content.length === 0) {
    return undefined;
  }

  const tokenMap = resolveTokenMapForOutbound(event, hookContext);
  const result = guardOutboundReply(content, tokenMap, {
    blockOutboundLeaks: config.blockOutboundLeaks ?? true,
    customPatterns: config.customPatterns,
    restoreAllowedTypes: config.restoreAllowedTypes ?? DEFAULT_RESTORE_ALLOWED_TYPES,
  });

  if (result.blocked) {
    api.logger?.warn?.(
      `${PLUGIN_ID}: cancelled outbound ${hookContext.channelId ?? "unknown"} message with ${result.findings.length} unapproved finding(s)`,
    );
    return { cancel: true };
  }

  if (result.safeText !== content) {
    api.logger?.info?.(`${PLUGIN_ID}: restored approved placeholder(s) before outbound delivery`);
    return { content: result.safeText };
  }

  return undefined;
}

export function auditMessageSent(event, hookContext = {}, config = {}, api = {}) {
  if (!isConfiguredChannel(hookContext.channelId, config)) {
    return;
  }
  const content = event?.content;
  if (typeof content !== "string" || content.length === 0) {
    return;
  }
  const inspection = sanitizeText(content, {
    customPatterns: config.customPatterns,
  });
  const tokenMap = resolveTokenMapForOutbound(event, hookContext);
  const allowedValues = resolveAllowedRawValues(tokenMap, {
    restoreAllowedTypes: config.restoreAllowedTypes ?? DEFAULT_RESTORE_ALLOWED_TYPES,
  });
  const unapproved = inspection.findings.filter((finding) => !allowedValues.has(finding.value));
  if (unapproved.length > 0) {
    api.logger?.warn?.(
      `${PLUGIN_ID}: outbound audit saw ${unapproved.length} unapproved sensitive value(s) after send`,
    );
  }
}

export function guardToolCall(event, hookContext = {}, config = {}, api = {}) {
  if (!config.blockToolLeaks) {
    return undefined;
  }
  if (!isConfiguredChannel(hookContext.channelId, config)) {
    return undefined;
  }
  const guardedTools = new Set(config.toolGuardNames ?? DEFAULT_TOOL_GUARD_NAMES);
  if (!guardedTools.has(event?.toolName)) {
    return undefined;
  }

  const serialized = safeJsonStringify(event.params);
  if (!serialized) {
    return undefined;
  }
  const tokenMap = resolveTokenMapForTool(hookContext);
  const allowedRawValues = resolveAllowedRawValues(tokenMap);
  const inspection = sanitizeText(serialized, {
    customPatterns: config.customPatterns,
  });
  const leaked = inspection.findings.filter((finding) => !allowedRawValues.has(finding.value));
  if (leaked.length === 0) {
    return undefined;
  }

  api.logger?.warn?.(`${PLUGIN_ID}: blocked ${event.toolName} call with unapproved sensitive parameter(s)`);
  return {
    block: true,
    blockReason: "Tool call contains unapproved sensitive data.",
  };
}

function resolveAllowedRawValues(tokenMap, options = {}) {
  const allowedTypes = new Set(options.restoreAllowedTypes);
  return new Set(
    Object.values(tokenMap)
      .filter((token) => allowedTypes.size === 0 || allowedTypes.has(token.type))
      .map((token) => token.value),
  );
}

export function resolvePluginConfig(api = {}) {
  const currentConfig = typeof api.runtime?.config?.current === "function"
    ? api.runtime.config.current()
    : api.config;
  const liveEntryConfig = currentConfig?.plugins?.entries?.[PLUGIN_ID]?.config;
  return {
    ...(api.pluginConfig && typeof api.pluginConfig === "object" ? api.pluginConfig : {}),
    ...(liveEntryConfig && typeof liveEntryConfig === "object" ? liveEntryConfig : {}),
  };
}

function resolveTokenMapForOutbound(event, hookContext) {
  for (const scope of resolveScopes({
    sessionKey: event?.sessionKey ?? hookContext.sessionKey,
    channelId: hookContext.channelId ?? event?.metadata?.channel,
    accountId: hookContext.accountId ?? event?.metadata?.accountId,
    conversationId: hookContext.conversationId ?? event?.to,
  })) {
    const entry = vault.getLatest({ scope });
    if (entry?.tokenMap) {
      return entry.tokenMap;
    }
  }
  return {};
}

function resolveTokenMapForTool(hookContext) {
  for (const scope of resolveScopes({
    sessionKey: hookContext.sessionKey,
    channelId: hookContext.channelId,
    accountId: hookContext.accountId,
    conversationId: hookContext.conversationId,
  })) {
    const entry = vault.getLatest({ scope });
    if (entry?.tokenMap) {
      return entry.tokenMap;
    }
  }
  return {};
}

function resolveScopes({ sessionKey, channelId, accountId, conversationId }) {
  return [
    sessionKey ? `session:${sessionKey}` : "",
    channelId && conversationId
      ? `conversation:${channelId}:${accountId ?? "default"}:${conversationId}`
      : "",
  ].filter(Boolean);
}

function resolveInboundMessageId(ctx) {
  return String(
    ctx.MessageSid
      ?? ctx.MessageSidFirst
      ?? ctx.MessageSidLast
      ?? ctx.Timestamp
      ?? Date.now(),
  );
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
  }
  return "";
}

function isConfiguredChannel(channelId, config) {
  const channelIds = config.channelIds ?? DEFAULT_CHANNEL_IDS;
  return !channelId || channelIds.includes(channelId);
}

function safeJsonStringify(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

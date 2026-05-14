import { appendJsonlAuditRecord } from "../audit/jsonl-audit.js";
import { createInMemoryTokenVault, guardOutboundReply, restorePlaceholders, sanitizeText } from "../core/index.js";

const PLUGIN_ID = "wecom-redactor";
const DEFAULT_CHANNEL_IDS = ["wecom"];
const DEFAULT_RESTORE_ALLOWED_TYPES = ["phone", "email"];
const DEFAULT_TEXT_FIELDS = [
  "BodyForAgent",
  "Body",
  "BodyStripped",
  "CommandBody",
  "RawBody",
  "Text",
  "Content",
  "Message",
];
const DEFAULT_TOOL_GUARD_NAMES = ["wecom_mcp"];
const DEFAULT_TOOL_RESTORE_POLICIES = [
  {
    toolName: "create_customer",
    fieldPaths: [
      "profile.phone",
      "profile.email",
      "args.profile.phone",
      "args.profile.email",
    ],
    restoreAllowedTypes: ["phone", "email"],
  },
];
const DEFAULT_AUDIT_RAW_VALUES = true;
const DEFAULT_AUDIT_INCLUDE_RAW_TEXT = false;
const DEFAULT_AUDIT_LOG_PATH = "~/.openclaw/wecom-redactor/audit.jsonl";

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
      auditRawValues: {
        type: "boolean",
        default: DEFAULT_AUDIT_RAW_VALUES,
      },
      auditIncludeRawText: {
        type: "boolean",
        default: DEFAULT_AUDIT_INCLUDE_RAW_TEXT,
      },
      auditLogPath: {
        type: "string",
        default: DEFAULT_AUDIT_LOG_PATH,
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
      toolRestorePolicies: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["toolName", "fieldPaths"],
          properties: {
            toolName: { type: "string" },
            fieldPaths: {
              type: "array",
              items: { type: "string" },
            },
            restoreAllowedTypes: {
              type: "array",
              items: { type: "string" },
            },
          },
        },
        default: DEFAULT_TOOL_RESTORE_POLICIES,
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

  const redaction = sanitizeConfiguredContextFields(ctx, config);
  if (!redaction) {
    return undefined;
  }

  ctx.WeComRedactor = {
    findingCount: redaction.findingCount,
    riskScore: redaction.riskScore,
    redactedFields: redaction.fieldResults.map((fieldResult) => fieldResult.field),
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
      tokenMap: redaction.tokenMap,
      metadata: {
        messageId,
        channelId,
        accountId: hookContext.accountId ?? ctx.AccountId,
        conversationId: hookContext.conversationId ?? ctx.To ?? ctx.From,
        findingCount: redaction.findingCount,
        riskScore: redaction.riskScore,
      },
    });
  }

  auditInboundRedaction({
    event,
    hookContext,
    channelId,
    messageId,
    scopes,
    redaction,
    config,
    api,
  });

  api.logger?.info?.(
    `${PLUGIN_ID}: sanitized inbound ${channelId ?? "unknown"} message (${redaction.findingCount} finding(s))`,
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
  if (!isConfiguredChannel(hookContext.channelId, config)) {
    return undefined;
  }
  const tokenMap = resolveTokenMapForTool(hookContext);
  const restoreResult = restoreToolParams(event?.toolName, event?.params, tokenMap, config);

  if (!config.blockToolLeaks) {
    if (restoreResult.changed) {
      api.logger?.info?.(`${PLUGIN_ID}: restored approved placeholder(s) in ${event.toolName} tool params`);
      return { params: restoreResult.params };
    }
    return undefined;
  }

  const guardedTools = new Set(config.toolGuardNames ?? DEFAULT_TOOL_GUARD_NAMES);
  if (!guardedTools.has(event?.toolName)) {
    if (restoreResult.changed) {
      api.logger?.info?.(`${PLUGIN_ID}: restored approved placeholder(s) in ${event.toolName} tool params`);
      return { params: restoreResult.params };
    }
    return undefined;
  }

  const paramsForInspection = restoreResult.changed ? restoreResult.params : event?.params;
  const leaked = findSensitiveParamLeaks(paramsForInspection, {
    allowedRawValuesByPath: buildAllowedRawValuesByPath(event?.toolName, tokenMap, config),
    customPatterns: config.customPatterns,
  });
  if (leaked.length > 0) {
    api.logger?.warn?.(`${PLUGIN_ID}: blocked ${event.toolName} call with unapproved sensitive parameter(s)`);
    return {
      block: true,
      blockReason: "Tool call contains unapproved sensitive data.",
    };
  }

  if (restoreResult.changed) {
    api.logger?.info?.(`${PLUGIN_ID}: restored approved placeholder(s) in ${event.toolName} tool params`);
    return { params: restoreResult.params };
  }

  return undefined;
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

function sanitizeConfiguredContextFields(ctx, config = {}) {
  const fields = resolveTextFields(config);
  const state = {
    counters: new Map(),
    tokenByValueKey: new Map(),
    tokenMap: {},
  };
  const fieldResults = [];

  for (const field of fields) {
    const originalText = ctx[field];
    if (typeof originalText !== "string" || originalText.length === 0) {
      continue;
    }

    const result = sanitizeText(originalText, {
      customPatterns: config.customPatterns,
    });
    if (result.findings.length === 0) {
      continue;
    }

    const remapped = remapLocalPlaceholders(result.sanitizedText, result.tokenMap, state);
    ctx[field] = remapped.sanitizedText;
    fieldResults.push({
      field,
      rawText: originalText,
      sanitizedText: remapped.sanitizedText,
      findings: remapped.findings,
    });
  }

  if (fieldResults.length === 0) {
    return null;
  }

  if (typeof ctx.BodyForAgent !== "string" || ctx.BodyForAgent.length === 0) {
    ctx.BodyForAgent = fieldResults[0].sanitizedText;
  }

  const findings = Object.values(state.tokenMap);
  return {
    fieldResults,
    tokenMap: state.tokenMap,
    findingCount: findings.length,
    riskScore: calculateAggregateRiskScore(findings),
  };
}

function resolveTextFields(config = {}) {
  const configuredFields = Array.isArray(config.textFields) && config.textFields.length > 0
    ? config.textFields
    : [];
  return [...new Set(["BodyForAgent", ...DEFAULT_TEXT_FIELDS, ...configuredFields])];
}

function remapLocalPlaceholders(sanitizedText, localTokenMap, state) {
  let nextText = sanitizedText;
  const findings = [];

  for (const [localPlaceholder, token] of Object.entries(localTokenMap)) {
    const globalPlaceholder = allocateGlobalPlaceholder(token, state);
    if (globalPlaceholder !== localPlaceholder) {
      nextText = replaceAllLiteral(nextText, localPlaceholder, globalPlaceholder);
    }
    findings.push({
      placeholder: globalPlaceholder,
      type: token.type,
      confidence: token.confidence,
    });
  }

  return {
    sanitizedText: nextText,
    findings,
  };
}

function allocateGlobalPlaceholder(token, state) {
  const valueKey = `${token.type}\u0000${token.value}`;
  const existing = state.tokenByValueKey.get(valueKey);
  if (existing) {
    return existing;
  }

  const count = (state.counters.get(token.type) ?? 0) + 1;
  state.counters.set(token.type, count);
  const placeholder = buildPlaceholder(token.type, count);
  state.tokenByValueKey.set(valueKey, placeholder);
  state.tokenMap[placeholder] = {
    type: token.type,
    value: token.value,
    confidence: token.confidence,
    start: token.start,
    end: token.end,
  };
  return placeholder;
}

function buildPlaceholder(type, count) {
  const safeType = String(type || "custom")
    .replace(/[^a-z0-9_]/gi, "_")
    .toUpperCase();
  return `[[PII_${safeType}_${count}]]`;
}

function replaceAllLiteral(text, needle, replacement) {
  return text.split(needle).join(replacement);
}

function calculateAggregateRiskScore(findings) {
  if (findings.length === 0) {
    return 0;
  }
  const weighted = findings.reduce((sum, finding) => sum + finding.confidence, 0);
  return Math.min(1, Number((weighted / 3).toFixed(3)));
}

function auditInboundRedaction({ event, hookContext, channelId, messageId, scopes, redaction, config, api }) {
  if ((config.auditRawValues ?? DEFAULT_AUDIT_RAW_VALUES) !== true) {
    return;
  }

  const rawFields = redaction.fieldResults.map((fieldResult) => ({
    field: fieldResult.field,
    rawText: fieldResult.rawText,
  }));
  const record = {
    schemaVersion: 1,
    pluginId: PLUGIN_ID,
    eventType: "inbound_redaction",
    createdAt: new Date().toISOString(),
    messageId,
    sessionKey: event?.sessionKey ?? hookContext.sessionKey,
    channelId,
    accountId: hookContext.accountId,
    conversationId: hookContext.conversationId,
    scopes,
    findingCount: redaction.findingCount,
    riskScore: redaction.riskScore,
    tokenMap: redaction.tokenMap,
    fields: redaction.fieldResults.map((fieldResult) => ({
      field: fieldResult.field,
      sanitizedText: fieldResult.sanitizedText,
      findings: fieldResult.findings,
    })),
    ...(config.auditIncludeRawText ?? DEFAULT_AUDIT_INCLUDE_RAW_TEXT ? { rawFields } : {}),
  };

  try {
    const auditLogPath = appendJsonlAuditRecord(record, {
      auditLogPath: config.auditLogPath ?? DEFAULT_AUDIT_LOG_PATH,
    });
    api.logger?.info?.(`${PLUGIN_ID}: wrote inbound raw-value audit record to ${auditLogPath}`);
  } catch (error) {
    api.logger?.warn?.(`${PLUGIN_ID}: failed to write inbound raw-value audit record: ${error.message}`);
  }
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

function isConfiguredChannel(channelId, config) {
  const channelIds = config.channelIds ?? DEFAULT_CHANNEL_IDS;
  return !channelId || channelIds.includes(channelId);
}

function restoreToolParams(toolName, params, tokenMap, config = {}) {
  const policies = findToolRestorePolicies(toolName, config);
  if (policies.length === 0 || !params || typeof params !== "object") {
    return { changed: false, params };
  }

  const nextParams = structuredCloneSafe(params);
  let changed = false;
  for (const policy of policies) {
    for (const fieldPath of policy.fieldPaths ?? []) {
      const didChange = restoreValueAtPath(nextParams, fieldPath, tokenMap, {
        restoreAllowedTypes: policy.restoreAllowedTypes ?? config.restoreAllowedTypes ?? DEFAULT_RESTORE_ALLOWED_TYPES,
      });
      changed = changed || didChange;
    }
  }

  return {
    changed,
    params: changed ? nextParams : params,
  };
}

function findToolRestorePolicies(toolName, config = {}) {
  return resolveToolRestorePolicies(config)
    .filter((entry) => entry?.toolName === toolName);
}

function resolveToolRestorePolicies(config = {}) {
  const configuredPolicies = Array.isArray(config.toolRestorePolicies)
    ? config.toolRestorePolicies
    : [];
  return [
    ...DEFAULT_TOOL_RESTORE_POLICIES,
    ...configuredPolicies,
  ];
}

function buildAllowedRawValuesByPath(toolName, tokenMap, config = {}) {
  const valuesByPath = new Map();
  for (const policy of findToolRestorePolicies(toolName, config)) {
    const allowedTypes = new Set(policy.restoreAllowedTypes ?? config.restoreAllowedTypes ?? DEFAULT_RESTORE_ALLOWED_TYPES);
    for (const fieldPath of policy.fieldPaths ?? []) {
      const rawValues = valuesByPath.get(fieldPath) ?? new Set();
      for (const token of Object.values(tokenMap ?? {})) {
        if (allowedTypes.has(token.type)) {
          rawValues.add(token.value);
        }
      }
      valuesByPath.set(fieldPath, rawValues);
    }
  }
  return valuesByPath;
}

function findSensitiveParamLeaks(value, options = {}) {
  const leaks = [];
  walkParamStrings(value, (text, path) => {
    const inspection = sanitizeText(text, {
      customPatterns: options.customPatterns,
    });
    const allowedRawValues = options.allowedRawValuesByPath?.get(path) ?? new Set();
    leaks.push(...inspection.findings.filter((finding) => !allowedRawValues.has(finding.value)));
  });
  return leaks;
}

function walkParamStrings(value, visit, path = "", seen = new WeakSet()) {
  if (typeof value === "string") {
    visit(value, path);
    return;
  }
  if (!value || typeof value !== "object") {
    return;
  }
  if (seen.has(value)) {
    return;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      walkParamStrings(value[index], visit, path ? `${path}.${index}` : String(index), seen);
    }
    return;
  }

  for (const [key, nestedValue] of Object.entries(value)) {
    walkParamStrings(nestedValue, visit, path ? `${path}.${key}` : key, seen);
  }
}

function restoreValueAtPath(root, path, tokenMap, options = {}) {
  const segments = String(path || "").split(".").filter(Boolean);
  if (segments.length === 0) {
    return false;
  }

  let current = root;
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index];
    if (!current || typeof current !== "object" || !(segment in current)) {
      return false;
    }
    current = current[segment];
  }

  const last = segments[segments.length - 1];
  if (!current || typeof current !== "object" || typeof current[last] !== "string") {
    return false;
  }

  const restored = restorePlaceholders(current[last], tokenMap, options);
  if (restored === current[last]) {
    return false;
  }
  current[last] = restored;
  return true;
}

function structuredCloneSafe(value) {
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value));
  }
}

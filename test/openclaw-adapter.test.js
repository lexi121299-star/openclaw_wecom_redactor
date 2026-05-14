import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import plugin, {
  guardMessageSending,
  guardToolCall,
  sanitizeReplyDispatchContext,
} from "../src/openclaw/index.js";

test("exports an OpenClaw plugin object and registers 2026.5 lifecycle hooks", () => {
  const registered = [];
  plugin.register({
    on(name, handler, opts) {
      registered.push({ name, handler, opts });
    },
  });

  assert.equal(plugin.id, "wecom-redactor");
  assert.deepEqual(
    registered.map((hook) => hook.name),
    ["reply_dispatch", "message_sending", "message_sent", "before_tool_call"],
  );
  assert.equal(registered[0].opts.priority, 1000);
  assert.equal(registered[1].opts.priority, 1000);
});

test("sanitizes mutable reply_dispatch context before default agent dispatch", () => {
  const event = {
    sessionKey: "wecom:xiaoyuzhou:customer-a",
    ctx: {
      Provider: "wecom",
      To: "customer-a",
      BodyForAgent: "客户电话 13800138000，邮箱 zhangsan@example.com",
      Body: "客户电话 13800138000，邮箱 zhangsan@example.com",
      BodyStripped: "客户电话 13800138000，邮箱 zhangsan@example.com",
      CommandBody: "客户电话 13800138000，邮箱 zhangsan@example.com",
      RawBody: "客户电话 13800138000，邮箱 zhangsan@example.com",
    },
  };

  const result = sanitizeReplyDispatchContext(event, {
    channelId: "wecom",
    accountId: "xiaoyuzhou",
    conversationId: "customer-a",
  }, {
    auditRawValues: false,
  });

  assert.equal(result, undefined);
  assert.equal(event.ctx.BodyForAgent, "客户电话 [[PII_PHONE_1]]，邮箱 [[PII_EMAIL_1]]");
  assert.equal(event.ctx.Body, "客户电话 [[PII_PHONE_1]]，邮箱 [[PII_EMAIL_1]]");
  assert.equal(event.ctx.BodyStripped, "客户电话 [[PII_PHONE_1]]，邮箱 [[PII_EMAIL_1]]");
  assert.equal(event.ctx.CommandBody, "客户电话 [[PII_PHONE_1]]，邮箱 [[PII_EMAIL_1]]");
  assert.equal(event.ctx.RawBody, "客户电话 [[PII_PHONE_1]]，邮箱 [[PII_EMAIL_1]]");
  assert.equal(event.ctx.WeComRedactor.findingCount, 2);
});

test("writes raw values to the audit sink without exposing them in model fields", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "wecom-redactor-"));
  const auditLogPath = path.join(dir, "audit.jsonl");
  try {
    const event = {
      sessionKey: "wecom:xiaoyuzhou:customer-audit",
      ctx: {
        Provider: "wecom",
        To: "customer-audit",
        BodyForAgent: "身份证 110105199001011234",
        RawBody: "身份证 110105199001011234",
      },
    };

    sanitizeReplyDispatchContext(event, {
      channelId: "wecom",
      accountId: "xiaoyuzhou",
      conversationId: "customer-audit",
    }, {
      auditRawValues: true,
      auditLogPath,
    });

    assert.equal(event.ctx.BodyForAgent, "身份证 [[PII_CN_ID_1]]");
    assert.equal(event.ctx.RawBody, "身份证 [[PII_CN_ID_1]]");

    const [line] = readFileSync(auditLogPath, "utf8").trim().split("\n");
    const record = JSON.parse(line);
    assert.equal(record.eventType, "inbound_redaction");
    assert.equal(record.tokenMap["[[PII_CN_ID_1]]"].value, "110105199001011234");
    assert.equal(record.fields[0].sanitizedText, "身份证 [[PII_CN_ID_1]]");
    assert.equal("rawFields" in record, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("keeps default prompt fields protected even when config lists older textFields", () => {
  const event = {
    sessionKey: "wecom:xiaoyuzhou:customer-legacy-fields",
    ctx: {
      Provider: "wecom",
      To: "customer-legacy-fields",
      BodyForAgent: "手机号 13800138000",
      RawBody: "手机号 13800138000",
      CommandBody: "手机号 13800138000",
    },
  };

  sanitizeReplyDispatchContext(event, {
    channelId: "wecom",
    accountId: "xiaoyuzhou",
    conversationId: "customer-legacy-fields",
  }, {
    auditRawValues: false,
    textFields: ["BodyForAgent"],
  });

  assert.equal(event.ctx.BodyForAgent, "手机号 [[PII_PHONE_1]]");
  assert.equal(event.ctx.RawBody, "手机号 [[PII_PHONE_1]]");
  assert.equal(event.ctx.CommandBody, "手机号 [[PII_PHONE_1]]");
});

test("message_sending restores approved placeholders from the latest token map", () => {
  const sending = guardMessageSending({
    to: "customer-a",
    content: "稍后联系 [[PII_PHONE_1]]。",
    metadata: { channel: "wecom", accountId: "xiaoyuzhou" },
  }, {
    channelId: "wecom",
    accountId: "xiaoyuzhou",
    conversationId: "customer-a",
  }, {
    restoreAllowedTypes: ["phone"],
  });

  assert.deepEqual(sending, { content: "稍后联系 13800138000。" });
});

test("message_sending cancels fresh outbound leaks", () => {
  const sending = guardMessageSending({
    to: "customer-a",
    content: "新的手机号 13900139000",
    metadata: { channel: "wecom", accountId: "xiaoyuzhou" },
  }, {
    channelId: "wecom",
    accountId: "xiaoyuzhou",
    conversationId: "customer-a",
  }, {
    restoreAllowedTypes: ["phone"],
    blockOutboundLeaks: true,
  });

  assert.deepEqual(sending, { cancel: true });
});

test("before_tool_call can restore approved placeholders for configured tool fields", () => {
  const result = guardToolCall({
    toolName: "wecom_mcp",
    params: {
      contactPhone: "[[PII_PHONE_1]]",
      demandCode: "HR2604290001",
    },
  }, {
    channelId: "wecom",
    accountId: "xiaoyuzhou",
    conversationId: "customer-a",
  }, {
    blockToolLeaks: true,
    restoreAllowedTypes: ["phone"],
    toolRestorePolicies: [
      {
        toolName: "wecom_mcp",
        fieldPaths: ["contactPhone"],
        restoreAllowedTypes: ["phone"],
      },
    ],
  });

  assert.deepEqual(result, {
    params: {
      contactPhone: "13800138000",
      demandCode: "HR2604290001",
    },
  });
});

test("before_tool_call restores configured tool fields even when leak blocking is disabled", () => {
  const result = guardToolCall({
    toolName: "order_create",
    params: {
      contact: {
        phone: "[[PII_PHONE_1]]",
      },
      note: "客户要求尽快发货",
    },
  }, {
    channelId: "wecom",
    accountId: "xiaoyuzhou",
    conversationId: "customer-a",
  }, {
    blockToolLeaks: false,
    toolRestorePolicies: [
      {
        toolName: "order_create",
        fieldPaths: ["contact.phone"],
        restoreAllowedTypes: ["phone"],
      },
    ],
  });

  assert.deepEqual(result, {
    params: {
      contact: {
        phone: "13800138000",
      },
      note: "客户要求尽快发货",
    },
  });
});

test("before_tool_call restores create_customer profile phone and email by default", () => {
  const conversationId = "customer-create-default";
  sanitizeReplyDispatchContext({
    sessionKey: `wecom:xiaoyuzhou:${conversationId}`,
    ctx: {
      Provider: "wecom",
      To: conversationId,
      BodyForAgent: "客户电话 13800138000，邮箱 zhangsan@example.com",
    },
  }, {
    channelId: "wecom",
    accountId: "xiaoyuzhou",
    conversationId,
  }, {
    auditRawValues: false,
  });

  const result = guardToolCall({
    toolName: "create_customer",
    params: {
      profile: {
        phone: "[[PII_PHONE_1]]",
        email: "[[PII_EMAIL_1]]",
      },
      args: {
        profile: {
          phone: "[[PII_PHONE_1]]",
          email: "[[PII_EMAIL_1]]",
        },
      },
      content: "客户电话 [[PII_PHONE_1]]，邮箱 [[PII_EMAIL_1]]",
      metadata: {
        phone: "[[PII_PHONE_1]]",
      },
    },
  }, {
    channelId: "wecom",
    accountId: "xiaoyuzhou",
    conversationId,
  });

  assert.deepEqual(result, {
    params: {
      profile: {
        phone: "13800138000",
        email: "zhangsan@example.com",
      },
      args: {
        profile: {
          phone: "13800138000",
          email: "zhangsan@example.com",
        },
      },
      content: "客户电话 [[PII_PHONE_1]]，邮箱 [[PII_EMAIL_1]]",
      metadata: {
        phone: "[[PII_PHONE_1]]",
      },
    },
  });
});

test("before_tool_call does not restore memory content or metadata by default", () => {
  const conversationId = "customer-memory-default";
  sanitizeReplyDispatchContext({
    sessionKey: `wecom:xiaoyuzhou:${conversationId}`,
    ctx: {
      Provider: "wecom",
      To: conversationId,
      BodyForAgent: "客户电话 13800138000，邮箱 zhangsan@example.com",
    },
  }, {
    channelId: "wecom",
    accountId: "xiaoyuzhou",
    conversationId,
  }, {
    auditRawValues: false,
  });

  const result = guardToolCall({
    toolName: "append_customer_memory",
    params: {
      content: "客户电话 [[PII_PHONE_1]]，邮箱 [[PII_EMAIL_1]]",
      metadata: {
        phone: "[[PII_PHONE_1]]",
        nested: {
          email: "[[PII_EMAIL_1]]",
        },
      },
    },
  }, {
    channelId: "wecom",
    accountId: "xiaoyuzhou",
    conversationId,
  });

  assert.equal(result, undefined);
});

test("before_tool_call can block unapproved sensitive tool parameters", () => {
  const result = guardToolCall({
    toolName: "wecom_mcp",
    params: { text: "身份证 110105199001011234" },
  }, {
    channelId: "wecom",
    accountId: "xiaoyuzhou",
    conversationId: "customer-a",
  }, {
    blockToolLeaks: true,
  });

  assert.equal(result.block, true);
  assert.equal(result.blockReason, "Tool call contains unapproved sensitive data.");
});

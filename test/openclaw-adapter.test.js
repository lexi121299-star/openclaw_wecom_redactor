import assert from "node:assert/strict";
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
    },
  };

  const result = sanitizeReplyDispatchContext(event, {
    channelId: "wecom",
    accountId: "xiaoyuzhou",
    conversationId: "customer-a",
  });

  assert.equal(result, undefined);
  assert.equal(event.ctx.BodyForAgent, "客户电话 [[PII_PHONE_1]]，邮箱 [[PII_EMAIL_1]]");
  assert.equal(event.ctx.Body, "客户电话 [[PII_PHONE_1]]，邮箱 [[PII_EMAIL_1]]");
  assert.equal(event.ctx.WeComRedactor.findingCount, 2);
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


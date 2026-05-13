import assert from "node:assert/strict";
import test from "node:test";

import {
  guardOutboundReply,
  restorePlaceholders,
  sanitizeText,
} from "../src/index.js";

test("sanitizes common sensitive fields", () => {
  const result = sanitizeText("电话 13800138000，邮箱 zhangsan@example.com，身份证 110105199001011234。");

  assert.equal(result.sanitizedText, "电话 [[PII_PHONE_1]]，邮箱 [[PII_EMAIL_1]]，身份证 [[PII_CN_ID_1]]。");
  assert.equal(result.findings.length, 3);
  assert.equal(result.tokenMap["[[PII_PHONE_1]]"].value, "13800138000");
  assert.equal(result.tokenMap["[[PII_EMAIL_1]]"].value, "zhangsan@example.com");
});

test("restores only allowed placeholder types", () => {
  const result = sanitizeText("电话 13800138000，身份证 110105199001011234。");
  const restored = restorePlaceholders("请联系 [[PII_PHONE_1]]，不要输出 [[PII_CN_ID_1]]。", result.tokenMap, {
    restoreAllowedTypes: ["phone"],
  });

  assert.equal(restored, "请联系 13800138000，不要输出 [[PII_CN_ID_1]]。");
});

test("blocks outbound replies with fresh sensitive values", () => {
  const inbound = sanitizeText("电话 13800138000。");
  const guarded = guardOutboundReply("新的电话是 13900139000。", inbound.tokenMap, {
    restoreAllowedTypes: ["phone"],
  });

  assert.equal(guarded.blocked, true);
  assert.equal(guarded.findings[0].value, "13900139000");
});

test("allows approved placeholder restoration", () => {
  const inbound = sanitizeText("电话 13800138000。");
  const guarded = guardOutboundReply("稍后联系 [[PII_PHONE_1]]。", inbound.tokenMap, {
    restoreAllowedTypes: ["phone"],
  });

  assert.equal(guarded.blocked, false);
  assert.equal(guarded.safeText, "稍后联系 13800138000。");
});

test("supports custom redaction patterns", () => {
  const result = sanitizeText("订单号 SO-2026-0001 已创建。", {
    customPatterns: [
      {
        type: "order_id",
        pattern: "SO-\\d{4}-\\d{4}",
      },
    ],
  });

  assert.equal(result.sanitizedText, "订单号 [[PII_ORDER_ID_1]] 已创建。");
});


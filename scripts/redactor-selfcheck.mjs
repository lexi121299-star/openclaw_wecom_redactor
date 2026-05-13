import { guardOutboundReply, sanitizeText } from "../src/index.js";

const sample = "客户电话 13800138000，邮箱 zhangsan@example.com，身份证 110105199001011234。";
const inbound = sanitizeText(sample);
const outbound = guardOutboundReply("稍后联系 [[PII_PHONE_1]]。", inbound.tokenMap, {
  restoreAllowedTypes: ["phone"],
});

const checks = [
  {
    name: "detects-sensitive-fields",
    ok: inbound.findings.length >= 3,
    detail: `${inbound.findings.length} finding(s)`,
  },
  {
    name: "sanitizes-before-agent",
    ok: !inbound.sanitizedText.includes("13800138000") && inbound.sanitizedText.includes("[[PII_PHONE_1]]"),
    detail: inbound.sanitizedText,
  },
  {
    name: "restores-approved-placeholder",
    ok: outbound.safeText.includes("13800138000") && outbound.blocked === false,
    detail: outbound.safeText,
  },
];

const failed = checks.filter((check) => !check.ok);

console.log(JSON.stringify({
  ok: failed.length === 0,
  checks,
}, null, 2));

if (failed.length > 0) {
  process.exitCode = 1;
}


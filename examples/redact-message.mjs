import { guardOutboundReply, sanitizeText } from "../src/index.js";

const inbound = sanitizeText("客户张三，电话 13800138000，邮箱 zhangsan@example.com，身份证 110105199001011234。");
console.log(inbound.sanitizedText);
console.log(inbound.tokenMap);

const outbound = guardOutboundReply("已记录 [[PII_PHONE_1]]，身份证 110105199001011234 不会外发。", inbound.tokenMap, {
  restoreAllowedTypes: ["phone"],
});
console.log(outbound);


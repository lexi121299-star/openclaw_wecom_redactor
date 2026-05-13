import { sanitizeText } from "../../src/core/index.js";

export default async function handler(event) {
  if (event?.type !== "message" || event?.action !== "preprocessed") {
    return;
  }

  const text = event.context?.bodyForAgent;
  if (typeof text !== "string" || text.length === 0) {
    return;
  }

  const result = sanitizeText(text);
  event.context.bodyForAgent = result.sanitizedText;
  event.context.redaction = {
    findingCount: result.findings.length,
    riskScore: result.riskScore,
  };
}


import { sanitizeText } from "../../src/core/index.js";

export default async function handler(event) {
  if (event?.type !== "message" || event?.action !== "sent") {
    return;
  }

  const text = event.context?.content;
  if (typeof text !== "string" || text.length === 0) {
    return;
  }

  const result = sanitizeText(text);
  if (result.findings.length > 0) {
    event.messages?.push?.(
      `[wecom-redactor] outbound audit found ${result.findings.length} sensitive value(s).`,
    );
  }
}


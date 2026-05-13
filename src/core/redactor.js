import { compileCustomDetectors, DEFAULT_DETECTORS } from "./rules.js";

const DEFAULT_PLACEHOLDER_PREFIX = "PII";

export function sanitizeText(text, options = {}) {
  assertText(text);

  const detectors = [
    ...(options.detectors ?? DEFAULT_DETECTORS),
    ...compileCustomDetectors(options.customPatterns ?? []),
  ];
  const findings = selectFindings(text, detectors);
  const counters = new Map();
  const tokenMap = {};
  let cursor = 0;
  let sanitizedText = "";

  for (const finding of findings) {
    const count = (counters.get(finding.type) ?? 0) + 1;
    counters.set(finding.type, count);

    const placeholder = buildPlaceholder(options.placeholderPrefix, finding.type, count);
    sanitizedText += text.slice(cursor, finding.start);
    sanitizedText += placeholder;
    cursor = finding.end;

    tokenMap[placeholder] = {
      type: finding.type,
      value: finding.value,
      confidence: finding.confidence,
      start: finding.start,
      end: finding.end,
    };
  }

  sanitizedText += text.slice(cursor);

  return {
    sanitizedText,
    findings,
    tokenMap,
    riskScore: calculateRiskScore(findings),
  };
}

export function restorePlaceholders(text, tokenMap, options = {}) {
  assertText(text);
  const allowedTypes = new Set(options.restoreAllowedTypes ?? []);
  const allowedPlaceholders = new Set(options.restoreAllowedPlaceholders ?? []);

  return text.replace(/\[\[[A-Z0-9_]+_[A-Z0-9_]+_\d+\]\]/g, (placeholder) => {
    const token = tokenMap?.[placeholder];
    if (!token) {
      return placeholder;
    }
    if (allowedPlaceholders.has(placeholder) || allowedTypes.has(token.type)) {
      return token.value;
    }
    return placeholder;
  });
}

export function guardOutboundReply(replyDraft, tokenMap, options = {}) {
  const safeText = restorePlaceholders(replyDraft, tokenMap, {
    restoreAllowedPlaceholders: options.restoreAllowedPlaceholders,
    restoreAllowedTypes: options.restoreAllowedTypes ?? [],
  });

  const inspection = sanitizeText(safeText, {
    customPatterns: options.customPatterns,
    detectors: options.detectors,
    placeholderPrefix: options.placeholderPrefix,
  });
  const allowedRawValues = new Set(
    Object.entries(tokenMap ?? {})
      .filter(([placeholder, token]) => {
        const allowedByPlaceholder = options.restoreAllowedPlaceholders?.includes(placeholder);
        const allowedByType = options.restoreAllowedTypes?.includes(token.type);
        return allowedByPlaceholder || allowedByType;
      })
      .map(([, token]) => token.value),
  );
  const leakedFindings = inspection.findings.filter((finding) => !allowedRawValues.has(finding.value));
  const blocked = Boolean(options.blockOutboundLeaks ?? true) && leakedFindings.length > 0;

  return {
    safeText,
    blocked,
    findings: leakedFindings,
    riskScore: calculateRiskScore(leakedFindings),
  };
}

function selectFindings(text, detectors) {
  const candidates = [];
  for (const detector of detectors) {
    for (const match of detector.detect(text)) {
      candidates.push({
        type: detector.type,
        value: match.value,
        normalized: match.normalized,
        confidence: detector.confidence,
        start: match.start,
        end: match.end,
      });
    }
  }

  candidates.sort((left, right) => {
    if (left.start !== right.start) {
      return left.start - right.start;
    }
    return (right.end - right.start) - (left.end - left.start);
  });

  const selected = [];
  let protectedUntil = -1;
  for (const candidate of candidates) {
    if (candidate.start < protectedUntil) {
      continue;
    }
    selected.push(candidate);
    protectedUntil = candidate.end;
  }

  return selected;
}

function buildPlaceholder(prefix = DEFAULT_PLACEHOLDER_PREFIX, type, count) {
  const safePrefix = String(prefix || DEFAULT_PLACEHOLDER_PREFIX)
    .replace(/[^a-z0-9_]/gi, "_")
    .toUpperCase();
  const safeType = String(type || "custom")
    .replace(/[^a-z0-9_]/gi, "_")
    .toUpperCase();

  return `[[${safePrefix}_${safeType}_${count}]]`;
}

function calculateRiskScore(findings) {
  if (findings.length === 0) {
    return 0;
  }
  const weighted = findings.reduce((sum, finding) => sum + finding.confidence, 0);
  return Math.min(1, Number((weighted / 3).toFixed(3)));
}

function assertText(text) {
  if (typeof text !== "string") {
    throw new TypeError("Expected text to be a string.");
  }
}


const PHONE_RE = /(?:\+?86[-\s]?)?1[3-9]\d{9}/g;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const CN_ID_RE = /[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]/g;
const CARD_CANDIDATE_RE = /(?:\d[ -]?){13,19}\d/g;

export const DEFAULT_DETECTORS = [
  {
    type: "email",
    confidence: 0.98,
    detect: (text) => collectRegexMatches(text, EMAIL_RE),
  },
  {
    type: "phone",
    confidence: 0.95,
    detect: (text) => collectRegexMatches(text, PHONE_RE).filter((match) => hasDigitBoundary(text, match)),
  },
  {
    type: "cn_id",
    confidence: 0.92,
    detect: (text) => collectRegexMatches(text, CN_ID_RE).filter((match) => hasDigitBoundary(text, match)),
  },
  {
    type: "bank_card",
    confidence: 0.86,
    detect: (text) => collectRegexMatches(text, CARD_CANDIDATE_RE)
      .map((match) => ({ ...match, normalized: match.value.replace(/\D/g, "") }))
      .filter((match) => match.normalized.length >= 14 && luhnCheck(match.normalized)),
  },
];

export function compileCustomDetectors(customPatterns = []) {
  return customPatterns.map((entry) => {
    const flags = entry.flags?.includes("g") ? entry.flags : `${entry.flags ?? ""}g`;
    const regex = new RegExp(entry.pattern, flags);
    return {
      type: entry.type || "custom",
      confidence: entry.confidence ?? 0.7,
      detect: (text) => collectRegexMatches(text, regex),
    };
  });
}

function collectRegexMatches(text, regex) {
  regex.lastIndex = 0;
  const matches = [];
  for (const match of text.matchAll(regex)) {
    const value = match[0];
    if (!value) {
      continue;
    }
    matches.push({
      start: match.index,
      end: match.index + value.length,
      value,
    });
  }
  return matches;
}

function hasDigitBoundary(text, match) {
  const before = match.start > 0 ? text[match.start - 1] : "";
  const after = match.end < text.length ? text[match.end] : "";
  return !/\d/.test(before) && !/\d/.test(after);
}

function luhnCheck(value) {
  let sum = 0;
  let doubleNext = false;
  for (let index = value.length - 1; index >= 0; index -= 1) {
    let digit = Number(value[index]);
    if (Number.isNaN(digit)) {
      return false;
    }
    if (doubleNext) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
    doubleNext = !doubleNext;
  }
  return sum > 0 && sum % 10 === 0;
}


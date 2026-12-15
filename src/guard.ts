// Last line of defence before text leaves the machine or lands in memory.

function luhn(digits: string) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

const RULES: [string, RegExp, string][] = [
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[private key removed]"],
  ["API key", /\b(sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|xox[abprs]-[\w-]{10,}|AIza[\w-]{30,})/g, "[key removed]"],
  ["password", /\b(password|passwd|secret|api[_-]?key)(["']?\s*[:=]\s*["'])([^"'\s]{6,})/gi, "$1$2[removed]"],
  ["SSN", /\b\d{3}-\d{2}-\d{4}\b/g, "[SSN removed]"],
  ["account number", /\b((?:account|acct|routing|iban)\b[^\d\n]{0,20})([A-Z]{2}\d{2}[A-Z0-9]{10,30}|\d{8,17})\b/gi, "$1[number removed]"],
  ["email", /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, "[email removed]"],
];

export function redact(text: string): { text: string; removed: string[] } {
  const removed = new Set<string>();
  let out = text.replace(/\b[3-6]\d{3}(?:[ -]?\d){11,12}\b/g, (m) => {
    if (!luhn(m.replace(/\D/g, ""))) return m;
    removed.add("card number");
    return "[card removed]";
  });
  for (const [name, re, sub] of RULES) {
    const next = out.replace(re, sub);
    if (next !== out) removed.add(name);
    out = next;
  }
  return { text: out, removed: [...removed] };
}

const DATE = /\b(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}(\/\d{2,4})?|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2})\b/i;
const MONEY = /[-+(]?\$?\s?\d[\d,]*\.\d{2}\b/;

/** True when the text reads like a bank statement rather than totals. */
export function looksLikeTransactions(text: string) {
  return text.split("\n").filter((l) => DATE.test(l) && MONEY.test(l)).length >= 4;
}

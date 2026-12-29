/**
 * A basic check for well-known credential formats, so that a key pasted into a
 * conversation is not saved into memory by accident. It recognises common
 * shapes only. It is a backstop, not a guarantee that a note holds no secret.
 */
const SHAPES: ReadonlyArray<readonly [kind: string, shape: RegExp]> = [
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['an AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['a GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/],
  ['an API key', /\bsk-(?:[A-Za-z0-9_]{1,40}-){0,8}[A-Za-z0-9_]{20,}/],
  ['a Slack token', /\bxox[abeprs]-[A-Za-z0-9-]{10,}/],
  ['a Stripe key', /\b[sr]k_live_[A-Za-z0-9]{20,}\b/],
  ['a Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['a signed sign-in token', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['a password inside a web address', /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]{3,}@/i],
];

/** What kind of credential the text appears to hold, if any. Never returns the credential itself. */
export function credentialKind(text: string): string | undefined {
  for (const [kind, shape] of SHAPES) if (shape.test(text)) return kind;
  return undefined;
}

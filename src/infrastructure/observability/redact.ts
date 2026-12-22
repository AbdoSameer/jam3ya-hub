import { format } from 'winston';

const REDACTED = '[REDACTED]';
const SENSITIVE_KEY_PATTERN =
  /(password|passwd|secret|token|authorization|cookie|api[-_]?key|credential)/i;

const STRING_REDACTIONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(mongodb(?:\+srv)?:\/\/)[^\s@]+@/gi, '$1[REDACTED]@'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]'],
  [
    /\b(password|passwd|token|secret|authorization|cookie|api[-_]?key)=([^&\s]+)/gi,
    '$1=[REDACTED]',
  ],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, REDACTED],
];

function redactString(value: string): string {
  return STRING_REDACTIONS.reduce(
    (result, [pattern, replacement]) => result.replace(pattern, replacement),
    value,
  );
}

function redactValue(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') {
    return redactString(value);
  }

  if (value === null || typeof value !== 'object') {
    return value;
  }

  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, seen));
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message),
      ...(value.stack ? { stack: redactString(value.stack) } : {}),
      ...(value.cause !== undefined ? { cause: redactValue(value.cause, seen) } : {}),
    };
  }

  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    result[key] = SENSITIVE_KEY_PATTERN.test(key) ? REDACTED : redactValue(item, seen);
  }
  return result;
}

export const redactSensitive = format((info) => {
  const seen = new WeakSet<object>();

  for (const key of Object.keys(info)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      info[key] = REDACTED;
    } else {
      info[key] = redactValue(info[key], seen);
    }
  }

  return info;
});

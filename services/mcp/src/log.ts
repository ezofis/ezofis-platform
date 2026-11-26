/**
 * JSON logs on stdout (design section 3.6). Never argument values, keys, tokens or response bodies.
 * Every record passes through `redact` as a second line of defence.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogRecord = Record<string, unknown>;
export type LogSink = (line: string) => void;

const SECRET_KEY = /(authorization|api[-_]?key|secret|token|password|passwd|cookie|signature|^sig$|credential)/i;
const SECRET_VALUE = [
  /\b(ezm|pg)_[A-Za-z0-9]{8,}/g, // EZOFIS keys
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, // bearer tokens
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, // JWTs
  /\bsig=[A-Za-z0-9_-]+/g, // attestation signature
];

export function redactString(value: string): string {
  let out = value;
  for (const re of SECRET_VALUE) out = out.replace(re, '[redacted]');
  return out;
}

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[deep]';
  if (typeof value === 'string') return redactString(value);
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) && k !== 'key_hint' ? '[redacted]' : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export class Logger {
  constructor(
    private readonly sink: LogSink = (line) => process.stdout.write(line + '\n'),
    private readonly min: LogLevel = (process.env['LOG_LEVEL'] as LogLevel | undefined) ?? 'info',
  ) {}

  log(level: LogLevel, msg: string, fields: LogRecord = {}): void {
    if (ORDER[level] < ORDER[this.min]) return;
    const record = redact({ ts: new Date().toISOString(), level, msg, ...fields });
    this.sink(JSON.stringify(record));
  }

  debug(msg: string, fields?: LogRecord): void {
    this.log('debug', msg, fields);
  }
  info(msg: string, fields?: LogRecord): void {
    this.log('info', msg, fields);
  }
  warn(msg: string, fields?: LogRecord): void {
    this.log('warn', msg, fields);
  }
  error(msg: string, fields?: LogRecord): void {
    this.log('error', msg, fields);
  }
}

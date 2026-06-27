import { ValidationError, SecurityError } from '../types/kitty.js';

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  sanitized?: any;
}

// Valid Unix signals for signal-child
const VALID_SIGNALS = new Set([
  'SIGABRT', 'SIGALRM', 'SIGBUS', 'SIGCHLD', 'SIGCONT',
  'SIGFPE', 'SIGHUP', 'SIGILL', 'SIGINT', 'SIGKILL',
  'SIGPIPE', 'SIGQUIT', 'SIGSEGV', 'SIGSTOP', 'SIGTERM',
  'SIGTSTP', 'SIGTTIN', 'SIGTTOU', 'SIGUSR1', 'SIGUSR2',
  'SIGWINCH',
]);

// Dangerous shell metacharacters that should never appear in match expressions
const DANGEROUS_SHELL_CHARS = /[`$(){}[\]|;&<>]/;

export class Validator {
  /**
   * Validate a kitty match expression for --match / -m.
   *
   * Kitty window match fields: id, title, pid, cwd, cmdline, num, env, var,
   *   state, neighbor, session, recent
   * Kitty tab match fields: id, index, title, window_id, window_title, pid,
   *   cwd, cmdline, env, var, state, session, recent
   *
   * We intentionally do NOT whitelist field names — kitty itself performs
   * semantic validation and will return a clear error. Our job is only to
   * block shell-injection vectors and enforce sane length limits.
   */
  static validateMatchExpression(
    expr: string,
    target: 'window' | 'tab' = 'window',
  ): ValidationResult {
    const errors: string[] = [];

    if (!expr || typeof expr !== 'string') {
      errors.push('Match expression is required and must be a string');
      return { valid: false, errors };
    }

    const trimmed = expr.trim();

    if (trimmed.length === 0) {
      errors.push('Match expression cannot be empty');
      return { valid: false, errors };
    }

    if (trimmed.length > 512) {
      errors.push('Match expression is too long (max 512 characters)');
    }

    // "all" is a special accepted value — skip further checks
    if (trimmed === 'all') {
      return { valid: true, errors: [], sanitized: trimmed };
    }

    // Block dangerous shell metacharacters
    if (DANGEROUS_SHELL_CHARS.test(trimmed)) {
      errors.push(
        'Match expression contains dangerous shell characters: ' +
          '` $ ( ) { } [ ] | ; & < > are not allowed',
      );
    }

    return {
      valid: errors.length === 0,
      errors,
      sanitized: trimmed,
    };
  }

  /**
   * Validate text content for send-text.
   *
   * Kitty handles its own escape-sequence processing (including kitty's
   * extended keyboard protocol), so we are deliberately more permissive than
   * the zellij validator — we do NOT strip ANSI sequences.
   */
  static validateText(text: string, maxLength = 100000): ValidationResult {
    const errors: string[] = [];

    if (text === null || text === undefined || typeof text !== 'string') {
      errors.push('Text is required and must be a string');
      return { valid: false, errors };
    }

    if (text.length > maxLength) {
      errors.push(`Text is too long (max ${maxLength} characters)`);
    }

    return {
      valid: errors.length === 0,
      errors,
      sanitized: text,
    };
  }

  /**
   * Validate key names for send-key.
   *
   * Each element should be a kitty key name (e.g. "ctrl+a", "enter",
   * "shift+f1").  We enforce basic sanity — non-empty strings, reasonable
   * length — but leave semantic validation to kitty.
   */
  static validateKeys(keys: string[]): ValidationResult {
    const errors: string[] = [];

    if (!Array.isArray(keys)) {
      errors.push('Keys must be an array');
      return { valid: false, errors };
    }

    if (keys.length < 1) {
      errors.push('Keys array must have at least 1 element');
    }

    if (keys.length > 100) {
      errors.push('Keys array must have at most 100 elements');
    }

    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];

      if (!key || typeof key !== 'string') {
        errors.push(`Key at index ${i} must be a non-empty string`);
        continue;
      }

      if (key.trim().length === 0) {
        errors.push(`Key at index ${i} cannot be empty`);
        continue;
      }

      if (key.length > 50) {
        errors.push(`Key at index ${i} is too long (max 50 characters)`);
      }
    }

    return {
      valid: errors.length === 0,
      errors,
      sanitized: keys,
    };
  }

  /**
   * Validate signal names for signal-child.
   *
   * Accepts standard POSIX signal names (with or without the SIG prefix
   * already present — we normalise to upper-case SIG-prefixed form).
   */
  static validateSignals(signals: string[]): ValidationResult {
    const errors: string[] = [];

    if (!Array.isArray(signals)) {
      errors.push('Signals must be an array');
      return { valid: false, errors };
    }

    if (signals.length < 1) {
      errors.push('Signals array must have at least 1 element');
    }

    const sanitized: string[] = [];

    for (let i = 0; i < signals.length; i++) {
      const raw = signals[i];

      if (!raw || typeof raw !== 'string') {
        errors.push(`Signal at index ${i} must be a non-empty string`);
        continue;
      }

      const upper = raw.trim().toUpperCase();

      if (upper.length === 0) {
        errors.push(`Signal at index ${i} cannot be empty`);
        continue;
      }

      // Normalise: accept "TERM" as well as "SIGTERM"
      const normalised = upper.startsWith('SIG') ? upper : `SIG${upper}`;

      if (!VALID_SIGNALS.has(normalised)) {
        errors.push(
          `Signal at index ${i} ("${raw}") is not a recognised signal. ` +
            `Valid signals: ${[...VALID_SIGNALS].join(', ')}`,
        );
      } else {
        sanitized.push(normalised);
      }
    }

    return {
      valid: errors.length === 0,
      errors,
      sanitized,
    };
  }

  /**
   * Generic string validation — ensures a non-empty string within a
   * maximum length.
   */
  static validateString(
    value: string,
    fieldName: string,
    maxLength = 256,
  ): ValidationResult {
    const errors: string[] = [];

    if (!value || typeof value !== 'string') {
      errors.push(`${fieldName} is required and must be a string`);
    } else {
      if (value.trim().length === 0) {
        errors.push(`${fieldName} cannot be empty`);
      }

      if (value.length > maxLength) {
        errors.push(`${fieldName} is too long (max ${maxLength} characters)`);
      }
    }

    return {
      valid: errors.length === 0,
      errors,
      sanitized: value?.trim(),
    };
  }

  /**
   * Validate a file-system path (for from_file, config paths, etc.).
   *
   * Blocks shell-injection characters and path-traversal sequences.
   */
  static validateFilePath(path: string): ValidationResult {
    const errors: string[] = [];

    if (!path || typeof path !== 'string') {
      errors.push('File path is required and must be a string');
      return { valid: false, errors };
    }

    const trimmed = path.trim();

    if (trimmed.length === 0) {
      errors.push('File path cannot be empty');
      return { valid: false, errors };
    }

    if (trimmed.length > 1024) {
      errors.push('File path is too long (max 1024 characters)');
    }

    // Block shell injection characters
    if (DANGEROUS_SHELL_CHARS.test(trimmed)) {
      errors.push(
        'File path contains dangerous shell characters: ' +
          '` $ ( ) { } [ ] | ; & < > are not allowed',
      );
    }

    // Block path traversal
    if (/\.\./.test(trimmed)) {
      errors.push('File path cannot contain directory traversal (..)');
    }

    return {
      valid: errors.length === 0,
      errors,
      sanitized: trimmed,
    };
  }

  // ------------------------------------------------------------------ //
  //  Rate limiting — sliding-window counter per identifier               //
  // ------------------------------------------------------------------ //

  private static commandCounts = new Map<
    string,
    { count: number; resetTime: number }
  >();

  /**
   * Simple sliding-window rate limiter.
   *
   * Returns `true` if the request is allowed, `false` if the rate limit
   * for the given identifier has been exceeded.
   */
  static checkRateLimit(
    identifier: string,
    maxRequests = 100,
    windowMs = 60000,
  ): boolean {
    const now = Date.now();
    const existing = this.commandCounts.get(identifier);

    if (!existing || now > existing.resetTime) {
      this.commandCounts.set(identifier, {
        count: 1,
        resetTime: now + windowMs,
      });
      return true;
    }

    if (existing.count >= maxRequests) {
      return false;
    }

    existing.count++;
    return true;
  }
}

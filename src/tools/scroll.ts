// Scroll window tool for kitty terminal: scroll-window.
// Scrolls the content of a kitty window by lines, pages, or to prompts/start/end.

import { execKitty, buildMatchArgs } from '../utils/command.js';
import { Validator } from '../utils/validator.js';
import { ToolResponse, ValidationError } from '../types/kitty.js';

/**
 * Validate the scroll amount string.
 *
 * Accepted formats (derived from kitty/rc/scroll_window.py):
 *   - "start"           — scroll to the beginning of scrollback
 *   - "end"             — scroll to the end of scrollback (most recent output)
 *   - "<number>[unit][direction]" where:
 *       number:    integer or float (e.g. 5, 30.5, 0.5)
 *       unit:      l = lines (default), p = pages, u = unscroll, r = prompt
 *       direction: + (down, default) or - (up)
 *
 * Examples: "1", "30.5", "2p-", "0.5p", "3u", "1r-", "1r", "start", "end"
 *
 * For `u` (unscroll) and `r` (prompt), the number must be an integer.
 */
function validateScrollAmount(amount: string): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  if (!amount || typeof amount !== 'string') {
    errors.push('amount is required and must be a string');
    return { valid: false, errors };
  }

  const trimmed = amount.trim();

  if (trimmed.length === 0) {
    errors.push('amount cannot be empty');
    return { valid: false, errors };
  }

  if (trimmed.length > 64) {
    errors.push('amount is too long (max 64 characters)');
    return { valid: false, errors };
  }

  // "start" and "end" are special keywords — valid as-is
  if (trimmed === 'start' || trimmed === 'end') {
    return { valid: true, errors: [] };
  }

  // General format: <number>[l|p|u|r][+|-]
  // The regex captures:
  //   - an optional leading minus (for negative numbers, though kitty uses trailing -)
  //   - a number (integer or float)
  //   - an optional unit suffix (l, p, u, r)
  //   - an optional direction suffix (+ or -)
  const pattern = /^-?[0-9]+(?:\.[0-9]+)?[lpur]?[+-]?$/;

  if (!pattern.test(trimmed)) {
    errors.push(
      `Invalid scroll amount "${trimmed}". Expected "start", "end", or a number ` +
        'with optional unit (l=lines, p=pages, u=unscroll, r=prompt) and direction (+/-).' +
        ' Examples: "1", "30.5", "2p-", "0.5p", "3u", "1r-"',
    );
    return { valid: false, errors };
  }

  // For u (unscroll) and r (prompt), the number must be an integer
  const hasUnscroll = trimmed.includes('u');
  const hasPrompt = trimmed.includes('r');

  if (hasUnscroll || hasPrompt) {
    const numStr = trimmed.replace(/[+-lpur]/g, '');
    const num = Number(numStr);
    if (!Number.isInteger(num)) {
      const unitName = hasUnscroll ? 'unscroll (u)' : 'prompt (r)';
      errors.push(`The number must be an integer when using ${unitName}, got "${numStr}"`);
    }
  }

  return { valid: errors.length === 0, errors };
}

export class ScrollTools {

  // ------------------------------------------------------------------
  //  kitty_scroll_window — scroll a window's content
  // ------------------------------------------------------------------

  /**
   * Scroll the content of the specified kitty window.
   *
   * Wraps `kitten @ scroll-window [--match EXPR] AMOUNT`. If no match
   * expression is provided, the active window is scrolled.
   *
   * The AMOUNT argument controls how much and in which direction to scroll:
   *   - "start" / "end" — jump to the beginning or end of scrollback
   *   - A number with optional unit and direction suffix:
   *       - Units: l (lines, default), p (pages), u (unscroll), r (prompt)
   *       - Direction: + (down, default), - (up)
   *       - Examples: "5" (5 lines down), "2p-" (2 pages up), "0.5p" (half page down),
   *                   "3u" (unscroll 3 lines), "1r" (next prompt), "1r-" (previous prompt)
   *
   * @param args.amount        The scroll amount (required, positional argument)
   * @param args.match         Window match expression (optional, defaults to active window)
   * @param args.no_response   Don't wait for a response indicating success
   */
  static async scroll(args: Record<string, any>): Promise<ToolResponse> {
    const cliArgs: string[] = [];

    // Validate amount (required positional argument)
    if (args.amount === undefined || args.amount === null) {
      throw new ValidationError('amount is required', 'amount');
    }

    const amountStr = String(args.amount).trim();
    const amountResult = validateScrollAmount(amountStr);
    if (!amountResult.valid) {
      throw new ValidationError(
        `Invalid amount: ${amountResult.errors.join('; ')}`,
        'amount',
      );
    }

    // Validate and build --match
    if (args.match) {
      const matchResult = Validator.validateMatchExpression(args.match, 'window');
      if (!matchResult.valid) {
        throw new ValidationError(
          `Invalid match expression: ${matchResult.errors.join('; ')}`,
          'match',
        );
      }
      cliArgs.push(...buildMatchArgs(matchResult.sanitized, '--match'));
    }

    // Boolean flags
    if (args.no_response) {
      cliArgs.push('--no-response');
    }

    // Amount is a positional argument — must come last
    cliArgs.push(amountStr);

    await execKitty('scroll-window', cliArgs);

    return {
      content: [{ type: 'text', text: `Scrolled window: ${amountStr}` }],
    };
  }
}

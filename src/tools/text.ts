// Text/input tools for kitty terminal: send-text and send-key.
// These send arbitrary text or key presses to kitty windows.

import { execKitty, buildMatchArgs } from '../utils/command.js';
import { Validator } from '../utils/validator.js';
import { ToolResponse, ValidationError } from '../types/kitty.js';

/**
 * Valid bracketed paste mode values for send-text.
 *
 * Derived from kitty/rc/send_text.py options_spec — the `--bracketed-paste`
 * option's `choices=` list.
 */
const VALID_BRACKETED_PASTE_VALUES = new Set([
  'disable',
  'auto',
  'enable',
]);

export class TextTools {

  // ------------------------------------------------------------------
  //  kitty_send_text — send arbitrary text to windows
  // ------------------------------------------------------------------

  /**
   * Send arbitrary text to specified kitty windows.
   *
   * Wraps `kitten @ send-text [options] [TEXT]`. The text is passed as a
   * positional argument after all flags. Since we use spawn (no shell),
   * there are no shell escaping issues — the args array handles quoting.
   *
   * The text follows Python escaping rules on the kitty side, so escape
   * sequences like `\e` (ESC) and `⇺` (Unicode) are interpreted by
   * kitty. Errors are not reported by kitty for technical reasons (the
   * command always appears to succeed).
   *
   * @param args.text              The text to send (positional argument).
   *                               Required unless from_file is provided.
   * @param args.match             Window match expression (--match)
   * @param args.match_tab         Tab match expression (--match-tab)
   * @param args.all               Send to all windows (--all)
   * @param args.exclude_active    Exclude the active window (--exclude-active)
   * @param args.bracketed_paste   Bracketed paste mode: 'disable'|'auto'|'enable' (--bracketed-paste)
   * @param args.from_file         Path to file whose contents to send (--from-file).
   *                               When provided, file contents are sent as-is (no escape interpretation).
   * @param args.session_id        Session ID for broadcast sessions
   */
  static async sendText(args: Record<string, any>): Promise<ToolResponse> {
    const cliArgs: string[] = [];

    // At least one of text or from_file must be provided
    if (
      (args.text === undefined || args.text === null || args.text === '') &&
      !args.from_file
    ) {
      throw new ValidationError(
        'Either text or from_file must be provided',
        'text',
      );
    }

    // Validate text if provided
    if (args.text !== undefined && args.text !== null && args.text !== '') {
      const textResult = Validator.validateText(String(args.text));
      if (!textResult.valid) {
        throw new ValidationError(
          `Invalid text: ${textResult.errors.join('; ')}`,
          'text',
        );
      }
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

    // Validate and build --match-tab
    if (args.match_tab) {
      const matchTabResult = Validator.validateMatchExpression(args.match_tab, 'tab');
      if (!matchTabResult.valid) {
        throw new ValidationError(
          `Invalid match_tab expression: ${matchTabResult.errors.join('; ')}`,
          'match_tab',
        );
      }
      cliArgs.push(...buildMatchArgs(matchTabResult.sanitized, '--match-tab'));
    }

    // --all: send to all windows
    if (args.all) {
      cliArgs.push('--all');
    }

    // --exclude-active: exclude the active window
    if (args.exclude_active) {
      cliArgs.push('--exclude-active');
    }

    // --bracketed-paste: bracketed paste mode
    if (args.bracketed_paste) {
      const bpVal = String(args.bracketed_paste).toLowerCase();
      if (!VALID_BRACKETED_PASTE_VALUES.has(bpVal)) {
        throw new ValidationError(
          `Invalid bracketed_paste "${args.bracketed_paste}". Valid values: ${[...VALID_BRACKETED_PASTE_VALUES].join(', ')}`,
          'bracketed_paste',
        );
      }
      cliArgs.push('--bracketed-paste', bpVal);
    }

    // --from-file: path to file whose contents to send
    if (args.from_file) {
      const fileResult = Validator.validateFilePath(String(args.from_file));
      if (!fileResult.valid) {
        throw new ValidationError(
          `Invalid from_file path: ${fileResult.errors.join('; ')}`,
          'from_file',
        );
      }
      cliArgs.push('--from-file', fileResult.sanitized!);
    }

    // Text is a positional argument — it must come AFTER all flags.
    // When from_file is provided, text is optional (file contents are sent instead).
    // When both are provided, kitty sends both (from_file first, then text).
    if (args.text !== undefined && args.text !== null && args.text !== '') {
      cliArgs.push(String(args.text));
    }

    await execKitty('send-text', cliArgs);

    // Build a descriptive response
    const parts: string[] = ['Text sent successfully'];
    if (args.match) {
      parts.push(`to windows matching: ${args.match}`);
    }
    if (args.match_tab) {
      parts.push(`in tabs matching: ${args.match_tab}`);
    }
    if (args.all) {
      parts.push('(all windows)');
    }
    if (args.from_file) {
      parts.push(`from file: ${args.from_file}`);
    }

    return {
      content: [{ type: 'text', text: parts.join(' ') }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_send_key — send key presses to windows
  // ------------------------------------------------------------------

  /**
   * Send arbitrary key presses to specified kitty windows.
   *
   * Wraps `kitten @ send-key [options] [KEYS ...]`. Keys are passed as
   * positional arguments after all flags. Each key is a kitty key name
   * like "ctrl+a", "enter", "shift+f1", "alt+left", etc.
   *
   * All specified keys are sent first as press events then as release
   * events in reverse order. Keys are sent only if the current keyboard
   * mode for the program supports the particular key.
   *
   * Errors are not reported by kitty for technical reasons (the command
   * always appears to succeed).
   *
   * @param args.keys              Key names to send (positional arguments, required).
   *                               E.g. ["ctrl+a", "enter", "alt+f1"]
   * @param args.match             Window match expression (--match)
   * @param args.match_tab         Tab match expression (--match-tab)
   * @param args.all               Send to all windows (--all)
   * @param args.exclude_active    Exclude the active window (--exclude-active)
   */
  static async sendKey(args: Record<string, any>): Promise<ToolResponse> {
    const cliArgs: string[] = [];

    // Validate keys (required)
    if (!args.keys) {
      throw new ValidationError(
        'keys is required',
        'keys',
      );
    }

    const keysResult = Validator.validateKeys(args.keys);
    if (!keysResult.valid) {
      throw new ValidationError(
        `Invalid keys: ${keysResult.errors.join('; ')}`,
        'keys',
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

    // Validate and build --match-tab
    if (args.match_tab) {
      const matchTabResult = Validator.validateMatchExpression(args.match_tab, 'tab');
      if (!matchTabResult.valid) {
        throw new ValidationError(
          `Invalid match_tab expression: ${matchTabResult.errors.join('; ')}`,
          'match_tab',
        );
      }
      cliArgs.push(...buildMatchArgs(matchTabResult.sanitized, '--match-tab'));
    }

    // --all: send to all windows
    if (args.all) {
      cliArgs.push('--all');
    }

    // --exclude-active: exclude the active window
    if (args.exclude_active) {
      cliArgs.push('--exclude-active');
    }

    // Keys are positional arguments — they must come AFTER all flags.
    const keys: string[] = keysResult.sanitized;
    cliArgs.push(...keys);

    await execKitty('send-key', cliArgs);

    return {
      content: [{
        type: 'text',
        text: `Keys sent: ${keys.join(', ')}${args.match ? ` to windows matching: ${args.match}` : ''}${args.match_tab ? ` in tabs matching: ${args.match_tab}` : ''}${args.all ? ' (all windows)' : ''}`,
      }],
    };
  }
}

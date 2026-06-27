// Discovery tools for kitty terminal: ls, get-text, get-colors, select-window.
// These are read-only inspection commands that query kitty state without
// modifying it (except select-window which requires user interaction).

import { execKitty, buildMatchArgs } from '../utils/command.js';
import { cache } from '../utils/cache.js';
import { Validator } from '../utils/validator.js';
import { ToolResponse, ValidationError } from '../types/kitty.js';

/**
 * Valid extent values for the get-text command.
 *
 * Derived from kitty/rc/get_text.py — the `--extent` option's `choices=` list.
 * The last four shell-integration extents require kitty's shell integration to
 * be enabled in the target window; kitty itself returns a clear error if it is
 * not, so we do not attempt to detect that here.
 */
const VALID_EXTENTS = new Set([
  'screen',
  'all',
  'selection',
  'first_cmd_output_on_screen',
  'last_cmd_output',
  'last_visited_cmd_output',
  'last_non_empty_output',
  'alternate',
  'alternate_scrollback',
]);

/** Default maximum lines to return from get-text before truncation. */
const DEFAULT_MAX_LINES = 50_000;

export class DiscoveryTools {

  // ------------------------------------------------------------------
  //  kitty_ls — list OS windows, tabs, and windows as a JSON tree
  // ------------------------------------------------------------------

  /**
   * List kitty's OS windows, tabs, and windows.
   *
   * Wraps `kitten @ ls`. The response is a JSON tree:
   *   OS-window[] -> tab[] -> window[]
   *
   * Supports filtering via --match (windows) and --match-tab (tabs), as well
   * as --all-env-vars and --self.
   *
   * Results are cached for 3 seconds — the window/tab topology rarely changes
   * faster than that, and repeated ls calls within tool chains should not all
   * hit the kitty socket.
   *
   * @param args.match        Window match expression (optional)
   * @param args.match_tab    Tab match expression (optional)
   * @param args.all_env_vars If true, include all env vars (not just differing)
   * @param args.self         If true, only list the window the command runs in
   */
  static async ls(args: Record<string, any>): Promise<ToolResponse> {
    const cliArgs: string[] = [];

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

    // Boolean flags
    if (args.all_env_vars) {
      cliArgs.push('--all-env-vars');
    }

    if (args.self) {
      cliArgs.push('--self');
    }

    // Check cache — key includes the full sorted arg list so different queries
    // do not collide.
    const cacheKey = `ls:${JSON.stringify(cliArgs)}`;
    const cached = cache.get<string>(cacheKey);
    if (cached) {
      return {
        content: [{ type: 'text', text: cached }],
      };
    }

    const result = await execKitty('ls', cliArgs);
    const output = result.stdout || '[]';

    // Cache for 3 seconds
    cache.set(cacheKey, output, 3_000);

    return {
      content: [{ type: 'text', text: output }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_get_text — retrieve text content from a window
  // ------------------------------------------------------------------

  /**
   * Get text from a kitty window.
   *
   * Wraps `kitten @ get-text`. Supports multiple extent modes:
   *   - screen (default): visible screen content
   *   - all: screen + full scrollback history
   *   - selection: currently selected text
   *   - first_cmd_output_on_screen: output of first command visible on screen
   *   - last_cmd_output: output of the most recent command
   *   - last_visited_cmd_output: first command output below last scroll position
   *   - last_non_empty_output: last command that produced non-empty output
   *   - alternate: content of the non-visible screen buffer
   *   - alternate_scrollback: alternate + its scrollback
   *
   * When extent is "all", the response can be enormous (hundreds of thousands
   * of lines of scrollback). To prevent overwhelming the LLM context, the
   * output is truncated from the top (keeping the most recent lines) when it
   * exceeds max_lines. A metadata header is prepended so the caller knows
   * truncation occurred.
   *
   * @param args.match            Window match expression (optional)
   * @param args.extent           One of VALID_EXTENTS (default: "screen")
   * @param args.ansi             Include ANSI formatting codes (default: false)
   * @param args.self             Use the window the command runs in (default: false)
   * @param args.add_cursor       Add cursor position/style as ANSI codes (default: false)
   * @param args.add_wrap_markers Add carriage returns at line-wrap positions (default: false)
   * @param args.clear_selection  Clear the selection after retrieving it (default: false)
   * @param args.max_lines        Maximum lines to return; truncates from top (default: 50000)
   */
  static async getText(args: Record<string, any>): Promise<ToolResponse> {
    const cliArgs: string[] = [];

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

    // Validate and build --extent
    const extent: string = args.extent || 'screen';
    if (!VALID_EXTENTS.has(extent)) {
      throw new ValidationError(
        `Invalid extent "${extent}". Valid values: ${[...VALID_EXTENTS].join(', ')}`,
        'extent',
      );
    }
    cliArgs.push('--extent', extent);

    // Boolean flags — each maps to a kitty CLI flag
    if (args.ansi) {
      cliArgs.push('--ansi');
    }

    if (args.self) {
      cliArgs.push('--self');
    }

    if (args.add_cursor) {
      cliArgs.push('--add-cursor');
    }

    if (args.add_wrap_markers) {
      cliArgs.push('--add-wrap-markers');
    }

    if (args.clear_selection) {
      cliArgs.push('--clear-selection');
    }

    // Execute — no caching because terminal content changes constantly
    const result = await execKitty('get-text', cliArgs);
    const rawText = result.stdout;

    // Handle empty response
    if (!rawText) {
      return {
        content: [{ type: 'text', text: '' }],
      };
    }

    // Scrollback truncation logic
    const maxLines = typeof args.max_lines === 'number' && args.max_lines > 0
      ? args.max_lines
      : DEFAULT_MAX_LINES;

    const lines = rawText.split('\n');
    const totalLines = lines.length;

    if (totalLines > maxLines) {
      // Keep the most recent lines (truncate from the top)
      const truncatedLines = lines.slice(totalLines - maxLines);
      const header =
        `[kitty_get_text] extent=${extent} | total_lines=${totalLines} | showing_last=${maxLines} | truncated=true`;
      const output = header + '\n---\n' + truncatedLines.join('\n');

      return {
        content: [{ type: 'text', text: output }],
      };
    }

    // No truncation needed — return raw text with no metadata header
    return {
      content: [{ type: 'text', text: rawText }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_get_colors — retrieve terminal colors
  // ------------------------------------------------------------------

  /**
   * Get terminal colors for a kitty window.
   *
   * Wraps `kitten @ get-colors`. Returns color names and their hex values in
   * the same syntax as kitty.conf (e.g. "background #1e1e2e").
   *
   * By default returns the current (possibly overridden) colors. With
   * --configured, returns the colors as they were configured in kitty.conf
   * (ignoring any runtime changes via set-colors or OSC sequences).
   *
   * Results are cached for 10 seconds — colors change rarely and this avoids
   * repeated socket round-trips when tools inspect multiple color values.
   *
   * @param args.match       Window match expression (optional)
   * @param args.configured  If true, return configured colors instead of current
   */
  static async getColors(args: Record<string, any>): Promise<ToolResponse> {
    const cliArgs: string[] = [];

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
    if (args.configured) {
      cliArgs.push('--configured');
    }

    // Check cache
    const cacheKey = `get-colors:${JSON.stringify(cliArgs)}`;
    const cached = cache.get<string>(cacheKey);
    if (cached) {
      return {
        content: [{ type: 'text', text: cached }],
      };
    }

    const result = await execKitty('get-colors', cliArgs);
    const output = result.stdout || '';

    // Cache for 10 seconds
    cache.set(cacheKey, output, 10_000);

    return {
      content: [{ type: 'text', text: output }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_select_window — visually pick a window (user interaction)
  // ------------------------------------------------------------------

  /**
   * Visually select a window in a kitty tab.
   *
   * Wraps `kitten @ select-window`. This is an interactive command — kitty
   * overlays letter/number labels on each window in the target tab and waits
   * for the user to press a key to select one. The selected window's ID is
   * returned.
   *
   * Because this waits for user interaction, the timeout is set to 60 seconds
   * (matching kitty's own default --response-timeout of 60).
   *
   * Note: the --match flag here targets a **tab** (not a window), since the
   * selection happens within a specific tab. Kitty's select-window uses
   * --match with tab match semantics internally.
   *
   * @param args.match                Tab match expression (optional, defaults to active tab)
   * @param args.title                Description shown to user during selection (optional)
   * @param args.exclude_active       Exclude the currently active window from choices
   * @param args.reactivate_prev_tab  Reactivate previously active tab when done
   * @param args.self                 Select from the tab containing the command window
   */
  static async selectWindow(args: Record<string, any>): Promise<ToolResponse> {
    const cliArgs: string[] = [];

    // Validate and build --match (targets a tab, not a window)
    if (args.match) {
      const matchResult = Validator.validateMatchExpression(args.match, 'tab');
      if (!matchResult.valid) {
        throw new ValidationError(
          `Invalid match expression: ${matchResult.errors.join('; ')}`,
          'match',
        );
      }
      cliArgs.push(...buildMatchArgs(matchResult.sanitized, '--match'));
    }

    // --title: descriptive text shown to the user during selection
    if (args.title) {
      const titleResult = Validator.validateString(args.title, 'title', 256);
      if (!titleResult.valid) {
        throw new ValidationError(
          `Invalid title: ${titleResult.errors.join('; ')}`,
          'title',
        );
      }
      cliArgs.push('--title', titleResult.sanitized!);
    }

    // Boolean flags
    if (args.exclude_active) {
      cliArgs.push('--exclude-active');
    }

    if (args.reactivate_prev_tab) {
      cliArgs.push('--reactivate-prev-tab');
    }

    if (args.self) {
      cliArgs.push('--self');
    }

    // 60 second timeout — this command waits for user interaction
    const result = await execKitty('select-window', cliArgs, { timeout: 60_000 });
    const windowId = result.stdout.trim();

    return {
      content: [{ type: 'text', text: windowId }],
    };
  }
}

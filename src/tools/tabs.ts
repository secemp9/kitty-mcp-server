// Tab management tools for kitty terminal: close-tab, focus-tab,
// set-tab-title, set-tab-color, detach-tab.
// These are mutating operations that create, destroy, or modify kitty tabs.

import { execKitty, buildMatchArgs } from '../utils/command.js';
import { cache } from '../utils/cache.js';
import { Validator } from '../utils/validator.js';
import { ToolResponse, ValidationError } from '../types/kitty.js';

/**
 * Valid color property names for set-tab-color.
 *
 * Derived from kitty/rc/set_tab_color.py — the `valid_color_names` frozenset.
 * These control the foreground/background colors of the tab bar entry in its
 * active and inactive states.
 */
const VALID_TAB_COLOR_NAMES = new Set([
  'active_fg',
  'active_bg',
  'inactive_fg',
  'inactive_bg',
]);

/**
 * Invalidate all cached `ls` results.
 *
 * Called after mutating operations (close-tab, detach-tab) that change the
 * window/tab topology. The ls cache keys are prefixed with `ls:` as set
 * in discovery.ts.
 */
function invalidateLsCache(): void {
  const { keys } = cache.getStats();
  for (const key of keys) {
    if (key.startsWith('ls:')) {
      cache.delete(key);
    }
  }
}

export class TabTools {

  // ------------------------------------------------------------------
  //  kitty_close_tab — close one or more tabs
  // ------------------------------------------------------------------

  /**
   * Close the specified kitty tabs.
   *
   * Wraps `kitten @ close-tab`. If no match expression is provided, the
   * active tab is closed.
   *
   * @param args.match            Tab match expression (optional, defaults to active tab)
   * @param args.self             Close the tab of the window this command is run in,
   *                              rather than the active tab
   * @param args.ignore_no_match  Do not return an error if no tabs match
   */
  static async closeTab(args: Record<string, any>): Promise<ToolResponse> {
    const cliArgs: string[] = [];

    // Validate and build --match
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

    // Boolean flags
    if (args.self) {
      cliArgs.push('--self');
    }

    if (args.ignore_no_match) {
      cliArgs.push('--ignore-no-match');
    }

    // Invalidate ls cache — topology is changing
    invalidateLsCache();

    await execKitty('close-tab', cliArgs);

    return {
      content: [{ type: 'text', text: 'Tab closed successfully' }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_focus_tab — focus a specific tab
  // ------------------------------------------------------------------

  /**
   * Focus the specified kitty tab.
   *
   * Wraps `kitten @ focus-tab`. The active window in the specified tab will
   * be focused. If no match expression is provided, the command has no effect
   * (the active tab is already focused).
   *
   * @param args.match        Tab match expression (optional)
   * @param args.no_response  Don't wait for a response from kitty
   */
  static async focusTab(args: Record<string, any>): Promise<ToolResponse> {
    const cliArgs: string[] = [];

    // Validate and build --match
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

    // Boolean flags
    if (args.no_response) {
      cliArgs.push('--no-response');
    }

    await execKitty('focus-tab', cliArgs);

    return {
      content: [{ type: 'text', text: 'Tab focused successfully' }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_set_tab_title — set or reset a tab's title
  // ------------------------------------------------------------------

  /**
   * Set the title for the specified kitty tabs.
   *
   * Wraps `kitten @ set-tab-title`. The title is a positional argument,
   * not a flag. If no title is provided, the title of the currently active
   * window in the tab is used (effectively resetting the override).
   *
   * By default, only the tab in which the command is run is affected.
   * Use --match to target other tabs.
   *
   * @param args.title  The new title for the tab (positional argument)
   * @param args.match  Tab match expression (optional, defaults to the command's own tab)
   */
  static async setTabTitle(args: Record<string, any>): Promise<ToolResponse> {
    const cliArgs: string[] = [];

    // Validate and build --match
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

    // Title is a positional argument — validate if provided, but allow empty
    // (omitting title resets to the active-window-controlled title)
    if (args.title !== undefined && args.title !== null) {
      const titleStr = String(args.title);
      if (titleStr.length > 512) {
        throw new ValidationError(
          'title is too long (max 512 characters)',
          'title',
        );
      }
      // Title comes after all flags as a positional argument
      if (titleStr.length > 0) {
        cliArgs.push(titleStr);
      }
    }

    await execKitty('set-tab-title', cliArgs);

    return {
      content: [{ type: 'text', text: 'Tab title set successfully' }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_set_tab_color — change tab bar colors for a tab
  // ------------------------------------------------------------------

  /**
   * Change the foreground/background colors of the specified tab in the
   * tab bar.
   *
   * Wraps `kitten @ set-tab-color`. Colors are specified as positional
   * arguments in `key=value` format. Valid keys: active_fg, active_bg,
   * inactive_fg, inactive_bg. Values can be color names (e.g. "red"),
   * hex values (e.g. "#1e1e2e"), or "none" to revert to the default.
   *
   * The `colors` parameter accepts an object mapping color property names
   * to color values, which is converted to positional `key=value` arguments.
   *
   * @param args.colors  Object mapping color names to values, e.g.
   *                     { active_fg: "red", active_bg: "#1e1e2e", inactive_fg: "gray", inactive_bg: "none" }
   * @param args.match   Tab match expression (optional, defaults to active tab)
   * @param args.self    Set colors for the tab this command is run in, rather
   *                     than the active tab
   */
  static async setTabColor(args: Record<string, any>): Promise<ToolResponse> {
    const cliArgs: string[] = [];

    // Validate and build --match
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

    // Boolean flags
    if (args.self) {
      cliArgs.push('--self');
    }

    // Colors — required, must be an object with at least one valid key
    if (!args.colors || typeof args.colors !== 'object' || Array.isArray(args.colors)) {
      throw new ValidationError(
        'colors is required and must be an object mapping color names to values. ' +
          `Valid keys: ${[...VALID_TAB_COLOR_NAMES].join(', ')}`,
        'colors',
      );
    }

    const colorEntries = Object.entries(args.colors as Record<string, string>);
    if (colorEntries.length === 0) {
      throw new ValidationError(
        'colors object must contain at least one color specification',
        'colors',
      );
    }

    // Validate each color key and build positional args (key=value format)
    const colorSpecs: string[] = [];
    for (const [key, value] of colorEntries) {
      const normalizedKey = key.toLowerCase();
      if (!VALID_TAB_COLOR_NAMES.has(normalizedKey)) {
        throw new ValidationError(
          `Invalid color name "${key}". Valid names: ${[...VALID_TAB_COLOR_NAMES].join(', ')}`,
          'colors',
        );
      }

      if (value === undefined || value === null) {
        throw new ValidationError(
          `Color value for "${key}" cannot be null or undefined. Use "none" to reset.`,
          'colors',
        );
      }

      const colorVal = String(value).trim();
      if (colorVal.length === 0) {
        throw new ValidationError(
          `Color value for "${key}" cannot be empty. Use "none" to reset.`,
          'colors',
        );
      }

      if (colorVal.length > 64) {
        throw new ValidationError(
          `Color value for "${key}" is too long (max 64 characters)`,
          'colors',
        );
      }

      colorSpecs.push(`${normalizedKey}=${colorVal}`);
    }

    // Color specs are positional arguments after all flags
    cliArgs.push(...colorSpecs);

    await execKitty('set-tab-color', cliArgs);

    return {
      content: [{ type: 'text', text: 'Tab color set successfully' }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_detach_tab — move a tab to a different OS window
  // ------------------------------------------------------------------

  /**
   * Detach the specified tabs and move them to a different or new OS window.
   *
   * Wraps `kitten @ detach-tab`. By default, detached tabs are moved to a
   * new OS window. Use target_tab to specify a tab whose OS window should
   * receive the detached tab.
   *
   * Note: --target-tab accepts a tab match expression, but its purpose is
   * to identify the *OS window* that contains the matched tab. The detached
   * tab is moved into that OS window (not merged into the target tab).
   *
   * @param args.match       Tab match expression for the tab(s) to detach
   *                         (optional, defaults to active tab)
   * @param args.self        Detach the tab this command is run in, rather than
   *                         the active tab
   * @param args.target_tab  Tab match expression identifying the destination
   *                         OS window. The detached tab is moved to the OS
   *                         window containing the matched tab. If omitted,
   *                         a new OS window is created.
   */
  static async detachTab(args: Record<string, any>): Promise<ToolResponse> {
    const cliArgs: string[] = [];

    // Validate and build --match (targets a tab to detach)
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

    // --target-tab: tab match expression to find the destination OS window
    if (args.target_tab) {
      const targetTab = String(args.target_tab).trim();
      if (targetTab.length === 0) {
        throw new ValidationError(
          'target_tab cannot be empty',
          'target_tab',
        );
      }
      const tabMatchResult = Validator.validateMatchExpression(targetTab, 'tab');
      if (!tabMatchResult.valid) {
        throw new ValidationError(
          `Invalid target_tab expression: ${tabMatchResult.errors.join('; ')}`,
          'target_tab',
        );
      }
      cliArgs.push('--target-tab', tabMatchResult.sanitized!);
    }

    // Boolean flags
    if (args.self) {
      cliArgs.push('--self');
    }

    // Invalidate ls cache — topology is changing
    invalidateLsCache();

    await execKitty('detach-tab', cliArgs);

    return {
      content: [{ type: 'text', text: 'Tab detached successfully' }],
    };
  }
}

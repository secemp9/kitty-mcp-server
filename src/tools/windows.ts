// Window management tools for kitty terminal: launch, close-window,
// focus-window, resize-window, detach-window, set-window-title.
// These are mutating operations that create, destroy, or modify kitty windows.

import { execKitty, buildMatchArgs } from '../utils/command.js';
import { cache } from '../utils/cache.js';
import { Validator } from '../utils/validator.js';
import { ToolResponse, ValidationError } from '../types/kitty.js';

/**
 * Valid window type values for the launch command.
 *
 * Derived from kitty/launch.py options_spec — the `--type` option's `choices=` list.
 */
const VALID_LAUNCH_TYPES = new Set([
  'window',
  'tab',
  'os-window',
  'os-panel',
  'overlay',
  'overlay-main',
  'background',
  'clipboard',
  'primary',
]);

/**
 * Valid location values for the launch command.
 *
 * Derived from kitty/launch.py options_spec — the `--location` option's `choices=` list.
 */
const VALID_LAUNCH_LOCATIONS = new Set([
  'first',
  'after',
  'before',
  'neighbor',
  'last',
  'vsplit',
  'hsplit',
  'split',
  'default',
]);

/**
 * Valid stdin source values for the launch command.
 *
 * Derived from kitty/launch.py options_spec — the `--stdin-source` option's `choices=` list.
 */
const VALID_STDIN_SOURCES = new Set([
  'none',
  '@selection',
  '@screen',
  '@screen_scrollback',
  '@alternate',
  '@alternate_scrollback',
  '@first_cmd_output_on_screen',
  '@last_cmd_output',
  '@last_visited_cmd_output',
]);

/**
 * Valid axis values for the resize-window command.
 *
 * Derived from kitty/rc/resize_window.py — the `--axis` option's `choices=` list.
 */
const VALID_RESIZE_AXES = new Set([
  'horizontal',
  'vertical',
  'reset',
]);

/**
 * Invalidate all cached `ls` results.
 *
 * Called after mutating operations (launch, close, detach) that change the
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

export class WindowTools {

  // ------------------------------------------------------------------
  //  kitty_launch — create a new window, tab, or OS window
  // ------------------------------------------------------------------

  /**
   * Launch a new process in a kitty window, tab, or OS window.
   *
   * Wraps `kitten @ launch [options] [CMD ...]`. This is the primary window
   * creation tool. Returns the ID of the newly created window.
   *
   * The command to run is specified via command_args. If omitted, the default
   * shell is launched.
   *
   * @param args.type            Where to launch: window, tab, os-window, os-panel, overlay,
   *                             overlay-main, background, clipboard, primary (default: window)
   * @param args.location        Where in the tab to place the window: first, after, before,
   *                             neighbor, last, vsplit, hsplit, split, default (default: default)
   * @param args.cwd             Working directory for the new window. Special values:
   *                             "current", "oldest", "last_reported", "root"
   * @param args.window_title    Title for the new window (--title flag)
   * @param args.tab_title       Title for the new tab if launching in a new tab (--tab-title flag)
   * @param args.env             Environment variables as string[] of "NAME=VALUE" (--env flag, repeatable)
   * @param args.var             User variables as string[] of "NAME=VALUE" (--var flag, repeatable)
   * @param args.keep_focus      Keep focus on the current window instead of switching (--keep-focus flag)
   * @param args.hold            Keep window open after the command exits (--hold flag)
   * @param args.copy_colors     Copy colors from the source window (--copy-colors flag)
   * @param args.copy_cmdline    Copy command line from the source window (--copy-cmdline flag)
   * @param args.copy_env        Copy environment from the source window (--copy-env flag)
   * @param args.match           Tab match expression — which tab to create the window in
   * @param args.self            Use the tab of the window the command is run in
   * @param args.allow_remote_control  Allow remote control from the new window
   * @param args.stdin_source    Where to get stdin: none, @selection, @screen, etc.
   * @param args.command_args    The command and its arguments to run (positional, after options)
   */
  static async launch(args: Record<string, any>): Promise<ToolResponse> {
    const cliArgs: string[] = [];

    // Validate and build --match (targets a tab for launch)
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

    // --type: window type
    if (args.type) {
      const typeVal = String(args.type).toLowerCase();
      if (!VALID_LAUNCH_TYPES.has(typeVal)) {
        throw new ValidationError(
          `Invalid type "${args.type}". Valid values: ${[...VALID_LAUNCH_TYPES].join(', ')}`,
          'type',
        );
      }
      cliArgs.push('--type', typeVal);
    }

    // --location: where in the tab to place the window
    if (args.location) {
      const locationVal = String(args.location).toLowerCase();
      if (!VALID_LAUNCH_LOCATIONS.has(locationVal)) {
        throw new ValidationError(
          `Invalid location "${args.location}". Valid values: ${[...VALID_LAUNCH_LOCATIONS].join(', ')}`,
          'location',
        );
      }
      cliArgs.push('--location', locationVal);
    }

    // --cwd: working directory
    if (args.cwd) {
      const cwdResult = Validator.validateString(args.cwd, 'cwd', 1024);
      if (!cwdResult.valid) {
        throw new ValidationError(
          `Invalid cwd: ${cwdResult.errors.join('; ')}`,
          'cwd',
        );
      }
      cliArgs.push('--cwd', cwdResult.sanitized!);
    }

    // --title: window title (kitty accepts both --title and --window-title)
    if (args.window_title) {
      const titleResult = Validator.validateString(args.window_title, 'window_title', 512);
      if (!titleResult.valid) {
        throw new ValidationError(
          `Invalid window_title: ${titleResult.errors.join('; ')}`,
          'window_title',
        );
      }
      cliArgs.push('--title', titleResult.sanitized!);
    }

    // --tab-title: tab title
    if (args.tab_title) {
      const tabTitleResult = Validator.validateString(args.tab_title, 'tab_title', 512);
      if (!tabTitleResult.valid) {
        throw new ValidationError(
          `Invalid tab_title: ${tabTitleResult.errors.join('; ')}`,
          'tab_title',
        );
      }
      cliArgs.push('--tab-title', tabTitleResult.sanitized!);
    }

    // --env: environment variables (repeatable)
    if (args.env) {
      if (!Array.isArray(args.env)) {
        throw new ValidationError('env must be an array of "NAME=VALUE" strings', 'env');
      }
      for (let i = 0; i < args.env.length; i++) {
        const envEntry = args.env[i];
        if (!envEntry || typeof envEntry !== 'string') {
          throw new ValidationError(
            `env entry at index ${i} must be a non-empty string`,
            'env',
          );
        }
        if (!envEntry.includes('=')) {
          throw new ValidationError(
            `env entry at index ${i} ("${envEntry}") must be in NAME=VALUE format`,
            'env',
          );
        }
        cliArgs.push('--env', envEntry);
      }
    }

    // --var: user variables (repeatable)
    if (args.var) {
      if (!Array.isArray(args.var)) {
        throw new ValidationError('var must be an array of "NAME=VALUE" strings', 'var');
      }
      for (let i = 0; i < args.var.length; i++) {
        const varEntry = args.var[i];
        if (!varEntry || typeof varEntry !== 'string') {
          throw new ValidationError(
            `var entry at index ${i} must be a non-empty string`,
            'var',
          );
        }
        if (!varEntry.includes('=')) {
          throw new ValidationError(
            `var entry at index ${i} ("${varEntry}") must be in NAME=VALUE format`,
            'var',
          );
        }
        cliArgs.push('--var', varEntry);
      }
    }

    // --stdin-source: where to get stdin from
    if (args.stdin_source) {
      const stdinVal = String(args.stdin_source);
      if (!VALID_STDIN_SOURCES.has(stdinVal)) {
        throw new ValidationError(
          `Invalid stdin_source "${args.stdin_source}". Valid values: ${[...VALID_STDIN_SOURCES].join(', ')}`,
          'stdin_source',
        );
      }
      cliArgs.push('--stdin-source', stdinVal);
    }

    // Boolean flags
    if (args.keep_focus) {
      cliArgs.push('--keep-focus');
    }

    if (args.hold) {
      cliArgs.push('--hold');
    }

    if (args.copy_colors) {
      cliArgs.push('--copy-colors');
    }

    if (args.copy_cmdline) {
      cliArgs.push('--copy-cmdline');
    }

    if (args.copy_env) {
      cliArgs.push('--copy-env');
    }

    if (args.self) {
      cliArgs.push('--self');
    }

    if (args.allow_remote_control) {
      cliArgs.push('--allow-remote-control');
    }

    // Positional arguments: the command and its args to run in the new window.
    // These must come last, after all flags. A `--` separator is inserted to
    // prevent kitty from interpreting command arguments as its own flags.
    if (args.command_args) {
      if (!Array.isArray(args.command_args)) {
        throw new ValidationError(
          'command_args must be an array of strings',
          'command_args',
        );
      }
      if (args.command_args.length > 0) {
        // Validate each argument is a string
        for (let i = 0; i < args.command_args.length; i++) {
          if (typeof args.command_args[i] !== 'string') {
            throw new ValidationError(
              `command_args entry at index ${i} must be a string`,
              'command_args',
            );
          }
        }
        cliArgs.push('--', ...args.command_args);
      }
    }

    // Invalidate ls cache — topology is changing
    invalidateLsCache();

    const result = await execKitty('launch', cliArgs);
    const windowId = result.stdout.trim();

    return {
      content: [{ type: 'text', text: windowId || 'Window launched successfully' }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_close_window — close one or more windows
  // ------------------------------------------------------------------

  /**
   * Close the specified kitty windows.
   *
   * Wraps `kitten @ close-window`. If no match expression is provided, the
   * active window is closed.
   *
   * @param args.match            Window match expression (optional, defaults to active window)
   * @param args.self             Close the window the command is run in instead of the active window
   * @param args.ignore_no_match  Do not return an error if no windows match
   */
  static async closeWindow(args: Record<string, any>): Promise<ToolResponse> {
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
    if (args.self) {
      cliArgs.push('--self');
    }

    if (args.ignore_no_match) {
      cliArgs.push('--ignore-no-match');
    }

    // Invalidate ls cache — topology is changing
    invalidateLsCache();

    await execKitty('close-window', cliArgs);

    return {
      content: [{ type: 'text', text: 'Window closed successfully' }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_focus_window — focus a specific window
  // ------------------------------------------------------------------

  /**
   * Focus the specified kitty window.
   *
   * Wraps `kitten @ focus-window`. If no match expression is provided, the
   * window the command is run in is focused.
   *
   * @param args.match        Window match expression (optional)
   * @param args.no_response  Don't wait for a response from kitty
   */
  static async focusWindow(args: Record<string, any>): Promise<ToolResponse> {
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
    if (args.no_response) {
      cliArgs.push('--no-response');
    }

    await execKitty('focus-window', cliArgs);

    return {
      content: [{ type: 'text', text: 'Window focused successfully' }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_resize_window — resize a window within its layout
  // ------------------------------------------------------------------

  /**
   * Resize the specified kitty window in the current layout.
   *
   * Wraps `kitten @ resize-window`. Not all layouts can resize all windows
   * in all directions.
   *
   * @param args.match      Window match expression (optional, defaults to active window)
   * @param args.self       Resize the window the command is run in instead of the active window
   * @param args.increment  Number of cells to change size by, can be negative (default: 2)
   * @param args.axis       Axis to resize along: horizontal, vertical, or reset (default: horizontal)
   */
  static async resizeWindow(args: Record<string, any>): Promise<ToolResponse> {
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

    // --increment: number of cells to resize by
    if (args.increment !== undefined && args.increment !== null) {
      const increment = Number(args.increment);
      if (!Number.isInteger(increment)) {
        throw new ValidationError(
          `increment must be an integer, got "${args.increment}"`,
          'increment',
        );
      }
      cliArgs.push('--increment', String(increment));
    }

    // --axis: resize direction
    if (args.axis) {
      const axisVal = String(args.axis).toLowerCase();
      if (!VALID_RESIZE_AXES.has(axisVal)) {
        throw new ValidationError(
          `Invalid axis "${args.axis}". Valid values: ${[...VALID_RESIZE_AXES].join(', ')}`,
          'axis',
        );
      }
      cliArgs.push('--axis', axisVal);
    }

    // Boolean flags
    if (args.self) {
      cliArgs.push('--self');
    }

    await execKitty('resize-window', cliArgs);

    return {
      content: [{ type: 'text', text: 'Window resized successfully' }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_detach_window — move a window to a different tab or OS window
  // ------------------------------------------------------------------

  /**
   * Detach the specified windows and move them to a different tab or a new
   * OS window.
   *
   * Wraps `kitten @ detach-window`. By default, detached windows are moved
   * to a new OS window. Use target_tab to move to a specific tab, or the
   * special value "new" to create a new tab.
   *
   * @param args.match        Window match expression (optional, defaults to active window)
   * @param args.self         Detach the window the command is run in instead of the active window
   * @param args.target_tab   Tab match expression to move the window to, or "new" for a new tab.
   *                          If not specified, a new OS window is created.
   * @param args.stay_in_tab  Keep focus in the current tab after moving windows
   */
  static async detachWindow(args: Record<string, any>): Promise<ToolResponse> {
    const cliArgs: string[] = [];

    // Validate and build --match (targets a window)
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

    // --target-tab: which tab to move the window to
    if (args.target_tab) {
      const targetTab = String(args.target_tab).trim();
      if (targetTab.length === 0) {
        throw new ValidationError(
          'target_tab cannot be empty',
          'target_tab',
        );
      }
      // "new" is a special accepted value — skip match validation for it
      if (targetTab !== 'new') {
        const tabMatchResult = Validator.validateMatchExpression(targetTab, 'tab');
        if (!tabMatchResult.valid) {
          throw new ValidationError(
            `Invalid target_tab expression: ${tabMatchResult.errors.join('; ')}`,
            'target_tab',
          );
        }
        cliArgs.push('--target-tab', tabMatchResult.sanitized!);
      } else {
        cliArgs.push('--target-tab', 'new');
      }
    }

    // Boolean flags
    if (args.self) {
      cliArgs.push('--self');
    }

    if (args.stay_in_tab) {
      cliArgs.push('--stay-in-tab');
    }

    // Invalidate ls cache — topology is changing
    invalidateLsCache();

    await execKitty('detach-window', cliArgs);

    return {
      content: [{ type: 'text', text: 'Window detached successfully' }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_set_window_title — set or reset a window's title
  // ------------------------------------------------------------------

  /**
   * Set the title for the specified kitty windows.
   *
   * Wraps `kitten @ set-window-title`. The title is a positional argument,
   * not a flag. By default, the title is set permanently and programs running
   * in the window cannot change it. Use the temporary flag to allow programs
   * to change it afterwards.
   *
   * If no title is provided, the last title set by the child process running
   * in the window will be used (effectively resetting the override).
   *
   * @param args.title      The new title for the window (positional argument)
   * @param args.match      Window match expression (optional, defaults to the command's own window)
   * @param args.temporary  If true, allow programs to change the title afterwards
   */
  static async setWindowTitle(args: Record<string, any>): Promise<ToolResponse> {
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
    if (args.temporary) {
      cliArgs.push('--temporary');
    }

    // Title is a positional argument — validate if provided, but allow empty
    // (omitting title resets to the child-process-controlled title)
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

    await execKitty('set-window-title', cliArgs);

    return {
      content: [{ type: 'text', text: 'Window title set successfully' }],
    };
  }
}

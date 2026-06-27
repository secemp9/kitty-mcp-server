// System tools for kitty terminal: run, action, kitten, load-config,
// signal-child, env, set-user-vars, resize-os-window.
// These are system-level operations that manage processes, configuration,
// environment, user variables, and OS-level windows.

import { execKitty, buildMatchArgs } from '../utils/command.js';
import { Validator } from '../utils/validator.js';
import { ToolResponse, ValidationError } from '../types/kitty.js';

/**
 * Valid action values for the resize-os-window command.
 *
 * Derived from kitty/rc/resize_os_window.py — the `--action` option's `choices=` list.
 */
const VALID_RESIZE_OS_WINDOW_ACTIONS = new Set([
  'resize',
  'toggle-fullscreen',
  'toggle-maximized',
  'toggle-visibility',
  'hide',
  'show',
  'os-panel',
]);

/**
 * Valid unit values for the resize-os-window command.
 *
 * Derived from kitty/rc/resize_os_window.py — the `--unit` option's `choices=` list.
 */
const VALID_RESIZE_OS_WINDOW_UNITS = new Set([
  'cells',
  'pixels',
]);

export class SystemTools {

  // ------------------------------------------------------------------
  //  kitty_run — run a program on the host and get its output
  // ------------------------------------------------------------------

  /**
   * Run a program on the computer where kitty is running and get its output.
   *
   * Wraps `kitten @ run [options] CMD ...`. This is an asynchronous command
   * that waits for the spawned process to complete, then returns its stdout,
   * stderr, and exit code. If you just want to run a program without waiting
   * for output, use `launch --type=background` instead.
   *
   * @param args.cmdline                  The command and arguments to run (required, array of strings)
   * @param args.env                      Environment variables as string[] of "NAME=VALUE" (--env flag, repeatable)
   * @param args.allow_remote_control     Allow the executed program to run remote control commands (--allow-remote-control flag)
   * @param args.remote_control_password  Remote control passwords as string[] (--remote-control-password flag, repeatable)
   * @param args.timeout                  Timeout in milliseconds (default: 120000ms)
   */
  static async run(args: Record<string, any>): Promise<ToolResponse> {
    const cliArgs: string[] = [];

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

    // --allow-remote-control: boolean flag
    if (args.allow_remote_control) {
      cliArgs.push('--allow-remote-control');
    }

    // --remote-control-password: repeatable
    if (args.remote_control_password) {
      if (!Array.isArray(args.remote_control_password)) {
        throw new ValidationError(
          'remote_control_password must be an array of strings',
          'remote_control_password',
        );
      }
      for (let i = 0; i < args.remote_control_password.length; i++) {
        const pw = args.remote_control_password[i];
        if (!pw || typeof pw !== 'string') {
          throw new ValidationError(
            `remote_control_password entry at index ${i} must be a non-empty string`,
            'remote_control_password',
          );
        }
        cliArgs.push('--remote-control-password', pw);
      }
    }

    // Positional: CMD ... (required, minimum 1)
    // Validate the command line before executing
    if (!args.cmdline || !Array.isArray(args.cmdline) || args.cmdline.length < 1) {
      throw new ValidationError(
        'cmdline is required and must be an array with at least one element',
        'cmdline',
      );
    }
    for (let i = 0; i < args.cmdline.length; i++) {
      if (typeof args.cmdline[i] !== 'string') {
        throw new ValidationError(
          `cmdline entry at index ${i} must be a string`,
          'cmdline',
        );
      }
    }
    // Use -- separator to prevent kitty from interpreting command args as its own flags
    cliArgs.push('--', ...args.cmdline);

    // Use a high timeout — the spawned process may take a long time to complete
    const timeout = typeof args.timeout === 'number' && args.timeout > 0
      ? args.timeout
      : 120_000;

    const result = await execKitty('run', cliArgs, { timeout });

    // The async response may be JSON with base64-encoded stdout/stderr and exit_code.
    // Attempt to parse and decode for a clean response; fall back to raw output.
    let output = result.stdout;
    try {
      const parsed = JSON.parse(output);
      if (parsed && typeof parsed === 'object' && ('stdout' in parsed || 'stderr' in parsed)) {
        const stdout = parsed.stdout
          ? Buffer.from(parsed.stdout, 'base64').toString('utf-8')
          : '';
        const stderr = parsed.stderr
          ? Buffer.from(parsed.stderr, 'base64').toString('utf-8')
          : '';
        const exitCode = parsed.exit_code ?? 0;
        const parts: string[] = [];
        if (stdout) parts.push(stdout);
        if (stderr) parts.push(`stderr: ${stderr}`);
        parts.push(`exit code: ${exitCode}`);
        output = parts.join('\n');
      }
    } catch {
      // Not JSON — use raw output as-is
    }

    return {
      content: [{ type: 'text', text: output || 'Command executed successfully' }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_action — run a mappable action
  // ------------------------------------------------------------------

  /**
   * Run a mappable action in the specified kitty window.
   *
   * Wraps `kitten @ action [options] ACTION [ARGS ...]`. The action is a
   * kitty mappable action name (e.g. "scroll_line_down", "copy_to_clipboard").
   * Arguments for the action should be included as part of the action string,
   * space-separated, in the same format as used in kitty.conf.
   *
   * @param args.action    The action to perform, with optional arguments as a single string
   *                       (e.g. "scroll_line_down 5") — required
   * @param args.match     Window match expression (optional, defaults to active window)
   * @param args.self      Run the action on the window this command is run in (--self flag)
   * @param args.no_response  Don't wait for a response (--no-response flag)
   */
  static async action(args: Record<string, any>): Promise<ToolResponse> {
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

    // --self: boolean flag
    if (args.self) {
      cliArgs.push('--self');
    }

    // --no-response: boolean flag
    if (args.no_response) {
      cliArgs.push('--no-response');
    }

    // Positional: ACTION [ARGS FOR ACTION ...]
    // The action string is required. Per kitty source (action.py message_to_kitty),
    // the action name and its arguments are separate positional args on the CLI,
    // then joined with spaces at the protocol level.
    if (!args.action || typeof args.action !== 'string') {
      throw new ValidationError(
        'action is required and must be a non-empty string',
        'action',
      );
    }
    const actionResult = Validator.validateString(args.action, 'action', 1024);
    if (!actionResult.valid) {
      throw new ValidationError(
        `Invalid action: ${actionResult.errors.join('; ')}`,
        'action',
      );
    }

    // Split action string into separate positional args for the CLI.
    // E.g. "scroll_line_down 5" becomes two positional args: "scroll_line_down" and "5".
    const actionParts = actionResult.sanitized!.split(/\s+/).filter((p: string) => p.length > 0);
    if (actionParts.length === 0) {
      throw new ValidationError('action cannot be empty', 'action');
    }
    cliArgs.push(...actionParts);

    await execKitty('action', cliArgs);

    return {
      content: [{ type: 'text', text: 'Action executed successfully' }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_kitten — run a kitten over a window
  // ------------------------------------------------------------------

  /**
   * Run a kitten over the specified kitty windows.
   *
   * Wraps `kitten @ kitten [options] KITTEN_NAME [ARGS ...]`. The kitten_name
   * can be a builtin kitten name or a path to a Python file containing a
   * custom kitten. If a no_ui kitten's handle_response returns a string or
   * boolean, it is included in the response.
   *
   * @param args.kitten_name  The name of the kitten to run (required)
   * @param args.args         Additional arguments to pass to the kitten (optional, array of strings)
   * @param args.match        Window match expression (optional, defaults to active window)
   */
  static async kitten(args: Record<string, any>): Promise<ToolResponse> {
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

    // Positional: kitten_name (required, first positional argument)
    if (!args.kitten_name || typeof args.kitten_name !== 'string') {
      throw new ValidationError(
        'kitten_name is required and must be a non-empty string',
        'kitten_name',
      );
    }
    const kittenResult = Validator.validateString(args.kitten_name, 'kitten_name', 256);
    if (!kittenResult.valid) {
      throw new ValidationError(
        `Invalid kitten_name: ${kittenResult.errors.join('; ')}`,
        'kitten_name',
      );
    }
    cliArgs.push(kittenResult.sanitized!);

    // Positional: additional args for the kitten (optional, remaining positional args)
    if (args.args) {
      if (!Array.isArray(args.args)) {
        throw new ValidationError('args must be an array of strings', 'args');
      }
      for (let i = 0; i < args.args.length; i++) {
        if (typeof args.args[i] !== 'string') {
          throw new ValidationError(
            `args entry at index ${i} must be a string`,
            'args',
          );
        }
      }
      if (args.args.length > 0) {
        cliArgs.push(...args.args);
      }
    }

    const result = await execKitty('kitten', cliArgs);

    return {
      content: [{ type: 'text', text: result.stdout || 'Kitten executed successfully' }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_load_config — (re)load a config file
  // ------------------------------------------------------------------

  /**
   * (Re)load kitty configuration files.
   *
   * Wraps `kitten @ load-config [options] [CONF_FILE ...]`. If no files are
   * specified, the previously specified config file is reloaded. The paths
   * must exist and be readable by the kitty process on the machine where
   * kitty is running. Relative paths are resolved with respect to the kitty
   * config directory.
   *
   * @param args.paths             Config file paths to load (optional, array of strings)
   * @param args.override          Config overrides as string[] of "NAME=VALUE" (--override flag, repeatable)
   * @param args.ignore_overrides  Ignore previous config overrides (--ignore-overrides flag)
   * @param args.no_response       Don't wait for a response (--no-response flag)
   */
  static async loadConfig(args: Record<string, any>): Promise<ToolResponse> {
    const cliArgs: string[] = [];

    // --ignore-overrides: boolean flag
    if (args.ignore_overrides) {
      cliArgs.push('--ignore-overrides');
    }

    // --override / -o: repeatable config overrides
    if (args.override) {
      if (!Array.isArray(args.override)) {
        throw new ValidationError(
          'override must be an array of "NAME=VALUE" strings',
          'override',
        );
      }
      for (let i = 0; i < args.override.length; i++) {
        const entry = args.override[i];
        if (!entry || typeof entry !== 'string') {
          throw new ValidationError(
            `override entry at index ${i} must be a non-empty string`,
            'override',
          );
        }
        if (!entry.includes('=')) {
          throw new ValidationError(
            `override entry at index ${i} ("${entry}") must be in NAME=VALUE format`,
            'override',
          );
        }
        cliArgs.push('--override', entry);
      }
    }

    // --no-response: boolean flag
    if (args.no_response) {
      cliArgs.push('--no-response');
    }

    // Positional: CONF_FILE ... (optional file paths)
    if (args.paths) {
      if (!Array.isArray(args.paths)) {
        throw new ValidationError('paths must be an array of file path strings', 'paths');
      }
      for (let i = 0; i < args.paths.length; i++) {
        const path = args.paths[i];
        if (!path || typeof path !== 'string') {
          throw new ValidationError(
            `paths entry at index ${i} must be a non-empty string`,
            'paths',
          );
        }
        const pathResult = Validator.validateFilePath(path);
        if (!pathResult.valid) {
          throw new ValidationError(
            `Invalid path at index ${i}: ${pathResult.errors.join('; ')}`,
            'paths',
          );
        }
        cliArgs.push(pathResult.sanitized!);
      }
    }

    await execKitty('load-config', cliArgs);

    return {
      content: [{ type: 'text', text: 'Config loaded successfully' }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_signal_child — send signals to foreground process
  // ------------------------------------------------------------------

  /**
   * Send one or more signals to the foreground process in the specified windows.
   *
   * Wraps `kitten @ signal-child [options] [SIGNAL_NAME ...]`. If no signals
   * are specified, SIGINT is sent by default. Signals can be specified with or
   * without the SIG prefix (e.g. "TERM" or "SIGTERM").
   *
   * @param args.signals      Signal names to send (optional, defaults to ["SIGINT"])
   * @param args.match        Window match expression (optional, defaults to the command's own window)
   * @param args.no_response  Don't wait for a response (--no-response flag)
   */
  static async signalChild(args: Record<string, any>): Promise<ToolResponse> {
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

    // --no-response: boolean flag
    if (args.no_response) {
      cliArgs.push('--no-response');
    }

    // Positional: [SIGNAL_NAME ...] (defaults to SIGINT if unspecified)
    // Validate signals if provided; if not, kitty defaults to SIGINT
    let signalNames: string[] = ['SIGINT'];
    if (args.signals && Array.isArray(args.signals) && args.signals.length > 0) {
      const signalResult = Validator.validateSignals(args.signals);
      if (!signalResult.valid) {
        throw new ValidationError(
          `Invalid signals: ${signalResult.errors.join('; ')}`,
          'signals',
        );
      }
      signalNames = signalResult.sanitized;
      cliArgs.push(...signalResult.sanitized);
    }
    // If no signals provided, omit positional args — kitty defaults to SIGINT

    await execKitty('signal-child', cliArgs);

    return {
      content: [{
        type: 'text',
        text: `Signal(s) ${signalNames.join(', ')} sent successfully`,
      }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_env — change environment variables for future children
  // ------------------------------------------------------------------

  /**
   * Change the environment variables seen by newly launched kitty windows.
   *
   * Wraps `kitten @ env ENV_VAR1=VAL1 ENV_VAR2=VAL2 ...`. This affects
   * running kitty instances, similar to the `env` option in kitty.conf.
   *
   * To set a variable, use "NAME=VALUE" format. To unset (remove) a variable,
   * use just "NAME" without an equals sign.
   *
   * @param args.env  Environment variable specifications (required, array of strings, min 1)
   */
  static async env(args: Record<string, any>): Promise<ToolResponse> {
    // Positional: env_var1=val env_var2=val ... (minimum 1)
    // Format: NAME=VALUE to set, NAME (without =) to unset
    if (!args.env || !Array.isArray(args.env) || args.env.length < 1) {
      throw new ValidationError(
        'env is required and must be an array with at least one element',
        'env',
      );
    }

    const cliArgs: string[] = [];

    for (let i = 0; i < args.env.length; i++) {
      const entry = args.env[i];
      if (!entry || typeof entry !== 'string') {
        throw new ValidationError(
          `env entry at index ${i} must be a non-empty string`,
          'env',
        );
      }
      if (entry.trim().length === 0) {
        throw new ValidationError(
          `env entry at index ${i} cannot be empty`,
          'env',
        );
      }
      if (entry.length > 1024) {
        throw new ValidationError(
          `env entry at index ${i} is too long (max 1024 characters)`,
          'env',
        );
      }
      cliArgs.push(entry);
    }

    await execKitty('env', cliArgs);

    return {
      content: [{ type: 'text', text: 'Environment variables updated successfully' }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_set_user_vars — set user variables on a window
  // ------------------------------------------------------------------

  /**
   * Set user variables for the specified kitty windows.
   *
   * Wraps `kitten @ set-user-vars [options] [NAME=VALUE ...]`. If no
   * variables are specified, the current user variables are printed.
   * To unset a variable, specify just its name without `=VALUE`.
   *
   * @param args.var    User variables as string[] of "NAME=VALUE" or "NAME" to unset (optional)
   * @param args.match  Window match expression (optional, defaults to the command's own window)
   */
  static async setUserVars(args: Record<string, any>): Promise<ToolResponse> {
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

    // Positional: [NAME=VALUE ...] (optional — if none, current vars are printed)
    if (args.var) {
      if (!Array.isArray(args.var)) {
        throw new ValidationError('var must be an array of strings', 'var');
      }
      for (let i = 0; i < args.var.length; i++) {
        const entry = args.var[i];
        if (!entry || typeof entry !== 'string') {
          throw new ValidationError(
            `var entry at index ${i} must be a non-empty string`,
            'var',
          );
        }
        if (entry.trim().length === 0) {
          throw new ValidationError(
            `var entry at index ${i} cannot be empty`,
            'var',
          );
        }
        if (entry.length > 512) {
          throw new ValidationError(
            `var entry at index ${i} is too long (max 512 characters)`,
            'var',
          );
        }
        cliArgs.push(entry);
      }
    }

    const result = await execKitty('set-user-vars', cliArgs);

    return {
      content: [{
        type: 'text',
        text: result.stdout || 'User variables updated successfully',
      }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_resize_os_window — resize/toggle/hide/show OS windows
  // ------------------------------------------------------------------

  /**
   * Resize, show, hide, or toggle fullscreen/maximized state of OS windows.
   *
   * Wraps `kitten @ resize-os-window [options] [OS_PANEL_SETTINGS ...]`.
   * Note that some window managers do not allow applications to resize their
   * windows (e.g. tiling WMs).
   *
   * To modify OS Panels created with the panel kitten, use action "os-panel"
   * with the panel settings as positional args. Use --incremental to only
   * change the specified panel settings.
   *
   * @param args.match              Window match expression (optional, defaults to active window)
   * @param args.self               Resize the window this command is run in (--self flag)
   * @param args.action             The action to perform: resize, toggle-fullscreen, toggle-maximized,
   *                                toggle-visibility, hide, show, os-panel (default: resize)
   * @param args.unit               Size unit: cells or pixels (default: cells)
   * @param args.width              Desired window width as integer; 0 leaves unchanged (default: 0)
   * @param args.height             Desired window height as integer; 0 leaves unchanged (default: 0)
   * @param args.incremental        Treat sizes as increments on existing size (--incremental flag)
   * @param args.no_response        Don't wait for a response (--no-response flag)
   * @param args.os_panel_settings  OS Panel settings as string[] (positional, for os-panel action)
   */
  static async resizeOsWindow(args: Record<string, any>): Promise<ToolResponse> {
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

    // --action: the operation to perform
    if (args.action) {
      const actionVal = String(args.action).toLowerCase();
      if (!VALID_RESIZE_OS_WINDOW_ACTIONS.has(actionVal)) {
        throw new ValidationError(
          `Invalid action "${args.action}". Valid values: ${[...VALID_RESIZE_OS_WINDOW_ACTIONS].join(', ')}`,
          'action',
        );
      }
      cliArgs.push('--action', actionVal);
    }

    // --unit: size unit (cells or pixels)
    if (args.unit) {
      const unitVal = String(args.unit).toLowerCase();
      if (!VALID_RESIZE_OS_WINDOW_UNITS.has(unitVal)) {
        throw new ValidationError(
          `Invalid unit "${args.unit}". Valid values: ${[...VALID_RESIZE_OS_WINDOW_UNITS].join(', ')}`,
          'unit',
        );
      }
      cliArgs.push('--unit', unitVal);
    }

    // --width: integer
    if (args.width !== undefined && args.width !== null) {
      const width = Number(args.width);
      if (!Number.isInteger(width)) {
        throw new ValidationError(
          `width must be an integer, got "${args.width}"`,
          'width',
        );
      }
      cliArgs.push('--width', String(width));
    }

    // --height: integer
    if (args.height !== undefined && args.height !== null) {
      const height = Number(args.height);
      if (!Number.isInteger(height)) {
        throw new ValidationError(
          `height must be an integer, got "${args.height}"`,
          'height',
        );
      }
      cliArgs.push('--height', String(height));
    }

    // --incremental: boolean flag
    if (args.incremental) {
      cliArgs.push('--incremental');
    }

    // --self: boolean flag
    if (args.self) {
      cliArgs.push('--self');
    }

    // --no-response: boolean flag
    if (args.no_response) {
      cliArgs.push('--no-response');
    }

    // Positional: [OS Panel settings ...] (for os-panel action)
    if (args.os_panel_settings) {
      if (!Array.isArray(args.os_panel_settings)) {
        throw new ValidationError(
          'os_panel_settings must be an array of strings',
          'os_panel_settings',
        );
      }
      for (let i = 0; i < args.os_panel_settings.length; i++) {
        if (typeof args.os_panel_settings[i] !== 'string') {
          throw new ValidationError(
            `os_panel_settings entry at index ${i} must be a string`,
            'os_panel_settings',
          );
        }
      }
      if (args.os_panel_settings.length > 0) {
        cliArgs.push(...args.os_panel_settings);
      }
    }

    await execKitty('resize-os-window', cliArgs);

    return {
      content: [{ type: 'text', text: 'OS window operation completed successfully' }],
    };
  }
}

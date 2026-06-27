// Appearance tools for kitty terminal: set-colors, set-font-size, set-spacing,
// set-background-opacity, disable-ligatures.
// These modify the visual appearance of kitty windows and tabs.

import { execKitty, buildMatchArgs } from '../utils/command.js';
import { Validator } from '../utils/validator.js';
import { ToolResponse, ValidationError } from '../types/kitty.js';

/**
 * Valid strategy values for the disable-ligatures command.
 *
 * Derived from kitty/rc/disable_ligatures.py — protocol_spec choices:
 * never, always, cursor.
 */
const VALID_LIGATURE_STRATEGIES = new Set([
  'never',
  'always',
  'cursor',
]);

export class AppearanceTools {

  // ------------------------------------------------------------------
  //  kitty_set_colors — set terminal colors
  // ------------------------------------------------------------------

  /**
   * Set terminal colors for specified windows/tabs.
   *
   * Wraps `kitten @ set-colors [--match EXPR] [--match-tab EXPR] [--all]
   * [--configured] [--reset] COLOR_SPECS...`.
   *
   * Colors are positional arguments: individual key=value pairs
   * (e.g. "foreground=red", "background=#1e1e2e", "cursor=blue") or a
   * single path to a .conf file.
   *
   * When reset is true, all colors are restored to startup values —
   * color arguments are ignored, and --configured and --all are implied.
   *
   * @param args.colors      Array of color specs ("key=value") or a single
   *                         .conf file path (required unless reset is true)
   * @param args.match       Window match expression (--match)
   * @param args.match_tab   Tab match expression (--match-tab)
   * @param args.all         Apply to all windows (--all / -a)
   * @param args.configured  Also change configured colors (--configured / -c)
   * @param args.reset       Reset all colors to startup values (--reset)
   */
  static async setColors(args: Record<string, any>): Promise<ToolResponse> {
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
          `Invalid match-tab expression: ${matchTabResult.errors.join('; ')}`,
          'match_tab',
        );
      }
      cliArgs.push(...buildMatchArgs(matchTabResult.sanitized, '--match-tab'));
    }

    // Boolean flags
    if (args.all) {
      cliArgs.push('--all');
    }

    if (args.configured) {
      cliArgs.push('--configured');
    }

    if (args.reset) {
      cliArgs.push('--reset');
      // When reset is true, kitty implies --configured and --all, and
      // color specs are ignored, so we skip positional args entirely.
    }

    // Positional: color specs or file path (only when not resetting)
    if (!args.reset) {
      if (!args.colors || !Array.isArray(args.colors) || args.colors.length === 0) {
        throw new ValidationError(
          'colors is required (array of "key=value" color specs or a file path) unless reset is true',
          'colors',
        );
      }

      for (let i = 0; i < args.colors.length; i++) {
        const spec = args.colors[i];
        if (!spec || typeof spec !== 'string') {
          throw new ValidationError(
            `colors entry at index ${i} must be a non-empty string`,
            'colors',
          );
        }

        const trimmed = spec.trim();
        if (trimmed.length === 0) {
          throw new ValidationError(
            `colors entry at index ${i} cannot be empty`,
            'colors',
          );
        }

        if (trimmed.length > 1024) {
          throw new ValidationError(
            `colors entry at index ${i} is too long (max 1024 characters)`,
            'colors',
          );
        }

        cliArgs.push(trimmed);
      }
    }

    await execKitty('set-colors', cliArgs);

    const action = args.reset ? 'Colors reset to startup values' : 'Colors set successfully';
    return {
      content: [{ type: 'text', text: action }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_set_font_size — set the font size
  // ------------------------------------------------------------------

  /**
   * Set the font size in the active top-level OS window.
   *
   * Wraps `kitten @ set-font-size [--all] SIZE`.
   *
   * SIZE is a positional argument:
   * - A positive number sets the font size in points (e.g. "14")
   * - "+N" increases the font size by N points (e.g. "+2")
   * - "-N" decreases the font size by N points (e.g. "-2")
   * - "0" resets the font size to default
   *
   * Note: in kitty, all sub-windows in the same OS window must have
   * the same font size. This command operates per OS window, not per
   * individual window — there is no --match flag.
   *
   * @param args.size  Font size value (string, required)
   * @param args.all   Apply to all OS windows (--all / -a)
   */
  static async setFontSize(args: Record<string, any>): Promise<ToolResponse> {
    // Validate size is provided
    if (args.size === undefined || args.size === null) {
      throw new ValidationError(
        'size is required (e.g. "14", "+2", "-2", "0" for reset)',
        'size',
      );
    }

    const sizeStr = String(args.size).trim();
    if (sizeStr.length === 0) {
      throw new ValidationError(
        'size cannot be empty',
        'size',
      );
    }

    // Validate that size can be parsed as a number (possibly with +/- prefix)
    const numericPart = sizeStr.replace(/^[+\-]/, '');
    if (numericPart.length === 0 || isNaN(Number(numericPart))) {
      throw new ValidationError(
        `Invalid font size "${sizeStr}". Must be a number, optionally prefixed with + or -`,
        'size',
      );
    }

    const cliArgs: string[] = [];

    // Boolean flags
    if (args.all) {
      cliArgs.push('--all');
    }

    // Positional: SIZE value.
    // If size starts with '-', insert '--' separator so kitty does not
    // interpret it as a flag. (Kitty docs: "Use -- before using - to
    // have it not mistaken for a option.")
    if (sizeStr.startsWith('-')) {
      cliArgs.push('--', sizeStr);
    } else {
      cliArgs.push(sizeStr);
    }

    await execKitty('set-font-size', cliArgs);

    let description: string;
    if (sizeStr === '0') {
      description = 'Font size reset to default';
    } else if (sizeStr.startsWith('+') || sizeStr.startsWith('-')) {
      description = `Font size changed by ${sizeStr}pt`;
    } else {
      description = `Font size set to ${sizeStr}pt`;
    }

    return {
      content: [{ type: 'text', text: description }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_set_spacing — set window paddings and margins
  // ------------------------------------------------------------------

  /**
   * Set paddings and margins for specified windows.
   *
   * Wraps `kitten @ set-spacing [--match EXPR] [--match-tab EXPR] [--all]
   * [--configured] SETTINGS...`.
   *
   * Settings are positional arguments in "key=value" format:
   * - "margin=20" — sets all margins to 20
   * - "padding-left=10" — sets left padding to 10
   * - "margin-h=30" or "margin-horizontal=30" — sets horizontal margins
   * - "padding-v=5" or "padding-vertical=5" — sets vertical paddings
   * - "margin-top=default" — resets top margin to the configured default
   *
   * Valid key prefixes: margin, padding.
   * Valid key suffixes: (none for all), left, right, top, bottom, h,
   * horizontal, v, vertical.
   *
   * @param args.settings    Array of spacing specs ("key=value") (required, min 1)
   * @param args.match       Window match expression (--match)
   * @param args.match_tab   Tab match expression (--match-tab)
   * @param args.all         Apply to all windows (--all / -a)
   * @param args.configured  Also change configured spacing (--configured / -c)
   */
  static async setSpacing(args: Record<string, any>): Promise<ToolResponse> {
    // Validate settings array is provided and non-empty
    if (!args.settings || !Array.isArray(args.settings) || args.settings.length === 0) {
      throw new ValidationError(
        'settings is required (array of "key=value" spacing specs, e.g. ["margin=20", "padding-left=10"])',
        'settings',
      );
    }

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
          `Invalid match-tab expression: ${matchTabResult.errors.join('; ')}`,
          'match_tab',
        );
      }
      cliArgs.push(...buildMatchArgs(matchTabResult.sanitized, '--match-tab'));
    }

    // Boolean flags
    if (args.all) {
      cliArgs.push('--all');
    }

    if (args.configured) {
      cliArgs.push('--configured');
    }

    // Positional: spacing settings
    for (let i = 0; i < args.settings.length; i++) {
      const setting = args.settings[i];
      if (!setting || typeof setting !== 'string') {
        throw new ValidationError(
          `settings entry at index ${i} must be a non-empty string`,
          'settings',
        );
      }

      const trimmed = setting.trim();
      if (trimmed.length === 0) {
        throw new ValidationError(
          `settings entry at index ${i} cannot be empty`,
          'settings',
        );
      }

      if (!trimmed.includes('=')) {
        throw new ValidationError(
          `settings entry at index ${i} ("${trimmed}") must be in "key=value" format`,
          'settings',
        );
      }

      cliArgs.push(trimmed);
    }

    await execKitty('set-spacing', cliArgs);

    return {
      content: [{ type: 'text', text: 'Spacing set successfully' }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_set_background_opacity — set background opacity
  // ------------------------------------------------------------------

  /**
   * Set the background opacity for specified windows.
   *
   * Wraps `kitten @ set-background-opacity [--match EXPR] [--match-tab EXPR]
   * [--all] [--toggle] OPACITY`.
   *
   * Requires `dynamic_background_opacity` to be enabled in kitty.conf.
   * Background opacity affects all kitty windows in a single OS window.
   *
   * OPACITY is a positional argument: a number between 0.0 (fully
   * transparent) and 1.0 (fully opaque), or the string "default" to
   * reset to the configured value.
   *
   * @param args.opacity    Opacity value: number 0.0-1.0 or "default" (string, required)
   * @param args.match      Window match expression (--match)
   * @param args.match_tab  Tab match expression (--match-tab)
   * @param args.all        Apply to all OS windows (--all / -a)
   * @param args.toggle     Toggle between specified value and default (--toggle)
   */
  static async setBackgroundOpacity(args: Record<string, any>): Promise<ToolResponse> {
    // Validate opacity is provided
    if (args.opacity === undefined || args.opacity === null) {
      throw new ValidationError(
        'opacity is required (a number between 0.0 and 1.0, or "default")',
        'opacity',
      );
    }

    const opacityStr = String(args.opacity).trim();
    if (opacityStr.length === 0) {
      throw new ValidationError(
        'opacity cannot be empty',
        'opacity',
      );
    }

    // Validate opacity is a valid number in [0, 1] or the literal "default"
    if (opacityStr !== 'default') {
      const opacityNum = Number(opacityStr);
      if (isNaN(opacityNum)) {
        throw new ValidationError(
          `Invalid opacity "${opacityStr}". Must be a number between 0.0 and 1.0, or "default"`,
          'opacity',
        );
      }
      if (opacityNum < 0 || opacityNum > 1) {
        throw new ValidationError(
          `Opacity must be between 0.0 and 1.0, got ${opacityNum}`,
          'opacity',
        );
      }
    }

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
          `Invalid match-tab expression: ${matchTabResult.errors.join('; ')}`,
          'match_tab',
        );
      }
      cliArgs.push(...buildMatchArgs(matchTabResult.sanitized, '--match-tab'));
    }

    // Boolean flags
    if (args.all) {
      cliArgs.push('--all');
    }

    if (args.toggle) {
      cliArgs.push('--toggle');
    }

    // Positional: opacity value
    cliArgs.push(opacityStr);

    await execKitty('set-background-opacity', cliArgs);

    const description = opacityStr === 'default'
      ? 'Background opacity reset to default'
      : `Background opacity set to ${opacityStr}`;

    return {
      content: [{ type: 'text', text: description }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_disable_ligatures — control ligature rendering
  // ------------------------------------------------------------------

  /**
   * Control ligature rendering for specified windows/tabs.
   *
   * Wraps `kitten @ disable-ligatures [--match EXPR] [--match-tab EXPR]
   * [--all] STRATEGY`.
   *
   * STRATEGY is a positional argument — one of:
   * - "never"  — never disable ligatures (show them normally)
   * - "always" — always disable ligatures
   * - "cursor" — disable ligatures only under the cursor
   *
   * @param args.strategy   Ligature strategy: never, always, or cursor (required)
   * @param args.match      Window match expression (--match)
   * @param args.match_tab  Tab match expression (--match-tab)
   * @param args.all        Apply to all windows (--all / -a)
   */
  static async disableLigatures(args: Record<string, any>): Promise<ToolResponse> {
    // Validate strategy is provided
    if (!args.strategy || typeof args.strategy !== 'string') {
      throw new ValidationError(
        'strategy is required (one of: never, always, cursor)',
        'strategy',
      );
    }

    const strategy = args.strategy.trim().toLowerCase();
    if (!VALID_LIGATURE_STRATEGIES.has(strategy)) {
      throw new ValidationError(
        `Invalid strategy "${args.strategy}". Valid values: ${[...VALID_LIGATURE_STRATEGIES].join(', ')}`,
        'strategy',
      );
    }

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
          `Invalid match-tab expression: ${matchTabResult.errors.join('; ')}`,
          'match_tab',
        );
      }
      cliArgs.push(...buildMatchArgs(matchTabResult.sanitized, '--match-tab'));
    }

    // Boolean flags
    if (args.all) {
      cliArgs.push('--all');
    }

    // Positional: strategy
    cliArgs.push(strategy);

    await execKitty('disable-ligatures', cliArgs);

    return {
      content: [{ type: 'text', text: `Ligatures strategy set to "${strategy}"` }],
    };
  }
}

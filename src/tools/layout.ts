// Layout management tools for kitty terminal: goto-layout, last-used-layout,
// set-enabled-layouts.
// These control which window layout is active in a tab and which layouts are
// available for cycling.

import { execKitty, buildMatchArgs } from '../utils/command.js';
import { Validator } from '../utils/validator.js';
import { ToolResponse, ValidationError } from '../types/kitty.js';

/**
 * Valid kitty layout names.
 *
 * Derived from kitty/layout/interface.py `all_layouts` dict — the keys are
 * the `name` class attribute of each Layout subclass.
 */
const VALID_LAYOUTS = new Set([
  'fat',
  'grid',
  'horizontal',
  'splits',
  'stack',
  'tall',
  'vertical',
]);

/**
 * Validate a single layout name.
 *
 * Kitty allows layout names optionally followed by a colon and layout-specific
 * options (e.g. "tall:bias=70"). We validate just the base name portion.
 */
function validateLayoutName(layout: string): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  if (!layout || typeof layout !== 'string') {
    errors.push('Layout name is required and must be a string');
    return { valid: false, errors };
  }

  const trimmed = layout.trim();

  if (trimmed.length === 0) {
    errors.push('Layout name cannot be empty');
    return { valid: false, errors };
  }

  if (trimmed.length > 256) {
    errors.push('Layout name is too long (max 256 characters)');
    return { valid: false, errors };
  }

  // The special value "all" is accepted by set-enabled-layouts to mean
  // all available layouts.
  if (trimmed === 'all' || trimmed === '*') {
    return { valid: true, errors: [] };
  }

  // Extract the base name (before any colon-separated options)
  const baseName = trimmed.split(':')[0].toLowerCase();

  if (!VALID_LAYOUTS.has(baseName)) {
    errors.push(
      `Unknown layout "${baseName}". Valid layouts: ${[...VALID_LAYOUTS].sort().join(', ')}`,
    );
  }

  return { valid: errors.length === 0, errors };
}

export class LayoutTools {

  // ------------------------------------------------------------------
  //  kitty_goto_layout — switch to a specific layout
  // ------------------------------------------------------------------

  /**
   * Set the window layout in the specified tab.
   *
   * Wraps `kitten @ goto-layout [--match EXPR] LAYOUT`. If no match
   * expression is provided, the active tab's layout is changed.
   *
   * In case there are multiple layouts with the same name but different
   * options, specify the full layout definition or a unique prefix.
   *
   * @param args.layout  The layout name to switch to (required, positional)
   * @param args.match   Tab match expression (optional, defaults to active tab)
   */
  static async gotoLayout(args: Record<string, any>): Promise<ToolResponse> {
    const cliArgs: string[] = [];

    // Validate layout (required positional argument)
    if (args.layout === undefined || args.layout === null) {
      throw new ValidationError('layout is required', 'layout');
    }

    const layoutStr = String(args.layout).trim();
    const layoutResult = validateLayoutName(layoutStr);
    if (!layoutResult.valid) {
      throw new ValidationError(
        `Invalid layout: ${layoutResult.errors.join('; ')}`,
        'layout',
      );
    }

    // Validate and build --match (tab match)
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

    // Layout is a positional argument — must come last
    cliArgs.push(layoutStr);

    await execKitty('goto-layout', cliArgs);

    return {
      content: [{ type: 'text', text: `Switched to layout: ${layoutStr}` }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_last_used_layout — switch to the previously active layout
  // ------------------------------------------------------------------

  /**
   * Switch to the last used window layout in the specified tab.
   *
   * Wraps `kitten @ last-used-layout [--match EXPR] [--all] [--no-response]`.
   * If no match expression is provided, the active tab is toggled.
   *
   * @param args.match         Tab match expression (optional, defaults to active tab)
   * @param args.all           Change the layout in all tabs (boolean)
   * @param args.no_response   Don't wait for a response indicating success
   */
  static async lastUsedLayout(args: Record<string, any>): Promise<ToolResponse> {
    const cliArgs: string[] = [];

    // Validate and build --match (tab match)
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
    if (args.all) {
      cliArgs.push('--all');
    }

    if (args.no_response) {
      cliArgs.push('--no-response');
    }

    await execKitty('last-used-layout', cliArgs);

    const scope = args.all ? 'all tabs' : 'active tab';
    return {
      content: [{ type: 'text', text: `Switched to last used layout in ${scope}` }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_set_enabled_layouts — set which layouts are available
  // ------------------------------------------------------------------

  /**
   * Set the enabled layouts in the specified tab.
   *
   * Wraps `kitten @ set-enabled-layouts [--match EXPR] [--configured] LAYOUT ...`.
   * At least one layout name must be provided. If the current layout of the
   * tab is not included in the enabled layouts, the layout switches to the
   * first enabled layout.
   *
   * @param args.layouts     Array of layout names to enable (required, positional)
   * @param args.match       Tab match expression (optional, defaults to active tab)
   * @param args.configured  Also change the default configured value so new tabs
   *                         use these layouts (boolean)
   */
  static async setEnabledLayouts(args: Record<string, any>): Promise<ToolResponse> {
    const cliArgs: string[] = [];

    // Validate layouts (required positional arguments)
    if (!args.layouts) {
      throw new ValidationError('layouts is required', 'layouts');
    }

    // Accept either an array or a single string (split by comma or space)
    let layoutList: string[];
    if (Array.isArray(args.layouts)) {
      layoutList = args.layouts;
    } else if (typeof args.layouts === 'string') {
      // Split on commas and/or whitespace, like kitty's own parsing
      layoutList = args.layouts.split(/[,\s]+/).filter((s: string) => s.length > 0);
    } else {
      throw new ValidationError('layouts must be an array of strings or a comma-separated string', 'layouts');
    }

    if (layoutList.length === 0) {
      throw new ValidationError('At least one layout must be specified', 'layouts');
    }

    // Validate each layout name and expand "all"/"*" to all known layouts
    let validatedLayouts: string[] = [];
    for (let i = 0; i < layoutList.length; i++) {
      const name = String(layoutList[i]).trim();
      if (name.length === 0) continue;

      if (name === 'all' || name === '*') {
        validatedLayouts = [...VALID_LAYOUTS];
        break;
      }

      const result = validateLayoutName(name);
      if (!result.valid) {
        throw new ValidationError(
          `Invalid layout at index ${i}: ${result.errors.join('; ')}`,
          'layouts',
        );
      }
      validatedLayouts.push(name);
    }

    if (validatedLayouts.length === 0) {
      throw new ValidationError('At least one valid layout must be specified', 'layouts');
    }

    // Validate and build --match (tab match)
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
    if (args.configured) {
      cliArgs.push('--configured');
    }

    // Layouts are positional arguments — must come last
    cliArgs.push(...validatedLayouts);

    await execKitty('set-enabled-layouts', cliArgs);

    const layoutDisplay = validatedLayouts.join(', ');
    const configuredNote = args.configured ? ' (also set as configured default)' : '';
    return {
      content: [{ type: 'text', text: `Enabled layouts set to: ${layoutDisplay}${configuredNote}` }],
    };
  }
}

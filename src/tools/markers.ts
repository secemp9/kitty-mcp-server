// Marker tools for kitty terminal: create-marker and remove-marker.
// Creates or removes text-highlighting markers in kitty windows.

import { execKitty, buildMatchArgs } from '../utils/command.js';
import { Validator } from '../utils/validator.js';
import { ToolResponse, ValidationError } from '../types/kitty.js';

/**
 * Valid marker types accepted by kitty's `parse_marker_spec`.
 *
 *   text   — literal text match (auto-escaped to regex)
 *   itext  — case-insensitive literal text match
 *   regex  — regular expression match
 *   iregex — case-insensitive regex match
 *   function — a custom Python function name/expression
 */
const VALID_MARKER_TYPES = new Set(['text', 'itext', 'regex', 'iregex', 'function']);

/**
 * Validate a marker specification list.
 *
 * For text/itext/regex/iregex the spec is pairs: <color_group> <pattern>
 * where color_group is 1–3. Minimum 2 args (one pair).
 *
 * For function, at least one arg is required (the function body/name).
 */
function validateMarkerSpec(spec: string[]): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  if (!Array.isArray(spec) || spec.length < 2) {
    errors.push(
      'marker_spec requires at least 2 elements: a marker type and its arguments. ' +
        'Example: ["text", "1", "ERROR"] or ["regex", "1", "\\\\bWARN\\\\b"]',
    );
    return { valid: false, errors };
  }

  const markerType = spec[0];

  if (!VALID_MARKER_TYPES.has(markerType)) {
    errors.push(
      `Unknown marker type "${markerType}". ` +
        `Valid types: ${[...VALID_MARKER_TYPES].join(', ')}`,
    );
    return { valid: false, errors };
  }

  const parts = spec.slice(1);

  if (markerType === 'function') {
    // Function type just needs at least one argument (the function body)
    if (parts.length === 0) {
      errors.push('function marker type requires at least one argument (the function body)');
    }
  } else {
    // text, itext, regex, iregex: pairs of (color_group, pattern)
    if (parts.length === 0 || parts.length % 2 !== 0) {
      errors.push(
        `${markerType} marker requires pairs of arguments: <color_group> <pattern>. ` +
          `Got ${parts.length} argument(s) after the type — must be an even number.`,
      );
      return { valid: false, errors };
    }

    // Validate color groups (must be integers 1–3)
    for (let i = 0; i < parts.length; i += 2) {
      const groupStr = parts[i];
      const groupNum = Number(groupStr);
      if (!Number.isInteger(groupNum)) {
        errors.push(
          `Color group at position ${i + 1} must be an integer, got "${groupStr}"`,
        );
      } else if (groupNum < 1 || groupNum > 3) {
        errors.push(
          `Color group at position ${i + 1} must be 1, 2, or 3, got ${groupNum}`,
        );
      }

      // Check the pattern (next element) is non-empty
      const pattern = parts[i + 1];
      if (!pattern || pattern.length === 0) {
        errors.push(`Pattern at position ${i + 2} cannot be empty`);
      }
    }
  }

  // Length sanity check — each element
  for (let i = 0; i < spec.length; i++) {
    if (typeof spec[i] !== 'string') {
      errors.push(`marker_spec element at index ${i} must be a string`);
    } else if (spec[i].length > 1024) {
      errors.push(`marker_spec element at index ${i} is too long (max 1024 characters)`);
    }
  }

  return { valid: errors.length === 0, errors };
}

export class MarkerTools {

  // ------------------------------------------------------------------
  //  kitty_create_marker — highlight text matching a pattern
  // ------------------------------------------------------------------

  /**
   * Create a marker that highlights text in the specified kitty window.
   *
   * Wraps `kitten @ create-marker [--match EXPR] [--self] MARKER_SPEC...`.
   * If no match expression is provided, the active window is targeted.
   *
   * The marker specification is a list of strings whose first element is the
   * marker type and remaining elements are the type-specific arguments:
   *
   *   - text / itext (case-insensitive): pairs of <color_group> <literal_text>
   *       Example: ["text", "1", "ERROR", "2", "WARNING"]
   *
   *   - regex / iregex (case-insensitive): pairs of <color_group> <regex_pattern>
   *       Example: ["regex", "1", "\\bERROR\\b"]
   *
   *   - function: a custom Python function expression
   *       Example: ["function", "my_marker_func"]
   *
   * Color groups are integers from 1 to 3, each rendered in a different
   * highlight color as configured in kitty.conf (mark1_foreground, etc.).
   *
   * @param args.marker_spec  Array of strings defining the marker (required, positional)
   * @param args.match        Window match expression (optional, defaults to active window)
   * @param args.self         Target the window the command is run in (optional, boolean)
   */
  static async createMarker(args: Record<string, any>): Promise<ToolResponse> {
    const cliArgs: string[] = [];

    // Validate marker_spec (required)
    if (!args.marker_spec) {
      throw new ValidationError('marker_spec is required', 'marker_spec');
    }

    // Coerce to array if somehow a string is passed
    const spec: string[] = Array.isArray(args.marker_spec)
      ? args.marker_spec.map(String)
      : String(args.marker_spec).split(/\s+/);

    const specResult = validateMarkerSpec(spec);
    if (!specResult.valid) {
      throw new ValidationError(
        `Invalid marker_spec: ${specResult.errors.join('; ')}`,
        'marker_spec',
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

    // Boolean flag: --self
    if (args.self) {
      cliArgs.push('--self');
    }

    // Marker spec is positional — append all elements after flags
    cliArgs.push(...spec);

    await execKitty('create-marker', cliArgs);

    const markerType = spec[0];
    const markerDetail = spec.slice(1).join(' ');

    return {
      content: [{
        type: 'text',
        text: `Created ${markerType} marker: ${markerDetail}`,
      }],
    };
  }

  // ------------------------------------------------------------------
  //  kitty_remove_marker — remove the current marker from a window
  // ------------------------------------------------------------------

  /**
   * Remove the currently set marker (if any) from the specified kitty window.
   *
   * Wraps `kitten @ remove-marker [--match EXPR] [--self]`.
   * If no match expression is provided, the active window is targeted.
   *
   * @param args.match   Window match expression (optional, defaults to active window)
   * @param args.self    Target the window the command is run in (optional, boolean)
   */
  static async removeMarker(args: Record<string, any>): Promise<ToolResponse> {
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

    // Boolean flag: --self
    if (args.self) {
      cliArgs.push('--self');
    }

    await execKitty('remove-marker', cliArgs);

    return {
      content: [{ type: 'text', text: 'Removed marker from window' }],
    };
  }
}

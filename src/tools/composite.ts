// Composite tools that combine multiple kitty remote control commands into
// higher-level operations. These tools solve practical problems that require
// orchestrating several atomic kitty commands:
//
//   - kitty_dump_scrollback: Dump a window's full scrollback to a temp file
//     and read it back with pagination, bypassing MCP response size limits.
//
//   - kitty_get_tab_text: Get text content from ALL windows in a specific tab
//     in a single call, combining the results with window metadata headers.

import { execKitty, execKittyJson, buildMatchArgs } from '../utils/command.js';
import { Validator } from '../utils/validator.js';
import { ToolResponse, KittyOSWindow, ValidationError } from '../types/kitty.js';
import { readFile, unlink, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

/** Default number of lines per page when paginating scrollback dumps. */
const DEFAULT_DUMP_LIMIT = 5000;

/** Default maximum lines per window in getTabText. */
const DEFAULT_MAX_LINES_PER_WINDOW = 10_000;

/**
 * Valid extent values for get-text, duplicated from discovery.ts to avoid
 * coupling the two modules. Kept in sync with kitty/rc/get_text.py.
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

export class CompositeTools {

  // ------------------------------------------------------------------
  //  kitty_dump_scrollback — paginated scrollback dump via temp file
  // ------------------------------------------------------------------

  /**
   * Dump a window's full scrollback buffer to a temporary file and return
   * a paginated slice.
   *
   * This solves the problem of large scrollback buffers (hundreds of thousands
   * of lines) that cannot be returned in a single MCP response without
   * overwhelming the LLM context window.
   *
   * On the first call (no file_path), the tool:
   *   1. Calls `kitten @ get-text --extent all` to capture the entire scrollback
   *   2. Writes the raw output to a uniquely-named temp file
   *   3. Reads back the requested slice (offset + limit)
   *   4. Returns the slice along with metadata (total_lines, temp_file_path)
   *
   * On follow-up calls (file_path provided), the tool skips re-dumping and
   * reads directly from the existing temp file, enabling efficient pagination
   * through very large scrollback without re-fetching from kitty each time.
   *
   * @param args.match      Window match expression (optional — defaults to active window)
   * @param args.ansi       Include ANSI formatting codes (default: false)
   * @param args.extent     What text to capture (default: "all")
   * @param args.offset     Line offset to start reading from (default: 0, meaning start)
   * @param args.limit      Maximum lines to return per page (default: 5000)
   * @param args.file_path  Path to an existing temp file from a previous dump (for pagination)
   */
  static async dumpScrollback(args: Record<string, any>): Promise<ToolResponse> {
    const offset = typeof args.offset === 'number' && args.offset >= 0
      ? Math.floor(args.offset)
      : 0;
    const limit = typeof args.limit === 'number' && args.limit > 0
      ? Math.floor(args.limit)
      : DEFAULT_DUMP_LIMIT;

    let tempFilePath: string;
    let allLines: string[];

    if (args.file_path && typeof args.file_path === 'string') {
      // ----------------------------------------------------------
      //  Follow-up pagination: read from existing temp file
      // ----------------------------------------------------------
      tempFilePath = args.file_path;

      // Security: only allow files in the OS temp directory that match our
      // naming convention. This prevents arbitrary file reads.
      const expectedPrefix = join(tmpdir(), 'kitty-scrollback-');
      if (!tempFilePath.startsWith(expectedPrefix)) {
        throw new ValidationError(
          'file_path must be a kitty-scrollback temp file in the system temp directory',
          'file_path',
        );
      }

      // Guard against path traversal
      if (tempFilePath.includes('..')) {
        throw new ValidationError(
          'file_path must not contain path traversal sequences',
          'file_path',
        );
      }

      let fileContent: string;
      try {
        fileContent = await readFile(tempFilePath, 'utf-8');
      } catch (err) {
        throw new ValidationError(
          `Cannot read temp file (it may have been cleaned up): ${err instanceof Error ? err.message : String(err)}`,
          'file_path',
        );
      }

      allLines = fileContent.split('\n');

    } else {
      // ----------------------------------------------------------
      //  First call: dump scrollback from kitty to a temp file
      // ----------------------------------------------------------

      // Validate match expression
      const cliArgs: string[] = [];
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

      // Validate and set extent (default: "all" — the whole point of this tool)
      const extent: string = args.extent || 'all';
      if (!VALID_EXTENTS.has(extent)) {
        throw new ValidationError(
          `Invalid extent "${extent}". Valid values: ${[...VALID_EXTENTS].join(', ')}`,
          'extent',
        );
      }
      cliArgs.push('--extent', extent);

      // ANSI flag
      if (args.ansi) {
        cliArgs.push('--ansi');
      }

      // Execute get-text to capture the full scrollback.
      // Use a generous timeout — very large scrollback buffers can take time.
      const result = await execKitty('get-text', cliArgs, { timeout: 60_000 });
      const rawText = result.stdout;

      if (!rawText) {
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              total_lines: 0,
              offset: 0,
              limit,
              has_more: false,
              temp_file_path: null,
              text: '',
            }, null, 2),
          }],
        };
      }

      // Write to a uniquely-named temp file
      const uniqueId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      tempFilePath = join(tmpdir(), `kitty-scrollback-${uniqueId}.txt`);
      await writeFile(tempFilePath, rawText, 'utf-8');

      allLines = rawText.split('\n');
    }

    // ----------------------------------------------------------
    //  Paginate: extract the requested slice
    // ----------------------------------------------------------
    const totalLines = allLines.length;
    const clampedOffset = Math.min(offset, totalLines);
    const slice = allLines.slice(clampedOffset, clampedOffset + limit);
    const hasMore = clampedOffset + limit < totalLines;

    const response = {
      total_lines: totalLines,
      offset: clampedOffset,
      limit,
      lines_returned: slice.length,
      has_more: hasMore,
      temp_file_path: tempFilePath,
      text: slice.join('\n'),
    };

    return {
      content: [{ type: 'text', text: JSON.stringify(response, null, 2) }],
    };
  }

  /**
   * Clean up a temp file created by dumpScrollback.
   *
   * Called internally or can be exposed as a tool parameter. Silently ignores
   * files that have already been deleted.
   */
  static async cleanupTempFile(filePath: string): Promise<void> {
    const expectedPrefix = join(tmpdir(), 'kitty-scrollback-');
    if (!filePath.startsWith(expectedPrefix) || filePath.includes('..')) {
      return; // Refuse to delete anything outside our naming convention
    }
    try {
      await unlink(filePath);
    } catch {
      // File may already be gone — that is fine
    }
  }

  // ------------------------------------------------------------------
  //  kitty_get_tab_text — text from all windows in a tab
  // ------------------------------------------------------------------

  /**
   * Get text content from ALL windows in a specific tab in a single call.
   *
   * This is a composite operation that:
   *   1. Calls `kitten @ ls` to discover the full window tree
   *   2. Finds the tab matching the provided match expression
   *   3. Calls `kitten @ get-text --match id:<N>` for each window in that tab
   *   4. Combines the results into a single response with per-window headers
   *
   * This avoids the caller needing to make N+1 tool calls (one ls + N get-text)
   * and provides a convenient overview of an entire tab's content — useful for
   * understanding what is happening across split panes, monitoring processes, etc.
   *
   * @param args.match                Tab match expression (e.g. "index:0", "title:work").
   *                                  Matches against the tab — not a window. If omitted,
   *                                  the active tab is used.
   * @param args.extent               Extent for get-text (default: "screen")
   * @param args.ansi                 Include ANSI codes in the text (default: false)
   * @param args.max_lines_per_window Maximum lines to return per window (default: 10000).
   *                                  When exceeded, the oldest lines are truncated.
   */
  static async getTabText(args: Record<string, any>): Promise<ToolResponse> {

    // Validate extent
    const extent: string = args.extent || 'screen';
    if (!VALID_EXTENTS.has(extent)) {
      throw new ValidationError(
        `Invalid extent "${extent}". Valid values: ${[...VALID_EXTENTS].join(', ')}`,
        'extent',
      );
    }

    const includeAnsi = !!args.ansi;
    const maxLinesPerWindow = typeof args.max_lines_per_window === 'number' && args.max_lines_per_window > 0
      ? Math.floor(args.max_lines_per_window)
      : DEFAULT_MAX_LINES_PER_WINDOW;

    // ----------------------------------------------------------
    //  Step 1: Get the full window tree via ls
    // ----------------------------------------------------------
    const osWindows = await execKittyJson<KittyOSWindow[]>('ls');

    // ----------------------------------------------------------
    //  Step 2: Find the matching tab
    // ----------------------------------------------------------
    let matchedTab: KittyOSWindow['tabs'][number] | null = null;
    let matchedOsWindowId: number | null = null;

    if (args.match) {
      // Validate the match expression
      const matchResult = Validator.validateMatchExpression(args.match, 'tab');
      if (!matchResult.valid) {
        throw new ValidationError(
          `Invalid match expression: ${matchResult.errors.join('; ')}`,
          'match',
        );
      }

      const matchExpr = matchResult.sanitized!;

      // Parse common tab match patterns to find the tab in our ls data.
      // Kitty tab match syntax supports: id:<N>, index:<N>, title:<pattern>,
      // recent:<N>, and state:<state>.
      matchedTab = CompositeTools.findTab(osWindows, matchExpr);

      if (matchedTab) {
        // Find which OS window it belongs to
        for (const osw of osWindows) {
          if (osw.tabs.some(t => t.id === matchedTab!.id)) {
            matchedOsWindowId = osw.id;
            break;
          }
        }
      }
    } else {
      // No match expression: use the active (focused) tab
      for (const osw of osWindows) {
        for (const tab of osw.tabs) {
          if (tab.is_active && (osw.is_focused || osw.is_active)) {
            matchedTab = tab;
            matchedOsWindowId = osw.id;
            break;
          }
        }
        if (matchedTab) break;
      }

      // Fallback: if no focused OS window, take the first active tab anywhere
      if (!matchedTab) {
        for (const osw of osWindows) {
          for (const tab of osw.tabs) {
            if (tab.is_active) {
              matchedTab = tab;
              matchedOsWindowId = osw.id;
              break;
            }
          }
          if (matchedTab) break;
        }
      }
    }

    if (!matchedTab) {
      throw new ValidationError(
        args.match
          ? `No tab found matching "${args.match}"`
          : 'No active tab found',
        'match',
      );
    }

    // ----------------------------------------------------------
    //  Step 3: Get text from each window in the tab
    // ----------------------------------------------------------
    const windowResults: Array<{
      id: number;
      title: string;
      cwd: string;
      is_active: boolean;
      is_focused: boolean;
      pid: number | null;
      cmdline: string[];
      lines: number;
      columns: number;
      text: string;
      truncated: boolean;
      total_lines: number;
    }> = [];

    for (const win of matchedTab.windows) {
      const getTextArgs: string[] = [
        '--match', `id:${win.id}`,
        '--extent', extent,
      ];
      if (includeAnsi) {
        getTextArgs.push('--ansi');
      }

      let rawText: string;
      try {
        const result = await execKitty('get-text', getTextArgs, { timeout: 30_000 });
        rawText = result.stdout;
      } catch (err) {
        // If get-text fails for one window (e.g., it was closed between ls and
        // get-text), include an error message rather than failing the whole call.
        rawText = `[Error retrieving text: ${err instanceof Error ? err.message : String(err)}]`;
      }

      // Apply per-window line truncation
      let truncated = false;
      let totalLines = 0;
      if (rawText) {
        const lines = rawText.split('\n');
        totalLines = lines.length;
        if (totalLines > maxLinesPerWindow) {
          // Keep the most recent lines (truncate from the top)
          rawText = lines.slice(totalLines - maxLinesPerWindow).join('\n');
          truncated = true;
        }
      }

      windowResults.push({
        id: win.id,
        title: win.title,
        cwd: win.cwd,
        is_active: win.is_active,
        is_focused: win.is_focused,
        pid: win.pid,
        cmdline: win.cmdline,
        lines: win.lines,
        columns: win.columns,
        text: rawText || '',
        truncated,
        total_lines: totalLines,
      });
    }

    // ----------------------------------------------------------
    //  Step 4: Build combined output
    // ----------------------------------------------------------
    const headerParts = [
      `Tab ID: ${matchedTab.id}`,
      `Title: "${matchedTab.title}"`,
      `Layout: ${matchedTab.layout}`,
      `Windows: ${matchedTab.windows.length}`,
      `OS Window ID: ${matchedOsWindowId}`,
      `Extent: ${extent}`,
    ];
    const header = `[kitty_get_tab_text] ${headerParts.join(' | ')}`;

    const sections: string[] = [header, ''];

    for (const wr of windowResults) {
      const windowHeader = [
        `=== Window ID: ${wr.id}`,
        `Title: "${wr.title}"`,
        `CWD: ${wr.cwd}`,
        `PID: ${wr.pid ?? 'N/A'}`,
        `Size: ${wr.columns}x${wr.lines}`,
        `Active: ${wr.is_active}`,
        `Focused: ${wr.is_focused}`,
        `CMD: ${wr.cmdline.join(' ')}`,
      ].join(' | ') + ' ===';

      sections.push(windowHeader);

      if (wr.truncated) {
        sections.push(`[truncated: showing last ${maxLinesPerWindow} of ${wr.total_lines} lines]`);
      }

      sections.push(wr.text);
      sections.push(''); // Blank line between windows
    }

    const combinedText = sections.join('\n');

    return {
      content: [{ type: 'text', text: combinedText }],
    };
  }

  // ------------------------------------------------------------------
  //  Private helpers
  // ------------------------------------------------------------------

  /**
   * Find a tab in the ls output matching a kitty tab match expression.
   *
   * Supports the common match patterns:
   *   - id:<N>       — match by tab ID
   *   - index:<N>    — match by tab index within its OS window
   *   - title:<pat>  — match by tab title (substring match)
   *   - recent:<N>   — match by recency (0 = active, 1 = previous, etc.)
   *   - state:<s>    — match by tab state (active, focused, etc.)
   *
   * For expressions not matching these patterns, falls back to a title
   * substring search (kitty's default field is title).
   */
  private static findTab(
    osWindows: KittyOSWindow[],
    matchExpr: string,
  ): KittyOSWindow['tabs'][number] | null {

    // id:<N>
    const idMatch = matchExpr.match(/^id:(\d+)$/);
    if (idMatch) {
      const targetId = parseInt(idMatch[1], 10);
      for (const osw of osWindows) {
        for (const tab of osw.tabs) {
          if (tab.id === targetId) {
            return tab;
          }
        }
      }
      return null;
    }

    // index:<N>
    const indexMatch = matchExpr.match(/^index:(\d+)$/);
    if (indexMatch) {
      const targetIndex = parseInt(indexMatch[1], 10);
      for (const osw of osWindows) {
        if (targetIndex < osw.tabs.length) {
          return osw.tabs[targetIndex];
        }
      }
      return null;
    }

    // title:<pattern> — substring match
    const titleMatch = matchExpr.match(/^title:(.+)$/);
    if (titleMatch) {
      const pattern = titleMatch[1];
      for (const osw of osWindows) {
        for (const tab of osw.tabs) {
          if (tab.title.includes(pattern)) {
            return tab;
          }
        }
      }
      return null;
    }

    // recent:<N> — 0 = active, 1 = previously active, etc.
    const recentMatch = matchExpr.match(/^recent:(\d+)$/);
    if (recentMatch) {
      const targetRecent = parseInt(recentMatch[1], 10);
      if (targetRecent === 0) {
        // Return the active tab
        for (const osw of osWindows) {
          for (const tab of osw.tabs) {
            if (tab.is_active && (osw.is_focused || osw.is_active)) {
              return tab;
            }
          }
        }
      }
      // For recent > 0, use active_tab_history from OS windows
      if (targetRecent > 0) {
        for (const osw of osWindows) {
          if (osw.is_focused || osw.is_active) {
            const historyIndex = targetRecent - 1;
            if (historyIndex < osw.active_tab_history.length) {
              const tabId = osw.active_tab_history[historyIndex];
              for (const tab of osw.tabs) {
                if (tab.id === tabId) {
                  return tab;
                }
              }
            }
          }
        }
      }
      return null;
    }

    // state:<state>
    const stateMatch = matchExpr.match(/^state:(.+)$/);
    if (stateMatch) {
      const state = stateMatch[1].toLowerCase();
      for (const osw of osWindows) {
        for (const tab of osw.tabs) {
          if (state === 'active' && tab.is_active) return tab;
          if (state === 'focused' && tab.is_focused) return tab;
        }
      }
      return null;
    }

    // Fallback: treat the whole expression as a title substring search
    // (kitty's default match field is title)
    for (const osw of osWindows) {
      for (const tab of osw.tabs) {
        if (tab.title.includes(matchExpr)) {
          return tab;
        }
      }
    }

    return null;
  }
}

#!/usr/bin/env node

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';

// Import our tool modules
import { DiscoveryTools } from './tools/discovery.js';
import { WindowTools } from './tools/windows.js';
import { TabTools } from './tools/tabs.js';
import { TextTools } from './tools/text.js';
import { ScrollTools } from './tools/scroll.js';
import { AppearanceTools } from './tools/appearance.js';
import { LayoutTools } from './tools/layout.js';
import { MarkerTools } from './tools/markers.js';
import { SystemTools } from './tools/system.js';
import { CompositeTools } from './tools/composite.js';

// Import utilities
import { Validator } from './utils/validator.js';
import { cache } from './utils/cache.js';
import { KittyError, ValidationError, SecurityError } from './types/kitty.js';

class KittyMCPServer {
  private server: Server;

  constructor() {
    this.server = new Server(
      {
        name: 'kitty-mcp-server',
        version: '1.0.0',
      },
      {
        capabilities: {
          tools: {},
        },
      }
    );

    this.setupToolHandlers();
    this.setupErrorHandling();
  }

  private setupErrorHandling(): void {
    this.server.onerror = (error) => console.error('[MCP Error]', error);
    process.on('SIGINT', async () => {
      await this.server.close();
      process.exit(0);
    });
    process.on('uncaughtException', (error) => {
      console.error('[Uncaught Exception]', error);
      process.exit(1);
    });
    process.on('unhandledRejection', (reason) => {
      console.error('[Unhandled Rejection]', reason);
      process.exit(1);
    });
  }

  private setupToolHandlers(): void {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        // ================================================================
        //  Discovery Tools (read-only inspection)
        // ================================================================
        {
          name: 'kitty_ls',
          description:
            'List all kitty OS windows, tabs, and windows as a JSON tree. ' +
            'Returns the full hierarchy: OS-window[] -> tab[] -> window[], ' +
            'including window IDs, titles, PIDs, cwds, foreground processes, ' +
            'and layout info. Use --match / --match-tab to filter. Results ' +
            'are cached for 3 seconds.' +
            ' Always call this first to discover window IDs — all other kitty tools reference windows by their numeric ID from this output. The returned JSON tree shows the full hierarchy: OS windows > tabs > windows, with each window\'s id, title, pid, cwd, and command.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              match: {
                type: 'string',
                description:
                  'Window match expression to filter windows (e.g., "id:42", "title:vim"). ' +
                  'Uses kitty match syntax. Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. ' +
                  'Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
              match_tab: {
                type: 'string',
                description:
                  'Tab match expression to filter tabs (e.g. "index:0", "title:work").',
              },
              all_env_vars: {
                type: 'boolean',
                description:
                  'If true, include all environment variables for each window, ' +
                  'not just those that differ from the kitty process.',
              },
              self: {
                type: 'boolean',
                description:
                  'If true, only return information about the window this command runs in.',
              },
            },
          },
        },
        {
          name: 'kitty_get_text',
          description:
            'Retrieve text content from a kitty window. Supports multiple ' +
            'extent modes: "screen" (visible content), "all" (screen + scrollback), ' +
            '"selection" (selected text), "last_cmd_output" (output of most recent ' +
            'command), and more. When extent is "all", output is truncated to ' +
            'max_lines (keeping most recent lines) to prevent overwhelming context.' +
            ' When a TUI app (zellij, tmux, vim, htop) is running in the window,' +
            ' extent=all returns only the current rendered frame — the TUI manages' +
            ' its own scrollback internally. Use the TUI\'s own tools to access its scrollback.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              match: {
                type: 'string',
                description: 'Window match expression (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
              extent: {
                type: 'string',
                enum: [
                  'screen',
                  'all',
                  'selection',
                  'first_cmd_output_on_screen',
                  'last_cmd_output',
                  'last_visited_cmd_output',
                  'last_non_empty_output',
                  'alternate',
                  'alternate_scrollback',
                ],
                description:
                  'What text to retrieve. Default: "screen" (visible content). ' +
                  '"all" includes full scrollback. "last_cmd_output" gets output ' +
                  'of the most recent shell command (requires shell integration).',
              },
              ansi: {
                type: 'boolean',
                description: 'Include ANSI formatting/color codes in the output.',
              },
              self: {
                type: 'boolean',
                description: 'Get text from the window this command runs in.',
              },
              add_cursor: {
                type: 'boolean',
                description: 'Add cursor position and style as ANSI codes.',
              },
              add_wrap_markers: {
                type: 'boolean',
                description: 'Add carriage returns at line-wrap positions.',
              },
              clear_selection: {
                type: 'boolean',
                description: 'Clear the selection after retrieving it.',
              },
              max_lines: {
                type: 'number',
                description:
                  'Maximum lines to return. When exceeded, oldest lines are ' +
                  'truncated. Default: 50000.',
              },
            },
          },
        },
        {
          name: 'kitty_get_colors',
          description:
            'Get terminal color definitions for a kitty window. Returns color ' +
            'names and hex values in kitty.conf format (e.g. "background #1e1e2e"). ' +
            'Use --configured to get the original kitty.conf colors instead of ' +
            'any runtime overrides. Results are cached for 10 seconds.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              match: {
                type: 'string',
                description: 'Window match expression (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
              configured: {
                type: 'boolean',
                description:
                  'If true, return the originally configured colors from kitty.conf ' +
                  'instead of the current (possibly overridden) colors.',
              },
            },
          },
        },
        {
          name: 'kitty_select_window',
          description:
            'Visually select a window in a kitty tab. Kitty overlays letter/number ' +
            'labels on each window and waits for user input. Returns the selected ' +
            "window's ID. This is an interactive command with a 60-second timeout.",
          inputSchema: {
            type: 'object' as const,
            properties: {
              match: {
                type: 'string',
                description:
                  'Tab match expression to select which tab to show windows from.',
              },
              title: {
                type: 'string',
                description: 'Description text shown to the user during selection.',
              },
              exclude_active: {
                type: 'boolean',
                description: 'Exclude the currently active window from selection choices.',
              },
              reactivate_prev_tab: {
                type: 'boolean',
                description: 'Reactivate the previously active tab after selection.',
              },
              self: {
                type: 'boolean',
                description: 'Select from the tab containing this command window.',
              },
            },
          },
        },

        // ================================================================
        //  Window Management Tools (mutating)
        // ================================================================
        {
          name: 'kitty_launch',
          description:
            'Launch a new process in a kitty window, tab, or OS window. This is the ' +
            'primary window creation tool. Returns the ID of the newly created window. ' +
            'If no command is specified, the default shell is launched. Supports many ' +
            'launch options including window type, location, environment, and stdin source. ' +
            'Note: tab_title sets the TAB title, but the new window inside will have its own title ' +
            '(set by the running program, e.g. the shell). To target the window later, use its ' +
            'numeric ID from kitty_ls, not match title:.' +
            ' Workflow tip: use type=tab to create isolated environments for different tasks. The returned window ID is how you target this window in subsequent calls (kitty_send_text, kitty_get_text, etc.).',
          inputSchema: {
            type: 'object' as const,
            properties: {
              type: {
                type: 'string',
                enum: [
                  'window', 'tab', 'os-window', 'os-panel', 'overlay',
                  'overlay-main', 'background', 'clipboard', 'primary',
                ],
                description:
                  'Where to launch: window (in current tab), tab (new tab), ' +
                  'os-window (new OS window), overlay (over current window), etc. ' +
                  'Default: window.',
              },
              location: {
                type: 'string',
                enum: [
                  'first', 'after', 'before', 'neighbor', 'last',
                  'vsplit', 'hsplit', 'split', 'default',
                ],
                description:
                  'Where in the tab to place the new window. "vsplit"/"hsplit" ' +
                  'create vertical/horizontal splits. Default: default.',
              },
              cwd: {
                type: 'string',
                description:
                  'Working directory. Special values: "current", "oldest", ' +
                  '"last_reported", "root".',
              },
              window_title: {
                type: 'string',
                description: 'Title for the new window.',
              },
              tab_title: {
                type: 'string',
                description: 'Title for the new tab (if launching in a new tab).',
              },
              env: {
                type: 'array',
                items: { type: 'string' },
                description:
                  'Environment variables as "NAME=VALUE" strings. ' +
                  'Example: ["TERM=xterm-256color", "DEBUG=1"].',
              },
              var: {
                type: 'array',
                items: { type: 'string' },
                description:
                  'User variables as "NAME=VALUE" strings, accessible via ' +
                  'kitty match expressions.',
              },
              keep_focus: {
                type: 'boolean',
                description: 'Keep focus on the current window instead of switching.',
              },
              hold: {
                type: 'boolean',
                description: 'Keep window open after the command exits.',
              },
              copy_colors: {
                type: 'boolean',
                description: 'Copy colors from the source window.',
              },
              copy_cmdline: {
                type: 'boolean',
                description: 'Copy command line from the source window.',
              },
              copy_env: {
                type: 'boolean',
                description: 'Copy environment from the source window.',
              },
              match: {
                type: 'string',
                description: 'Tab match expression — which tab to create the window in.',
              },
              self: {
                type: 'boolean',
                description: 'Use the tab of the window this command runs in.',
              },
              allow_remote_control: {
                type: 'boolean',
                description: 'Allow remote control from the new window.',
              },
              stdin_source: {
                type: 'string',
                enum: [
                  'none', '@selection', '@screen', '@screen_scrollback',
                  '@alternate', '@alternate_scrollback',
                  '@first_cmd_output_on_screen', '@last_cmd_output',
                  '@last_visited_cmd_output',
                ],
                description: 'Where to get stdin for the launched process.',
              },
              command_args: {
                type: 'array',
                items: { type: 'string' },
                description:
                  'The command and its arguments to run. ' +
                  'Example: ["python3", "-m", "http.server", "8080"]. ' +
                  'If omitted, the default shell is launched.',
              },
            },
          },
        },
        {
          name: 'kitty_close_window',
          description:
            'Close the specified kitty windows. If no match expression is ' +
            'provided, the active window is closed.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              match: {
                type: 'string',
                description: 'Window match expression for windows to close (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
              self: {
                type: 'boolean',
                description: 'Close the window this command runs in instead of the active window.',
              },
              ignore_no_match: {
                type: 'boolean',
                description: 'Do not return an error if no windows match the expression.',
              },
            },
          },
        },
        {
          name: 'kitty_focus_window',
          description:
            'Focus the specified kitty window, bringing it to the foreground. ' +
            'If no match expression is provided, the command window is focused.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              match: {
                type: 'string',
                description: 'Window match expression for the window to focus (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
              no_response: {
                type: 'boolean',
                description: "Don't wait for a response from kitty.",
              },
            },
          },
        },
        {
          name: 'kitty_resize_window',
          description:
            'Resize the specified kitty window within its current layout. ' +
            'Not all layouts support resizing in all directions. Use axis ' +
            '"reset" to restore default sizes.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              match: {
                type: 'string',
                description: 'Window match expression (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
              self: {
                type: 'boolean',
                description: 'Resize the window this command runs in.',
              },
              increment: {
                type: 'integer',
                description:
                  'Number of cells to change size by. Can be negative. Default: 2.',
              },
              axis: {
                type: 'string',
                enum: ['horizontal', 'vertical', 'reset'],
                description:
                  'Axis to resize along. "reset" restores the default size. ' +
                  'Default: horizontal.',
              },
            },
          },
        },
        {
          name: 'kitty_detach_window',
          description:
            'Detach windows and move them to a different tab or a new OS window. ' +
            'By default, detached windows are moved to a new OS window. Use ' +
            'target_tab to specify a destination tab, or "new" to create a new tab.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              match: {
                type: 'string',
                description: 'Window match expression for windows to detach (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
              target_tab: {
                type: 'string',
                description:
                  'Tab match expression for the destination, or "new" to create ' +
                  'a new tab. If omitted, a new OS window is created.',
              },
              self: {
                type: 'boolean',
                description: 'Detach the window this command runs in.',
              },
              stay_in_tab: {
                type: 'boolean',
                description: 'Keep focus in the current tab after moving windows.',
              },
            },
          },
        },
        {
          name: 'kitty_set_window_title',
          description:
            'Set the title for the specified kitty windows. By default the ' +
            'title is permanent (programs cannot change it). Use temporary ' +
            'to allow programs to change it. Omit title to reset to the ' +
            'child-process-controlled title.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              title: {
                type: 'string',
                description:
                  'The new title. Omit or leave empty to reset to the ' +
                  'child-process-controlled title.',
              },
              match: {
                type: 'string',
                description: 'Window match expression (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
              temporary: {
                type: 'boolean',
                description: 'Allow programs to change the title afterwards.',
              },
            },
          },
        },

        // ================================================================
        //  Tab Management Tools
        // ================================================================
        {
          name: 'kitty_close_tab',
          description:
            'Close the specified kitty tabs. If no match expression is ' +
            'provided, the active tab is closed.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              match: {
                type: 'string',
                description: 'Tab match expression for tabs to close.',
              },
              self: {
                type: 'boolean',
                description: 'Close the tab this command runs in.',
              },
              ignore_no_match: {
                type: 'boolean',
                description: 'Do not return an error if no tabs match.',
              },
            },
          },
        },
        {
          name: 'kitty_focus_tab',
          description:
            'Focus the specified kitty tab. The active window in that ' +
            'tab will be focused.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              match: {
                type: 'string',
                description: 'Tab match expression for the tab to focus.',
              },
              no_response: {
                type: 'boolean',
                description: "Don't wait for a response from kitty.",
              },
            },
          },
        },
        {
          name: 'kitty_set_tab_title',
          description:
            'Set the title for the specified kitty tabs. If no title is ' +
            'provided, resets to the active-window-controlled title.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              title: {
                type: 'string',
                description: 'The new title for the tab.',
              },
              match: {
                type: 'string',
                description: 'Tab match expression.',
              },
            },
            required: ['title'],
          },
        },
        {
          name: 'kitty_set_tab_color',
          description:
            'Change the foreground/background colors of a tab in the tab bar. ' +
            'Colors can be color names (e.g. "red"), hex values (e.g. "#1e1e2e"), ' +
            'or "none" to revert to the default.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              colors: {
                type: 'object',
                properties: {
                  active_fg: { type: 'string', description: 'Active tab foreground color.' },
                  active_bg: { type: 'string', description: 'Active tab background color.' },
                  inactive_fg: { type: 'string', description: 'Inactive tab foreground color.' },
                  inactive_bg: { type: 'string', description: 'Inactive tab background color.' },
                },
                description:
                  'Object mapping color names to values. At least one key required. ' +
                  'Example: { "active_bg": "#1e1e2e", "inactive_fg": "gray" }.',
              },
              match: {
                type: 'string',
                description: 'Tab match expression.',
              },
              self: {
                type: 'boolean',
                description: 'Set colors for the tab this command runs in.',
              },
            },
            required: ['colors'],
          },
        },
        {
          name: 'kitty_detach_tab',
          description:
            'Detach tabs and move them to a different or new OS window. ' +
            'By default, detached tabs are moved to a new OS window. Use ' +
            'target_tab to specify a destination OS window.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              match: {
                type: 'string',
                description: 'Tab match expression for the tab(s) to detach.',
              },
              target_tab: {
                type: 'string',
                description:
                  'Tab match expression identifying the destination OS window. ' +
                  'The detached tab is moved to the OS window containing the matched tab.',
              },
              self: {
                type: 'boolean',
                description: 'Detach the tab this command runs in.',
              },
            },
          },
        },

        // ================================================================
        //  Text / Input Tools
        // ================================================================
        {
          name: 'kitty_send_text',
          description:
            'Send arbitrary text to specified kitty windows. The text follows ' +
            'Python escaping rules on the kitty side (e.g. \\e for ESC, \\n for ' +
            'newline). Use from_file to send file contents. Use bracketed_paste ' +
            'to control paste mode behavior.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              text: {
                type: 'string',
                description:
                  'The text to send. Required unless from_file is provided. ' +
                  'Supports kitty escape sequences (\\e, \\n, etc.).',
              },
              match: {
                type: 'string',
                description: 'Window match expression (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
              match_tab: {
                type: 'string',
                description: 'Tab match expression.',
              },
              all: {
                type: 'boolean',
                description: 'Send to all windows.',
              },
              exclude_active: {
                type: 'boolean',
                description: 'Exclude the active window.',
              },
              bracketed_paste: {
                type: 'string',
                enum: ['disable', 'auto', 'enable'],
                description:
                  'Bracketed paste mode. "auto" lets kitty decide based on ' +
                  'the running program. Default: not set (kitty decides).',
              },
              from_file: {
                type: 'string',
                description:
                  'Path to a file whose contents to send. Contents are sent ' +
                  'as-is (no escape interpretation).',
              },
              session_id: {
                type: 'string',
                description: 'Session ID for broadcast sessions.',
              },
            },
          },
        },
        {
          name: 'kitty_send_key',
          description:
            'Send key presses to specified kitty windows. Keys are kitty key ' +
            'names like "ctrl+a", "enter", "shift+f1", "alt+left". All keys ' +
            'are sent as press events then release events in reverse order.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              keys: {
                type: 'array',
                items: { type: 'string' },
                description:
                  'Key names to send. Example: ["ctrl+a", "enter", "alt+f1"]. Required.',
              },
              match: {
                type: 'string',
                description: 'Window match expression (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
              match_tab: {
                type: 'string',
                description: 'Tab match expression.',
              },
              all: {
                type: 'boolean',
                description: 'Send to all windows.',
              },
              exclude_active: {
                type: 'boolean',
                description: 'Exclude the active window.',
              },
            },
            required: ['keys'],
          },
        },

        // ================================================================
        //  Scroll Tool
        // ================================================================
        {
          name: 'kitty_scroll',
          description:
            'Scroll the content of a kitty window. Supports scrolling by lines, ' +
            'pages, to start/end, to prompts (with shell integration), and unscrolling. ' +
            'Examples: "5" (5 lines down), "2p-" (2 pages up), "start", "end", ' +
            '"1r" (next prompt), "1r-" (previous prompt), "0.5p" (half page down).',
          inputSchema: {
            type: 'object' as const,
            properties: {
              amount: {
                type: 'string',
                description:
                  'Scroll amount. "start"/"end" to jump to edges. Number with ' +
                  'optional unit (l=lines, p=pages, u=unscroll, r=prompt) and ' +
                  'direction (+down, -up). Examples: "5", "2p-", "1r-", "0.5p".',
              },
              match: {
                type: 'string',
                description: 'Window match expression (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
            },
            required: ['amount'],
          },
        },

        // ================================================================
        //  Appearance Tools
        // ================================================================
        {
          name: 'kitty_set_colors',
          description:
            'Set terminal colors for specified windows/tabs. Colors are specified ' +
            'as "key=value" strings (e.g. "foreground=red", "background=#1e1e2e") ' +
            'or a path to a .conf file. Use reset to restore all colors to startup values.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              colors: {
                type: 'array',
                items: { type: 'string' },
                description:
                  'Array of color specs ("key=value") or a single .conf file path. ' +
                  'Example: ["foreground=#cccccc", "background=#1e1e2e"]. ' +
                  'Required unless reset is true.',
              },
              match: {
                type: 'string',
                description: 'Window match expression (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
              match_tab: {
                type: 'string',
                description: 'Tab match expression.',
              },
              all: {
                type: 'boolean',
                description: 'Apply to all windows.',
              },
              configured: {
                type: 'boolean',
                description: 'Also change the configured (persistent) colors.',
              },
              reset: {
                type: 'boolean',
                description:
                  'Reset all colors to startup values. When true, color specs are ignored.',
              },
            },
          },
        },
        {
          name: 'kitty_set_font_size',
          description:
            'Set the font size in the active OS window. All sub-windows in the ' +
            'same OS window share the same font size. Use "+N"/"-N" for relative ' +
            'changes, a number for absolute size, or "0" to reset to default.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              size: {
                type: 'string',
                description:
                  'Font size: a number in points (e.g. "14"), "+N" to increase, ' +
                  '"-N" to decrease, or "0" to reset. Required.',
              },
              all: {
                type: 'boolean',
                description: 'Apply to all OS windows.',
              },
            },
            required: ['size'],
          },
        },
        {
          name: 'kitty_set_spacing',
          description:
            'Set paddings and margins for specified kitty windows. Settings are ' +
            '"key=value" strings like "margin=20", "padding-left=10", ' +
            '"margin-h=30", "padding-v=5". Use "default" as value to reset.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              settings: {
                type: 'array',
                items: { type: 'string' },
                description:
                  'Array of spacing specs in "key=value" format. ' +
                  'Example: ["margin=20", "padding-left=10"]. Required.',
              },
              match: {
                type: 'string',
                description: 'Window match expression (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
              match_tab: {
                type: 'string',
                description: 'Tab match expression.',
              },
              all: {
                type: 'boolean',
                description: 'Apply to all windows.',
              },
              configured: {
                type: 'boolean',
                description: 'Also change the configured spacing.',
              },
            },
            required: ['settings'],
          },
        },
        {
          name: 'kitty_set_background_opacity',
          description:
            'Set the background opacity for kitty windows. Requires ' +
            'dynamic_background_opacity to be enabled in kitty.conf. ' +
            'Opacity affects all windows in the same OS window.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              opacity: {
                type: 'string',
                description:
                  'Opacity value: a number between 0.0 (transparent) and 1.0 ' +
                  '(opaque), or "default" to reset. Required.',
              },
              match: {
                type: 'string',
                description: 'Window match expression (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
              match_tab: {
                type: 'string',
                description: 'Tab match expression.',
              },
              all: {
                type: 'boolean',
                description: 'Apply to all OS windows.',
              },
              toggle: {
                type: 'boolean',
                description: 'Toggle between the specified value and the default.',
              },
            },
            required: ['opacity'],
          },
        },
        {
          name: 'kitty_disable_ligatures',
          description:
            'Control ligature rendering for specified kitty windows/tabs. ' +
            '"never" shows ligatures normally, "always" disables them everywhere, ' +
            '"cursor" disables them only under the cursor.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              strategy: {
                type: 'string',
                enum: ['never', 'always', 'cursor'],
                description:
                  'Ligature strategy. "never" = show normally, "always" = disable, ' +
                  '"cursor" = disable only under cursor. Required.',
              },
              match: {
                type: 'string',
                description: 'Window match expression (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
              match_tab: {
                type: 'string',
                description: 'Tab match expression.',
              },
              all: {
                type: 'boolean',
                description: 'Apply to all windows.',
              },
            },
            required: ['strategy'],
          },
        },

        // ================================================================
        //  Layout Tools
        // ================================================================
        {
          name: 'kitty_goto_layout',
          description:
            'Switch to a specific window layout in the active or specified tab. ' +
            'Valid layouts: fat, grid, horizontal, splits, stack, tall, vertical. ' +
            'Layout names can include options after a colon (e.g. "tall:bias=70").',
          inputSchema: {
            type: 'object' as const,
            properties: {
              layout: {
                type: 'string',
                description:
                  'The layout name to switch to (e.g. "tall", "splits", ' +
                  '"tall:bias=70"). Required.',
              },
              match: {
                type: 'string',
                description: 'Tab match expression.',
              },
            },
            required: ['layout'],
          },
        },
        {
          name: 'kitty_last_used_layout',
          description:
            'Switch to the previously active window layout in the specified tab. ' +
            'Works like a layout toggle between the current and last layout.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              match: {
                type: 'string',
                description: 'Tab match expression.',
              },
              all: {
                type: 'boolean',
                description: 'Change the layout in all tabs.',
              },
              no_response: {
                type: 'boolean',
                description: "Don't wait for a response.",
              },
            },
          },
        },
        {
          name: 'kitty_set_enabled_layouts',
          description:
            'Set which layouts are available for cycling in the specified tab. ' +
            'If the current layout is not in the list, switches to the first ' +
            'enabled layout. Use "all" or "*" to enable all layouts.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              layouts: {
                type: 'array',
                items: { type: 'string' },
                description:
                  'Array of layout names to enable. Example: ["tall", "stack", "splits"]. ' +
                  'Use ["all"] to enable all layouts. Required.',
              },
              match: {
                type: 'string',
                description: 'Tab match expression.',
              },
              configured: {
                type: 'boolean',
                description:
                  'Also change the configured default so new tabs use these layouts.',
              },
            },
            required: ['layouts'],
          },
        },

        // ================================================================
        //  Marker Tools
        // ================================================================
        {
          name: 'kitty_create_marker',
          description:
            'Create a marker that highlights text matching a pattern in a kitty ' +
            'window. Marker types: "text"/"itext" for literal matches, ' +
            '"regex"/"iregex" for regex matches, "function" for custom Python ' +
            'functions. Color groups 1-3 use different highlight colors as ' +
            'configured in kitty.conf.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              marker_spec: {
                type: 'array',
                items: { type: 'string' },
                description:
                  'Marker specification: first element is the type (text, itext, ' +
                  'regex, iregex, function), followed by pairs of <color_group> <pattern>. ' +
                  'Example: ["text", "1", "ERROR", "2", "WARNING"] or ' +
                  '["regex", "1", "\\\\bERROR\\\\b"]. Required.',
              },
              match: {
                type: 'string',
                description: 'Window match expression (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
              self: {
                type: 'boolean',
                description: 'Target the window this command runs in.',
              },
            },
            required: ['marker_spec'],
          },
        },
        {
          name: 'kitty_remove_marker',
          description:
            'Remove the currently set marker (if any) from the specified kitty window.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              match: {
                type: 'string',
                description: 'Window match expression (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
              self: {
                type: 'boolean',
                description: 'Target the window this command runs in.',
              },
            },
          },
        },

        // ================================================================
        //  System Tools
        // ================================================================
        {
          name: 'kitty_run',
          description:
            'Run a program on the computer where kitty is running and get its ' +
            'output (stdout, stderr, exit code). This waits for the process to ' +
            'complete. For fire-and-forget, use kitty_launch with type "background" instead.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              cmdline: {
                type: 'array',
                items: { type: 'string' },
                description:
                  'The command and arguments to run. ' +
                  'Example: ["ls", "-la", "/tmp"]. Required.',
              },
              env: {
                type: 'array',
                items: { type: 'string' },
                description: 'Environment variables as "NAME=VALUE" strings.',
              },
              timeout: {
                type: 'number',
                description: 'Timeout in milliseconds. Default: 120000 (2 minutes).',
              },
            },
            required: ['cmdline'],
          },
        },
        {
          name: 'kitty_action',
          description:
            'Run a mappable kitty action in the specified window. Actions are ' +
            'the same action names used in kitty.conf key mappings (e.g. ' +
            '"scroll_line_down", "copy_to_clipboard", "new_tab"). Arguments ' +
            'are space-separated within the action string.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              action: {
                type: 'string',
                description:
                  'The action to perform, with optional arguments as a single ' +
                  'string (e.g. "scroll_line_down 5"). Required.',
              },
              match: {
                type: 'string',
                description: 'Window match expression (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
              self: {
                type: 'boolean',
                description: 'Run the action on the window this command runs in.',
              },
              no_response: {
                type: 'boolean',
                description: "Don't wait for a response.",
              },
            },
            required: ['action'],
          },
        },
        {
          name: 'kitty_kitten',
          description:
            'Run a kitten (kitty extension) over the specified windows. ' +
            'The kitten can be a builtin name or a path to a Python file ' +
            'containing a custom kitten.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              kitten_name: {
                type: 'string',
                description: 'The name of the kitten to run (e.g. "unicode_input", "hints"). Required.',
              },
              args: {
                type: 'array',
                items: { type: 'string' },
                description: 'Additional arguments to pass to the kitten.',
              },
              match: {
                type: 'string',
                description: 'Window match expression (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
            },
            required: ['kitten_name'],
          },
        },
        {
          name: 'kitty_load_config',
          description:
            'Reload kitty configuration files. If no paths are specified, the ' +
            'previously specified config file is reloaded. Paths are resolved ' +
            'relative to the kitty config directory.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              paths: {
                type: 'array',
                items: { type: 'string' },
                description: 'Config file paths to load.',
              },
              override: {
                type: 'array',
                items: { type: 'string' },
                description:
                  'Config overrides as "NAME=VALUE" strings. ' +
                  'Example: ["font_size=14", "background_opacity=0.9"].',
              },
              ignore_overrides: {
                type: 'boolean',
                description: 'Ignore previous config overrides.',
              },
            },
          },
        },
        {
          name: 'kitty_signal_child',
          description:
            'Send one or more Unix signals to the foreground process in the ' +
            'specified kitty windows. If no signals are specified, SIGINT is ' +
            'sent by default. Signal names can be with or without the SIG prefix.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              signals: {
                type: 'array',
                items: { type: 'string' },
                description:
                  'Signal names to send (e.g. ["TERM"], ["SIGKILL"]). ' +
                  'Defaults to ["SIGINT"] if not specified.',
              },
              match: {
                type: 'string',
                description: 'Window match expression (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
            },
          },
        },
        {
          name: 'kitty_env',
          description:
            'Change environment variables seen by newly launched kitty windows. ' +
            'Use "NAME=VALUE" to set a variable, or just "NAME" (without =) to unset it.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              env: {
                type: 'array',
                items: { type: 'string' },
                description:
                  'Environment variable specs. "NAME=VALUE" to set, "NAME" to unset. ' +
                  'Example: ["EDITOR=vim", "OLDVAR"]. Required.',
              },
            },
            required: ['env'],
          },
        },
        {
          name: 'kitty_set_user_vars',
          description:
            'Set user variables for the specified kitty windows. User variables ' +
            'are accessible via kitty match expressions (var:NAME). Use "NAME=VALUE" ' +
            'to set, or just "NAME" to unset. If no variables provided, prints current vars.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              var: {
                type: 'array',
                items: { type: 'string' },
                description:
                  'User variable specs as "NAME=VALUE" or "NAME" to unset.',
              },
              match: {
                type: 'string',
                description: 'Window match expression (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
              self: {
                type: 'boolean',
                description: 'Target the window this command runs in.',
              },
            },
          },
        },
        {
          name: 'kitty_resize_os_window',
          description:
            'Resize, show, hide, or toggle fullscreen/maximized state of kitty ' +
            'OS windows. Note that some window managers (e.g. tiling WMs) may ' +
            'not allow applications to resize their windows.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              action: {
                type: 'string',
                enum: [
                  'resize', 'toggle-fullscreen', 'toggle-maximized',
                  'toggle-visibility', 'hide', 'show', 'os-panel',
                ],
                description:
                  'The action to perform. Default: "resize".',
              },
              width: {
                type: 'integer',
                description: 'Desired window width. 0 leaves unchanged. Default: 0.',
              },
              height: {
                type: 'integer',
                description: 'Desired window height. 0 leaves unchanged. Default: 0.',
              },
              unit: {
                type: 'string',
                enum: ['cells', 'pixels'],
                description: 'Size unit for width/height. Default: cells.',
              },
              incremental: {
                type: 'boolean',
                description: 'Treat sizes as increments on existing size.',
              },
              match: {
                type: 'string',
                description: 'Window match expression (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
              self: {
                type: 'boolean',
                description: 'Resize the window this command runs in.',
              },
            },
          },
        },

        // ================================================================
        //  Composite Tools (multi-step operations)
        // ================================================================
        {
          name: 'kitty_dump_scrollback',
          description:
            'Dump a window\'s full scrollback to a temp file and read it back ' +
            'with pagination. Solves the problem of scrollback buffers too large ' +
            'to return in a single response. First call dumps and returns a page; ' +
            'follow-up calls with file_path paginate through the dump without ' +
            're-fetching from kitty.' +
            ' When a TUI app is running, the kitty-level scrollback is typically' +
            ' empty since the TUI redraws the full screen. Use the TUI\'s own' +
            ' scrollback tools (e.g., zellij_dump_screen --full) for internal scrollback.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              match: {
                type: 'string',
                description: 'Window match expression (e.g., "id:3", "title:vim"). Note: "title:" matches the WINDOW title (set by the running program), NOT the tab title. Use "id:N" from kitty_ls to target windows in tabs created with tab_title.',
              },
              extent: {
                type: 'string',
                enum: [
                  'screen',
                  'all',
                  'selection',
                  'first_cmd_output_on_screen',
                  'last_cmd_output',
                  'last_visited_cmd_output',
                  'last_non_empty_output',
                  'alternate',
                  'alternate_scrollback',
                ],
                description:
                  'What text to capture. Default: "all" (screen + full scrollback).',
              },
              ansi: {
                type: 'boolean',
                description: 'Include ANSI formatting/color codes.',
              },
              offset: {
                type: 'number',
                description:
                  'Line offset to start reading from. Default: 0 (beginning).',
              },
              limit: {
                type: 'number',
                description:
                  'Maximum lines to return per page. Default: 5000.',
              },
              file_path: {
                type: 'string',
                description:
                  'Path to a temp file from a previous dump_scrollback call. ' +
                  'If provided, reads from this file instead of re-dumping, ' +
                  'enabling efficient pagination.',
              },
            },
          },
        },
        {
          name: 'kitty_get_tab_text',
          description:
            'Get text content from ALL windows in a specific tab in a single call. ' +
            'Combines kitty_ls + multiple kitty_get_text calls. Returns text from ' +
            'every window in the tab with per-window headers showing ID, title, ' +
            'CWD, PID, and dimensions. Useful for understanding what is happening ' +
            'across split panes or monitoring multiple processes.',
          inputSchema: {
            type: 'object' as const,
            properties: {
              match: {
                type: 'string',
                description:
                  'Tab match expression (e.g. "index:0", "title:work", "id:3"). ' +
                  'If omitted, the active tab is used.',
              },
              extent: {
                type: 'string',
                enum: [
                  'screen',
                  'all',
                  'selection',
                  'first_cmd_output_on_screen',
                  'last_cmd_output',
                  'last_visited_cmd_output',
                  'last_non_empty_output',
                  'alternate',
                  'alternate_scrollback',
                ],
                description:
                  'What text to retrieve from each window. Default: "screen".',
              },
              ansi: {
                type: 'boolean',
                description: 'Include ANSI formatting/color codes.',
              },
              max_lines_per_window: {
                type: 'number',
                description:
                  'Maximum lines per window. Oldest lines are truncated when ' +
                  'exceeded. Default: 10000.',
              },
            },
          },
        },

        // ================================================================
        //  Utility Tools
        // ================================================================
        {
          name: 'kitty_clear_cache',
          description:
            'Clear the MCP server internal cache. Useful if you suspect stale ' +
            'data from cached ls or get-colors results.',
          inputSchema: {
            type: 'object' as const,
            properties: {},
          },
        },
        {
          name: 'kitty_health_check',
          description:
            'Perform a health check of the kitty MCP server. Verifies that the ' +
            'kitty CLI is accessible and all server subsystems are operational.',
          inputSchema: {
            type: 'object' as const,
            properties: {},
          },
        },
      ],
    }));

    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: args } = request.params;

      try {
        // Rate limiting check
        if (!Validator.checkRateLimit(`tool_${name}`, 60, 60000)) {
          throw new SecurityError('Rate limit exceeded. Please wait before making more requests.');
        }

        switch (name) {
          // ============================================================
          //  Discovery Tools
          // ============================================================
          case 'kitty_ls':
            return await DiscoveryTools.ls(args || {});

          case 'kitty_get_text':
            return await DiscoveryTools.getText(args || {});

          case 'kitty_get_colors':
            return await DiscoveryTools.getColors(args || {});

          case 'kitty_select_window':
            return await DiscoveryTools.selectWindow(args || {});

          // ============================================================
          //  Window Management Tools
          // ============================================================
          case 'kitty_launch':
            return await WindowTools.launch(args || {});

          case 'kitty_close_window':
            return await WindowTools.closeWindow(args || {});

          case 'kitty_focus_window':
            return await WindowTools.focusWindow(args || {});

          case 'kitty_resize_window':
            return await WindowTools.resizeWindow(args || {});

          case 'kitty_detach_window':
            return await WindowTools.detachWindow(args || {});

          case 'kitty_set_window_title':
            return await WindowTools.setWindowTitle(args || {});

          // ============================================================
          //  Tab Management Tools
          // ============================================================
          case 'kitty_close_tab':
            return await TabTools.closeTab(args || {});

          case 'kitty_focus_tab':
            return await TabTools.focusTab(args || {});

          case 'kitty_set_tab_title':
            return await TabTools.setTabTitle(args || {});

          case 'kitty_set_tab_color':
            return await TabTools.setTabColor(args || {});

          case 'kitty_detach_tab':
            return await TabTools.detachTab(args || {});

          // ============================================================
          //  Text / Input Tools
          // ============================================================
          case 'kitty_send_text':
            return await TextTools.sendText(args || {});

          case 'kitty_send_key':
            return await TextTools.sendKey(args || {});

          // ============================================================
          //  Scroll Tool
          // ============================================================
          case 'kitty_scroll':
            return await ScrollTools.scroll(args || {});

          // ============================================================
          //  Appearance Tools
          // ============================================================
          case 'kitty_set_colors':
            return await AppearanceTools.setColors(args || {});

          case 'kitty_set_font_size':
            return await AppearanceTools.setFontSize(args || {});

          case 'kitty_set_spacing':
            return await AppearanceTools.setSpacing(args || {});

          case 'kitty_set_background_opacity':
            return await AppearanceTools.setBackgroundOpacity(args || {});

          case 'kitty_disable_ligatures':
            return await AppearanceTools.disableLigatures(args || {});

          // ============================================================
          //  Layout Tools
          // ============================================================
          case 'kitty_goto_layout':
            return await LayoutTools.gotoLayout(args || {});

          case 'kitty_last_used_layout':
            return await LayoutTools.lastUsedLayout(args || {});

          case 'kitty_set_enabled_layouts':
            return await LayoutTools.setEnabledLayouts(args || {});

          // ============================================================
          //  Marker Tools
          // ============================================================
          case 'kitty_create_marker':
            return await MarkerTools.createMarker(args || {});

          case 'kitty_remove_marker':
            return await MarkerTools.removeMarker(args || {});

          // ============================================================
          //  System Tools
          // ============================================================
          case 'kitty_run':
            return await SystemTools.run(args || {});

          case 'kitty_action':
            return await SystemTools.action(args || {});

          case 'kitty_kitten':
            return await SystemTools.kitten(args || {});

          case 'kitty_load_config':
            return await SystemTools.loadConfig(args || {});

          case 'kitty_signal_child':
            return await SystemTools.signalChild(args || {});

          case 'kitty_env':
            return await SystemTools.env(args || {});

          case 'kitty_set_user_vars':
            return await SystemTools.setUserVars(args || {});

          case 'kitty_resize_os_window':
            return await SystemTools.resizeOsWindow(args || {});

          // ============================================================
          //  Composite Tools
          // ============================================================
          case 'kitty_dump_scrollback':
            return await CompositeTools.dumpScrollback(args || {});

          case 'kitty_get_tab_text':
            return await CompositeTools.getTabText(args || {});

          // ============================================================
          //  Utility Tools
          // ============================================================
          case 'kitty_clear_cache':
            cache.clear();
            return {
              content: [{ type: 'text' as const, text: 'MCP server cache cleared' }],
            };

          case 'kitty_health_check':
            try {
              // Test basic kitty connectivity by running ls with no args
              await DiscoveryTools.ls({});
              const stats = cache.getStats();
              const report =
                'Health Check Report:\n' +
                '  Kitty CLI: accessible\n' +
                '  MCP Server: running\n' +
                `  Cache: operational (${stats.size} entries)\n` +
                '  Validation: active\n' +
                '  Rate limiting: enabled\n' +
                '\nAll systems operational.';
              return {
                content: [{ type: 'text' as const, text: report }],
              };
            } catch (healthError) {
              const report =
                'Health Check Report:\n' +
                `  Kitty CLI: error - ${healthError instanceof Error ? healthError.message : String(healthError)}\n` +
                '  MCP Server: running\n' +
                '  Cache: operational\n' +
                '  Validation: active\n' +
                '  Rate limiting: enabled\n' +
                '\nWarning: Some functionality may be impaired.';
              return {
                content: [{ type: 'text' as const, text: report }],
              };
            }

          default:
            throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
        }
      } catch (error) {
        // Re-throw McpError as-is
        if (error instanceof McpError) {
          throw error;
        }
        // Map domain errors to MCP error codes
        if (error instanceof ValidationError) {
          throw new McpError(ErrorCode.InvalidParams, error.message);
        }
        if (error instanceof SecurityError) {
          throw new McpError(ErrorCode.InvalidRequest, error.message);
        }
        if (error instanceof KittyError) {
          throw new McpError(ErrorCode.InternalError, error.message);
        }
        // Catch-all for unexpected errors
        throw new McpError(
          ErrorCode.InternalError,
          `Error executing ${name}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    });
  }

  async start(): Promise<void> {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
    console.error('Kitty MCP Server v1.0.0 running on stdio');
  }
}

const server = new KittyMCPServer();
server.start().catch(console.error);

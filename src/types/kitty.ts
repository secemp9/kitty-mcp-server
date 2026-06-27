// Kitty terminal type definitions for the MCP server
// Derived from kitty source: kitty/window.py (WindowDict), kitty/tabs.py (TabDict),
// kitty/boss.py (OSWindowDict), kitty/child.py (ProcessDesc), kitty/types.py (NeighborsMap)

/**
 * A foreground process running in a kitty window.
 * Mirrors kitty/child.py ProcessDesc TypedDict.
 */
export interface KittyForegroundProcess {
  pid: number;
  cwd: string | null;
  cmdline: string[] | null;
}

/**
 * Neighbor window IDs by direction.
 * Mirrors kitty/types.py NeighborsMap TypedDict (total=False, all fields optional).
 */
export interface KittyNeighborsMap {
  left?: number[];
  top?: number[];
  right?: number[];
  bottom?: number[];
}

/**
 * A single kitty window (pane) within a tab.
 * Mirrors kitty/window.py WindowDict TypedDict.
 */
export interface KittyWindow {
  id: number;
  is_focused: boolean;
  is_active: boolean;
  title: string;
  title_overridden: boolean;
  pid: number | null;
  cwd: string;
  cmdline: string[];
  last_reported_cmdline: string;
  last_cmd_exit_status: number;
  last_focused_at: number;
  env: Record<string, string>;
  foreground_processes: KittyForegroundProcess[];
  is_self: boolean;
  lines: number;
  columns: number;
  user_vars: Record<string, string>;
  at_prompt: boolean;
  created_at: number;
  in_alternate_screen: boolean;
  neighbors: KittyNeighborsMap;
  session_name: string;
  needs_attention: boolean;
  has_activity_since_last_focus: boolean;
}

/**
 * A kitty tab containing one or more windows.
 * Mirrors kitty/tabs.py TabDict TypedDict.
 */
export interface KittyTab {
  id: number;
  is_focused: boolean;
  is_active: boolean;
  title: string;
  title_overridden: boolean;
  layout: string;
  layout_state: Record<string, any>;
  layout_opts: Record<string, any>;
  enabled_layouts: string[];
  windows: KittyWindow[];
  groups: Array<Record<string, any>>;
  active_window_history: number[];
}

/**
 * A kitty OS-level window containing one or more tabs.
 * Mirrors kitty/boss.py OSWindowDict TypedDict.
 */
export interface KittyOSWindow {
  id: number;
  platform_window_id: number | null;
  is_focused: boolean;
  is_active: boolean;
  last_focused: boolean;
  tabs: KittyTab[];
  active_tab_history: number[];
  wm_class: string;
  wm_name: string;
  background_opacity: number;
}

// Tool response types

/**
 * Standard MCP tool response format.
 */
export interface ToolResponse {
  [key: string]: unknown;
  content: Array<{
    type: 'text';
    text: string;
  }>;
}

/**
 * Result from executing a kitty remote control command.
 */
export interface CommandResult {
  stdout: string;
  stderr: string;
}

// Error types

/**
 * General kitty operation error.
 */
export class KittyError extends Error {
  constructor(message: string, public code?: string) {
    super(message);
    this.name = 'KittyError';
  }
}

/**
 * Input validation error with optional field reference.
 */
export class ValidationError extends Error {
  constructor(message: string, public field?: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

/**
 * Security-related error (e.g., blocked commands, path traversal).
 */
export class SecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecurityError';
  }
}

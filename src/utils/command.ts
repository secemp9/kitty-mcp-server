// Core CLI execution wrapper for communicating with kitty via `kitten @`.
// Uses child_process.spawn (not exec) to avoid maxBuffer limits — kitty commands
// like `get-text --extent all` can return arbitrarily large scrollback content.

import { spawn } from 'child_process';
import { KittyError, CommandResult } from '../types/kitty.js';

/**
 * Resolve the kitty socket address to connect to.
 *
 * Priority:
 *   1. KITTY_MCP_SOCKET — server-specific override set by the operator
 *   2. KITTY_LISTEN_ON  — set automatically inside kitty windows when
 *      `listen_on` or `allow_remote_control` is configured in kitty.conf
 *   3. Empty string     — relies on running inside kitty (communicates via TTY)
 */
export function getSocketArg(): string[] {
  const socket =
    process.env.KITTY_MCP_SOCKET ||
    process.env.KITTY_LISTEN_ON ||
    '';
  if (socket) {
    return ['--to', socket];
  }
  return [];
}

/**
 * Resolve the binary used to invoke kitty remote control commands.
 *
 * Priority:
 *   1. KITTY_MCP_BINARY — operator override (e.g. full path to kitten)
 *   2. 'kitten'         — preferred default; statically compiled, faster startup
 */
export function getKittyBinary(): string {
  return process.env.KITTY_MCP_BINARY || 'kitten';
}

/**
 * Resolve password arguments for kitty remote control authentication.
 *
 * When kitty is configured with `remote_control_password`, the CLI must supply
 * a matching password via `--password <value>`.
 *
 * We read from KITTY_RC_PASSWORD. If unset, no password args are returned
 * (kitty will either allow the command or reject it based on its config).
 */
export function getPasswordArgs(): string[] {
  const password = process.env.KITTY_RC_PASSWORD;
  if (password) {
    return ['--password', password];
  }
  return [];
}

/** Default timeout for kitty commands in milliseconds. */
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Execute a kitty remote control command via `kitten @`.
 *
 * Spawns the process directly (no shell) to:
 *   - Avoid shell injection from user-supplied arguments
 *   - Avoid maxBuffer truncation — stdout is accumulated via streaming data events
 *
 * @param command  The kitty remote control subcommand (e.g. 'ls', 'send-text')
 * @param args     Additional arguments for the subcommand (already an array, never shell-parsed)
 * @param options  Optional settings: timeout (ms, default 30 000)
 * @returns        Promise resolving to { stdout, stderr } on success
 * @throws {KittyError} on non-zero exit, timeout, or spawn failure
 */
export function execKitty(
  command: string,
  args: string[] = [],
  options: { timeout?: number } = {},
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const binary = getKittyBinary();
    const socketArgs = getSocketArg();
    const passwordArgs = getPasswordArgs();
    const timeout = options.timeout ?? DEFAULT_TIMEOUT_MS;

    // Build the full argument list:
    //   kitten @ [--to SOCKET] [--password PWD] <command> [command-args...]
    const fullArgs = ['@', ...socketArgs, ...passwordArgs, command, ...args];

    const child = spawn(binary, fullArgs, {
      stdio: ['pipe', 'pipe', 'pipe'],
      // No shell — arguments are passed directly to the process
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let killed = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    if (timeout > 0) {
      timeoutId = setTimeout(() => {
        killed = true;
        child.kill('SIGTERM');
        // Give it a moment to terminate gracefully, then force-kill
        setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // Process may have already exited — ignore
          }
        }, 1000);
      }, timeout);
    }

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });

    child.on('error', (err: Error) => {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
      reject(
        new KittyError(
          `Failed to spawn ${binary}: ${err.message}`,
          'SPAWN_ERROR',
        ),
      );
    });

    child.on('close', (code: number | null, signal: string | null) => {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }

      const stdout = Buffer.concat(stdoutChunks).toString('utf-8');
      const stderr = Buffer.concat(stderrChunks).toString('utf-8');

      if (killed) {
        reject(
          new KittyError(
            `Command timed out after ${timeout}ms: kitten @ ${command}`,
            'TIMEOUT',
          ),
        );
        return;
      }

      if (signal) {
        reject(
          new KittyError(
            `Command killed by signal ${signal}: kitten @ ${command}`,
            'SIGNAL',
          ),
        );
        return;
      }

      if (code !== 0 && code !== null) {
        // Preserve kitty's error message from stderr
        const errorMessage = stderr.trim() || `Command exited with code ${code}`;
        reject(new KittyError(errorMessage, `EXIT_${code}`));
        return;
      }

      if (stderr) {
        // Non-fatal stderr output (warnings) — log but don't fail
        console.warn(`kitty stderr [${command}]:`, stderr.trim());
      }

      resolve({
        stdout: stdout.trim(),
        stderr: stderr.trim(),
      });
    });

    // Close stdin immediately — kitty remote control commands read from
    // arguments, not stdin (except for send-text with --stdin, which is
    // handled separately if needed in the future).
    child.stdin.end();
  });
}

/**
 * Execute a kitty remote control command and parse the JSON response.
 *
 * Many kitty commands (e.g. `ls`) return structured JSON output.
 * This helper calls execKitty and parses the result.
 *
 * @param command  The kitty remote control subcommand
 * @param args     Additional arguments
 * @param options  Optional settings: timeout (ms)
 * @returns        Promise resolving to the parsed JSON of type T
 * @throws {KittyError} on command failure or JSON parse failure
 */
export async function execKittyJson<T>(
  command: string,
  args: string[] = [],
  options: { timeout?: number } = {},
): Promise<T> {
  const result = await execKitty(command, args, options);

  if (!result.stdout) {
    throw new KittyError(
      `Command returned empty output: kitten @ ${command}`,
      'EMPTY_RESPONSE',
    );
  }

  try {
    return JSON.parse(result.stdout) as T;
  } catch (err) {
    throw new KittyError(
      `Failed to parse JSON response from kitten @ ${command}: ${err instanceof Error ? err.message : String(err)}`,
      'JSON_PARSE_ERROR',
    );
  }
}

/**
 * Build match/filter arguments for kitty commands.
 *
 * Many kitty commands accept `--match <expression>` to target specific windows,
 * or `--match-tab <expression>` to target specific tabs. This helper constructs
 * the appropriate argument pair from an optional match string.
 *
 * @param match     The match expression (e.g. 'title:foo', 'id:3'). If undefined
 *                  or empty, returns an empty array (matches the active window).
 * @param flagName  The flag to use, defaults to '--match'. Can be '--match-tab',
 *                  '--self', etc.
 * @returns         ['--match', matchExpr] or [] if match is empty/undefined
 */
export function buildMatchArgs(
  match: string | undefined,
  flagName: string = '--match',
): string[] {
  if (!match || match.trim() === '') {
    return [];
  }
  return [flagName, match];
}

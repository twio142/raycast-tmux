import { spawn } from 'child_process';
import os from 'os';

export class ExecError extends Error {
  constructor(
    message: string,
    readonly code: number | null,
    readonly stderr: string,
  ) {
    super(message);
  }
}

/**
 * Run a binary by absolute path and resolve with its stdout.
 * Rejects with an ExecError on a non-zero exit, or the spawn error (ENOENT, EACCES).
 */
export function run(file: string, args: string[], timeoutMs = 10_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      env: { ...process.env, HOME: process.env.HOME || os.homedir() },
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', d => (stdout += d.toString()));
    child.stderr?.on('data', d => (stderr += d.toString()));
    child.stdin?.end();
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0)
        resolve(stdout);
      else reject(new ExecError(stderr.trim() || `${file} exited with code ${code}`, code, stderr));
    });
  });
}

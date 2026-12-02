// Removes a test folder whose last users (child processes, SQLite files) may still be shutting down: Windows refuses
// to delete a folder that is some process's working directory or holds an open file, so it retries between waits.
import fs from "node:fs";

/**
 * @param {string} dir
 * @param {{ tries?: number, delayMs?: number }} [opts]
 */
export async function removeTree(dir, { tries = 40, delayMs = 250 } = {}) {
  for (let i = 0; i < tries; i++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (e) {
      if (i === tries - 1) throw e;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

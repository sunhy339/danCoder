import { execFile } from 'node:child_process';
import path from 'node:path';

// where returns 1 for no matches. On execution failure retry individual probes.
export function windowsEditorBins(bins: string[]): Promise<Set<string> | undefined> {
  return new Promise(resolve => {
    execFile('where', bins, { windowsHide: true, timeout: 3000 }, (error, stdout) => {
      if (error && error.code !== 1) return resolve(undefined);
      const names = stdout.split(/\r?\n/).filter(line => path.win32.isAbsolute(line))
        .map(line => path.win32.basename(line).toLowerCase());
      resolve(new Set(names));
    });
  });
}

/** scripts/update-items.ts's options and its download limit, kept apart so they can be tested without running it. */

export const USAGE = 'Use: node scripts/update-items.ts [--remote] [--from <folder>]';
const HOUR = 3_600_000;

export interface UpdateOptions {
  remote: boolean;
  /** Folder with files already downloaded; empty to download them. */
  from: string;
}

/** The options, or an error for anything unexpected, before anything is downloaded or changed. */
export function parseOptions(args: readonly string[]): UpdateOptions {
  const out: UpdateOptions = { remote: false, from: '' };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--remote') out.remote = true;
    else if (args[i] === '--from') {
      const folder = args[++i];
      if (!folder || folder.startsWith('--')) throw new Error(`--from needs a folder. ${USAGE}`);
      out.from = folder;
    } else throw new Error(`Unknown option: ${args[i]}. ${USAGE}`);
  }
  return out;
}

/** How many minutes to wait before downloading again (Worth the Camp asks for at most hourly). 0: go ahead. */
export function minutesToWait(lastDownload: number | null, now: number): number {
  if (lastDownload === null || lastDownload > now + HOUR) return 0; // never, or a clock that was wrong
  return Math.max(0, Math.ceil((lastDownload + HOUR - now) / 60_000));
}

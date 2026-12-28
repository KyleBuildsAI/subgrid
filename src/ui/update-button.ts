import { saveOpenNote } from '../app/ratings';
import type { Platform, UpdateStatus } from '../app/platform';

type UpdateSource = Pick<Platform, 'updateStatus' | 'updateCheck' | 'updateDownload' | 'updateInstall' | 'onUpdateStatus'>;

interface UpdateButtonOptions {
  source: UpdateSource;
  /** True while a track plays: then the restart waits for a second click. */
  isPlaying: () => boolean;
  notify: (message: string, isError: boolean) => void;
  onWaiting?: (waiting: boolean) => void;
}

const CHECK_LABEL = 'Check for updates';
/** How long the button says that the version is current before it offers another check. */
const CURRENT_SHOWN_MS = 6000;

/** The phases with a newer version at hand: the button is lit. */
const HAS_UPDATE = new Set<UpdateStatus['phase']>(['available', 'downloading', 'ready', 'failed']);

function label({ phase, version, percent, portable }: UpdateStatus): string {
  if (phase === 'checking') return 'Checking';
  if (phase === 'current') return 'Up to date';
  if (phase === 'available') return portable ? `Get ${version}` : `Update ${version}`;
  if (phase === 'downloading') return `Updating ${percent}%`;
  if (phase === 'ready') return 'Restart to update';
  if (phase === 'failed') return 'Retry update';
  return CHECK_LABEL;
}

function hint({ phase, version, installed, portable }: UpdateStatus): string {
  if (!HAS_UPDATE.has(phase)) return `This is SUBGRID ${installed}. Looks for a newer version on GitHub.`;
  if (portable) return `SUBGRID ${version} is out. Opens the download page.`;
  if (phase === 'downloading') return `Downloading SUBGRID ${version}`;
  if (phase === 'ready') return `Restarts into SUBGRID ${version}. Otherwise it installs when you close the program.`;
  return `Downloads SUBGRID ${version}, installs it and restarts`;
}

/** The button in Settings also lights the gear while there is an update. */
export function wireUpdateButton(button: HTMLButtonElement, { source, isPlaying, notify, onWaiting }: UpdateButtonOptions): void {
  let status: UpdateStatus | null = null;
  let labelTimer: ReturnType<typeof setTimeout> | undefined;
  /** The check at the start only shows on the button; one the owner asked for also gets an answer in words. */
  let askedByOwner = false;
  const report = (error: unknown): void => notify(`Update failed: ${error instanceof Error ? error.message : String(error)}`, true);

  const restart = () => {
    saveOpenNote();
    source.updateInstall().catch(report);
  };

  const answer = ({ phase, installed }: UpdateStatus): void => {
    if (phase === 'checking') return;
    if (askedByOwner && phase === 'current') notify(`SUBGRID ${installed} is the newest version.`, false);
    if (askedByOwner && phase === 'unreachable') notify('Could not check for updates. Check the connection and try again.', true);
    askedByOwner = false;
  };

  const show = (next: UpdateStatus): void => {
    const before = status?.phase;
    status = next;
    clearTimeout(labelTimer);
    button.disabled = next.phase === 'checking' || next.phase === 'downloading';
    const waiting = HAS_UPDATE.has(next.phase);
    button.classList.toggle('primary', waiting);
    onWaiting?.(waiting);
    button.textContent = label(next);
    button.title = hint(next);
    if (next.phase === 'current') labelTimer = setTimeout(() => { button.textContent = CHECK_LABEL; }, CURRENT_SHOWN_MS);
    answer(next);
    if (next.phase === 'failed' && (before === 'downloading' || before === 'ready')) notify('The update did not work. Check the connection and try again.', true);
    // Never cut off music: with a track playing, the owner picks the moment.
    if (next.phase === 'ready' && before === 'downloading' && !isPlaying()) restart();
  };

  button.addEventListener('click', () => {
    if (status?.phase === 'ready') restart();
    else if (status?.phase === 'available' || status?.phase === 'failed') source.updateDownload().catch(report);
    else {
      askedByOwner = true;
      source.updateCheck().catch(report);
    }
  });
  source.onUpdateStatus(show);
  // The check may have finished before this page listened, for example after a reload.
  source.updateStatus().then((current) => { if (!status) show(current); }).catch(report);
}

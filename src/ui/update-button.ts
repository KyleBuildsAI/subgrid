import type { Platform, UpdateStatus } from '../app/platform';

type UpdateSource = Pick<Platform, 'updateStatus' | 'updateDownload' | 'updateInstall' | 'onUpdateStatus'>;

interface UpdateButtonOptions {
  source: UpdateSource;
  /** True while a track plays: then the restart waits for a second click. */
  isPlaying: () => boolean;
  onError: (message: string) => void;
}

function label({ phase, version, percent }: UpdateStatus): string {
  if (phase === 'downloading') return `Updating ${percent}%`;
  if (phase === 'ready') return 'Restart to update';
  if (phase === 'failed') return 'Retry update';
  return `Update ${version}`;
}

function hint({ phase, version, portable }: UpdateStatus): string {
  if (portable) return `SUBGRID ${version} is out. Opens the download page.`;
  if (phase === 'downloading') return `Downloading SUBGRID ${version}`;
  if (phase === 'ready') return `Restarts into SUBGRID ${version}. Otherwise it installs when you close the program.`;
  return `Downloads SUBGRID ${version}, installs it and restarts`;
}

/** Shows the top bar's update button while there is a newer version, and takes the owner through it in one click. */
export function wireUpdateButton(button: HTMLButtonElement, { source, isPlaying, onError }: UpdateButtonOptions): void {
  let status: UpdateStatus | null = null;
  const report = (error: unknown): void => onError(`Update failed: ${error instanceof Error ? error.message : String(error)}`);

  const show = (next: UpdateStatus): void => {
    const before = status?.phase;
    status = next;
    button.hidden = next.phase === 'none';
    button.disabled = next.phase === 'downloading';
    button.textContent = label(next);
    button.title = hint(next);
    if (next.phase === 'failed' && (before === 'downloading' || before === 'ready')) onError('The update did not work. Check the connection and try again.');
    // Never cut off music: with a track playing, the owner picks the moment.
    if (next.phase === 'ready' && before === 'downloading' && !isPlaying()) source.updateInstall().catch(report);
  };

  button.addEventListener('click', () => {
    if (status?.phase === 'ready') source.updateInstall().catch(report);
    else if (status?.phase === 'available' || status?.phase === 'failed') source.updateDownload().catch(report);
  });
  source.onUpdateStatus(show);
  // The check may have finished before this page listened, for example after a reload.
  source.updateStatus().then((current) => { if (!status) show(current); }).catch(report);
}

import type { UpdateStatus } from '../src/app/platform';

export const RELEASES_URL: string;
export class Updater {
  constructor(options: {
    load: () => Promise<unknown>;
    installed: string;
    portable: boolean;
    openPage: (url: string) => Promise<void>;
    onChange: (status: UpdateStatus) => void;
  });
  get status(): UpdateStatus;
  check(): Promise<void>;
  download(): Promise<void>;
  install(): void;
}
export function registerUpdateIpc(options: { ipcMain: unknown; updater: Updater; isMain: (sender: unknown) => boolean }): void;

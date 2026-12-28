import '@fontsource-variable/tektur/wdth.css';
import '@fontsource/barlow-semi-condensed/400.css';
import '@fontsource/barlow-semi-condensed/500.css';
import '@fontsource/barlow-semi-condensed/600.css';
import '@fontsource/barlow-semi-condensed/700.css';
import '@fontsource/barlow/300.css';
import '@fontsource/barlow/400.css';
import '@fontsource/barlow/500.css';
import './styles/app.css';
import './styles/controls.css';
import { prepareAnalysisWorker } from './audio/analyze-track';
import { OperatorApp } from './app/operator';
import { startOutput } from './app/output';
import { createPlatform, type Platform } from './app/platform';
import { wireWindowButtons } from './app/window-buttons';
import { installDefs, windowButtons } from './ui/controls';
import { h } from './ui/dom';

const root = document.getElementById('root');

function showFatal(error: unknown, platform: Platform): void {
  console.error('[subgrid] failed to start', error);
  const message = h(
    'div',
    { class: 'drop-hint' },
    h('div', { class: 'drop-hint-card' }, h('h3', null, 'SUBGRID COULD NOT START'), h('p', null, error instanceof Error ? error.message : String(error))),
  );
  if (!platform.hasWindowButtons) {
    root?.replaceChildren(message);
    return;
  }
  // The window has no frame: without a bar of its own it could be neither moved nor closed.
  // The bar of the output window is that bar: a strip to drag by, with the window buttons.
  installDefs();
  const buttons = windowButtons();
  wireWindowButtons(buttons, platform);
  const bar = h('div', { class: 'output-bar' }, h('span', null, 'SUBGRID'), h('div', { class: 'actions' }, buttons.el));
  root?.replaceChildren(h('div', { class: 'output is-awake' }, message, bar));
}

if (root) {
  const platform = createPlatform();
  const view = new URLSearchParams(location.search).get('view');
  if (view !== 'output') prepareAnalysisWorker();
  const starting = view === 'output' ? startOutput(root, platform) : OperatorApp.start(root, platform);
  starting.catch((error: unknown) => showFatal(error, platform));
}

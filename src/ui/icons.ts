const ICONS = {
  arrowRight:
    '<svg viewBox="0 0 28 20" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="square"><path d="M2 10h20"/><path d="M15 3l7 7-7 7"/></svg>',
  arrowLeft:
    '<svg viewBox="0 0 28 20" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="square"><path d="M26 10H6"/><path d="M13 3l-7 7 7 7"/></svg>',
  arrowRightOutline:
    '<svg viewBox="0 0 28 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M2 7h13V2.5L25.5 10 15 17.5V13H2z"/></svg>',
  arrowLeftOutline:
    '<svg viewBox="0 0 28 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M26 7H13V2.5L2.5 10 13 17.5V13h13z"/></svg>',
  triRight: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="miter"><path d="M5 3.5v17L20 12z"/></svg>',
  triLeft: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="miter"><path d="M19 3.5v17L4 12z"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.2v15.6L20.2 12z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="5.5" y="4.5" width="4.6" height="15" rx="1"/><rect x="13.9" y="4.5" width="4.6" height="15" rx="1"/></svg>',
  prev: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="5" width="2.8" height="14" rx="0.6"/><path d="M20 5.2v13.6L8.4 12z"/></svg>',
  next: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="17.2" y="5" width="2.8" height="14" rx="0.6"/><path d="M4 5.2v13.6L15.6 12z"/></svg>',
  cue: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="M6 21V3.5"/><path d="M6 4h12l-3.2 4.2L18 12.5H6z" fill="currentColor"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  folder:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="M3 6.5h6.5l2 2.2H21V19H3z"/></svg>',
  stage:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>',
  output:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><rect x="3" y="4.5" width="18" height="12" rx="1.5"/><path d="M9 20h6M12 16.5V20"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  chevLeft: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M15 5l-7 7 7 7"/></svg>',
  chevRight: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M9 5l7 7-7 7"/></svg>',
  caret: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 9l6 6 6-6"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6"/><path d="M15.2 15.2L20 20"/></svg>',
  swirl:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3a9 9 0 1 0 9 9"/><path d="M12 7a5 5 0 1 0 5 5"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/></svg>',
  echo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="6" cy="12" r="2.5" fill="currentColor"/><circle cx="13" cy="12" r="2.5"/><circle cx="20" cy="12" r="2.5" opacity="0.5"/></svg>',
  logo: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="currentColor"/><path d="M12 12L18 6" stroke="#050505" stroke-width="2.6" stroke-linecap="round"/><circle cx="12" cy="12" r="1.7" fill="#050505"/></svg>',
} as const;

export type IconName = keyof typeof ICONS;

export function icon(name: IconName, className?: string): SVGSVGElement {
  const template = document.createElement('template');
  template.innerHTML = ICONS[name];
  const el = template.content.firstElementChild as SVGSVGElement;
  el.setAttribute('aria-hidden', 'true');
  if (className) el.classList.add(...className.split(' '));
  return el;
}

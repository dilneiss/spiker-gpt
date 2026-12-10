import { t, ui } from './i18n.js';

/**
 * The first-run tour (#1833, Haz's review): offered once after Setup, never started by itself.
 * Three steps, each one sentence beside the real control with a ring around it: the composer with
 * its modes, Projects, and Review. Next and Skip tour; Enter/→ next, ← back, Escape skips. It only
 * points: nothing is clicked, sent or changed. A step whose control is not on screen (a collapsed
 * sidebar, a narrow window) is left out. Afterwards focus is back in the composer, and the tour is
 * never offered again; Settings can replay it.
 */

interface Step { target: string; text: () => string }
interface SetupStep extends Step { section: string }

const STEPS: Step[] = [
  { target: 'composer', text: () => t('Write your task here, and pick Normal, Plan or Goal for how ChatGPT works on it.') },
  { target: 'addProject', text: () => t('A project is a folder you approve, and its chats start there.') },
  { target: 'rightDockToggle', text: () => t('This panel holds Review, with every change ChatGPT made to your files.') }
];

const SETUP_STEPS: SetupStep[] = [
  { section: "browser", target: "[data-step=\"browser\"] :is(#useCosBrowser, #openChatGptBrowser, #openExtensionSettings, #openFirefoxAddon)", text: () => t("Choose your browser, then open ChatGPT and sign in. Back here, follow the steps to connect the extension.") },
  { section: "browser", target: "[data-step=\"browser\"] :is(#bridgeFolder, #showCosBrowser, #openSelectedChatGpt)", text: () => t("Open the extension folder and select it in the browser, or use the built-in browser. Sign in to ChatGPT and return here.") },
  { section: "folder", target: "#wizAddFolder, #wizManageFolders", text: () => t("Choose a folder for your first project. Start with a test folder containing files you are comfortable sharing.") },
  { section: "access", target: "#accessTitle", text: () => t("Choose the permissions for the folder. Read only is enough to ask SpikerGPT to list or explain files. Choose Files and terminal when you want edits and commands.") },
  { section: "tunnel", target: "[data-step=\"tunnel\"] button[data-link], #tunnelId", text: () => t("Open the OpenAI Platform, create a tunnel, then paste its ID in the field below. Use the same ChatGPT workspace you will connect.") },
  { section: "key", target: "[data-step=\"key\"] button[data-link], #apiKey", text: () => t("Create a restricted key with Tunnels: Read and Use. Paste it only in the API key field on this page.") },
  { section: "connect", target: "#wizConnect", text: () => t("Click Connect after filling in the tunnel ID and key. Wait until the status shows Connected.") },
  { section: "chatgpt", target: "[data-step=\"chatgpt\"] button[data-link]", text: () => t("Open ChatGPT Plugins and add a custom MCP app. Copy the SpikerGPT Core name and connection details from the card below.") },
  { section: "ready", target: "#readyStart, #readyTitle", text: () => t("Check the items on this card. Once setup is ready, click Start a chat. Try asking which files are in the folder you approved.") }
];

const GAP = 12;

/** `markDone` says whether the once-only answer was saved; the caller tells the person when it was not. */
export function initTour(deps: { markDone(): Promise<boolean>; setupSections(): readonly string[]; openSetupSection(section: string): void }): { offer(): void; start(): void; startSetup(): void; stop(): void } {
  const $ = (id: string) => document.getElementById(id)!;
  const offerBar = $('tourOffer'), card = $('tourCard'), ring = $('tourRing');
  const text = $('tourText'), stepLabel = $('tourStep');
  const next = $('tourNext') as HTMLButtonElement, back = $('tourBack') as HTMLButtonElement;
  let setup = false;
  let steps: Step[] = [];
  let index = 0;
  let target: HTMLElement | null = null;

  // On screen for real: not hidden by an attribute or a style, with a box inside the window.
  const shown = (node: HTMLElement | null): node is HTMLElement => {
    if (!node || node.closest('[hidden]')) return false;
    for (let at: HTMLElement | null = node; at; at = at.parentElement) {
      const style = window.getComputedStyle(at);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
    }
    const box = node.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.right > 0 && box.bottom > 0 && box.left < window.innerWidth && box.top < window.innerHeight;
  };

  function findTarget(step: Step): HTMLElement | null {
    if (!setup) return document.getElementById(step.target);
    const matches = [...document.querySelectorAll<HTMLElement>(step.target)];
    const section = document.querySelector<HTMLElement>(`[data-step="${(step as SetupStep).section}"] h3`);
    if (section) matches.push(section);
    return matches.find(node => node.getClientRects().length && !node.closest('[hidden]')) ?? null;
  }

  function place(): void {
    if (!target) return;
    const box = target.getBoundingClientRect();
    if (setup && !shown(target)) { ring.hidden = true; return; }
    ring.hidden = false;
    // 4 px around the control, but never past the window's edge (a control in its corner).
    const left = Math.max(2, box.left - 4), top = Math.max(2, box.top - 4);
    const right = Math.min(window.innerWidth - 2, box.right + 4), bottom = Math.min(window.innerHeight - 2, box.bottom + 4);
    // The ring's corners run parallel to the control's: each corner its own radius, plus the 4 px
    // between them (the composer under a dock row has 12 px top and 22 px bottom corners).
    const computed = window.getComputedStyle(target);
    const corner = (name: 'borderTopLeftRadius' | 'borderTopRightRadius' | 'borderBottomRightRadius' | 'borderBottomLeftRadius') =>
      `${(parseFloat(computed[name]) || 0) + 4}px`;
    Object.assign(ring.style, { left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px`,
      borderTopLeftRadius: corner('borderTopLeftRadius'), borderTopRightRadius: corner('borderTopRightRadius'),
      borderBottomRightRadius: corner('borderBottomRightRadius'), borderBottomLeftRadius: corner('borderBottomLeftRadius') });
    // Beside the control: below it when there is room, else above; kept inside the window.
    // The width first: the text wraps by it, and the height (measured next) follows.
    const width = Math.min(320, window.innerWidth - 2 * GAP);
    card.style.width = `${width}px`;
    const height = card.offsetHeight || 120;
    // Clear of the ring (4 px outside the control) by the gap.
    const below = box.bottom + 4 + GAP + height <= window.innerHeight;
    const cardTop = below ? box.bottom + 4 + GAP : Math.max(GAP, box.top - 4 - GAP - height);
    const cardLeft = Math.min(Math.max(GAP, box.left), window.innerWidth - width - GAP);
    Object.assign(card.style, { left: `${cardLeft}px`, top: `${cardTop}px` });
  }

  /** A step whose control left the screen (a narrower window, a collapsed sidebar) is left out, the current one too. */
  function onResize(): void {
    if (setup) { place(); return; }
    const current = steps[index];
    const stays = shown(target);
    steps = steps.filter(step => step === current ? stays : shown(document.getElementById(step.target)));
    if (!steps.length) { end(); return; }
    // A resize repaints without taking the focus from where the person is typing.
    index = stays ? steps.indexOf(current!) : Math.min(index, steps.length - 1);
    paint(false);
  }

  function paint(moveFocus = true): void {
    target?.classList.remove('is-tour-target');
    const step = steps[index]!;
    if (setup) deps.openSetupSection((step as SetupStep).section);
    target = findTarget(step);
    if (setup && target) target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    target?.classList.add('is-tour-target');
    ui(text, 'textContent', step.text);
    const at = index + 1, of = steps.length;
    ui(stepLabel, 'textContent', () => t('{0} of {1}', [at, of]));
    ui(next, 'textContent', () => index === steps.length - 1 ? t('Done') : t('Next'));
    back.hidden = !setup;
    back.disabled = index === 0;
    ring.hidden = !target;
    card.hidden = false;
    place();
    if (moveFocus) next.focus();
  }

  /** Takes the tour off the screen; only Done and Skip (end) also record the once-only answer. */
  function hide(): void {
    target?.classList.remove('is-tour-target');
    target = null;
    card.hidden = true;
    ring.hidden = true;
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    document.removeEventListener('scroll', place, true);
  }
  function end(): void {
    hide();
    if (setup) { $('setupGuideStart').focus({ preventScroll: true }); return; }
    void deps.markDone().catch(() => undefined);
    (document.getElementById('chatInput') as HTMLTextAreaElement | null)?.focus();
  }

  function go(delta: number): void {
    if (setup) {
      const nextIndex = index + delta;
      if (nextIndex >= steps.length) end();
      else if (nextIndex >= 0) { index = nextIndex; paint(); }
      return;
    }
    // A control can leave the screen without a resize (a sidebar collapsed by a click): its step is
    // dropped like on a resize, the current one too, so the count only names steps still shown.
    const current = steps[index]!;
    const stays = shown(target);
    steps = steps.filter(step => step === current || shown(document.getElementById(step.target)));
    const at = steps.indexOf(current);
    let to = at + delta;
    if (!stays) { steps.splice(at, 1); if (delta > 0) to = at; }
    if (!steps.length || to >= steps.length) { end(); return; }
    if (to < 0) {
      // Back from the first step: nothing to go to, unless the current one left (then the next is shown).
      if (stays) return;
      to = 0;
    }
    index = to;
    paint();
  }

  function onKey(event: KeyboardEvent): void {
    // The card does not trap the focus: keys elsewhere, the composer's included, stay theirs.
    if (card.hidden || !card.contains(document.activeElement)) return;
    if (event.key === 'Escape') { event.preventDefault(); end(); }
    // Enter on another button (Skip tour) does what that button says.
    else if (event.key === 'ArrowRight' || (event.key === 'Enter' && !((event.target as Element | null)?.tagName === 'BUTTON' && event.target !== next))) { event.preventDefault(); go(1); }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); go(-1); }
  }

  function start(): void {
    hide();
    setup = false;
    offerBar.hidden = true;
    steps = STEPS.filter(step => shown(document.getElementById(step.target)));
    if (!steps.length) { void deps.markDone().catch(() => undefined); return; }
    index = 0;
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    paint();
  }

  function startSetup(): void {
    hide();
    setup = true;
    const sections = deps.setupSections();
    steps = SETUP_STEPS.filter(step => sections.includes(step.section));
    if (!steps.length) return;
    index = 0;
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    document.addEventListener('scroll', place, true);
    paint();
  }

  next.addEventListener('click', () => go(1));
  back.addEventListener('click', () => go(-1));
  $('tourSkip').addEventListener('click', () => end());
  $('tourOfferYes').addEventListener('click', () => start());
  $('tourOfferNo').addEventListener('click', () => { offerBar.hidden = true; void deps.markDone().catch(() => undefined); });

  // Leaving the chat screen (Settings, a library) ends a running tour quietly: its card would point at
  // controls that are no longer shown. Neither Skip nor Done: Settings can still replay it.
  return { offer() { offerBar.hidden = false; }, start, startSetup, stop() { if (!card.hidden) hide(); } };
}

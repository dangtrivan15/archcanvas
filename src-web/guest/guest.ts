import { createGuestKeys, type GuestKeys } from './keys';

/**
 * The page a workbench is a guest in: the whole website, or a box a host page gave it. React-free, so non-React code
 * can be handed one.
 */
export interface Guest {
  /** Where the workbench hears keys: the window on the website, the box in an embed. */
  readonly keyTarget: Window | HTMLElement;
  readonly keys: GuestKeys;
  /** The element that holds all the workbench draws, its app and its pop-ups: `<html>` on the website, the box in an embed. */
  readonly themeElement: HTMLElement;
  /** Where pop-ups are drawn: Radix's default on the website (`undefined`), the box's pop-up layer in an embed. */
  readonly popupContainer: HTMLElement | undefined;
}

/** What a host page's box is made of: `.ac-root`, holding the app and its pop-ups. */
export interface EmbedParts {
  box: HTMLElement;
  app: HTMLElement;
  popups: HTMLElement;
  openExternal(url: string): void;
}

let website: Guest | undefined;

/** The website's guest, one per page. Built on the first call, so importing this module touches no page globals. */
export function websiteGuest(): Guest {
  website ??= {
    keyTarget: window,
    keys: createGuestKeys(() => window, () => document.documentElement),
    themeElement: document.documentElement,
    // Not `document.body`: given any container, Radix's Portal draws its content one render sooner than by default.
    popupContainer: undefined,
  };
  return website;
}

export function createEmbedGuest(parts: EmbedParts): Guest {
  return {
    keyTarget: parts.box,
    keys: createGuestKeys(() => parts.box, () => parts.box),
    themeElement: parts.box,
    popupContainer: parts.popups,
  };
}

/** The element a pop-up drawn by hand goes in, as Radix's would. */
export function popupParent(guest: Guest): HTMLElement {
  return guest.popupContainer ?? document.body;
}

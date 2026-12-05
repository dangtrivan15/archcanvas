import { useState } from 'react';

export interface Draft {
  /** What the field shows. */
  value: string;
  set(value: string): void;
  /** The value the field was loaded from: the source as of the last render. */
  loaded: string;
  /** Whether the user changed the field from what it was loaded with. Only then is it saved. */
  changed: boolean;
  /** Starts over from the source, dropping what the user typed. */
  reset(): void;
}

/**
 * A text field's local value while the user edits it.
 *
 * The source can change under an open field: the base finishes loading or fails,
 * the base or this project's file is rewritten on disk. A field the user hasn't
 * changed follows the source; one they have changed keeps their text. Either way
 * `loaded` is the current source, so a save writes only what the user changed and
 * never a value the panel happened to be showing.
 */
export function useDraft(source: string): Draft {
  const [state, setState] = useState({ value: source, loaded: source });
  let current = state;
  if (state.loaded !== source) {
    current = { value: state.value === state.loaded ? source : state.value, loaded: source };
    // Adjusting state while rendering: React re-renders before anything is committed.
    setState(current);
  }
  return {
    value: current.value,
    set: (value) => setState((s) => ({ ...s, value })),
    loaded: current.loaded,
    changed: current.value !== current.loaded,
    reset: () => setState({ value: source, loaded: source }),
  };
}

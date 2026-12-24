import { useEffect } from 'react';
import { useGuest } from './context';

/**
 * Holds the box modal for as long as it is mounted, so it goes inside a modal pop-up's content: content is mounted only
 * while the pop-up is drawn. Draws nothing, and does nothing on the website.
 */
export function BoxModalHold() {
  const guest = useGuest();
  useEffect(() => (guest.modal === 'box' ? guest.holdModal() : undefined), [guest]);
  return null;
}

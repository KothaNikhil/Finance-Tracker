import { useEffect, useRef, useState, type RefObject } from 'react';

const POPOVER_ROLES = '[role="dialog"], [role="menu"], [role="listbox"]';
const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]';

function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((element) => element.getClientRects().length > 0);
}

function isTopmostModal(root: HTMLElement): boolean {
  const modals = document.querySelectorAll('[aria-modal="true"]');
  return modals[modals.length - 1] === root;
}

/**
 * Keyboard focus for a modal dialog. On open, focus moves inside (an `autoFocus` child or a
 * `[data-autofocus]` element, which may be the dialog itself, wins; else the first control). Tab and Shift+Tab stay inside, Escape calls `onEscape` when
 * given, and focus goes back to the control that opened the dialog when it closes. Only the topmost
 * `aria-modal` dialog reacts to keys, so a dialog opened from another dialog behaves on its own.
 */
export function useModalFocus(ref: RefObject<HTMLElement | null>, onEscape?: () => void): void {
  // Read during the first render: React's autoFocus runs before effects and would hide the opener.
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));
  const escapeRef = useRef(onEscape);
  useEffect(() => {
    escapeRef.current = onEscape;
  }, [onEscape]);

  useEffect(() => {
    const root = ref.current;
    if (!root) return undefined;
    if (!root.contains(document.activeElement)) {
      const preferred = root.matches('[data-autofocus]') ? root : root.querySelector<HTMLElement>('[data-autofocus]');
      (preferred ?? focusables(root)[0] ?? root).focus();
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTopmostModal(root)) return;
      if (event.key === 'Escape' && escapeRef.current) {
        event.preventDefault();
        event.stopPropagation();
        escapeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const active = document.activeElement;
      // A popover opened from the dialog but rendered outside it keeps its own Tab order.
      if (active && !root.contains(active) && active.closest(POPOVER_ROLES)) return;
      const items = focusables(root);
      if (!items.length) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (!root.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && (document.activeElement === first || document.activeElement === root)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      // StrictMode re-runs effects on a dialog that is still open; only a closed dialog hands focus back.
      const stillOpen = root.isConnected && root.getAttribute('aria-modal') === 'true';
      const focusLost = document.activeElement === document.body || root.contains(document.activeElement);
      if (!stillOpen && focusLost && opener?.isConnected) opener.focus();
    };
  }, [ref, opener]);
}

/** `useModalFocus` for an element that stays mounted: render it only while that element acts as a modal. */
export function ModalFocus({ target, onEscape }: { target: RefObject<HTMLElement | null>; onEscape?: () => void }) {
  useModalFocus(target, onEscape);
  return null;
}

import { useEffect } from 'react';

const APP = 'Food Rescue Network';

/** Sets the browser tab title, which screen readers announce after navigation. */
export function useDocumentTitle(title: string | undefined): void {
  useEffect(() => {
    document.title = title ? `${title} · ${APP}` : APP;
  }, [title]);
}

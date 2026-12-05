import { useEffect, useRef, type ReactNode } from 'react';
import { errorMessage } from '../lib/useAsync';

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="state" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      {label}
    </div>
  );
}

/** `pageHeading`: this message is the whole page, so its title is the page's h1. */
export function EmptyState({
  title,
  children,
  pageHeading = false,
}: {
  title: string;
  children?: ReactNode;
  pageHeading?: boolean;
}) {
  const Title = pageHeading ? 'h1' : 'p';
  return (
    <div className="state state-empty">
      <Title className="state-title">{title}</Title>
      {children}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <div className="state state-error" role="alert">
      <p className="state-title">Couldn't load this</p>
      <p>{errorMessage(error)}</p>
      {onRetry && (
        <button type="button" className="btn" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function Notice({
  kind,
  children,
  onDismiss,
  focusOnShow = false,
}: {
  kind: 'success' | 'error';
  children: ReactNode;
  onDismiss?: () => void;
  /**
   * Move focus here when shown. Use it for the result of an action whose
   * button disappears or is disabled, so keyboard focus isn't lost and screen
   * readers read the message.
   */
  focusOnShow?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusOnShow) ref.current?.focus();
  }, [focusOnShow]);
  return (
    <div
      ref={ref}
      tabIndex={focusOnShow ? -1 : undefined}
      className={`notice notice-${kind}`}
      role={kind === 'error' ? 'alert' : 'status'}
    >
      <div>{children}</div>
      {onDismiss && (
        <button type="button" className="notice-close" onClick={onDismiss} aria-label="Dismiss message">
          <span aria-hidden="true">×</span>
        </button>
      )}
    </div>
  );
}

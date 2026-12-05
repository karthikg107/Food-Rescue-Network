import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

/**
 * A button that asks "are you sure?" in place. Keyboard focus moves to
 * "Keep it" when the question opens and back to the button when it closes,
 * so it is never dropped. Escape also closes it.
 */
export function ConfirmAction({
  label,
  context,
  question,
  confirmLabel,
  busyLabel,
  busy = false,
  onConfirm,
  triggerClassName = 'btn',
}: {
  label: string;
  /** Extra words for screen readers, e.g. which listing this button is for. */
  context?: string;
  question: ReactNode;
  confirmLabel: string;
  busyLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  triggerClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const questionId = useId();

  useEffect(() => {
    if (open) {
      keepRef.current?.focus();
    } else if (returnFocus.current) {
      returnFocus.current = false;
      triggerRef.current?.focus();
    }
  }, [open]);

  const close = () => {
    returnFocus.current = true;
    setOpen(false);
  };

  if (!open) {
    return (
      <button ref={triggerRef} type="button" className={triggerClassName} onClick={() => setOpen(true)}>
        {label}
        {context && <span className="sr-only"> {context}</span>}
      </button>
    );
  }
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape from the buttons inside closes it
    <div
      className="confirm"
      role="group"
      aria-labelledby={questionId}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) close();
      }}
    >
      <span id={questionId}>{question}</span>
      <button type="button" className="btn btn-danger" disabled={busy} onClick={onConfirm}>
        {busy ? busyLabel : confirmLabel}
      </button>
      <button ref={keepRef} type="button" className="btn btn-quiet" disabled={busy} onClick={close}>
        Keep it
      </button>
    </div>
  );
}

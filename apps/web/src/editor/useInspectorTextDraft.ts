import { useEffect, useRef, useState } from 'react';

/**
 * Keeps an inspector text draft aligned with its server value without letting
 * an external refresh silently overwrite unsent edits.
 */
export function useInspectorTextDraft(serverValue: string) {
  const [value, setValue] = useState(serverValue);
  const baseRef = useRef(serverValue);
  const dirty = value !== baseRef.current;
  const conflicted = dirty && serverValue !== baseRef.current;

  useEffect(() => {
    if (serverValue === baseRef.current) return;
    if (dirty) return;
    baseRef.current = serverValue;
    setValue(serverValue);
  }, [serverValue, dirty]);

  return {
    value,
    setValue,
    dirty,
    conflicted,
    /** Marks the validated value as the clean baseline on submit. */
    markSubmitted(nextValue: string) {
      baseRef.current = nextValue;
      setValue(nextValue);
    },
    /** Discards the local draft and loads the latest server value. */
    reload() {
      baseRef.current = serverValue;
      setValue(serverValue);
    },
  };
}

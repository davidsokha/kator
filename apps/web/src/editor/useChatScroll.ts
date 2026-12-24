import { useLayoutEffect, useRef, useState } from 'react';

export function useChatScroll(threadKey: string | undefined) {
  const thread = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [away, setAway] = useState(false);
  function onScroll() {
    const el = thread.current;
    if (!el || !el.clientHeight) return;
    following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
    setAway(!following.current);
  }
  function jump() {
    following.current = true;
    setAway(false);
    const el = thread.current;
    if (el) el.scrollTop = el.scrollHeight;
  }
  useLayoutEffect(jump, [threadKey]);
  useLayoutEffect(() => {
    const el = thread.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (!el.clientHeight) return;
      if (following.current) el.scrollTop = el.scrollHeight;
      else onScroll();
    });
    observer.observe(el);
    observer.observe(el.firstElementChild!);
    return () => observer.disconnect();
  }, []);
  return { thread, away, onScroll, jump };
}

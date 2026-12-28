import { useEffect, useRef } from 'react';

declare global {
  interface Window {
    /** Called by MainActivity.java. True when Back was used up inside the app. */
    ironpulseBack?: () => boolean;
  }
}

const handlers: (() => boolean | void)[] = [];
if (typeof window !== 'undefined') {
  window.ironpulseBack = () => {
    const top = handlers[handlers.length - 1];
    return top !== undefined && top() !== false;
  };
}

/** Runs when the phone's Back button is pressed while this is the last thing opened. Return false to pass. */
export function useBackButton(onBack: () => boolean | void): void {
  const latest = useRef(onBack);
  latest.current = onBack;
  useEffect(() => {
    const handler = () => latest.current();
    handlers.push(handler);
    return () => {
      handlers.splice(handlers.indexOf(handler), 1);
    };
  }, []);
}

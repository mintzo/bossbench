import { useSyncExternalStore } from 'react';

export const reducedMotionQuery = '(prefers-reduced-motion: reduce)';

const motionAllowed = () => !window.matchMedia(reducedMotionQuery).matches;

export function useMotionAllowed(): boolean {
  return useSyncExternalStore(subscribeToPreference, motionAllowed, () => false);
}

function subscribeToPreference(onChange: () => void) {
  const preference = window.matchMedia(reducedMotionQuery);
  preference.addEventListener('change', onChange);
  return () => preference.removeEventListener('change', onChange);
}

export function motionTiming(element: HTMLElement, kind: 'message' | 'card' | 'feed' | 'phase'): KeyframeAnimationOptions {
  const styles = getComputedStyle(element);
  const duration = styles.getPropertyValue(`--motion-${kind}`).trim();
  return {
    duration: Number.parseFloat(duration) * (duration.endsWith('ms') ? 1 : 1000),
    easing: styles.getPropertyValue('--motion-ease').trim(),
  };
}

/**
 * The site's motion layer: small, dependency-free hooks.
 *
 * Rules every hook follows:
 * - content is visible by default; motion only enhances it (`data-motion="on"` arms the hidden
 *   starting state, and only when the visitor has not asked for reduced motion)
 * - nothing animates off screen: loops are tied to an IntersectionObserver
 * - transforms and opacity only, on the compositor
 */
import { useEffect, useRef, useState, type RefObject } from 'react';

export const prefersReducedMotion = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export const isCoarsePointer = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  && window.matchMedia('(pointer: coarse)').matches;

export function useReducedMotion() {
  const [reduced, setReduced] = useState(prefersReducedMotion);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduced(query.matches);
    query.addEventListener?.('change', onChange);
    return () => query.removeEventListener?.('change', onChange);
  }, []);
  return reduced;
}

/**
 * Marks `[data-reveal]` and `.vl-words` descendants of `root` with `.is-in` as they enter.
 * One observer for the whole page.
 */
export function useRevealAll(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = root.current;
    if (!element || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-in');
          observer.unobserve(entry.target);
        }
      }
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.12 });
    const scan = () => element.querySelectorAll('[data-reveal]:not(.is-in), .vl-words:not(.is-in)').forEach((node) => observer.observe(node));
    scan();
    // Sections load lazily: watch for their content arriving.
    const mutations = new MutationObserver(scan);
    mutations.observe(element, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      mutations.disconnect();
    };
  }, [root]);
}

/** True while the element is (nearly) on screen. */
export function useInView<T extends Element>(ref: RefObject<T | null>, margin = '120px') {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return undefined;
    }
    const observer = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting), { rootMargin: margin });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, margin]);
  return inView;
}

/**
 * 0 when the element's top reaches the bottom of the viewport, 1 when its bottom reaches the top.
 * With `sticky`, 0..1 spans the element's scrollable length instead (for pinned stories).
 */
export function useScrollProgress<T extends HTMLElement>(ref: RefObject<T | null>, sticky = false) {
  const [progress, setProgress] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const rect = element.getBoundingClientRect();
      const viewport = window.innerHeight;
      const value = sticky
        ? -rect.top / Math.max(1, rect.height - viewport)
        : (viewport - rect.top) / (viewport + rect.height);
      setProgress(Math.min(1, Math.max(0, value)));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [ref, sticky]);
  return progress;
}

/** Tweens towards `target` with an ease-out curve. Jumps when motion is reduced. */
export function useAnimatedNumber(target: number, duration = 700) {
  const [value, setValue] = useState(target);
  const from = useRef(target);
  const current = useRef(target);
  const instant = prefersReducedMotion() || duration <= 0;
  useEffect(() => {
    if (instant) {
      current.current = target;
      return undefined;
    }
    from.current = current.current;
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - (1 - t) ** 4;
      const next = from.current + (target - from.current) * eased;
      current.current = next;
      setValue(next);
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, duration, instant]);
  return instant ? target : value;
}

/** Magnetic pull towards the pointer, for primary buttons on fine pointers only. */
export function useMagnetic<T extends HTMLElement>(strength = 0.25) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element || prefersReducedMotion() || isCoarsePointer()) return undefined;
    const move = (event: PointerEvent) => {
      const rect = element.getBoundingClientRect();
      element.style.setProperty('--mx', `${(event.clientX - rect.left - rect.width / 2) * strength}px`);
      element.style.setProperty('--my', `${(event.clientY - rect.top - rect.height / 2) * strength}px`);
    };
    const leave = () => {
      element.style.setProperty('--mx', '0px');
      element.style.setProperty('--my', '0px');
    };
    element.addEventListener('pointermove', move);
    element.addEventListener('pointerleave', leave);
    return () => {
      element.removeEventListener('pointermove', move);
      element.removeEventListener('pointerleave', leave);
    };
  }, [strength]);
  return ref;
}

/** Smooth-scrolls to a section, landing below the floating header. */
export function scrollToSection(id: string) {
  const target = document.getElementById(id);
  if (!target) return;
  const top = target.getBoundingClientRect().top + window.scrollY - 72;
  window.scrollTo({ top, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  if (window.location.hash !== `#${id}`) window.history.replaceState(null, '', `#${id}`);
}

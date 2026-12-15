'use client';

import { useEffect, useRef, useState } from 'react';

export function useHorizontalScrollAffordance<T extends HTMLElement>(ref: React.RefObject<T | null>, activeKey = '') {
  const [edges, setEdges] = useState({ left: false, right: false });
  const alignedOnce = useRef(false);
  useEffect(() => {
    const scroller = ref.current;
    if (!scroller) return;
    let frame = 0;
    const measure = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
        setEdges({ left: scroller.scrollLeft > 1, right: scroller.scrollLeft < maxScroll - 1 });
      });
    };
    const alignSelected = () => {
      if (!activeKey) return measure();
      const selected = scroller.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      if (!selected) return measure();
      const inset = 8;
      const visibleLeft = scroller.scrollLeft + inset;
      const visibleRight = scroller.scrollLeft + scroller.clientWidth - inset;
      const selectedLeft = selected.offsetLeft;
      const selectedRight = selectedLeft + selected.offsetWidth;
      let nextLeft = scroller.scrollLeft;
      if (selectedLeft < visibleLeft) nextLeft = selectedLeft - inset;
      else if (selectedRight > visibleRight) nextLeft = selectedRight - scroller.clientWidth + inset;
      if (Math.abs(nextLeft - scroller.scrollLeft) > 1) {
        scroller.scrollTo({ left: Math.max(0, nextLeft), behavior: alignedOnce.current ? 'smooth' : 'auto' });
      }
      alignedOnce.current = true;
      measure();
    };
    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    resizeObserver?.observe(scroller);
    Array.from(scroller.children).forEach((child) => resizeObserver?.observe(child));
    scroller.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    void document.fonts?.ready.then(measure);
    alignSelected();
    return () => {
      window.cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      scroller.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
  }, [activeKey, ref]);
  return edges;
}

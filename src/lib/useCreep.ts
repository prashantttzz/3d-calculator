import { useEffect, useRef, useState } from 'react';

/** PrusaSlicer reports progress at these points; between them we ease forward slowly. */
const MILESTONES = [2, 10, 20, 30, 45, 65, 70, 88, 90, 99, 100];

/**
 * Shows the slicer's reported percentage, creeping slowly towards the next
 * milestone in between reports so the bar never looks frozen (never passes it).
 */
export function useCreep(target: number | null): number | null {
  const [value, setValue] = useState<number | null>(target);
  const targetRef = useRef(target);
  useEffect(() => {
    targetRef.current = target;
    if (target === null) {
      setValue(null);
      return;
    }
    setValue((v) => (v === null || v < target ? target : v));
  }, [target]);
  useEffect(() => {
    const id = window.setInterval(() => {
      const t = targetRef.current;
      if (t === null) return;
      const ceiling = (MILESTONES.find((m) => m > t) ?? 100) - 0.5;
      setValue((v) => {
        const cur = v === null ? t : Math.max(v, t);
        return cur >= ceiling ? cur : cur + (ceiling - cur) * 0.06;
      });
    }, 400);
    return () => window.clearInterval(id);
  }, []);
  return value;
}

import { animate } from 'framer-motion';
import { useEffect, useRef, useState } from 'react';

interface AnimatedNumberProps {
  value: number;
  format: (value: number) => string;
  duration?: number;
}

export function AnimatedNumber({ value, format, duration = 1 }: AnimatedNumberProps) {
  const [display, setDisplay] = useState(0);
  const previous = useRef(0);
  const latest = useRef(0);

  useEffect(() => {
    const controls = animate(previous.current, value, {
      duration,
      ease: [0.16, 1, 0.3, 1],
      onUpdate: (current) => {
        latest.current = current;
        setDisplay(current);
      },
      onComplete: () => {
        previous.current = value;
      },
    });

    return () => {
      controls.stop();
      previous.current = latest.current;
    };
  }, [value, duration]);

  return <span>{format(display)}</span>;
}

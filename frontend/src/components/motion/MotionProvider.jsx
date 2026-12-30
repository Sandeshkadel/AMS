import { MotionConfig } from 'motion/react';

export default function MotionProvider({ children }) {
  return (
    <MotionConfig
      reducedMotion="user"
      transition={{ duration: 0.16, ease: 'easeOut' }}
    >
      {children}
    </MotionConfig>
  );
}

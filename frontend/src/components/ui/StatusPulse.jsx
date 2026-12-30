import { motion, useReducedMotion } from 'motion/react';

export default function StatusPulse({ active = false, label, className = '' }) {
  const reduceMotion = useReducedMotion();

  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <span className="relative flex h-2.5 w-2.5">
        {active && !reduceMotion && (
          <motion.span
            className="absolute inset-0 rounded-full bg-emerald-400"
            initial={{ opacity: 0.5, scale: 1 }}
            animate={{ opacity: 0, scale: 2.15 }}
            transition={{ duration: 1.5, repeat: Infinity, ease: 'easeOut' }}
          />
        )}
        <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${active ? 'bg-emerald-500' : 'bg-slate-400'}`} />
      </span>
      {label && <span>{label}</span>}
    </span>
  );
}

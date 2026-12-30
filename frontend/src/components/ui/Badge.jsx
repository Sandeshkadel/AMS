const VARIANTS = {
  green: 'badge-green',
  red: 'badge-red',
  yellow: 'badge-yellow',
  blue: 'badge-blue',
  indigo: 'badge-indigo',
  purple: 'badge-purple',
  orange: 'badge-orange',
  gray: 'badge-gray',
};

export default function Badge({ variant = 'gray', dot, className = '', children }) {
  return (
    <span className={`${VARIANTS[variant] || VARIANTS.gray} ${className}`}>
      {dot && <span className={`dot ${dot === true ? 'bg-current' : ''}`} style={dot === true ? {} : { backgroundColor: dot }} />}
      {children}
    </span>
  );
}

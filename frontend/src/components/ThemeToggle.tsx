import { useTheme } from '../context/ThemeContext';
import { hapticImpact } from '../lib/haptics';
import { Icon } from '../crm/ui/icons';

export interface ThemeToggleProps {
  className?: string;
  showLabel?: boolean;
}

export const ThemeToggle = ({ className = '', showLabel = false }: ThemeToggleProps) => {
  const { theme, toggleTheme } = useTheme();
  const isDark = theme === 'dark';

  const handleToggle = () => {
    hapticImpact('light');
    toggleTheme();
  };

  return (
    <button
      type="button"
      onClick={handleToggle}
      title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      // `crm` scopes the design tokens, so the toggle looks the same wherever it is mounted,
      // including the operator pages that sit outside the workspace shell.
      className={`crm pressable group inline-flex h-8 items-center gap-1.5 rounded-ctl border border-line bg-surface px-2 text-meta font-medium text-fg-muted shadow-[var(--shadow-1)] hover:border-line-strong hover:text-fg ${className}`}
    >
      <Icon
        name={isDark ? 'sun' : 'moon'}
        size={15}
        className={`transition-transform duration-300 ${isDark ? 'text-caution group-hover:rotate-45' : 'group-hover:-rotate-12'}`}
      />
      {showLabel ? (
        <span>{isDark ? 'Light mode' : 'Dark mode'}</span>
      ) : (
        <span className="hidden xl:inline">{isDark ? 'Light' : 'Dark'}</span>
      )}
    </button>
  );
};

export default ThemeToggle;


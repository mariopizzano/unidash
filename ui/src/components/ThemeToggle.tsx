import { useTheme } from '../hooks/useTheme';
import { Icon } from './ui';

export function ThemeToggle(): JSX.Element {
  const { theme, toggleTheme } = useTheme();
  const label = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';

  return (
    <button
      type="button"
      className="pmx-header-btn pmx-theme-toggle"
      title={label}
      aria-label={label}
      aria-pressed={theme === 'dark'}
      onClick={toggleTheme}
    >
      <span className="pmx-theme-icon pmx-theme-icon-sun" aria-hidden="true">
        <Icon name="i-sun" size={16} />
      </span>
      <span className="pmx-theme-icon pmx-theme-icon-moon" aria-hidden="true">
        <Icon name="i-moon" size={16} />
      </span>
    </button>
  );
}

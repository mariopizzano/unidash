import { createRoot } from 'react-dom/client';
import { App } from './App';
import { initTheme } from './lib/theme';
import '@xterm/xterm/css/xterm.css';
import './css/base.css';
import './css/shell.css';
import './css/components.css';
import './css/overlays.css';
import './css/views.css';
import './css/charts.css';
import './css/pbs.css';
import './css/npm.css';
import './css/plugins.css';
import './css/tabs.css';

initTheme();

const container = document.getElementById('root');
if (!container) throw new Error('#root is missing from index.html');

createRoot(container).render(<App />);

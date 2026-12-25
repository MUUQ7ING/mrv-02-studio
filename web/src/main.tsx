import './styles/layers.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import '@fontsource-variable/archivo';
import '@fontsource-variable/doto/wght.css';
import '@fontsource-variable/space-grotesk/wght.css';
import '@fontsource/space-mono/latin-400.css';
import './styles/flat.css';
import './styles/matte-shell.css';
import './styles/workstation-lighting.css';
import './styles/workstation-3d.css';
import './styles/nothing-dark.css';
import './styles/track-editor.css';
import './styles/sequence-editor.css';
import './styles/workstation-layout.css';
import './styles/outer-chrome.css';

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

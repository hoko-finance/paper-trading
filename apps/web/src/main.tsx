import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'react-toastify/ReactToastify.css';
import { App } from './App';
import { HOST } from './host-edition';
import './index.css';
import { installPreloadErrorReload } from './lib/preload-error-reload';
import { initTelemetry } from './lib/telemetry';
import { Providers } from './providers';

initTelemetry();

HOST.bootEdition();

installPreloadErrorReload();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Providers>
      <App />
    </Providers>
  </StrictMode>,
);

import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { AppProvider } from './context/AppContext';
import { DrawingProvider } from './context/DrawingContext';
import { PhotoProvider } from './context/PhotoContext';
import { isAndroidApp } from './native';
import './index.css';

// The Android app already carries every file, so only the browser version needs to save them.
if ('serviceWorker' in navigator && import.meta.env.PROD && !isAndroidApp) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Service worker registration failed (e.g. non-HTTPS non-localhost)
    });
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppProvider>
      <DrawingProvider>
        <PhotoProvider>
          <App />
        </PhotoProvider>
      </DrawingProvider>
    </AppProvider>
  </React.StrictMode>,
);

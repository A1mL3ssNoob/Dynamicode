import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles/index.css';
import { App } from './App';
import { installTrace } from './utils/trace';

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found');
}

installTrace();

createRoot(rootEl).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

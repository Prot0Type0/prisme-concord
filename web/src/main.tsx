import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { COHESION, setGlassTempo } from '@/components/liquid-glass/engine'
import { I18nProvider } from '@/lib/i18n'
import { App } from './App'
import './index.css'

// Configure Liquid Glass runtime behavior without modifying installed liquid-glass sources.
COHESION.on = false
setGlassTempo('quick')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </StrictMode>
)

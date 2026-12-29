import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './newLook.css'
import App from './App.tsx'
import CrashBoundary from './components/CrashBoundary.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CrashBoundary>
      <App />
    </CrashBoundary>
  </StrictMode>,
)

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { appConfig, canonicalWorkoutUrl } from '../config/app'
import { draftKey } from './guided-workout'

async function openApp() {
  // The production alias serves the app too. Only redirect before creating
  // storage, and only when there is positive evidence this is a fresh visit.
  const canonical = canonicalWorkoutUrl(location.href)
  if (canonical && navigator.onLine) {
    try {
      const databases = await indexedDB.databases()
      if (!databases.some(db => db.name === appConfig.databaseName) && localStorage.getItem(draftKey) === null) {
        location.replace(canonical)
        return
      }
    } catch { /* Keep access to this origin if its storage cannot be inspected. */ }
  }
  createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
}

void openApp()

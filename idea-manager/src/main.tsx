import { createRoot } from 'react-dom/client'
import { App } from './App'
import { CloudApp } from './CloudApp'
import './styles.css'

const cloud = import.meta.env.VITE_IDEA_CLOUD === '1'
createRoot(document.getElementById('root')!).render(cloud ? <CloudApp /> : <App />)
if (cloud && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => { void navigator.serviceWorker.register('/sw.js').catch(() => undefined) })
}

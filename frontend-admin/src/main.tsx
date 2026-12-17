import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { AuthProvider } from '@/contexts/AuthContext'
import { LanguageProvider } from '@/contexts/LanguageContext'
import { ThemeProvider } from '@/contexts/ThemeContext'
import { installGlobalPenClickFallback } from '@/lib/pen-click'
import App from './App'
import './styles/index.css'

installGlobalPenClickFallback()

const routerBasePath = new URL(import.meta.env.BASE_URL || '/', window.location.origin).pathname.replace(/\/+$/, '')

createRoot(document.getElementById('root')!).render(
  <BrowserRouter basename={routerBasePath || undefined}>
    <ThemeProvider>
      <LanguageProvider>
        <AuthProvider>
          <App />
        </AuthProvider>
      </LanguageProvider>
    </ThemeProvider>
  </BrowserRouter>
)

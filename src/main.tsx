import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { warmUpFonts } from './lib/fonts'
import './styles.css'

// canvas 描画で代替フォントが出ないよう、起動と同時に取り寄せ始める
void warmUpFonts()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

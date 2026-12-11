import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { isFileDrag } from './lib/fileAttachments'
import './styles/index.css'

// Outside the active conversation, a file drop must not navigate the window.
const ignoreUnhandledFileDrag = (event: DragEvent): void => {
  const transfer = event.dataTransfer
  if (event.defaultPrevented || !transfer || !isFileDrag(transfer)) return
  event.preventDefault()
  if (event.type === 'dragover') transfer.dropEffect = 'none'
}
window.addEventListener('dragover', ignoreUnhandledFileDrag)
window.addEventListener('drop', ignoreUnhandledFileDrag)

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)

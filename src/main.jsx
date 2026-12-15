import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './index.css'

// Discard persistent tokens from older versions.
window.localStorage.removeItem('invoiceAppToken')
window.localStorage.removeItem('invoiceAdminToken')

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)

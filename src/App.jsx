import { useEffect, useMemo, useRef, useState } from 'react'
import { UnsavedChangesModal } from './components/UnsavedChangesModal.jsx'
import { AdminAuthPanel } from './components/AdminAuthPanel.jsx'
import { AdminBuyerPanel } from './components/AdminBuyerPanel.jsx'
import { AdminItemPanel } from './components/AdminItemPanel.jsx'
import { ChangeLogScreen } from './components/ChangeLogScreen.jsx'
import { DeleteConfirmModal } from './components/DeleteConfirmModal.jsx'
import { InvoiceHistory } from './components/InvoiceHistory.jsx'
import { InvoicePreviewModal } from './components/InvoicePreviewModal.jsx'
import { LoginScreen } from './components/LoginScreen.jsx'
import { PaymentModal } from './components/PaymentModal.jsx'
import { SuccessToast } from './components/SuccessToast.jsx'
import { WorkspaceSwitcher } from './components/WorkspaceSwitcher.jsx'
import { useAdminAuth } from './hooks/useAdminAuth.js'
import { useEwayReadiness } from './hooks/useEwayReadiness.jsx'
import { invoiceReview } from './invoice-money.js'
import {
  buildShipToOptions,
  computeDeletableInvoiceKeys,
  createInitialInvoiceForm,
  createLineItem,
  defaultPaymentSummary,
  emptyBuyerForm,
  emptyItemForm,
  formatMoney,
  getStoredAppToken,
  maxLineItems,
  resolveShipToOptionId,
  syncInvoiceForm,
  calculateInvoiceDetails,
} from './invoice-utils.js'
import packageInfo from '../package.json'
import './App.css'

const appVersion = packageInfo.version

function App() {
  const [appToken, setAppToken] = useState(getStoredAppToken)
  const [appRole, setAppRole] = useState('operator')
  const isReadOnly = appRole === 'readonly'
  const [appSessionChecking, setAppSessionChecking] = useState(Boolean(getStoredAppToken()))
  const [loginUsername, setLoginUsername] = useState('')
  const [loginPassword, setLoginPassword] = useState('')
  const [loginBusy, setLoginBusy] = useState(false)
  const [loginError, setLoginError] = useState('')
  const [showLoginPassword, setShowLoginPassword] = useState(false)
  const [showChangeLog, setShowChangeLog] = useState(false)
  const [activeView, setActiveView] = useState('invoice')
  const [buyers, setBuyers] = useState([])
  const [items, setItems] = useState([])
  const [form, setForm] = useState(createInitialInvoiceForm)
  const [invoiceBaseline, setInvoiceBaseline] = useState(form)
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const [successToast, setSuccessToast] = useState({ message: '', visible: false })
  const [editingInvoice, setEditingInvoice] = useState(null)
  const [historyActionBusyKey, setHistoryActionBusyKey] = useState('')
  const [previewInvoice, setPreviewInvoice] = useState(null)
  const [previewLoadingKey, setPreviewLoadingKey] = useState('')

  const [buyerForm, setBuyerForm] = useState(emptyBuyerForm)
  const [itemForm, setItemForm] = useState(emptyItemForm)
  const [savingBuyer, setSavingBuyer] = useState(false)
  const [savingItem, setSavingItem] = useState(false)
  const [buyerStatus, setBuyerStatus] = useState('')
  const [itemStatus, setItemStatus] = useState('')
  const [buyerError, setBuyerError] = useState('')
  const [itemError, setItemError] = useState('')
  const [editingBuyerCode, setEditingBuyerCode] = useState('')
  const [editingItemCode, setEditingItemCode] = useState('')
  const [buyerSearch, setBuyerSearch] = useState('')
  const [itemSearch, setItemSearch] = useState('')
  const [invoiceHistory, setInvoiceHistory] = useState([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [historySearch, setHistorySearch] = useState('')
  const [paymentSummary, setPaymentSummary] = useState(defaultPaymentSummary)
  const [paymentStatus, setPaymentStatus] = useState('')
  const [paymentError, setPaymentError] = useState('')
  const [markingPaid, setMarkingPaid] = useState(false)
  const [paymentReview, setPaymentReview] = useState(null)
  const [paymentPasswordInput, setPaymentPasswordInput] = useState('')
  const [pendingDelete, setPendingDelete] = useState(null)
  const [mastersError, setMastersError] = useState('')
  const [mastersRefreshing, setMastersRefreshing] = useState(false)
  const [previewExpanded, setPreviewExpanded] = useState(false)
  const [historyPage, setHistoryPage] = useState({ offset: 0, limit: 50, total: 0 })
  const pendingLineFocus = useRef(null)
  const topFields = useRef(null)
  const [pastInvoiceHeader, setPastInvoiceHeader] = useState(false)
  useEffect(() => {
    const fields = topFields.current
    setPastInvoiceHeader(false)
    if (!fields) return
    const observer = new window.IntersectionObserver(([entry]) => {
      setPastInvoiceHeader(entry.boundingClientRect.bottom <= 0)
    })
    observer.observe(fields)
    return () => observer.disconnect()
  }, [activeView, loading, appToken, showChangeLog, appSessionChecking])
  const historyRequest = useRef(0)
  const historyTimer = useRef(null)
  const lastHistorySearch = useRef('')
  const sessionEpoch = useRef(0)
  const submitLock = useRef(false)
  const [buyerBaseline, setBuyerBaseline] = useState(emptyBuyerForm)
  const [itemBaseline, setItemBaseline] = useState(emptyItemForm)
  const [pendingNavigation, setPendingNavigation] = useState(null)
  const pendingAction = useRef(null)
  const buyerDirty = Object.keys(emptyBuyerForm).some(key => String(buyerForm[key] ?? '') !== String(buyerBaseline[key] ?? ''))
  const itemDirty = Object.keys(emptyItemForm).some(key => String(itemForm[key] ?? '') !== String(itemBaseline[key] ?? ''))
  const workspaceBusy = submitting || savingBuyer || savingItem || markingPaid || Boolean(historyActionBusyKey)
  const mastersReady = !mastersError && !mastersRefreshing && buyers.length > 0 && items.length > 0
  const {
    adminFetch,
    adminPasswordInput,
    adminToken,
    authBusy,
    authError,
    clearAdminToken,
    handleAdminLogin,
    handleAdminLogout,
    setAdminPasswordInput,
    setShowAdminPassword,
    showAdminPassword,
  } = useAdminAuth({
    appFetch,
    appToken,
    clearAdminWorkspace: () => {
      setEditingBuyerCode('')
      setEditingItemCode('')
      setBuyerForm(emptyBuyerForm)
      setBuyerBaseline(emptyBuyerForm)
      setItemForm(emptyItemForm)
      setItemBaseline(emptyItemForm)
    },
    readResponseJson,
  })
  const {
    clearEwayReadiness,
    downloadEwayJson,
    ewayError,
    ewayLoading,
    getEwayDistance,
    getEwayDownloadState,
    renderEwayJsonAction,
    setEwayDistance,
  } = useEwayReadiness({
    invoiceHistory,
    issuedKey: result?.invoice.invoiceKey,
    appFetch,
    downloadProtectedFile,
    readResponseJson,
    setDefaultDownloadError: setError,
    setHistoryError,
  })

  useEffect(() => {
    if (!appToken) {
      setAppSessionChecking(false)
      setLoading(false)
      return
    }

    verifyAppSession()
  }, [appToken])

  useEffect(() => {
    if (!appToken || activeView !== 'history') return undefined
    if (historySearch === lastHistorySearch.current) {
      refreshHistory({ offset: historyPage.offset, search: historySearch })
      return undefined
    }
    historyTimer.current = window.setTimeout(() => refreshHistory({ offset: 0, search: historySearch }), 250)
    return () => window.clearTimeout(historyTimer.current)
  }, [historySearch, activeView, appToken])

  const isInvoiceDraftDirty = useMemo(
    () => !result && JSON.stringify(form) !== JSON.stringify(invoiceBaseline),
    [form, invoiceBaseline, result],
  )

  function replaceInvoiceForm(next) {
    setForm(next)
    setInvoiceBaseline(next)
  }

  useEffect(() => {
    if (!buyerDirty && !itemDirty && !isInvoiceDraftDirty) return undefined
    const warn = event => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [buyerDirty, itemDirty, isInvoiceDraftDirty])

  useEffect(() => {
    if (activeView === 'history') {
      return
    }

    setPaymentReview(null)
    setPaymentPasswordInput('')
    setPaymentError('')
    setPaymentStatus('')
  }, [activeView])

  const masterBuyer = buyers.find(buyer => buyer.Buyer_Code === form.buyerCode)
  const savedBuyer = editingInvoice?.buyerCode === form.buyerCode ? editingInvoice.buyerSnapshot : null
  const selectedBuyer = result?.displaySnapshot?.buyer || savedBuyer || masterBuyer
  const shipToOptions = useMemo(() => {
    const options = buildShipToOptions(masterBuyer)
    if (!savedBuyer) return options
    const id = editingInvoice.shipToOptionId
    const savedOption = { id, label: options.find(option => option.id === id)?.label || 'Saved shipping address',
      shipToName: savedBuyer.Ship_To_Name, shipToAddress: savedBuyer.Ship_To_Address }
    return [...options.filter(option => option.id !== id), savedOption]
  }, [masterBuyer, savedBuyer, editingInvoice])
  const selectedShipToOption = result?.displaySnapshot?.shipTo || shipToOptions.find(option => option.id === form.shipToOptionId)
  const { computedLines, computedTotals } = useMemo(
    () => result?.displaySnapshot ? { computedLines: result.displaySnapshot.lines, computedTotals: result.displaySnapshot.totals }
      : calculateInvoiceDetails(form.lineItems, items, editingInvoice),
    [form.lineItems, items, editingInvoice, result],
  )

  const deletableInvoiceKeys = useMemo(
    () => invoiceHistory.every(invoice => typeof invoice.canDelete === 'boolean')
      ? new Set(invoiceHistory.filter(invoice => invoice.canDelete).map(invoice => invoice.invoiceKey))
      : computeDeletableInvoiceKeys(invoiceHistory),
    [invoiceHistory],
  )

  useEffect(() => {
    if (!error) {
      return
    }

    const banner = document.querySelector('.form-panel .error-banner')
    if (banner && typeof banner.scrollIntoView === 'function') {
      banner.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [error])

  const filteredBuyers = useMemo(() => {
    const query = buyerSearch.trim().toLowerCase()
    if (!query) {
      return buyers
    }

    return buyers.filter((buyer) =>
      [
        buyer.Buyer_Code,
        buyer.Buyer_Name,
        buyer.GSTIN,
        buyer.City_State_Pin,
      ]
        .join(' ')
        .toLowerCase()
        .includes(query),
    )
  }, [buyerSearch, buyers])

  const filteredItems = useMemo(() => {
    const query = itemSearch.trim().toLowerCase()
    if (!query) {
      return items
    }

    return items.filter((item) =>
      [
        item.Item_Code,
        item.Description,
        item.Category,
        item.Dad_Writes_As,
      ]
        .join(' ')
        .toLowerCase()
        .includes(query),
    )
  }, [itemSearch, items])

  const filteredInvoiceHistory = invoiceHistory

  async function verifyAppSession() {
    setAppSessionChecking(true)
    try {
      const response = await appFetch('/api/auth/session')
      if (response.status === 401 || response.status === 403) {
        clearAppSession()
        return
      }
      if (!response.ok) {
        return
      }

      const sessionData = await readResponseJson(response, '')
      const role = sessionData?.role === 'readonly' ? 'readonly' : 'operator'
      setAppRole(role)
      if (role === 'readonly') {
        clearAdminToken()
        setActiveView('history')
      }

      try {
        // Read-only switches to history view, whose effect already fetches the invoice list.
        await (role === 'readonly' ? refreshMasters() : Promise.all([refreshMasters(), refreshHistory()]))
      } catch (loadErr) {
        console.error('Failed to load initial masters/history:', loadErr)
      }
      setLoginError('')
    } catch {
      // Network disconnect / offline at startup: keep stored token and let user retry
    } finally {
      setAppSessionChecking(false)
    }
  }

  async function handleAppLogin(event) {
    event.preventDefault()
    setLoginBusy(true)
    setLoginError('')

    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          username: loginUsername,
          password: loginPassword,
        }),
      })
      const data = await readResponseJson(response, 'Login failed. Check that the backend server is running with required environment variables.')
      if (!response.ok) {
        throw new Error(data.error || 'Login failed.')
      }

      const role = data.role === 'readonly' ? 'readonly' : 'operator'
      window.sessionStorage.setItem('invoiceAppToken', data.token)
      setAppToken(data.token)
      setAppRole(role)
      if (role === 'readonly') {
        clearAdminToken()
        setActiveView('history')
      }
      setLoginPassword('')
      setShowLoginPassword(false)
      setLoading(true)
    } catch (error) {
      setLoginError(error.message)
    } finally {
      setLoginBusy(false)
    }
  }

  async function handleAppLogout() {
    try {
      await appFetch('/api/auth/logout', { method: 'POST' })
    } catch {
      // The local session is authoritative for UI state.
    } finally {
      clearAppSession()
      setLoginError('')
    }
  }

  function clearAppSession() {
    sessionEpoch.current += 1
    historyRequest.current += 1
    window.sessionStorage.removeItem('invoiceAppToken')
    window.sessionStorage.removeItem('invoiceAdminToken')
    setAppToken('')
    setAppRole('operator')
    clearAdminToken()
    setBuyers([])
    setItems([])
    setInvoiceHistory([])
    clearEwayReadiness()
    setResult(null)
    setEditingInvoice(null)
    setLoginPassword('')
    setLoading(false)
    replaceInvoiceForm(createInitialInvoiceForm())
    setActiveView('invoice')
    setPreviewInvoice(null)
    setPreviewExpanded(false)
    setPaymentReview(null)
    setPaymentPasswordInput('')
    setPendingDelete(null)
    setPendingNavigation(null)
    pendingAction.current = null
    setBuyerForm(emptyBuyerForm)
    setBuyerBaseline(emptyBuyerForm)
    setItemForm(emptyItemForm)
    setItemBaseline(emptyItemForm)
    setEditingBuyerCode('')
    setEditingItemCode('')
    setBuyerSearch('')
    setItemSearch('')
    setHistorySearch('')
    setBuyerError('')
    setItemError('')
    setBuyerStatus('')
    setItemStatus('')
    setPaymentError('')
    setPaymentStatus('')
    setPaymentSummary(defaultPaymentSummary)
    setError('')
    setMastersError('')
    setSuccessToast({ message: '', visible: false })
  }

  async function appFetch(url, options = {}) {
    const epoch = sessionEpoch.current
    const response = await fetch(url, {
      ...options,
      headers: {
        ...(options.headers || {}),
        'X-Invoice-Session': appToken,
      },
    })
    if (epoch !== sessionEpoch.current) throw new Error('This request belongs to a previous session.')

    if (response.status === 401) {
      const data = await response.clone().json().catch(() => ({}))
      const sessionErrors = ['Login required.', 'Session expired. Log in again.']
      if (sessionErrors.includes(data?.error)) {
        clearAppSession()
        setLoginError('Session expired. Log in again.')
      }
    }

    return response
  }

  async function readResponseJson(response, fallbackMessage) {
    const text = await response.text()
    if (!text) {
      if (response.ok) {
        return {}
      }
      throw new Error(fallbackMessage || `Request failed with status ${response.status}.`)
    }

    try {
      return JSON.parse(text)
    } catch {
      throw new Error(fallbackMessage || 'Server returned an invalid response.')
    }
  }

  async function downloadProtectedFile(url, filename, setDownloadError = setError) {
    try {
      setDownloadError('')
      const response = await appFetch(url)
      if (!response.ok) {
        const contentType = response.headers.get('content-type') || ''
        if (contentType.includes('application/json')) {
          const data = await readResponseJson(response)
          throw new Error(data.error || 'Download failed.')
        }
        throw new Error('Download failed.')
      }

      const blob = await response.blob()
      const objectUrl = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = objectUrl
      link.download = filename || url.split('/').pop() || 'download'
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(objectUrl)
      return true
    } catch (downloadError) {
      setDownloadError(downloadError.message)
      return false
    }
  }

  async function refreshMasters() {
    setMastersRefreshing(true)
    try {
      const response = await appFetch('/api/masters')
      const data = await readResponseJson(response)
      if (!response.ok) {
        throw new Error(data.error || 'Failed to load master data.')
      }

      setBuyers(data.buyers)
      setItems(data.items)
      const sync = current => current.lineItems.some(line => Number.isInteger(line.savedLineIndex))
        ? current : syncInvoiceForm(current, data.buyers, data.items)
      setForm(sync)
      setInvoiceBaseline(sync)
      setError('')
      setMastersError('')
    } catch (loadError) {
      setMastersError(loadError.message)
    } finally {
      setLoading(false)
      setMastersRefreshing(false)
    }
  }

  async function refreshHistory({ offset = 0, search = historySearch } = {}) {
    window.clearTimeout(historyTimer.current)
    lastHistorySearch.current = search
    const request = ++historyRequest.current
    setHistoryLoading(true)
    setHistoryError('')

    try {
      const params = new URLSearchParams({ limit: '50', offset: String(offset), search })
      const response = await appFetch(`/api/invoices/history?${params}`)
      const data = await readResponseJson(response)
      if (request !== historyRequest.current) return
      if (!response.ok) {
        throw new Error(data.error || 'Failed to load invoice history.')
      }

      setInvoiceHistory(Array.isArray(data.invoices) ? data.invoices : [])
      setPaymentSummary(data.paymentSummary || defaultPaymentSummary)
      setHistoryPage(data.pagination || { offset: 0, limit: 50, total: data.invoices?.length || 0 })
      return data.paymentSummary
    } catch (loadError) {
      if (request === historyRequest.current) setHistoryError(loadError.message)
    } finally {
      if (request === historyRequest.current) setHistoryLoading(false)
    }
  }

  function resetInvoiceWorkspace() {
    setEditingInvoice(null)
    setResult(null)
    setError('')
    setPreviewExpanded(false)
    replaceInvoiceForm(syncInvoiceForm(createInitialInvoiceForm(), buyers, items))
  }

  function openPaymentModal() {
    setPaymentReview(paymentSummary)
    setPaymentPasswordInput('')
    setPaymentError('')
  }

  function closePaymentModal(force = false) {
    if (markingPaid && !force) {
      return
    }

    setPaymentReview(null)
    setPaymentPasswordInput('')
    setPaymentError('')
  }

  async function handleMarkPaid() {
    if (!paymentPasswordInput.trim()) {
      setPaymentError('Payment password is required.')
      return
    }

    setMarkingPaid(true)
    setPaymentError('')
    setPaymentStatus('')

    try {
      const response = await appFetch('/api/invoices/mark-paid', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ password: paymentPasswordInput, batchRevision: paymentReview.batchRevision }),
      })
      const data = await readResponseJson(response)
      if (!response.ok) {
        if (response.status === 409) {
          setPaymentPasswordInput('')
          const current = await refreshHistory({ offset: historyPage?.offset || 0 })
          if (current?.unpaidInvoices) setPaymentReview(current)
          else closePaymentModal(true)
        }
        throw new Error(data.error || 'Failed to mark invoices paid.')
      }

      setPaymentSummary(data.summary || defaultPaymentSummary)
      setPaymentStatus(`Marked ${data.markedCount || 0} invoice(s) as paid.`)
      closePaymentModal(true)
      await refreshHistory({ offset: historyPage?.offset || 0 })
    } catch (payError) {
      setPaymentError(payError.message)
    } finally {
      setMarkingPaid(false)
    }
  }

  async function handleSubmit(event) {
    event.preventDefault()
    if (submitLock.current || result || !mastersReady) return
    submitLock.current = true
    setSubmitting(true)
    setError('')
    const isEditingInvoice = Boolean(editingInvoice?.invoiceKey)

    try {
      const response = await appFetch('/api/invoices/generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ...form,
          review: invoiceReview(selectedBuyer, selectedShipToOption, computedLines, computedTotals),
          editInvoiceKey: editingInvoice?.invoiceKey || '',
          editRevision: editingInvoice?.editRevision,
        }),
      })
      const data = await readResponseJson(response)
      if (!response.ok) {
        if (data.details?.refreshMasters) await refreshMasters()
        throw new Error(data.error || 'Failed to generate invoice.')
      }
      setEditingInvoice({ invoiceKey: data.invoice.invoiceKey, invoiceNumber: data.invoice.invoiceNumber })
      const issued = data.invoice
      setResult({ ...data, updated: isEditingInvoice, displaySnapshot: {
        lines: issued.lines?.map((line, index) => ({
          ...form.lineItems[index], ...line, selectedItem: line.item,
        })) || computedLines,
        totals: issued.total !== undefined ? issued : computedTotals,
        buyer: issued.buyer || selectedBuyer,
        shipTo: issued.buyer ? { id: issued.shipToOptionId, shipToName: issued.buyer.Ship_To_Name,
          shipToAddress: issued.buyer.Ship_To_Address } : selectedShipToOption,
      } })
      setSuccessToast({
        message: `Invoice ${data.invoice.invoiceNumber} ${isEditingInvoice ? 'updated' : 'generated'}`,
        visible: true,
      })
      await refreshHistory({ offset: isEditingInvoice ? (historyPage?.offset || 0) : 0 })
    } catch (submitError) {
      setError(submitError.message)
    } finally {
      submitLock.current = false
      setSubmitting(false)
    }
  }

  async function openInvoicePreview(invoice) {
    setPreviewLoadingKey(invoice.invoiceKey)
    setHistoryActionBusyKey(invoice.invoiceKey)
    setHistoryError('')

    try {
      const response = await appFetch(`/api/invoices/${encodeURIComponent(invoice.invoiceKey)}`)
      const data = await readResponseJson(response)
      if (!response.ok) {
        throw new Error(data.error || 'Failed to load invoice details.')
      }

      setPreviewInvoice(data.invoice)
    } catch (loadError) {
      setHistoryError(loadError.message)
    } finally {
      setPreviewLoadingKey('')
      setHistoryActionBusyKey('')
    }
  }

  async function loadInvoiceForEdit(invoice) {
    setHistoryActionBusyKey(invoice.invoiceKey)
    setHistoryError('')

    try {
      const response = await appFetch(`/api/invoices/${encodeURIComponent(invoice.invoiceKey)}`)
      const data = await readResponseJson(response)
      if (!response.ok) {
        throw new Error(data.error || 'Failed to load invoice.')
      }

      const draft = data.invoice
      setEditingInvoice(draft)
      setResult(null)
      setError('')
      replaceInvoiceForm({
        buyerCode: draft.buyerCode, shipToOptionId: draft.shipToOptionId,
        vehicleNumber: draft.vehicleNumber, invoiceDate: draft.invoiceDate,
        lineItems: draft.lineItems.map((line, savedLineIndex) => ({
          ...createLineItem(line.itemCode, String(line.bags)), savedLineIndex,
        })),
      })
      setActiveView('invoice')
    } catch (loadError) {
      setHistoryError(loadError.message)
      setError(loadError.message)
    } finally {
      setHistoryActionBusyKey('')
    }
  }

  async function handleDeleteInvoice(invoice) {
    setPendingDelete({
      type: 'invoice',
      invoice,
      title: `Delete invoice ${invoice.invoiceNumber}?`,
      message: 'This removes the invoice from history and deletes its generated Excel/PDF files.',
      detail: 'Only the latest invoice can be deleted, so the server will still protect older invoice numbers.',
      confirmLabel: 'Delete invoice',
    })
  }

  async function confirmDeleteInvoice(invoice) {
    setHistoryActionBusyKey(invoice.invoiceKey)
    setHistoryError('')

    try {
      const response = await appFetch(`/api/invoices/${encodeURIComponent(invoice.invoiceKey)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ editRevision: invoice.editRevision }),
      })
      const data = await readResponseJson(response)
      if (!response.ok) {
        throw new Error(data.error || 'Failed to delete invoice.')
      }

      if (editingInvoice?.invoiceKey === invoice.invoiceKey) {
        resetInvoiceWorkspace()
      }
      if (result?.invoice?.invoiceKey === invoice.invoiceKey) {
        setResult(null)
      }

      const safeDeleteOffset = historyPage?.offset > 0 && historyPage?.total % 50 === 1
        ? Math.max(0, historyPage.offset - 50)
        : (historyPage?.offset || 0)
      await refreshHistory({ offset: safeDeleteOffset })
      setPendingDelete(null)
      setSuccessToast({
        message: `Invoice ${invoice.invoiceNumber} deleted`,
        visible: true,
      })
    } catch (deleteError) {
      setPendingDelete(null)
      setHistoryError(deleteError.message)
    } finally {
      setHistoryActionBusyKey('')
    }
  }

  function updateInvoiceField(event) {
    const { name, value } = event.target
    if (name === 'buyerCode') {
      const buyer = buyers.find((entry) => entry.Buyer_Code === value)
      setForm((current) => ({
        ...current,
        buyerCode: value,
        shipToOptionId: resolveShipToOptionId('', buyer),
      }))
      return
    }

    setForm((current) => ({ ...current, [name]: name === 'vehicleNumber' ? value.toUpperCase().replace(/\s+/g, '') : value }))
  }

  function updateLineItem(id, field, value) {
    setForm((current) => ({
      ...current,
      lineItems: current.lineItems.map((line) =>
        line.id === id
          ? {
              ...line,
              ...(field === 'itemCode' ? { savedLineIndex: null } : {}),
              [field]: value,
            }
          : line,
      ),
    }))
  }

  function addLineItem() {
    if (form.lineItems.length >= maxLineItems) {
      setError(`This template supports up to ${maxLineItems} item rows per invoice.`)
      return
    }

    setError('')
    const line = createLineItem(items[0]?.Item_Code || '')
    pendingLineFocus.current = line.id
    setForm((current) => ({
      ...current,
      lineItems: [...current.lineItems, line],
    }))
  }

  function removeLineItem(id) {
    setError('')
    setForm((current) => {
      if (current.lineItems.length === 1) {
        return current
      }

      return {
        ...current,
        lineItems: current.lineItems.filter((line) => line.id !== id),
      }
    })
  }

  function requestNavigation(action, kind = activeView) {
    if (workspaceBusy) return
    const dirty = (kind === 'buyers' && buyerDirty) || (kind === 'items' && itemDirty)
      || (kind === 'discardInvoice' && isInvoiceDraftDirty)
    if (dirty) {
      pendingAction.current = action
      setPendingNavigation(kind)
    } else action()
  }

  function finishNavigation(discard = false) {
    if (discard) {
      if (pendingNavigation === 'buyers') setBuyerForm({ ...buyerBaseline })
      if (pendingNavigation === 'items') setItemForm({ ...itemBaseline })
    }
    const action = pendingAction.current
    pendingAction.current = null
    setPendingNavigation(null)
    action?.()
  }

  async function saveBeforeNavigation() {
    const saved = pendingNavigation === 'buyers' ? await submitBuyer() : await submitItem()
    if (saved) finishNavigation()
  }

  function focusMasterEditor() {
    window.requestAnimationFrame(() => {
      if (!window.matchMedia('(max-width: 960px)').matches) return
      const heading = document.querySelector('.admin-form-panel h2')
      heading?.focus({ preventScroll: true })
      heading?.scrollIntoView({ block: 'start', behavior: 'instant' })
    })
  }

  function resetBuyerEditor() {
    setEditingBuyerCode('')
    setBuyerForm(emptyBuyerForm)
    setBuyerBaseline(emptyBuyerForm)
    setBuyerError('')
    setBuyerStatus('')
  }

  function startBuyerCreate() {
    requestNavigation(() => { resetBuyerEditor(); focusMasterEditor() }, 'buyers')
  }

  function startBuyerEdit(buyer) {
    requestNavigation(() => {
      setEditingBuyerCode(buyer.Buyer_Code)
      setBuyerForm({ ...buyer })
      setBuyerBaseline({ ...buyer })
      setBuyerError('')
      setBuyerStatus('')
      focusMasterEditor()
    }, 'buyers')
  }

  async function submitBuyer(event) {
    event?.preventDefault()
    if (savingBuyer) return false
    if (!document.querySelector('.admin-form-panel')?.checkValidity()) {
      setBuyerError('Complete the required fields and correct invalid values before saving.')
      return false
    }
    setSavingBuyer(true)
    setBuyerError('')
    setBuyerStatus('')

    try {
      const isEditing = Boolean(editingBuyerCode)
      const response = await adminFetch(isEditing ? `/api/buyers/${encodeURIComponent(editingBuyerCode)}` : '/api/buyers', {
        method: isEditing ? 'PUT' : 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(buyerForm),
      })
      const data = await readResponseJson(response)
      if (!response.ok) {
        throw new Error(data.error || 'Failed to save buyer.')
      }

      await refreshMasters()
      setEditingBuyerCode(data.buyer.Buyer_Code)
      setBuyerForm({ ...data.buyer })
      setBuyerBaseline({ ...data.buyer })
      setBuyerStatus(isEditing ? 'Buyer updated.' : 'Buyer created.')
      return true
    } catch (saveError) {
      setBuyerError(saveError.message)
      return false
    } finally {
      setSavingBuyer(false)
    }
  }

  function resetItemEditor() {
    setEditingItemCode('')
    setItemForm(emptyItemForm)
    setItemBaseline(emptyItemForm)
    setItemError('')
    setItemStatus('')
  }

  function startItemCreate() {
    requestNavigation(() => { resetItemEditor(); focusMasterEditor() }, 'items')
  }

  function startItemEdit(item) {
    requestNavigation(() => {
      setEditingItemCode(item.Item_Code)
      setItemForm({ ...item })
      setItemBaseline({ ...item })
      setItemError('')
      setItemStatus('')
      focusMasterEditor()
    }, 'items')
  }

  async function submitItem(event) {
    event?.preventDefault()
    if (savingItem) return false
    if (!document.querySelector('.admin-form-panel')?.checkValidity()) {
      setItemError('Complete the required fields and correct invalid values before saving.')
      return false
    }
    setSavingItem(true)
    setItemError('')
    setItemStatus('')

    try {
      const isEditing = Boolean(editingItemCode)
      const response = await adminFetch(isEditing ? `/api/items/${encodeURIComponent(editingItemCode)}` : '/api/items', {
        method: isEditing ? 'PUT' : 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(itemForm),
      })
      const data = await readResponseJson(response)
      if (!response.ok) {
        throw new Error(data.error || 'Failed to save item.')
      }

      await refreshMasters()
      setEditingItemCode(data.item.Item_Code)
      setItemForm({ ...data.item })
      setItemBaseline({ ...data.item })
      setItemStatus(isEditing ? 'Item updated.' : 'Item created.')
      return true
    } catch (saveError) {
      setItemError(saveError.message)
      return false
    } finally {
      setSavingItem(false)
    }
  }

  async function removeBuyer() {
    if (!editingBuyerCode) {
      return
    }
    setPendingDelete({
      type: 'buyer',
      buyerCode: editingBuyerCode,
      title: `Delete buyer ${editingBuyerCode}?`,
      message: 'This removes the buyer from the master list.',
      detail: 'Buyers already used in invoice history cannot be deleted.',
      confirmLabel: 'Delete buyer',
    })
  }

  async function confirmDeleteBuyer(buyerCode) {
    setSavingBuyer(true)
    setBuyerError('')
    setBuyerStatus('')

    try {
      const response = await adminFetch(`/api/buyers/${encodeURIComponent(buyerCode)}`, { method: 'DELETE' })
      const data = await readResponseJson(response)
      if (!response.ok) {
        throw new Error(data.error || 'Failed to delete buyer.')
      }

      await refreshMasters()
      resetBuyerEditor()
      setBuyerStatus('Buyer deleted.')
      setPendingDelete(null)
    } catch (deleteError) {
      setPendingDelete(null)
      setBuyerError(deleteError.message)
    } finally {
      setSavingBuyer(false)
    }
  }

  async function removeItem() {
    if (!editingItemCode) {
      return
    }
    setPendingDelete({
      type: 'item',
      itemCode: editingItemCode,
      title: `Delete item ${editingItemCode}?`,
      message: 'This removes the item from the master list.',
      detail: 'Items already used in invoice history cannot be deleted.',
      confirmLabel: 'Delete item',
    })
  }

  async function confirmDeleteItem(itemCode) {
    setSavingItem(true)
    setItemError('')
    setItemStatus('')

    try {
      const response = await adminFetch(`/api/items/${encodeURIComponent(itemCode)}`, { method: 'DELETE' })
      const data = await readResponseJson(response)
      if (!response.ok) {
        throw new Error(data.error || 'Failed to delete item.')
      }

      await refreshMasters()
      resetItemEditor()
      setItemStatus('Item deleted.')
      setPendingDelete(null)
    } catch (deleteError) {
      setPendingDelete(null)
      setItemError(deleteError.message)
    } finally {
      setSavingItem(false)
    }
  }

  function closeDeleteModal() {
    if (historyActionBusyKey || savingBuyer || savingItem) {
      return
    }

    setPendingDelete(null)
  }

  function confirmPendingDelete() {
    if (!pendingDelete) {
      return
    }

    if (pendingDelete.type === 'invoice') {
      confirmDeleteInvoice(pendingDelete.invoice)
      return
    }

    if (pendingDelete.type === 'buyer') {
      confirmDeleteBuyer(pendingDelete.buyerCode)
      return
    }

    if (pendingDelete.type === 'item') {
      confirmDeleteItem(pendingDelete.itemCode)
    }
  }

  const deleteBusy = Boolean(historyActionBusyKey || savingBuyer || savingItem)

  const generatedEwayState = result
    ? getEwayDownloadState({
        invoiceKey: result.invoice.invoiceKey,
        pdfAvailable: Boolean(result.files?.pdf),
      })
    : { canDownload: false, reason: 'PDF not generated yet', readiness: null }

  if (appSessionChecking) {
    return (
      <main className="app-shell app-shell-loading">
        <p className="status-card">Checking secure session...</p>
      </main>
    )
  }

  if (showChangeLog) {
    return (
      <ChangeLogScreen
        appVersion={appVersion}
        backLabel={appToken ? 'Back to workspace' : 'Back to login'}
        onBackToLogin={() => setShowChangeLog(false)}
      />
    )
  }

  if (!appToken) {

    return (
      <LoginScreen
        appVersion={appVersion}
        loginUsername={loginUsername}
        setLoginUsername={setLoginUsername}
        loginPassword={loginPassword}
        setLoginPassword={setLoginPassword}
        showLoginPassword={showLoginPassword}
        setShowLoginPassword={setShowLoginPassword}
        loginError={loginError}
        loginBusy={loginBusy}
        onOpenChangeLog={() => setShowChangeLog(true)}
        onSubmit={handleAppLogin}
      />
    )
  }

  if (loading) {
    return (
      <main className="app-shell app-shell-loading">
        <p className="status-card">Loading master data...</p>
      </main>
    )
  }

  return (
    <main className="app-shell">
      <section className="workspace-bar">
        <div className="workspace-brand-block">
          <h1 className="workspace-brand">Yash Bottles</h1>
          <span>Invoice Generator</span>
        </div>
        <button
          className="workspace-version workspace-version-button"
          type="button"
          onClick={() => requestNavigation(() => setShowChangeLog(true))}
          disabled={workspaceBusy}
        >
          Version {appVersion}
        </button>
      </section>

      <WorkspaceSwitcher
        activeView={activeView}
        setActiveView={view => requestNavigation(() => setActiveView(view))}
        busy={workspaceBusy}
        readOnly={isReadOnly}
        adminToken={adminToken}
        onAdminLogout={() => requestNavigation(handleAdminLogout)}
        onAppLogout={() => requestNavigation(() => requestNavigation(handleAppLogout, 'discardInvoice'))}
      />

      {!isReadOnly && (mastersError || (!buyers.length || !items.length)) ? (
        <section className="panel master-recovery" aria-label="Master data status">
          <p role="alert">{mastersError || 'Add at least one buyer and item before creating an invoice.'}</p>
          <button className="secondary-button" type="button" disabled={mastersRefreshing} onClick={refreshMasters}>
            {mastersRefreshing ? 'Retrying...' : 'Retry loading buyers and items'}
          </button>
        </section>
      ) : null}

      {!isReadOnly && activeView === 'invoice' ? (
        <section className="content-grid">
          <form className="panel form-panel" onSubmit={handleSubmit}>
            <div className="panel-header">
              <h2>Invoice details</h2>
              <p>
                {result ? `Invoice ${result.invoice.invoiceNumber} is saved. The preview and downloads show that saved version.` : editingInvoice
                  ? `Editing ${editingInvoice.invoiceNumber}. Saving will overwrite its Excel and PDF files.`
                  : 'Choose the buyer, delivery address, and items to create your invoice.'}
              </p>
            </div>

            {editingInvoice ? (
              <div className="downloads">
                <p>
                  {result ? 'Saved invoice' : isInvoiceDraftDirty ? 'Unsaved changes to invoice' : 'Editing invoice'} <strong>{editingInvoice.invoiceNumber}</strong>.
                </p>
                <div className="download-actions">
                  {result ? <button className="secondary-button" type="button" disabled={Boolean(historyActionBusyKey)} onClick={() => loadInvoiceForEdit(result.invoice)}>
                    Edit saved invoice
                  </button> : null}
                  <button className="secondary-button" type="button" disabled={submitting} onClick={() => requestNavigation(resetInvoiceWorkspace, 'discardInvoice')}>
                    Start new invoice
                  </button>
                </div>
              </div>
            ) : null}

            <fieldset className="invoice-fields" disabled={submitting || Boolean(result) || !mastersReady}>
            <div className="top-fields" ref={topFields}>
              <label className="field-span-2">
                <span>Buyer name</span>
                <select name="buyerCode" value={form.buyerCode} onChange={updateInvoiceField}>
                  {buyers.map((buyer) => (
                    <option key={buyer.Buyer_Code} value={buyer.Buyer_Code}>
                      {buyer.Buyer_Name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field-span-2">
                <span>Ship to address</span>
                <select name="shipToOptionId" value={form.shipToOptionId} onChange={updateInvoiceField}>
                  {shipToOptions.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                <span>Vehicle number</span>
                <input
                  name="vehicleNumber"
                  value={form.vehicleNumber}
                  onChange={updateInvoiceField}
                  placeholder="MH12AB1234"
                  maxLength={20}
                  pattern="[A-Za-z0-9\-]{4,20}"
                  title="4 to 20 characters: letters, numbers, and hyphens only"
                  required
                />
              </label>

              <label>
                <span>Invoice date</span>
                <input
                  name="invoiceDate"
                  type="date"
                  value={form.invoiceDate}
                  onChange={updateInvoiceField}
                  disabled={Boolean(editingInvoice)}
                  required
                />
                {editingInvoice ? (
                  <small className="field-hint">Date is locked while editing to keep invoice numbering compliant.</small>
                ) : null}
              </label>
            </div>

            <div className="line-items-section">
              <div className="line-items-header">
                <div>
                  <span className="section-label">Invoice items</span>
                  <p>Add up to {maxLineItems} items.</p>
                </div>

              </div>

              {form.lineItems.length >= maxLineItems ? (
                <p className="inline-warning">Maximum {maxLineItems} item rows reached for this Excel template.</p>
              ) : null}

              <div className="line-items-list">
                {computedLines.map((line, index) => (
                  <article className="line-item-card" key={line.id}>
                    <div className="line-item-topbar">
                      <strong>Item {index + 1}</strong>
                      <button
                        className="text-button"
                        type="button"
                        onClick={() => removeLineItem(line.id)}
                        disabled={form.lineItems.length === 1}
                      >
                        Remove
                      </button>
                    </div>
                    <div className="line-item-layout">
                      <div className="line-item-fields">
                        <label>
                          <span>Description of item</span>
                          <select
                            ref={element => {
                              if (element && pendingLineFocus.current === line.id) {
                                pendingLineFocus.current = null
                                element.focus({ preventScroll: true })
                                element.scrollIntoView({ block: 'center' })
                              }
                            }}
                            value={line.itemCode}
                            onChange={(event) => updateLineItem(line.id, 'itemCode', event.target.value)}
                          >
                            {items.map((item) => (
                              <option key={item.Item_Code} value={item.Item_Code}>
                                {item.Item_Code === line.itemCode ? line.selectedItem?.Description || item.Description : item.Description}
                              </option>
                            ))}
                          </select>
                        </label>

                        <label>
                          <span>{line.unknownPack ? 'Bags unrecorded - saved quantity retained' : 'Number of bags'}</span>
                          <input
                            type="number"
                            min={line.unknownPack ? 0 : 1}
                            disabled={line.unknownPack}
                            step="any"
                            max="100000"
                            value={line.bags}
                            onChange={(event) => updateLineItem(line.id, 'bags', event.target.value)}
                            onWheel={(event) => event.target.blur()}
                            required
                          />
                        </label>
                      </div>

                      <details className="line-item-calculations">
                        <summary>{line.quantity || 0} pieces · {formatMoney(line.amount)} · View calculations</summary>
                      <div className="line-item-metrics">
                        <div className="metric-card">
                          <span className="metric-label">Qty</span>
                          <strong className="metric-value">{line.quantity || 0}</strong>
                          <small className="metric-note">
                            {line.bags || 0} x {line.bottlesPerBag || 0}
                          </small>
                        </div>
                        <div className="metric-card">
                          <span className="metric-label">Gross rate</span>
                          <strong className="metric-value">{formatMoney(line.grossRate)}</strong>
                          <small className="metric-note">Per piece</small>
                        </div>
                        <div className="metric-card">
                          <span className="metric-label">Taxable rate</span>
                          <strong className="metric-value">{formatMoney(line.taxableRate)}</strong>
                          <small className="metric-note">Per piece</small>
                        </div>
                        <div className="metric-card">
                          <span className="metric-label">Line taxable</span>
                          <strong className="metric-value">{formatMoney(line.taxableValue)}</strong>
                          <small className="metric-note">HSN {line.selectedItem?.HSN_Code || '7010'}</small>
                        </div>
                      </div>
                      </details>
                    </div>
                  </article>
                ))}
              </div>
                <button
                  className="secondary-button"
                  type="button"
                  onClick={addLineItem}
                  disabled={form.lineItems.length >= maxLineItems}
                >
                  Add next item
                </button>
            </div>

            <div className="calc-grid">
              <article>
                <span>Qty</span>
                <strong>{computedTotals.quantity || 0}</strong>
                <small>Total across all items</small>
              </article>
              <article>
                <span>Taxable value</span>
                <strong>{formatMoney(computedTotals.taxableValue)}</strong>
                <small>Combined taxable amount</small>
              </article>
              <article>
                <span>Grand total</span>
                <strong>{formatMoney(computedTotals.total)}</strong>
                <small>Including CGST + SGST</small>
              </article>
            </div>

            </fieldset>

            {error ? <p className="error-banner" role="alert">{error}</p> : null}

            <div className={pastInvoiceHeader ? "invoice-submit-bar sticky-submit" : "invoice-submit-bar"}>
              <div><span>{result ? 'Saved total' : 'Invoice total'}</span><strong>{formatMoney(computedTotals.total)}</strong></div>
            <button className="primary-button" type="submit" disabled={submitting || Boolean(result) || !mastersReady}>
              {submitting ? 'Generating files...' : result ? 'Invoice saved' : editingInvoice ? 'Regenerate invoice' : 'Generate invoice'}
            </button>
            </div>
          </form>

          <section className={`panel preview-panel ${previewExpanded ? 'preview-expanded' : ''}`}>
            <button className="secondary-button mobile-preview-toggle" type="button"
              aria-expanded={previewExpanded} aria-controls="invoice-preview-content"
              onClick={() => setPreviewExpanded(value => !value)}>
              {previewExpanded ? 'Hide invoice preview' : 'Show invoice preview'}
            </button>
            <div className="preview-content" id="invoice-preview-content">
            <div className="panel-header">
              <h2>{result ? 'Saved invoice preview' : 'Live preview'}</h2>
              <p>{result ? 'These are the saved values used by the downloads below.' : 'Review your draft before saving. Downloads become available after saving.'}</p>
            </div>

            <div className="invoice-card">
              <header>
                <div>
                  <p className="mini-label">Buyer</p>
                  <h3>{selectedBuyer?.Buyer_Name || 'Select a buyer'}</h3>
                </div>
                <div>
                  <p className="mini-label">Vehicle</p>
                  <h3>{form.vehicleNumber || 'Not entered yet'}</h3>
                </div>
              </header>

              <div className="preview-rate-bar">
                <div>
                  <span>Ship to mode</span>
                  <strong>{selectedShipToOption?.id === 'bill_to' ? 'Bill To' : 'Bill To - Ship To'}</strong>
                </div>
                <div>
                  <span>Ship to party</span>
                  <strong>{selectedShipToOption?.shipToName || 'SAME As TO'}</strong>
                </div>
              </div>

              <div className="preview-lines">
                {computedLines.map((line, index) => (
                  <div className="preview-line" key={line.id}>
                    <div className="preview-line-head">
                      <div>
                        <p className="mini-label">Item {index + 1}</p>
                        <h3>
                          {line.selectedItem
                            ? `${line.selectedItem.Description} (${line.bags || 0} ${Number(line.bags) === 1 ? 'bag' : 'bags'})`
                            : '--'}
                        </h3>
                      </div>
                      <div className="preview-chip">HSN {line.selectedItem?.HSN_Code || '7010'}</div>
                    </div>
                    <div className="preview-rate-bar">
                      <div>
                        <span>Gross rate</span>
                        <strong>{formatMoney(line.grossRate)}</strong>
                      </div>
                      <div>
                        <span>Taxable rate / piece</span>
                        <strong>{formatMoney(line.taxableRate)}</strong>
                      </div>
                      <div>
                        <span>Amount</span>
                        <strong>{formatMoney(line.amount)}</strong>
                      </div>
                    </div>
                    <dl className="invoice-meta">
                      <div>
                        <dt>Bags</dt>
                        <dd>{line.bags || 0}</dd>
                      </div>
                      <div>
                        <dt>Quantity</dt>
                        <dd>{line.quantity || 0}</dd>
                      </div>
                      <div>
                        <dt>Line total</dt>
                        <dd>{formatMoney(line.amount)}</dd>
                      </div>
                    </dl>
                  </div>
                ))}
              </div>

              <div className="totals">
                <div>
                  <span>Taxable value</span>
                  <strong>{formatMoney(computedTotals.taxableValue)}</strong>
                </div>
                <div>
                  <span>Non-taxable</span>
                  <strong>{formatMoney(computedTotals.nonTaxableValue)}</strong>
                </div>
                <div>
                  <span>CGST 9%</span>
                  <strong>{formatMoney(computedTotals.cgst)}</strong>
                </div>
                <div>
                  <span>SGST 9%</span>
                  <strong>{formatMoney(computedTotals.sgst)}</strong>
                </div>
                <div className="grand-total">
                  <span>Total</span>
                  <strong>{formatMoney(computedTotals.total)}</strong>
                </div>
              </div>
            </div>

            </div>
            {result ? (
              <div className="downloads">
                <p>
                  {result.updated ? 'Updated invoice ' : 'Generated invoice '}
                  <strong>{result.invoice.invoiceNumber}</strong>
                </p>
                <div className="download-actions">
                  <button
                    type="button"
                    onClick={() => downloadProtectedFile(result.files.excel, `${result.invoice.invoiceKey}.xlsx`, setError)}
                  >
                    Download Excel
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadProtectedFile(result.files.pdf, `${result.invoice.invoiceKey}.pdf`, setError)}
                  >
                    Download PDF
                  </button>
                  {generatedEwayState.needsDistanceInput ? (
                    <div className="eway-inline-distance">
                      <span>Distance km</span>
                      <input
                        aria-label="E-way distance in kilometres"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        placeholder="Enter KM"
                        value={getEwayDistance(generatedEwayState.readiness)}
                        onChange={(event) =>
                          setEwayDistance(generatedEwayState.readiness, event.target.value)
                        }
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' && generatedEwayState.canDownload) {
                            event.preventDefault()
                            downloadEwayJson(generatedEwayState.readiness, setError)
                          }
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => downloadEwayJson(generatedEwayState.readiness, setError)}
                        disabled={!generatedEwayState.canDownload}
                      >
                        Download E-way JSON
                      </button>
                    </div>
                  ) : generatedEwayState.canDownload ? (
                    <button
                      type="button"
                      onClick={() => downloadEwayJson(generatedEwayState.readiness, setError)}
                    >
                      Download E-way JSON
                    </button>
                  ) : (
                    <span className="download-disabled">E-way JSON: {generatedEwayState.reason}</span>
                  )}
                </div>
              </div>
            ) : (
              <div className="downloads downloads-muted">
                <p className="hint-text">Generate an invoice to get downloadable Excel, PDF, and E-way JSON files.</p>
                <div className="download-actions">
                  <span className="download-disabled">Download E-way JSON: PDF not generated yet</span>
                </div>
              </div>
            )}
          </section>
        </section>
      ) : null}

      {activeView === 'history' || isReadOnly ? (
        <InvoiceHistory
          deletableInvoiceKeys={deletableInvoiceKeys}
          ewayError={ewayError}
          ewayLoading={ewayLoading}
          filteredInvoiceHistory={filteredInvoiceHistory}
          handleDeleteInvoice={invoice => requestNavigation(() => handleDeleteInvoice(invoice),
            editingInvoice?.invoiceKey === invoice.invoiceKey ? 'discardInvoice' : 'history')}
          historyActionBusyKey={historyActionBusyKey}
          historyError={historyError}
          historyLoading={historyLoading}
          historySearch={historySearch}
          invoiceHistory={invoiceHistory}
          loadInvoiceForEdit={invoice => requestNavigation(() => loadInvoiceForEdit(invoice), 'discardInvoice')}
          markingPaid={markingPaid}
          onDownloadProtectedFile={(url, filename) => downloadProtectedFile(url, filename, setHistoryError)}
          onOpenPaymentModal={openPaymentModal}
          onRefreshHistory={refreshHistory}
          onRenderEwayJsonAction={renderEwayJsonAction}
          paymentError={paymentError}
          paymentStatus={paymentStatus}
          paymentSummary={paymentSummary}
          setHistorySearch={setHistorySearch}
          pagination={historyPage}
          onPageChange={offset => refreshHistory({ offset })}
          onOpenPreview={openInvoicePreview}
          previewLoading={previewLoadingKey}
          readOnly={isReadOnly}
        />
      ) : null}
      {!isReadOnly && activeView === 'history' && paymentReview ? (
        <PaymentModal
          paymentSummary={paymentReview}
          paymentPasswordInput={paymentPasswordInput}
          setPaymentPasswordInput={setPaymentPasswordInput}
          paymentError={paymentError}
          markingPaid={markingPaid}
          onClose={closePaymentModal}
          onConfirm={handleMarkPaid}
        />
      ) : null}
      {pendingDelete ? (
        <DeleteConfirmModal
          title={pendingDelete.title}
          message={pendingDelete.message}
          detail={pendingDelete.detail}
          confirmLabel={pendingDelete.confirmLabel}
          busy={deleteBusy}
          onCancel={closeDeleteModal}
          onConfirm={confirmPendingDelete}
        />
      ) : null}
      {pendingNavigation ? <UnsavedChangesModal
        busy={savingBuyer || savingItem}
        error={pendingNavigation === 'buyers' ? buyerError : pendingNavigation === 'items' ? itemError : ''}
        onCancel={() => { setPendingNavigation(null); pendingAction.current = null }}
        onDiscard={() => finishNavigation(true)} onSave={pendingNavigation === 'discardInvoice' ? null : saveBeforeNavigation}
      /> : null}

      {!isReadOnly && (activeView === 'buyers' || activeView === 'items') && !adminToken ? (
        <AdminAuthPanel
          adminPasswordInput={adminPasswordInput}
          setAdminPasswordInput={setAdminPasswordInput}
          showAdminPassword={showAdminPassword}
          setShowAdminPassword={setShowAdminPassword}
          authError={authError}
          authBusy={authBusy}
          onSubmit={handleAdminLogin}
        />
      ) : null}

      {!isReadOnly && activeView === 'buyers' && adminToken ? (
        <AdminBuyerPanel
          buyerError={buyerError}
          buyerForm={buyerForm}
          buyerSearch={buyerSearch}
          buyerStatus={buyerStatus}
          editingBuyerCode={editingBuyerCode}
          filteredBuyers={filteredBuyers}
          onRemoveBuyer={removeBuyer}
          onStartBuyerCreate={startBuyerCreate}
          onStartBuyerEdit={startBuyerEdit}
          onSubmitBuyer={submitBuyer}
          savingBuyer={savingBuyer}
          setBuyerForm={setBuyerForm}
          setBuyerSearch={setBuyerSearch}
        />
      ) : null}
      {!isReadOnly && activeView === 'items' && adminToken ? (
        <AdminItemPanel
          editingItemCode={editingItemCode}
          filteredItems={filteredItems}
          itemError={itemError}
          itemForm={itemForm}
          itemSearch={itemSearch}
          itemStatus={itemStatus}
          onRemoveItem={removeItem}
          onStartItemCreate={startItemCreate}
          onStartItemEdit={startItemEdit}
          onSubmitItem={submitItem}
          savingItem={savingItem}
          setItemForm={setItemForm}
          setItemSearch={setItemSearch}
        />
      ) : null}
      <SuccessToast
        message={successToast.message}
        visible={successToast.visible}
        onDismiss={() => setSuccessToast({ message: '', visible: false })}
      />
      {previewInvoice ? (
        <InvoicePreviewModal
          invoice={previewInvoice}
          buyers={buyers}
          items={items}
          onClose={() => setPreviewInvoice(null)}
        />
      ) : null}
    </main>
  )
}

export default App

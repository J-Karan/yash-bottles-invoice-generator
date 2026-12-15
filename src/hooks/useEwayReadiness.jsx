import { useEffect, useMemo, useState } from 'react'

const ewayBillPortalUrl = 'https://ewaybillgst.gov.in/Login.aspx'

function useEwayReadiness({
  invoiceHistory,
  issuedKey,
  appFetch,
  downloadProtectedFile,
  readResponseJson,
  setDefaultDownloadError,
  setHistoryError,
}) {
  const [ewayReadiness, setEwayReadiness] = useState([])
  const [ewayLoading, setEwayLoading] = useState(false)
  const [ewayError, setEwayError] = useState('')
  const [ewayDistanceOverrides, setEwayDistanceOverrides] = useState({})

  const ewayReadinessByKey = useMemo(
    () => new Map(ewayReadiness.map((invoice) => [invoice.invoiceKey, invoice])),
    [ewayReadiness],
  )

  useEffect(() => {
    const keys = new Set(invoiceHistory.map(row => row.invoiceKey))
    if (issuedKey) keys.add(issuedKey)
    setEwayError('')
    setEwayReadiness([])
    setEwayLoading(keys.size > 0)
    if (!keys.size) return

    const params = new URLSearchParams()
    for (const key of keys) params.append('key', key)
    const controller = new window.AbortController()
    const { signal } = controller
    async function load() {
      try {
        const response = await appFetch(`/api/eway/readiness?${params}`, { signal })
        const data = await readResponseJson(response)
        if (!response.ok) throw new Error(data.error || 'Failed to load E-way readiness.')
        if (!signal.aborted) setEwayReadiness(Array.isArray(data.invoices) ? data.invoices : [])
      } catch (error) {
        if (!signal.aborted) setEwayError(error.message)
      } finally {
        if (!signal.aborted) setEwayLoading(false)
      }
    }
    load()
    return () => controller.abort()
  }, [invoiceHistory, issuedKey])

  function clearEwayReadiness() {
    setEwayReadiness([])
    setEwayDistanceOverrides({})
  }

  function distanceKey(invoice) {
    return `${invoice.invoiceKey}:${invoice.distanceRevision}`
  }

  function setEwayDistance(invoice, value) {
    setEwayDistanceOverrides((current) => ({
      ...current,
      [distanceKey(invoice)]: value,
    }))
  }

  function getEwayDistance(invoice) {
    return ewayDistanceOverrides[distanceKey(invoice)] ?? (invoice.distanceKm ? String(invoice.distanceKm) : '')
  }

  function buildEwayJsonUrl(invoice) {
    const params = new URLSearchParams()
    if (invoice.distanceRevision) params.set('distanceRevision', invoice.distanceRevision)
    const distance = ewayDistanceOverrides[distanceKey(invoice)]
    if (distance) params.set('distanceKm', distance)

    return `/api/eway/invoices/${encodeURIComponent(invoice.invoiceKey)}/bulk-json?${params.toString()}`
  }

  async function downloadEwayJson(invoice, setDownloadError = setDefaultDownloadError) {
    const downloaded = await downloadProtectedFile(
      buildEwayJsonUrl(invoice),
      `${invoice.invoiceKey}-eway.json`,
      setDownloadError,
    )
    if (downloaded) {
      window.open(ewayBillPortalUrl, '_blank', 'noopener,noreferrer')
    }
  }

  function getEwayDownloadState(invoice) {
    if (!invoice?.pdfAvailable) {
      return { canDownload: false, reason: 'PDF missing', readiness: null, needsDistanceInput: false }
    }

    const readiness = ewayReadinessByKey.get(invoice.invoiceKey)
    if (!readiness) {
      return { canDownload: false, reason: ewayLoading ? 'Checking readiness' : 'Readiness unavailable', readiness: null, needsDistanceInput: false }
    }

    const distance = getEwayDistance(readiness)
    if (readiness.blockingReasons?.length) {
      return { canDownload: false, reason: readiness.blockingReasons.join('. '), readiness, needsDistanceInput: false }
    }
    const unresolved = (readiness.missingFields || []).filter((field) => field !== 'distance_km')
    const needsDistanceInput = (readiness.missingFields || []).includes('distance_km') && unresolved.length === 0

    if (unresolved.length) {
      return { canDownload: false, reason: `Missing ${unresolved.join(', ')}`, readiness, needsDistanceInput: false }
    }
    if (!/^\d{1,4}$/.test(distance) || Number(distance) < 1 || Number(distance) > 4000) {
      return { canDownload: false, reason: 'Enter 1 to 4000 km', readiness, needsDistanceInput }
    }

    return { canDownload: true, reason: '', readiness, needsDistanceInput }
  }

  function renderEwayJsonAction(invoice) {
    const state = getEwayDownloadState(invoice)
    const readiness = state.readiness

    if (state.needsDistanceInput) {
      const distanceValue = readiness ? getEwayDistance(readiness) : ''
      return (
        <div className="eway-distance-action history-action-eway">
          <input
            aria-label={`Distance KM for ${invoice.invoiceNumber}`}
            inputMode="numeric"
            min="1"
            pattern="[0-9]*"
            placeholder="KM"
            value={distanceValue}
            aria-invalid={Boolean(distanceValue) && !state.canDownload}
            title="Enter a whole distance from 1 to 4000 km"
            onChange={(event) => setEwayDistance(readiness, event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && state.canDownload) {
                event.preventDefault()
                downloadEwayJson(readiness, setHistoryError)
              }
            }}
          />
          <button
            className="text-button"
            type="button"
            onClick={() => downloadEwayJson(readiness, setHistoryError)}
            disabled={!state.canDownload}
          >
            E-way JSON
          </button>
        </div>
      )
    }

    if (state.canDownload) {
      return (
        <button
          className="text-button history-action-eway"
          type="button"
          onClick={() => downloadEwayJson(state.readiness, setHistoryError)}
        >
          E-way JSON
        </button>
      )
    }

    return <span className="history-file-missing history-action-eway">E-way JSON: {state.reason}</span>
  }

  return {
    clearEwayReadiness,
    downloadEwayJson,
    ewayError,
    ewayLoading,
    getEwayDistance,
    getEwayDownloadState,
    renderEwayJsonAction,
    setEwayDistance,
  }
}

export { useEwayReadiness }

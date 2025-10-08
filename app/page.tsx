// RAG Story Writer – Frontend MVP
// Drop this file into a Next.js app under app/page.tsx or pages/index.tsx
// Requires: Node 18+, Next.js 13+, optional Tailwind (class names are generic)
// Config: set NEXT_PUBLIC_API_BASE_URL to your backend (e.g., https://api.example.com)

'use client'
import React, { useEffect, useMemo, useRef, useState } from 'react'

// --- Types ---

type GenerateBookKickoff = {
  task_id?: string
  status?: string
  error?: string
}

type GenerateBookResponse = {
  session_id: string
  pdf_url: string
  debug_info?: any[]
}

type TaskStatus = {
  task_id: string
  status: 'PENDING' | 'STARTED' | 'PROGRESS' | 'SUCCESS' | 'FAILURE'
  progress?: number
  message?: string
  result?: GenerateBookResponse | any
  error?: string
}

// --- Config ---
const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL || ''

// ------------------------------------
// Helpers for extracting the PDF URL
// ------------------------------------
function toAbsoluteUrl(pathOrUrl: string, base: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl
  const baseTrim = (base || '').replace(/\/$/, '')
  const path = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`
  return baseTrim ? `${baseTrim}${path}` : path
}

function extractPdfUrlFromStatus(status: any, base: string): string | null {
  if (!status) return null
  const s: any = status
  // 1) Typical locations
  const candidates: any[] = [
    s?.pdf_url,
    s?.result?.pdf_url,
    s?.info?.pdf_url,
    s?.result?.result?.pdf_url,
  ]
  for (const c of candidates) {
    if (typeof c === 'string' && c.length > 0) return toAbsoluteUrl(c, base)
  }
  // 2) Fallback: scan entire object as JSON for /exports/<name>.pdf
  try {
    const text = JSON.stringify(status)
    // ✅ Correct regex: exclude both `"` and `\\` in the class
    const m = text.match(/\/exports\/[^\"\\]+\.pdf/i)
    if (m && m[0]) return toAbsoluteUrl(m[0], base)
  } catch {}
  return null
}

// --- Dev self-tests (won't run in production) ---
function runDevTests() {
  try {
    if (typeof window === 'undefined' || process.env.NODE_ENV === 'production') return
    const base = 'http://localhost:8001'

    // Test 1: top-level
    console.assert(
      extractPdfUrlFromStatus({ pdf_url: '/exports/a.pdf' }, base) === `${base}/exports/a.pdf`,
      'Test 1 failed'
    )
    // Test 2: nested in result
    console.assert(
      extractPdfUrlFromStatus({ result: { pdf_url: '/exports/b.pdf' } }, base) === `${base}/exports/b.pdf`,
      'Test 2 failed'
    )
    // Test 3: absolute URL untouched
    console.assert(
      extractPdfUrlFromStatus({ info: { pdf_url: 'https://api/x.pdf' } }, base) === 'https://api/x.pdf',
      'Test 3 failed'
    )
    // Test 4: deep fallback via regex inside JSON
    console.assert(
      extractPdfUrlFromStatus({ weird: { note: 'look at /exports/cool_file.pdf now' } }, base) === `${base}/exports/cool_file.pdf`,
      'Test 4 failed'
    )
    // Test 5: toAbsoluteUrl with relative path
    console.assert(
      toAbsoluteUrl('exports/z.pdf', base) === `${base}/exports/z.pdf`,
      'Test 5 failed'
    )
    // Test 6: extractPdfUrlFromStatus returns null when no match
    console.assert(
      extractPdfUrlFromStatus({ hello: 'world' }, base) === null,
      'Test 6 failed'
    )
  } catch (e) {
    // Never break UI on tests
    console.warn('[dev-tests] skipped or failed:', e)
  }
}

export default function RagStoryWriterApp() {
  // form state
  const [title, setTitle] = useState('На риба (пример)')
  const [language, setLanguage] = useState('bg')
  const [style, setStyle] = useState('kids')
  const [chapters, setChapters] = useState(3)
  const [imageBackend, setImageBackend] = useState<'dalle' | 'leonardo'>('dalle')
  const [cotDepth, setCotDepth] = useState(2)

  // run state
  const [taskId, setTaskId] = useState<string | null>(null)
  const [status, setStatus] = useState<TaskStatus | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [exportsList, setExportsList] = useState<string[]>([])
  const [exportsLoading, setExportsLoading] = useState(false)
  const [latestPdf, setLatestPdf] = useState<string | null>(null)

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const canRun = useMemo(() => !!API_BASE && !isLoading, [isLoading, API_BASE])

  // Compute PDF URL early so hooks below can depend on it safely
  const directPdfUrl = useMemo(() => extractPdfUrlFromStatus(status, API_BASE), [status, API_BASE])

  useEffect(() => {
    runDevTests()
    return () => { if (pollRef.current) clearInterval(pollRef.current) }
  }, [])

  // When task succeeds but status has no pdf_url, fetch latest from /api/exports
  useEffect(() => {
    if (!API_BASE) return
    if (directPdfUrl) { setLatestPdf(directPdfUrl); return }
    if (status?.status === 'SUCCESS') { void loadLatestExport() }
  }, [status?.status, directPdfUrl, API_BASE])

  // --- Helpers ---
  const startPolling = (id: string) => {
    if (pollRef.current) clearInterval(pollRef.current)

    // Try multiple status endpoints (with and without /api prefix)
    const statusEndpoints = [
      `${API_BASE}/tasks/${id}/status`,
      `${API_BASE}/generate-book-status/${id}`,
      `${API_BASE}/api/tasks/${id}/status`,
      `${API_BASE}/api/generate-book-status/${id}`,
    ]

    pollRef.current = setInterval(async () => {
      try {
        let data: any = null
        let usedUrl: string | null = null
        for (const url of statusEndpoints) {
          try {
            const res = await fetch(url, { cache: 'no-store' })
            if (typeof window !== 'undefined') console.log('[poll]', url, res.status)
            if (!res.ok) continue
            data = await res.json()
            usedUrl = url
            break
          } catch (e) {
            if (typeof window !== 'undefined') console.warn('[poll] failed', e)
          }
        }
        if (!data) return

        const normalized: TaskStatus = {
          task_id: data.task_id || id,
          status: (data.status || data.state || 'PENDING').toUpperCase() as TaskStatus['status'],
          progress:
            typeof data.progress === 'number'
              ? data.progress
              : (typeof data.info?.progress === 'number' ? data.info.progress : undefined),
          message: data.message || data.info?.message,
          result: data.result || data.info?.result,
          error: data.error || data.info?.error,
        }
        ;(normalized as any)._raw = data
        ;(normalized as any)._url = usedUrl
        setStatus(normalized)

        if (normalized.status === 'SUCCESS' || normalized.status === 'FAILURE') {
          if (pollRef.current) clearInterval(pollRef.current)
          setIsLoading(false)
        }
      } catch (e: any) {
        console.error(e)
      }
    }, 1500)
  }

  const handleGenerate = async () => {
    setError(null)
    setIsLoading(true)
    setTaskId(null)
    setStatus(null)

    try {
      // Build payload strictly following backend schema GenerateBookRequest
      const payload = {
        title,
        chapters,
        language,
        style,
        cot_depth: cotDepth,
        size: '1024x1024',
        include_images: true,
        keeper_enabled: true,
        debug: false,
        include_explainer: true,
        chain: true,
        characters: [],
        allow_new_named: false,
        max_new_named: 0,
      }

      // If you want to control image backend without changing schema, pass it as query param
      const qs = new URLSearchParams({ image_backend: imageBackend }).toString()

      const endpointCandidates = [
        `${API_BASE}/generate-book-async-task?${qs}`,
        `${API_BASE}/generate-book-async-v2?${qs}`,
        `${API_BASE}/generate-book-async?${qs}`,
        `${API_BASE}/generate-book?${qs}`,
      ]

      let resp: Response | null = null
      for (const url of endpointCandidates) {
        try {
          resp = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          })
          if (resp.ok) { break }
        } catch {}
      }

      if (!resp || !resp.ok) {
        throw new Error('Неуспешно стартиране на генерацията. Провери API_BASE и endpoint-и.')
      }

      const data = (await resp.json()) as GenerateBookKickoff | GenerateBookResponse

      // Some endpoints might return the final result immediately
      if ('pdf_url' in data) {
        setIsLoading(false)
        setStatus({ task_id: 'sync', status: 'SUCCESS', result: data })
        return
      }

      if (!('task_id' in data) || !data.task_id) {
        throw new Error('Липсва task_id. Увери се, че използваш async endpoint.')
      }

      setTaskId(data.task_id)
      startPolling(data.task_id)
    } catch (e: any) {
      console.error(e)
      setError(e.message || 'Грешка при стартиране')
      setIsLoading(false)
    }
  }

  const renderProgress = () => {
    if (!status) return null
    const pct = typeof status.progress === 'number' ? Math.max(0, Math.min(100, status.progress)) : undefined
    return (
      <div className="w-full space-y-2">
        <div className="text-sm text-gray-700">Статус: <b>{status.status}</b>{status.message ? ` – ${status.message}` : ''}</div>
        {pct !== undefined && (
          <div className="w-full bg-gray-200 rounded-full h-2 overflow-hidden">
            <div className="h-2 bg-black" style={{ width: `${pct}%` }} />
          </div>
        )}
        {status.error && (
          <div className="text-red-600 text-sm">{status.error}</div>
        )}
      </div>
    )
  }

  const exportsUrl = API_BASE ? `${API_BASE}/exports` : '#'

  // Load list of generated PDFs from backend helper (if available)
  async function loadExports() {
    if (!API_BASE) return
    try {
      setExportsLoading(true)
      setError(null)
      const res = await fetch(`${API_BASE}/api/exports`, { cache: 'no-store' })
      if (!res.ok) throw new Error('Неуспешно зареждане на списъка с PDF-и')
      const data = await res.json()
      const files: string[] = Array.isArray(data?.files) ? data.files : []
      setExportsList(files)
    } catch (e: any) {
      setError(e.message || 'Грешка при зареждане на списъка')
    } finally {
      setExportsLoading(false)
    }
  }

  // Load latest generated PDF (prefers backend hint ?latest=1, falls back to last .pdf)
  async function loadLatestExport(): Promise<string | null> {
    if (!API_BASE) return null
    try {
      const url = `${API_BASE}/api/exports?latest=1`
      const res = await fetch(url, { cache: 'no-store' })
      let latestPath: string | null = null
      if (res.ok) {
        const data = await res.json()
        if (typeof data?.latest === 'string') {
          latestPath = data.latest
        } else if (Array.isArray(data?.files) && data.files.length) {
          const onlyPdfs = data.files.filter((p: string) => /\.pdf$/i.test(p))
          latestPath = onlyPdfs[onlyPdfs.length - 1] || data.files[data.files.length - 1]
        }
      }
      if (latestPath) {
        const abs = toAbsoluteUrl(latestPath, API_BASE)
        setLatestPdf(abs)
        return abs
      }
      return null
    } catch {
      return null
    }
  }

  async function handleOpenLatest() {
    try {
      const url = directPdfUrl || latestPdf || await loadLatestExport()
      if (url) {
        window.open(encodeURI(url), '_blank', 'noopener,noreferrer')
      } else {
        setError('Няма намерен PDF в /exports.')
      }
    } catch (e: any) {
      setError(e.message || 'Грешка при отваряне на последния PDF')
    }
  }

  return (
    <main className="min-h-screen p-6 md:p-10 bg-white text-black">
      <div className="max-w-3xl mx-auto space-y-6">
        <header className="space-y-2">
          <h1 className="text-3xl font-bold">RAG Story Writer – Demo</h1>
          <p className="text-gray-700">Генериране на детска книжка (текст + илюстрации) през Celery pipeline. Настрой API базата през <code>NEXT_PUBLIC_API_BASE_URL</code>.</p>
        </header>

        <section className="rounded-2xl border p-4 md:p-6 space-y-4">
          <h2 className="text-xl font-semibold">Настройки</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm mb-1">Заглавие</label>
              <input className="w-full border rounded-xl px-3 py-2" value={title} onChange={e=>setTitle(e.target.value)} />
            </div>
            <div>
              <label className="block text-sm mb-1">Език</label>
              <select className="w-full border rounded-xl px-3 py-2" value={language} onChange={e=>setLanguage(e.target.value)}>
                <option value="bg">bg (български)</option>
                <option value="en">en</option>
              </select>
            </div>
            <div>
              <label className="block text-sm mb-1">Стил</label>
              <select className="w-full border rounded-xl px-3 py-2" value={style} onChange={e=>setStyle(e.target.value)}>
                <option value="kids">kids</option>
                <option value="fairytale">fairytale</option>
                <option value="adventure">adventure</option>
              </select>
            </div>
            <div>
              <label className="block text-sm mb-1">Брой глави</label>
              <input type="number" min={1} max={20} className="w-full border rounded-xl px-3 py-2" value={chapters} onChange={e=>setChapters(parseInt(e.target.value||'6'))} />
            </div>
            <div>
              <label className="block text-sm mb-1">CoT depth</label>
              <input type="number" min={0} max={5} className="w-full border rounded-xl px-3 py-2" value={cotDepth} onChange={e=>setCotDepth(parseInt(e.target.value||'2'))} />
            </div>
            <div>
              <label className="block text-sm mb-1">Image backend</label>
              <select className="w-full border rounded-xl px-3 py-2" value={imageBackend} onChange={e=>setImageBackend(e.target.value as any)}>
                <option value="dalle">OpenAI DALL·E</option>
                <option value="leonardo">Leonardo AI</option>
              </select>
            </div>
          </div>

          <div className="flex gap-3 pt-2">
            <button
              onClick={handleGenerate}
              disabled={!canRun}
              className={`px-4 py-2 rounded-xl border ${canRun ? 'hover:bg-black hover:text-white' : 'opacity-50 cursor-not-allowed'}`}
            >
              {isLoading ? 'Стартира…' : 'Генерирай книжка'}
            </button>
            <button onClick={loadExports} className="px-4 py-2 rounded-xl border hover:bg-black hover:text-white">
              {exportsLoading ? 'Зарежда…' : 'Виж PDF файлове'}
            </button>
            <button onClick={handleOpenLatest} disabled={!API_BASE} className={`px-4 py-2 rounded-xl border ${API_BASE ? 'hover:bg-black hover:text-white' : 'opacity-50 cursor-not-allowed'}`}>
              Отвори последния PDF
            </button>
          </div>

          {error && <div className="text-red-600 text-sm">{error}</div>}
        </section>

        {exportsList.length > 0 && (
          <section className="rounded-2xl border p-4 md:p-6 space-y-2">
            <h2 className="text-xl font-semibold">Налични PDF-и</h2>
            <ul className="list-disc pl-6 space-y-1">
              {exportsList.map((p) => {
                const abs = /^https?:\/\//i.test(p) ? p : `${(API_BASE || '').replace(/\/$/, '')}${p.startsWith('/') ? p : `/${p}`}`
                return (
                  <li key={p}>
                    <a href={encodeURI(abs)} target="_blank" rel="noopener noreferrer" className="underline">
                      {decodeURIComponent(p.split('/').pop() || p)}
                    </a>
                  </li>
                )
              })}
            </ul>
          </section>
        )}

        <section className="rounded-2xl border p-4 md:p-6 space-y-4">
          <h2 className="text-xl font-semibold">Прогрес</h2>
          {!taskId && !status && <div className="text-gray-600 text-sm">Още няма активна задача.</div>}
          {taskId && (
            <div className="text-sm text-gray-700">Task ID: <code>{taskId}</code></div>
          )}
          {renderProgress()}
        </section>

        {status?.status === 'SUCCESS' && (
          <section className="rounded-2xl border p-4 md:p-6 space-y-3">
            <h2 className="text-xl font-semibold">Резултат</h2>
            {directPdfUrl ? (
              <>
                <div className="text-sm text-gray-700">PDF URL: <code>{directPdfUrl}</code></div>
                <a href={encodeURI(directPdfUrl)} target="_blank" rel="noopener noreferrer" className="inline-block px-4 py-2 rounded-xl border hover:bg-black hover:text-white">Отвори PDF</a>
              </>
            ) : (
              <div className="text-sm text-gray-600">Няма директен PDF URL (още). Изчакай статус SUCCESS и провери дали е настроен <code>NEXT_PUBLIC_API_BASE_URL</code>.</div>
            )}
            <pre className="text-xs bg-gray-100 p-3 rounded-xl overflow-auto max-h-80">{JSON.stringify(status.result, null, 2)}</pre>
            <details className="text-xs text-gray-600">
              <summary className="cursor-pointer">Debug (raw payload)</summary>
              <div className="mt-2">URL: <code>{(status as any)?._url || 'n/a'}</code></div>
              <pre className="bg-gray-50 p-3 rounded-xl overflow-auto max-h-80">{JSON.stringify((status as any)?._raw, null, 2)}</pre>
            </details>
            <p className="text-sm text-gray-700">Заб.: линкирането към корена <code>/exports</code> често връща 404 (няма индекс). Ползвай директния бутон горе.</p>
          </section>
        )}

        <footer className="pt-4 text-sm text-gray-500">
          <div>API: <code>{API_BASE || 'НЕ е зададен (NEXT_PUBLIC_API_BASE_URL)'}</code></div>
        </footer>
      </div>
    </main>
  )
}

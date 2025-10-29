'use client'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTaskEvents, type TaskEvent } from './hooks/useTaskEvents'

// --- Types ---
type GenerateBookKickoff = { task_id?: string; status?: string; error?: string }
type GenerateBookResponse = { session_id: string; pdf_url: string; debug_info?: any[] }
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

// --- Helpers ---
function toAbsoluteUrl(pathOrUrl: string, base: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl
  const baseTrim = (base || '').replace(/\/$/, '')
  const path = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`
  return baseTrim ? `${baseTrim}${path}` : path
}

function extractPdfUrlFromStatus(status: any, base: string): string | null {
  if (!status) return null
  const candidates: any[] = [
    status?.pdf_url,
    status?.result?.pdf_url,
    status?.info?.pdf_url,
    status?.result?.result?.pdf_url,
  ]
  for (const c of candidates) if (typeof c === 'string' && c.length) return toAbsoluteUrl(c, base)
  try {
    const text = JSON.stringify(status)
    const m = text.match(/\/exports\/[^\"\\]+\.pdf/i)
    if (m && m[0]) return toAbsoluteUrl(m[0], base)
  } catch {}
  return null
}

// --- Main Component ---
export default function RagStoryWriterApp() {
  const [title, setTitle] = useState('На риба (пример)')
  const [language, setLanguage] = useState('bg')
  const [style, setStyle] = useState('kids')
  const [chapters, setChapters] = useState(3)
  const [cotDepth, setCotDepth] = useState(2)
  const [imageBackend, setImageBackend] = useState<'dalle' | 'leonardo'>('dalle')
  const [includeImages, setIncludeImages] = useState(true)

  // 🆕 Добавяме поле за героите (въвеждане на текст)
  const [charactersText, setCharactersText] = useState('')

  const [isGenerating, setIsGenerating] = useState(false)
  const [progressMessage, setProgressMessage] = useState<string | null>(null)
  
  const [taskId, setTaskId] = useState<string | null>(null)
  const [status, setStatus] = useState<TaskStatus | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [latestPdf, setLatestPdf] = useState<string | null>(null)

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const canRun = useMemo(() => !!API_BASE && !isLoading, [isLoading])
  const directPdfUrl = useMemo(() => extractPdfUrlFromStatus(status, API_BASE), [status])

  // --- Handle task updates ---
  const handleTaskUpdate = useCallback((event: TaskEvent) => {
    // Update task status
    setStatus(event)
    
    // Update progress message
    setProgressMessage(
      event.message || 
      `${event.status}${event.progress ? ` (${event.progress}%)` : ''}`
    )

    // Handle task completion
    if (event.status === 'SUCCESS' || event.status === 'FAILURE') {
      setIsGenerating(false)
      setProgressMessage(null)
      // Update PDF URL if task completed successfully
      if (event.status === 'SUCCESS' && event.result?.pdf_url) {
        setLatestPdf(toAbsoluteUrl(event.result.pdf_url, API_BASE))
      } else {
        void loadLatestExport()
      }
    }
  }, [API_BASE])

  // --- Set up SSE connection with fallback polling ---
  const { isConnected } = useTaskEvents(taskId, {
    onEvent: handleTaskUpdate,
    onError: (error) => {
      console.error('SSE Error:', error)
    },
    onMaxRetriesReached: () => {
      // Fall back to polling when SSE fails completely
      console.log('Falling back to polling mechanism')
      if (taskId) startPolling(taskId)
    },
    maxRetries: 5, // Increase max retries
    retryInterval: 2000 // Start with shorter intervals
  })

  // --- Fallback polling for older browsers or network issues ---
  const startPolling = useCallback((id: string) => {
    // Don't start polling if SSE is connected
    if (isConnected) return

    if (pollRef.current) clearInterval(pollRef.current)
    
    const endpoints = [
      `${API_BASE}/tasks/${id}/status`,
      `${API_BASE}/generate-book-status/${id}`,
      `${API_BASE}/api/tasks/${id}/status`,
      `${API_BASE}/api/generate-book-status/${id}`,
    ]

    pollRef.current = setInterval(async () => {
      let data: any = null
      for (const url of endpoints) {
        try {
          const res = await fetch(url, { cache: 'no-store' })
          if (!res.ok) continue
          data = await res.json()
          break
        } catch {}
      }
      if (!data) return

      handleTaskUpdate({
        task_id: data.task_id || id,
        status: (data.status || data.state || 'PENDING').toUpperCase() as TaskStatus['status'],
        progress: typeof data.progress === 'number' ? data.progress : data.info?.progress,
        message: data.message || data.info?.message,
        result: data.result || data.info?.result,
        error: data.error || data.info?.error,
      })
    }, 1500)
  }, [API_BASE, handleTaskUpdate, isConnected])

  // --- Generate book ---
  const handleGenerate = async () => {
    setError(null)
    setIsGenerating(true)
    setProgressMessage('Стартира генерацията...')
    setTaskId(null)
    setStatus(null)
    try {
      const payload = {
        title,
        chapters,
        language,
        style,
        cot_depth: cotDepth,
        include_images: includeImages,
        size: '1024x1024',
        keeper_enabled: true,
        debug: false,
        include_explainer: true,
        chain: true,
        // 🆕 Подаваме героите като масив, ако има въведени
        characters: charactersText
          ? charactersText.split(',').map((c) => c.trim()).filter(Boolean)
          : [],
        allow_new_named: false,
        max_new_named: 0,
      }

      const qs = new URLSearchParams({ image_backend: imageBackend }).toString()
      const endpoints = [
        `${API_BASE}/generate-book-async-task?${qs}`,
        `${API_BASE}/generate-book-async-v2?${qs}`,
        `${API_BASE}/generate-book-async?${qs}`,
        `${API_BASE}/generate-book?${qs}`,
      ]

      let resp: Response | null = null
      for (const url of endpoints) {
        try {
          resp = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          })
          if (resp.ok) break
        } catch {}
      }

      if (!resp || !resp.ok) throw new Error('Неуспешно стартиране на генерацията.')
      const data = (await resp.json()) as GenerateBookKickoff | GenerateBookResponse
      if ('pdf_url' in data) {
        setIsGenerating(false)
        setProgressMessage(null)
        setStatus({ task_id: 'sync', status: 'SUCCESS', result: data })
        return
      }
      if (!('task_id' in data) || !data.task_id) throw new Error('Липсва task_id.')
      setTaskId(data.task_id)
      startPolling(data.task_id)
    } catch (e: any) {
      console.error(e)
      setError(e.message || 'Грешка')
      setIsGenerating(false)
      setProgressMessage(null)
    }
  }

  // --- Load latest export ---
  const loadLatestExport = useCallback(async (): Promise<string | null> => {
    if (!API_BASE) return null
    try {
      const res = await fetch(`${API_BASE}/api/exports?latest=1`, { cache: 'no-store' })
      const data = res.ok ? await res.json() : null
      let path: string | null = null
      if (data?.latest) path = data.latest
      else if (Array.isArray(data?.files) && data.files.length)
        path = data.files.filter((p: string) => /\.pdf$/i.test(p)).pop() || null
      if (path) {
        const abs = toAbsoluteUrl(path, API_BASE)
        setLatestPdf(abs)
        return abs
      }
      return null
    } catch {
      return null
    }
  }, [API_BASE])

  useEffect(() => {
    if (!API_BASE) return
    if (directPdfUrl) setLatestPdf(directPdfUrl)
    // Only start polling if SSE is not connected and we have a task
    else if (!isConnected && taskId) {
      startPolling(taskId)
    }
  }, [taskId, isConnected, directPdfUrl, API_BASE, startPolling])

  useEffect(() => {
    if (!API_BASE || directPdfUrl || taskId || isConnected) return

    // Only poll when there's no active task, no direct PDF URL, and no SSE connection
    const interval = setInterval(async () => {
      void loadLatestExport()
    }, 10000)

    return () => clearInterval(interval)
  }, [API_BASE, directPdfUrl, taskId, isConnected, loadLatestExport])

  const handleOpenLatest = async () => {
    const url = directPdfUrl || latestPdf || (await loadLatestExport())
    if (url) window.open(encodeURI(url), '_blank', 'noopener,noreferrer')
    else setError('Няма намерен PDF в /exports.')
  }

  const canOpenLatest = !!API_BASE && (!!directPdfUrl || !!latestPdf)

  // --- UI ---
  return (
    <main className="min-h-screen p-6 md:p-10 bg-white text-black">
      <div className="max-w-3xl mx-auto space-y-6">
        <header>
          <h1 className="text-3xl font-bold">RAG Story Writer – Demo</h1>
          <p className="text-gray-700">
            Генериране на детска книжка през Celery pipeline. Настрой <code>NEXT_PUBLIC_API_BASE_URL</code>.
          </p>
        </header>

        <section className="rounded-2xl border p-4 space-y-4">
          <h2 className="text-xl font-semibold">Настройки</h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Оригинални полета */}
            <label className="flex flex-col">
              <span className="text-sm text-gray-600">Заглавие</span>
              <input className="border rounded-xl p-2" value={title} onChange={e => setTitle(e.target.value)} />
            </label>

            <label className="flex flex-col">
              <span className="text-sm text-gray-600">Език</span>
              <select className="border rounded-xl p-2" value={language} onChange={e => setLanguage(e.target.value)}>
                <option value="bg">Български</option>
                <option value="en">English</option>
              </select>
            </label>

            <label className="flex flex-col">
              <span className="text-sm text-gray-600">Стил</span>
              <select className="border rounded-xl p-2" value={style} onChange={e => setStyle(e.target.value)}>
                <option value="kids">Kids</option>
                <option value="fairytale">Fairytale</option>
                <option value="adventure">Adventure</option>
              </select>
            </label>

            <label className="flex flex-col">
              <span className="text-sm text-gray-600">Брой глави</span>
              <input
                type="number"
                min={1}
                max={20}
                className="border rounded-xl p-2"
                value={chapters}
                onChange={e => setChapters(parseInt(e.target.value || '3'))}
              />
            </label>

            <label className="flex flex-col">
              <span className="text-sm text-gray-600">CoT Depth</span>
              <input
                type="number"
                min={0}
                max={5}
                className="border rounded-xl p-2"
                value={cotDepth}
                onChange={e => setCotDepth(parseInt(e.target.value || '2'))}
              />
            </label>

            <label className="flex flex-col">
              <span className="text-sm text-gray-600">Image Backend</span>
              <select
                className="border rounded-xl p-2"
                value={imageBackend}
                onChange={e => setImageBackend(e.target.value as any)}
              >
                <option value="dalle">DALL·E</option>
                <option value="leonardo">Leonardo</option>
              </select>
            </label>

            {/* 🆕 Нова секция за героите */}
            <label className="flex flex-col md:col-span-2">
              <span className="text-sm text-gray-600">Герои (разделени със запетая)</span>
              <input
                type="text"
                placeholder="Пример: Мира, Алекс, Котаракът Тим"
                className="border rounded-xl p-2"
                value={charactersText}
                onChange={e => setCharactersText(e.target.value)}
              />
            </label>
          </div>

          <div className="pt-2">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={!includeImages}
                onChange={() => setIncludeImages(prev => !prev)}
              />
              <span>Генерирай без изображения</span>
            </label>
          </div>

          <div className="flex gap-3 pt-4 items-center">
            <div className="flex items-center gap-2">
              <button
                onClick={handleGenerate}
                disabled={!canRun || isGenerating}
                aria-busy={isGenerating}
                className={`px-4 py-2 rounded-xl border inline-flex items-center gap-2 ${
                  !canRun || isGenerating ? 'opacity-50 cursor-not-allowed' : 'hover:bg-black hover:text-white'
                }`}
              >
                {isGenerating && (
                  <svg 
                    className="animate-spin h-4 w-4" 
                    xmlns="http://www.w3.org/2000/svg" 
                    fill="none" 
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                  >
                    <circle 
                      className="opacity-25" 
                      cx="12" 
                      cy="12" 
                      r="10" 
                      stroke="currentColor" 
                      strokeWidth="4"
                    />
                    <path 
                      className="opacity-75" 
                      fill="currentColor" 
                      d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                    />
                  </svg>
                )}
                <span>{isGenerating ? 'Генерирам…' : 'Генерирай книжка'}</span>
              </button>

              {isGenerating && progressMessage && (
                <span 
                  className="text-gray-600 text-sm animate-fade-in"
                  aria-label="Статус на генерацията"
                >
                  {progressMessage}
                </span>
              )}
            </div>

            <button
              onClick={handleOpenLatest}
              disabled={!canOpenLatest}
              className={`px-4 py-2 rounded-xl border ${
                canOpenLatest ? 'hover:bg-black hover:text-white' : 'opacity-50 cursor-not-allowed'
              }`}
            >
              Отвори последния PDF
            </button>
          </div>

          {error && <div className="text-red-600 text-sm">{error}</div>}
        </section>
      </div>
    </main>
  );
}

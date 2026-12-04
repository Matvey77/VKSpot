import { useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { api } from '../../state/api'

export function OpenVKReportsButton({ className }: { className?: string }) {
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function open() {
    setOpening(true)
    setError(null)
    try {
      const result = await api.openVKReports()
      if (!result.ok) setError(result.error)
    } catch {
      setError('Не удалось открыть папку отчётов VK.')
    } finally {
      setOpening(false)
    }
  }

  return (
    <>
      <button type="button" className={className} disabled={opening} onClick={() => void open()}>
        <FolderOpen size={14} aria-hidden="true" />
        Открыть папку отчётов
      </button>
      {error && (
        <span className="inline-warning" role="status">
          {error}
        </span>
      )}
    </>
  )
}

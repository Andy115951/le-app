import { useState } from 'react'

export function Feedback({ value }: { value: { error: boolean; text: string } }) {
  return value.text && <p className={value.error ? 'form-error' : 'form-success'}
    role={value.error ? 'alert' : 'status'}>{value.text}</p>
}

export function useFormAction() {
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState({ text: '', error: false })
  const clearFeedback = () => setFeedback({ text: '', error: false })

  async function run(action: () => Promise<void>, success: string) {
    if (busy) return
    setBusy(true)
    clearFeedback()
    try {
      await action()
      setFeedback({ text: success, error: false })
    } catch (error) {
      setFeedback({ text: (error as Error).message, error: true })
    } finally {
      setBusy(false)
    }
  }

  return { busy, feedback, run, clearFeedback }
}

export function downloadBackup(text: string, name = 'idea-manager-backup') {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name + '-' + new Date().toISOString().slice(0, 10) + '.json'
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

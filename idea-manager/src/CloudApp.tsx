import { useCallback, useEffect, useRef, useState } from 'react'
import { App } from './App'
import { Feedback, useFormAction } from './forms'
import { MobileWorkspace, type ShareDraft } from './MobileWorkspace'
import { clearMobileSession, queueMobile, readMobileState, startMobileSession, syncMobile, type MobileState } from './mobileStorage'
import type { MobileWrite } from './operations'
import { emptyDraft, writeMobileDraft } from './mobileDraft'
import { signInWithPasskey, supportsPasskeys } from './Passkeys'
import { ApiError, readSession, signIn, signOut } from './storage'

function useCloudView() {
  const [hash, setHash] = useState(window.location.hash)
  const [small, setSmall] = useState(() => window.matchMedia('(max-width: 730px)').matches)
  useEffect(() => {
    const media = window.matchMedia('(max-width: 730px)')
    const onMedia = () => setSmall(media.matches)
    const onHash = () => setHash(window.location.hash)
    media.addEventListener('change', onMedia)
    window.addEventListener('hashchange', onHash)
    return () => { media.removeEventListener('change', onMedia); window.removeEventListener('hashchange', onHash) }
  }, [])
  return hash === '#mobile' || (hash !== '#canvas' && hash !== '#library' && hash !== '#review' && small)
}

function readShare(): ShareDraft | undefined {
  if (!window.location.hash.startsWith('#share=')) return
  try {
    const draft: ShareDraft = JSON.parse(decodeURIComponent(window.location.hash.slice(7)))
    return draft
  } catch { return undefined }
}

export function CloudApp() {
  const isMobile = useCloudView()
  const [state, setState] = useState<MobileState>({ queue: [] })
  const pending = state.queue.length
  const shouldSync = isMobile || pending > 0
  const [signedIn, setSignedIn] = useState<boolean>()
  const [share, setShare] = useState(readShare)
  const [status, setStatus] = useState('')
  const stateRef = useRef(state)
  const generation = useRef(0)
  const login = useFormAction()
  const clearShare = useCallback(() => setShare(undefined), [])

  const updateState = useCallback((next: MobileState) => {
    stateRef.current = next
    setState(next)
  }, [])

  const checkSession = useCallback(async () => {
    const request = ++generation.current
    try {
      const local = await readMobileState()
      let valid = Boolean(local.session)
      try { valid = (await readSession()).signedIn } catch {
        if (!valid && request === generation.current) setStatus('首次登录需要联网。')
      }
      if (request !== generation.current) return
      const next = valid ? await startMobileSession() : local
      if (request !== generation.current) return
      updateState(next)
      setSignedIn(valid)
    } catch {
      if (request !== generation.current) return
      setStatus('无法打开设备上的资料库。')
      setSignedIn(false)
    }
  }, [updateState])

  useEffect(() => {
    void checkSession()
    const channel = new BroadcastChannel('idea-manager-session')
    channel.onmessage = () => { void checkSession() }
    const unauthorized = () => { void checkSession() }
    const onHash = () => {
      const incoming = readShare()
      if (!incoming) return
      setShare(incoming)
      window.location.replace('#mobile')
    }
    onHash()
    window.addEventListener('hashchange', onHash)
    window.addEventListener('idea-session-expired', unauthorized)
    return () => {
      generation.current += 1
      channel.close()
      window.removeEventListener('hashchange', onHash)
      window.removeEventListener('idea-session-expired', unauthorized)
    }
  }, [checkSession])

  const refresh = useCallback(async (session: string) => {
    try {
      await syncMobile(session)
      if (stateRef.current.session !== session) return
      updateState(await readMobileState())
      setStatus('')
    } catch (error) {
      if (stateRef.current.session !== session) return
      updateState(await readMobileState())
      if (error instanceof ApiError && error.status === 401) setSignedIn(false)
      else setStatus(error instanceof TypeError || !navigator.onLine ? '离线，可继续记录' : (error as Error).message)
    }
  }, [updateState])

  useEffect(() => {
    const session = state.session
    if (!signedIn || !session || !shouldSync) return
    const sync = () => { if (document.visibilityState === 'visible') void refresh(session) }
    sync()
    const timer = window.setInterval(sync, 15_000)
    window.addEventListener('online', sync)
    document.addEventListener('visibilitychange', sync)
    return () => { window.clearInterval(timer); window.removeEventListener('online', sync); document.removeEventListener('visibilitychange', sync) }
  }, [signedIn, state.session, shouldSync, refresh])

  async function save(command: MobileWrite) {
    const session = stateRef.current.session
    if (!session) throw new Error('请先登录拾念。')
    await queueMobile(command, session)
    updateState(await readMobileState())
    void refresh(session)
  }

  const logout = useCallback(async () => {
    const local = await readMobileState()
    if (local.session && local.queue.length) {
      await syncMobile(local.session)
      if ((await readMobileState()).queue.length) throw new Error('请先同步这台设备上待上传的记录。')
    }
    await signOut()
    writeMobileDraft(emptyDraft)
    generation.current += 1
    updateState(await clearMobileSession())
    setShare(undefined)
    setStatus('')
    setSignedIn(false)
    const channel = new BroadcastChannel('idea-manager-session')
    channel.postMessage('sign-out')
    channel.close()
  }, [updateState])

  if (signedIn) return isMobile || share ? <MobileWorkspace state={state} share={share} status={status}
    save={save} signOut={logout} onShareUsed={clearShare} /> : <App cloudSignOut={logout} pendingMobileWrites={pending} mobileRevision={state.snapshot?.revision} />

  return <main className="cloud-login">
    <form className="panel mobile-panel detail-form" onSubmit={(event) => {
      event.preventDefault()
      const formData = new FormData(event.currentTarget)
      void login.run(async () => {
        await signIn(String(formData.get('password') ?? ''))
        await checkSession()
        setStatus('')
      }, '')
    }}>
      <img src="/icon.svg" alt="" width="48" height="48" />
      <h1>拾念</h1>
      {signedIn === undefined ? <p role="status">正在打开拾念…</p> : <>
        {supportsPasskeys() && <button type="button" className="button primary" disabled={login.busy} onClick={() => {
          void login.run(async () => {
            await signInWithPasskey()
            await checkSession()
            setStatus('')
          }, '')
        }}>使用通行密钥登录</button>}
        <label>登录口令<input name="password" type="password" autoComplete="current-password" required /></label>
        <button className="button primary" disabled={login.busy}>登录</button>
        {status && <p className="muted" role="status">{status}</p>}
        <Feedback value={login.feedback} />
      </>}
    </form>
  </main>
}

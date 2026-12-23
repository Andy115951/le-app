import { browserSupportsWebAuthn, startAuthentication, startRegistration } from '@simplewebauthn/browser'
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser'
import { useState } from 'react'
import { Feedback, useFormAction } from './forms'
import { formatDate } from './presentation'
import { api } from './storage'

type Passkey = { id: string; label: string; created_at: string }
type PasskeyList = { keys: Passkey[] }

export const supportsPasskeys = browserSupportsWebAuthn

export async function signInWithPasskey() {
  const optionsJSON = await api<PublicKeyCredentialRequestOptionsJSON>('passkeys/login/options', {})
  const response = await startAuthentication({ optionsJSON })
  await api('passkeys/login/verify', { response })
}

export function Passkeys() {
  const [keys, setKeys] = useState<Passkey[]>()
  const [name, setName] = useState('')
  const { busy, feedback, run } = useFormAction()
  return <details className="backup-section passkey-settings" onToggle={(event) => {
    if (!event.currentTarget.open || keys || busy) return
    void run(async () => { setKeys((await api<PasskeyList>('passkeys')).keys) }, '')
  }}>
    <summary>通行密钥</summary>
    <p>下次登录可用设备锁屏 PIN、指纹或面容验证。添加后，现有口令仍可用于恢复访问。</p>
    {keys && keys.map((key) => <div className="passkey-row" key={key.id}>
      <span>{key.label} · {formatDate(key.created_at)}</span>
      <button type="button" className="text-button" disabled={busy} aria-label={'移除 ' + key.label} onClick={() => {
        if (!window.confirm('移除这个通行密钥？')) return
        void run(async () => {
          setKeys((await api<PasskeyList>('passkeys/remove', { id: key.id })).keys)
        }, '已移除通行密钥。')
      }}>移除</button>
    </div>)}
    {supportsPasskeys() && <form className="detail-form" onSubmit={(event) => {
      event.preventDefault()
      void run(async () => {
        const optionsJSON = await api<PublicKeyCredentialCreationOptionsJSON>('passkeys/register/options', {})
        const response = await startRegistration({ optionsJSON })
        setKeys((await api<PasskeyList>('passkeys/register/verify', { label: name.trim() || '我的设备', response })).keys)
        setName('')
      }, '通行密钥已添加。')
    }}>
      <label>设备名称（选填）<input value={name} maxLength={64} onChange={(event) => setName(event.target.value)} /></label>
      <button type="submit" className="button secondary" disabled={busy}>添加通行密钥</button>
    </form>}
    <Feedback value={feedback} />
  </details>
}

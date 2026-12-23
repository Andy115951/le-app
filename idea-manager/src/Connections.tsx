import { useEffect, useState } from 'react'
import { Copy } from 'lucide-react'
import { Dialog } from './Details'
import { Feedback, useFormAction } from './forms'
import { Passkeys } from './Passkeys'
import { readSettings, saveAiSettings, saveMobileSettings, type Settings } from './storage'

export function Connections({ onClose }: { onClose: () => void }) {
  const [settings, setSettings] = useState<Settings>()
  const [aiToken, setAiToken] = useState('')
  const [shortcutToken, setShortcutToken] = useState('')
  const [mobileLink, setMobileLink] = useState('')
  const { busy, feedback, run } = useFormAction()
  const copying = useFormAction()
  const mcpUrl = window.location.origin + '/mcp'

  async function copyAiConfig() {
    const config = {
      mcpServers: {
        shinian: { type: 'http', url: mcpUrl, headers: { Authorization: 'Bearer ' + aiToken } },
      },
    }
    try {
      await navigator.clipboard.writeText(JSON.stringify(config, null, 2))
    } catch {
      throw new Error('无法访问剪贴板。可以手动复制上面的地址和令牌。')
    }
  }

  useEffect(() => {
    void run(async () => { setSettings(await readSettings()) }, '')
  }, [])

  return (
    <Dialog title="连接设置" onClose={onClose}>
      {settings && <>
        {settings.shortcuts && <Passkeys />}
        <section className="backup-section">
          <h3>AI 接入（MCP）</h3>
          <p>授权后，AI 客户端可使用拾念的 MCP 接口。客户端可能把读到的内容交给它使用的模型服务商。</p>
          <form className="detail-form" onSubmit={(event) => {
            event.preventDefault()
            const input = new FormData(event.currentTarget)
            void run(async () => {
              const state = await saveAiSettings(input.has('read'), input.has('write'), input.has('rotate'))
              setSettings({ ...settings, ...state })
              if (state.token || !state.aiPaired) {
                setAiToken(state.token ?? '')
                copying.clearFeedback()
              }
            }, 'AI 权限已保存。')
          }}>
            <label className="checkbox-label"><input name="read" type="checkbox" defaultChecked={settings.read} />允许读取</label>
            <label className="checkbox-label"><input name="write" type="checkbox" defaultChecked={settings.write} />允许写入</label>
            {settings.aiPaired && <label className="checkbox-label"><input name="rotate" type="checkbox" />换发访问令牌</label>}
            <button type="submit" className="button primary" disabled={busy}>保存 AI 权限</button>
          </form>
          {settings.aiPaired && <p>MCP 地址 · <code>{mcpUrl}</code></p>}
          {aiToken ? <>
            <label className="connection-value">访问令牌<input readOnly value={aiToken} onFocus={(event) => event.target.select()} /></label>
            <div className="form-actions">
              <button type="button" className="button secondary" disabled={busy || copying.busy}
                onClick={() => { void copying.run(copyAiConfig, 'AI 连接配置已复制。') }}>
                <Copy size={16} aria-hidden="true" />复制 AI 连接配置
              </button>
            </div>
            <Feedback value={copying.feedback} />
          </> : settings.aiPaired && <p>令牌在生成或换发时显示。换发后可复制配置，旧令牌会失效。</p>}
        </section>
        {settings.shortcuts ? <section className="backup-section">
          <h3>iPhone 快捷指令</h3>
          <p>快捷指令可用独立令牌保存分享内容。令牌只授予新增记录权限。</p>
          <p>保存地址 · <code>{window.location.origin}/api/v1/shortcut</code></p>
          <div className="form-actions">
            <button className="button secondary" disabled={busy} onClick={() => {
              void run(async () => {
                const next = await saveMobileSettings(true)
                setSettings({ ...settings, ...next })
                setShortcutToken(next.token ?? '')
              }, '已生成快捷指令令牌。')
            }}>{settings.mobilePaired ? '换发快捷指令令牌' : '生成快捷指令令牌'}</button>
            {settings.mobilePaired && <button className="button secondary" disabled={busy} onClick={() => {
              void run(async () => {
                setSettings({ ...settings, ...await saveMobileSettings(false) })
                setShortcutToken('')
              }, '已撤销快捷指令令牌。')
            }}>撤销令牌</button>}
          </div>
          {shortcutToken && <label className="connection-value">快捷指令令牌<input readOnly value={shortcutToken} onFocus={(event) => event.target.select()} /></label>}
        </section> : <section className="backup-section">
          <h3>手机随记</h3>
          <p>{settings.mobileOrigin ? '在手机浏览器打开授权链接，即可离线写随记，连上电脑后自动同步。' : '配置手机 HTTPS 录入入口后，即可创建授权链接。'}</p>
          {settings.mobileOrigin && <div className="form-actions">
            <button className="button secondary" disabled={busy} onClick={() => {
              void run(async () => {
                const next = await saveMobileSettings(true)
                setSettings({ ...settings, ...next })
                setMobileLink(settings.mobileOrigin + '/mobile/#' + next.token)
              }, '已生成手机授权链接。')
            }}>{settings.mobilePaired ? '换发手机授权链接' : '生成手机授权链接'}</button>
            {settings.mobilePaired && <button className="button secondary" disabled={busy} onClick={() => {
              void run(async () => {
                setSettings({ ...settings, ...await saveMobileSettings(false) })
                setMobileLink('')
              }, '手机授权已撤销。')
            }}>撤销手机授权</button>}
          </div>}
          {mobileLink && <label className="connection-value">手机授权链接<input readOnly value={mobileLink} onFocus={(event) => event.target.select()} /></label>}
        </section>}
      </>}
      <Feedback value={feedback} />
    </Dialog>
  )
}

const database = new Promise((resolve, reject) => {
  const open = indexedDB.open('shinian-phone-outbox', 1)
  open.onupgradeneeded = () => open.result.createObjectStore('notes', { keyPath: 'id' })
  open.onsuccess = () => resolve(open.result)
  open.onerror = () => reject(new Error('无法打开本机随记。'))
})

const form = document.querySelector('#capture')
const text = document.querySelector('#text')
const save = document.querySelector('#save')
const connection = document.querySelector('#connection')
const sync = document.querySelector('#sync')
const feedback = document.querySelector('#feedback')
const list = document.querySelector('#notes')
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

const tokenPattern = /^[A-Za-z0-9_-]{43}$/
const presented = location.hash.slice(1)
if (tokenPattern.test(presented)) {
  localStorage.setItem('shinian-mobile-permission', presented)
  history.replaceState(null, '', location.pathname + location.search)
}
const token = localStorage.getItem('shinian-mobile-permission')
let sending = false

async function readNotes() {
  const db = await database
  return new Promise((resolve, reject) => {
    const read = db.transaction('notes').objectStore('notes').getAll()
    read.onsuccess = () => resolve(read.result.sort((a, b) => b.writtenAt.localeCompare(a.writtenAt)))
    read.onerror = () => reject(new Error('无法读取随记。'))
  })
}

async function saveNote(note) {
  const db = await database
  return new Promise((resolve, reject) => {
    const write = db.transaction('notes', 'readwrite')
    write.objectStore('notes').put(note)
    write.oncomplete = () => resolve()
    write.onabort = () => reject(new Error('随记保存失败，请重试。'))
  })
}

async function render() {
  const notes = await readNotes()
  const content = notes.map((note) => {
    const row = document.createElement('li')
    const body = document.createElement('p')
    const meta = document.createElement('small')
    body.textContent = note.text
    meta.textContent = (note.receivedAt ? '已同步' : '待同步') + ' · ' + date.format(new Date(note.writtenAt))
    row.append(body, meta)
    return row
  })
  list.replaceChildren(...content)
}

async function sendPending() {
  if (sending) return
  if (!tokenPattern.test(token ?? '')) {
    connection.textContent = '请先在电脑版拾念生成授权链接。'
    return
  }
  if (!navigator.onLine) {
    connection.textContent = '当前离线。待同步随记已留在本机。'
    return
  }
  sending = true
  sync.disabled = true
  try {
    const queue = (await readNotes()).filter((note) => !note.receivedAt)
    if (!queue.length) {
      connection.textContent = '没有待同步的随记。'
      return
    }
    for (const { id, text, writtenAt } of queue) {
      const result = await fetch('./api/v1/notes', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, text, writtenAt }),
        signal: AbortSignal.timeout(8000),
        cache: 'no-store',
      })
      if (result.status === 401) {
        connection.textContent = '授权已失效。请打开电脑新发的授权链接。'
        return
      }
      if (!result.ok) throw new Error('同步暂未完成。')
      const receipt = await result.json()
      if (receipt.id !== id || Number.isNaN(Date.parse(receipt.receivedAt))) throw new Error('接收回执无效。')
      await saveNote({ id, text, writtenAt, receivedAt: receipt.receivedAt })
      await render()
    }
    connection.textContent = '已同步至电脑。'
  } catch {
    connection.textContent = '暂时连不上电脑。下次连通时会重试。'
  } finally {
    sending = false
    sync.disabled = false
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  const content = text.value.trim()
  if (!content || save.disabled) return
  save.disabled = true
  try {
    await saveNote({ id: crypto.randomUUID(), text: content, writtenAt: new Date().toISOString() })
    text.value = ''
    feedback.textContent = '已保存在手机。'
    await render()
    void sendPending()
  } catch (error) {
    feedback.textContent = error.message
  } finally {
    save.disabled = false
  }
})
sync.addEventListener('click', () => { void sendPending() })
window.addEventListener('online', () => { void sendPending() })
window.addEventListener('offline', () => { void sendPending() })
document.addEventListener('visibilitychange', () => { if (!document.hidden) void sendPending() })
window.setInterval(() => { if (!document.hidden) void sendPending() }, 5000)
void render().then(sendPending).catch((error) => { feedback.textContent = error.message })

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {
    feedback.textContent = '离线重开需要浏览器信任此页面的 HTTPS 证书。'
  })
}

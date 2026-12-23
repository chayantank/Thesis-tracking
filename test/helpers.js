import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app.js'
import { csrfFor, openStore } from '../src/store.js'
import { pdf } from '../src/pdf.js'

export const PASSWORD = 'a long enough test password'
export { pdf }

export function client(base) {
  let cookie = ''
  const c = {
    set cookie(value) { cookie = value },
    get cookie() { return cookie },
    async request(path, options = {}) {
      const response = await fetch(base + path, { redirect: 'manual', ...options, headers: { cookie, ...options.headers } })
      const set = response.headers.getSetCookie()[0]
      if (set) cookie = set.split(';')[0]
      response.body_ = Buffer.from(await response.arrayBuffer())
      response.page = response.body_.toString()
      c.token = response.page.match(/name="csrf" value="([^"]+)"/)?.[1] ?? c.token
      return response
    },
    get: path => c.request(path),
    post: (path, fields = {}, headers) => c.request(path, { method: 'POST', body: new URLSearchParams({ csrf: c.token ?? '', ...fields }), headers }),
    upload(path, fields, data, name = 'thesis.pdf') {
      const body = new FormData()
      for (const [key, value] of Object.entries({ csrf: c.token ?? '', ...fields })) body.set(key, String(value))
      if (data) body.set('file', new File([data], name, { type: 'application/pdf' }))
      return c.request(path, { method: 'POST', body })
    },
    async signIn(email, password = PASSWORD) {
      const response = await c.post('/sign-in', { email, password })
      await c.get('/password')
      return response
    },
  }
  return c
}

const ROLES = { cora: 'coordinator', ada: 'author', ben: 'author', rex: 'reviewer', ria: 'reviewer', rob: 'reviewer' }

// Hashing passwords is slow on purpose, so the accounts are made once and every test gets a copy of that database.
const folder = mkdtempSync(join(tmpdir(), 'thesis-test-'))
process.on('exit', () => rmSync(folder, { recursive: true, force: true }))
const template = join(folder, 'template.db')
const ids = {}, tokens = {}
{
  const store = openStore(template)
  for (const [name, role] of Object.entries(ROLES)) {
    const email = `${name}@test.example`
    const made = name === 'cora' ? { id: 1, password: await store.addCoordinator(name, email) } : await store.addPerson(1, { name, role, email })
    ids[name] = made.id
    tokens[name] = await store.changePassword(made.id, made.password, PASSWORD, 'setup')
  }
  store.close()
}

// A running server with one coordinator, two authors and three reviewers, all signed in.
let count = 0
export async function office(t, options = {}) {
  let time = options.time
  const path = options.path ?? join(folder, `${++count}.db`)
  copyFileSync(template, path)
  const store = openStore(path, () => time ?? Date.now())
  const server = createApp(store, options.app).listen(0, '127.0.0.1')
  await new Promise(done => server.once('listening', done))
  t.after(() => { server.closeAllConnections(); server.close(); store.close() })
  const world = { store, ids, base: `http://127.0.0.1:${server.address().port}`, setTime: value => { time = value } }
  for (const name in ids) {
    world[name] = client(world.base)
    world[name].cookie = `thesis=${tokens[name]}`
    world[name].token = csrfFor(tokens[name])
  }
  world.status = id => store.document(1, id).status
  return world
}

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import net from 'node:net'
import { office, client, pdf, PASSWORD } from './helpers.js'
import { openStore } from '../src/store.js'

function folder(t) {
  const path = mkdtempSync(join(tmpdir(), 'thesis-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return join(path, 'thesis.db')
}
function serve(t, path) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], { env: { ...process.env, THESIS_DB: path, PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => child.kill('SIGKILL'))
  return new Promise(done => child.stdout.once('data', line => done({ child, base: String(line).match(/http\S+/)[0].replace('localhost', '127.0.0.1') })))
}

test('two reviewers who decide at the same time in two server processes both count', async t => {
  const path = folder(t)
  const w = await office(t, { path })
  const { base } = await serve(t, path)
  for (let id = 1; id <= 15; id++) {
    await w.ada.upload('/documents', { title: `Document ${id}` }, pdf(`${id}`))
    for (const name of ['rex', 'ria']) await w.cora.post(`/documents/${id}/reviewers`, { reviewer: w.ids[name] })
    const ria = client(base)
    ria.cookie = w.ria.cookie
    ria.token = w.ria.token
    const verdict = id % 2 ? 'accept' : 'changes'
    const answers = await Promise.all([
      w.rex.post(`/documents/${id}/decision`, { version: 1, verdict: 'accept' }),
      ria.post(`/documents/${id}/decision`, { version: 1, verdict, note: 'n' }),
    ])
    assert.deepEqual(answers.map(a => a.status), [303, 303])
    assert.equal(w.status(id), id % 2 ? 'accepted' : 'changes')
    assert.equal(w.store.document(1, id).events.filter(e => e.kind === 'accepted').length, id % 2)
  }
})

test('one reviewer who sends the form twice decides once, and closing wins or loses cleanly', async t => {
  const w = await office(t)
  await w.ada.upload('/documents', { title: 'One' }, pdf('1'))
  for (const name of ['rex', 'ria']) await w.cora.post('/documents/1/reviewers', { reviewer: w.ids[name] })
  const twice = await Promise.all(['accept', 'changes'].map(verdict => w.rex.post('/documents/1/decision', { version: 1, verdict, note: 'n' })))
  assert.deepEqual(twice.map(r => r.status).sort(), [303, 409])
  const race = await Promise.all([w.ria.post('/documents/1/decision', { version: 1, verdict: 'accept' }), w.cora.post('/documents/1/close', { reason: 'r' })])
  assert.ok(race.some(r => r.status === 303))
  assert.equal(w.store.document(1, 1).events.filter(e => ['accepted', 'closed'].includes(e.kind)).length <= 1, true)
})

test('two uploads of the next version at the same time make one', async t => {
  const w = await office(t)
  await w.ada.upload('/documents', { title: 'One' }, pdf('1'))
  const second = client(w.base)
  await second.signIn('ada@test.example')
  const results = await Promise.all([w.ada.upload('/documents/1/versions', { after: 1 }, pdf('2a')), second.upload('/documents/1/versions', { after: 1 }, pdf('2b'))])
  assert.equal(results.filter(r => r.status === 303).length, 1)
  assert.equal(w.store.document(1, 1).version, 2)
})

test('after a sudden stop in the middle of an upload everything confirmed is still there', async t => {
  const path = folder(t)
  const w = await office(t, { path })
  await w.ada.upload('/documents', { title: 'One' }, pdf('1'))
  const { child, base } = await serve(t, path)
  const ada = client(base)
  ada.cookie = w.ada.cookie
  ada.token = w.ada.token

  const socket = net.connect(new URL(base).port, '127.0.0.1')
  socket.on('error', () => {})
  socket.write(`POST /documents/1/versions HTTP/1.1\r\nHost: 127.0.0.1\r\nCookie: ${ada.cookie}\r\nContent-Type: multipart/form-data; boundary=x\r\nContent-Length: 100000\r\n\r\n--x\r\n`)
  let confirmed = 0
  const writing = (async () => { try { for (;;) { const { status } = await ada.post('/documents/1/comments', { text: `comment ${confirmed + 1}` })
    assert.equal(status, 303)
    confirmed++ } } catch { /* the server is gone */ } })()
  while (confirmed < 20) await new Promise(done => setTimeout(done, 5))
  child.kill('SIGKILL')
  await writing

  const again = await serve(t, path)
  const back = client(again.base)
  back.cookie = ada.cookie
  assert.equal((await back.get('/documents/1')).status, 200, 'still signed in')
  const store = openStore(path)
  t.after(() => store.close())
  const doc = store.document(1, 1)
  assert.equal(doc.version, 1)
  const texts = doc.events.filter(e => e.kind === 'comment').map(e => e.text)
  for (let i = 1; i <= confirmed; i++) assert.ok(texts.includes(`comment ${i}`), `comment ${i}`)
  assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
})

test('a full disk refuses the change, keeps the old state and recovers', async t => {
  const w = await office(t)
  await w.ada.upload('/documents', { title: 'One' }, pdf('1'))
  const { page_count } = w.store.db.prepare('PRAGMA page_count').get()
  const large = Buffer.concat([pdf('2'), Buffer.alloc(400_000), pdf('2')])
  t.mock.method(console, 'error', () => {})
  w.store.db.exec(`PRAGMA max_page_count = ${page_count + 5}`)
  assert.equal((await w.ada.upload('/documents/1/versions', { after: 1 }, large)).status, 500)
  assert.equal(w.store.document(1, 1).version, 1)
  assert.equal((await w.ada.get('/documents/1')).status, 200)
  w.store.db.exec('PRAGMA max_page_count = 1000000')
  assert.equal((await w.ada.upload('/documents/1/versions', { after: 1 }, large)).status, 303)
})

test('the demo accounts do not exist in a real database', async t => {
  const w = await office(t)
  assert.ok(!(await client(w.base).get('/sign-in')).page.includes('Look around'))
  assert.equal(w.store.db.prepare(`SELECT count(*) AS n FROM users WHERE email LIKE '%demo.example'`).get().n, 0)
})

test('the demo fills itself and its passwords are new at each start', async t => {
  const seed = await import('../src/demo.js')
  const passwords = []
  for (let i = 0; i < 2; i++) {
    const store = openStore(':memory:', seed.clock)
    passwords.push(...(await seed.fill(store)).map(a => a.password))
    assert.deepEqual(store.list(1).map(d => d.status).sort(), ['accepted', 'changes', 'closed', 'in_review', 'in_review', 'submitted'])
    store.close()
  }
  assert.equal(new Set(passwords).size, 10)
})

test('an account that is closed while a request runs gets nothing', async t => {
  const w = await office(t)
  const { ada, ben, rex, ria } = w.ids
  await w.ada.upload('/documents', { title: 'One' }, pdf('1'))
  w.store.assign(1, 1, rex)
  const second = await w.store.addPerson(1, { name: 'Cy', email: 'cy@test.example', role: 'coordinator' })
  await w.store.changePassword(second.id, second.password, PASSWORD, 'setup')

  const signIn = w.store.signIn('ben@test.example', PASSWORD, 'x')
  const change = w.store.changePassword(ria, PASSWORD, `${PASSWORD} 2`, 'x')
  const create = w.store.addPerson(second.id, { name: 'New', email: 'new@test.example', role: 'coordinator' })
  for (const id of [ben, ria, second.id]) w.store.setActive(1, id, false)
  await Promise.all([assert.rejects(signIn, { status: 401 }), assert.rejects(change, { status: 409 }), assert.rejects(create, { status: 403 })])
  assert.throws(() => w.store.assign(1, 1, ria), { status: 400 }, 'a closed account cannot be chosen as reviewer')
  for (const id of [ada, rex]) w.store.setActive(1, id, false)
  assert.throws(() => w.store.submit(ada, 'Two', { name: 'a.pdf', data: pdf('2') }), { status: 403 })
  assert.throws(() => w.store.decide(rex, 1, 1, 'accept', ''), { status: 403 })
  assert.throws(() => w.store.file(ada, 1, 1), { status: 403 })
})

test('a reviewer who is removed in the meantime can no longer decide', async t => {
  const w = await office(t)
  await w.ada.upload('/documents', { title: 'One' }, pdf('1'))
  for (const name of ['rex', 'ria']) w.store.assign(1, 1, w.ids[name])
  await w.rex.get('/documents/1')
  w.store.unassign(1, 1, w.ids.rex)
  const late = await w.rex.post('/documents/1/decision', { version: 1, verdict: 'accept' })
  assert.equal(late.status, 404)
  assert.doesNotMatch(late.page, /One/)
  assert.equal(w.status(1), 'in_review')
})

import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { office, client, pdf } from './helpers.js'

test('forms need their token and must come from this site', async t => {
  const w = await office(t)
  await w.ada.upload('/documents', { title: 'One' }, pdf('1'))
  const say = (fields, headers) => w.ada.post('/documents/1/comments', { text: 'forged', ...fields }, headers)
  assert.equal((await say({ csrf: '' })).status, 403)
  assert.equal((await say({ csrf: w.ben.token })).status, 403, 'the token of another session')
  assert.equal((await say({ csrf: `${w.ada.token.slice(1)}\u00e9` })).status, 403, 'a letter outside ASCII')
  assert.equal((await say({}, { origin: 'https://evil.example' })).status, 403)
  assert.equal((await say({}, { 'sec-fetch-site': 'cross-site' })).status, 403)
  assert.equal((await say({}, { origin: 'null' })).status, 403)
  assert.equal((await say({}, { origin: w.base.replace(/\d+$/, '1') })).status, 403, 'another port of this machine')
  assert.equal((await client(w.base).post('/sign-in', { email: 'ada@test.example', password: 'x' }, { origin: 'https://evil.example' })).status, 403)
  assert.equal((await w.ada.upload('/documents', { title: 'x', csrf: 'x' }, pdf('x'))).status, 403)
  assert.ok(!w.store.document(1, 1).events.some(e => e.text === 'forged'))
  assert.equal((await say({}, { origin: w.base })).status, 303)
})

test('sign-in attempts are limited, also when they arrive together', async t => {
  const start = Date.now()
  const w = await office(t, { time: start })
  const guess = (email, password = 'wrong') => client(w.base).post('/sign-in', { email, password })
  const statuses = (await Promise.all(Array.from({ length: 12 }, () => guess('ada@test.example')))).map(r => r.status).sort()
  assert.deepEqual(statuses, [...Array(5).fill(401), ...Array(7).fill(429)])
  assert.equal((await client(w.base).signIn('ada@test.example')).status, 429, 'even the right password has to wait')
  assert.equal((await client(w.base).signIn('ADA@test.example ')).status, 429, 'spelling the address differently does not help')
  assert.equal((await client(w.base).signIn('ben@test.example')).status, 303, 'others are not affected')
  const many = []
  for (let i = 0; i < 27; i++) many.push((await guess(`nobody${i}@test.example`)).status)
  assert.deepEqual(many.slice(-2), [429, 429], 'one address cannot try many accounts')
  w.setTime(start + 15 * 60_000 + 1)
  assert.equal((await client(w.base).signIn('ada@test.example')).status, 303)
})

test('an account under attack from many addresses still lets its owner in', async t => {
  const start = Date.now()
  const w = await office(t, { time: start, app: { publicUrl: 'http://thesis.example' } })
  const from = (ip, password = 'wrong') => client(w.base).post('/sign-in', { email: 'ada@test.example', password }, { 'x-forwarded-for': ip })
  for (let i = 0; i < 50; i++) assert.equal((await from(`203.0.113.${i >> 2}`)).status, 401)
  assert.equal((await from('203.0.113.0')).status, 429, 'the account has had its 50, so an address that failed has to wait')
  assert.equal((await from('198.51.100.7')).status, 401)
  assert.equal((await from('198.51.100.7', 'a long enough test password')).status, 429)
  assert.equal((await from('198.51.100.8', 'a long enough test password')).status, 303, 'the owner, from an address that has not failed')
  w.setTime(start + 15 * 60_000 + 1)
  const statuses = []
  for (const ip of ['2001:db8:0:1::1', '2001:db8:0:1::2', '2001:db8:0:1:3::4', '2001:db8:0:1:ffff:0:0:1', '2001:0DB8::1:0:0:0:5', '2001:db8:0:1::6', '2001:db8:0:1::7']) {
    statuses.push((await from(ip)).status)
  }
  assert.deepEqual(statuses, [401, 401, 401, 401, 401, 429, 429], 'the addresses of one IPv6 network count together')
  assert.equal((await from('2001:db8:0:2::1')).status, 401)
})

test('unknown and known accounts get the same answer', async t => {
  const w = await office(t)
  const answers = await Promise.all(['ada@test.example', 'nobody@test.example'].map(email => client(w.base).post('/sign-in', { email, password: 'wrong' })))
  assert.equal(answers[0].page.replace('ada@', ''), answers[1].page.replace('nobody@', ''))
})

test('sessions: cookie flags, new token at each sign-in, sign-out, expiry', async t => {
  const start = Date.now()
  const w = await office(t, { time: start })
  const c = client(w.base)
  const set = (await c.signIn('ada@test.example')).headers.get('set-cookie')
  assert.match(set, /HttpOnly/); assert.match(set, /SameSite=Lax/)
  const old = c.cookie
  assert.ok(!JSON.stringify(w.store.db.prepare('SELECT * FROM sessions').all()).includes(old.split('=')[1]), 'only a hash is stored')
  await c.signIn('ada@test.example')
  assert.notEqual(c.cookie, old)
  c.cookie = old
  assert.equal((await c.get('/')).status, 302, 'signing in again ends the old session')
  await c.signIn('ada@test.example')
  const live = c.cookie
  assert.equal((await c.post('/sign-out')).status, 303)
  c.cookie = live
  assert.equal((await c.get('/')).status, 302, 'the session is gone on the server too')
  w.setTime(start + 12 * 3600_000 + 1)
  assert.equal((await w.ada.get('/')).headers.get('location'), '/sign-in')
})

test('behind https the cookie is secure, and unknown host names are refused', async t => {
  const w = await office(t, { app: { publicUrl: 'https://thesis.example' } })
  const set = (await client(w.base).post('/sign-in', { email: 'ada@test.example', password: 'a long enough test password' })).headers.get('set-cookie')
  assert.match(set, /^__Host-thesis=/); assert.match(set, /; Secure/)
  const status = (host, more) => new Promise((done, fail) => http.get(w.base, { headers: { host, ...more } }, r => { r.resume(); done(r.statusCode) }).on('error', fail))
  assert.equal(await status('thesis.example'), 302)
  assert.equal(await status('evil.example'), 421)
  assert.equal(await status('evil.example', { 'x-forwarded-host': 'thesis.example' }), 421)
})

test('what people write is shown as text', async t => {
  const w = await office(t)
  const nasty = `"><script>alert(1)</script><img src=x onerror='a()'>`
  await w.ada.upload('/documents', { title: nasty }, pdf('1'), `${nasty.replaceAll('/', '')}\u202Efdp.pdf`)
  await w.ada.post('/documents/1/comments', { text: `${nasty}\nsecond line` })
  for (const path of ['/', '/documents/1', `/?q=${encodeURIComponent(nasty)}`]) {
    const response = await w.cora.get(path)
    assert.ok(!/<script|<img|\u202E/.test(response.page), path)
    assert.match(response.headers.get('content-security-policy'), /default-src 'none'/)
  }
  assert.match((await w.cora.get('/documents/1')).page, /&lt;script&gt;alert\(1\)/)
})

test('damaged and hostile uploads are refused and leave nothing behind', async t => {
  const w = await office(t)
  const good = pdf('good')
  const big = Buffer.concat([good.subarray(0, 100), Buffer.alloc(20 * 1024 * 1024), good.subarray(-100)])
  const cases = [
    ['nothing', null, 'a.pdf', 400], ['an empty file', Buffer.alloc(0), 'a.pdf', 400],
    ['a page named pdf', Buffer.from('<script>alert(1)</script>'), 'a.pdf', 400], ['a pdf named html', good, 'a.html', 400],
    ['a double extension', good, 'a.pdf.exe', 400], ['a file that was cut off', good.subarray(0, good.length - 60), 'a.pdf', 400],
    ['only the first bytes of a pdf', Buffer.from('%PDF-1.7\n<html>'), 'a.pdf', 400], ['over 20 MB', big, 'a.pdf', 413],
  ]
  for (const [what, data, name, status] of cases) assert.equal((await w.ada.upload('/documents', { title: what }, data, name)).status, status, what)
  const raw = (body, type) => w.ada.request('/documents', { method: 'POST', body, headers: { 'content-type': type } })
  assert.equal((await raw('no boundary here', 'multipart/form-data')).status, 400)
  assert.equal((await raw('--x\r\nbroken', 'multipart/form-data; boundary=x')).status, 400)
  assert.equal((await raw('{}', 'application/json')).status, 400)
  assert.equal((await w.ada.upload('/documents', { title: ' ' }, good)).status, 400)
  assert.equal((await w.ada.upload('/documents', { title: 'x'.repeat(201) }, good)).status, 400)
  assert.equal(w.store.list(1).length, 0)

  assert.equal((await w.ada.upload('/documents', { title: 'Path' }, good, '../../etc/pass\u0000wd.pdf')).status, 303)
  assert.equal(w.store.document(1, 1).versions[0].name.includes('/'), false)
  assert.equal((await w.ada.upload('/documents', { title: 'Path' }, good)).status, 409, 'the same form sent twice')
})

test('an upload of many tiny parts does not hold up the server', async t => {
  const w = await office(t)
  const part = '--x\r\nContent-Disposition: form-data; name="a"\r\n\r\nb\r\n'
  const started = performance.now()
  const response = await w.ada.request('/documents', { method: 'POST', body: part.repeat(100_000) + '--x--\r\n', headers: { 'content-type': 'multipart/form-data; boundary=x' } })
  assert.equal(response.status, 403)
  assert.ok(performance.now() - started < 5000, `${performance.now() - started} ms`)
})

test('odd addresses and methods get a plain answer', async t => {
  const w = await office(t)
  for (const path of ['/documents/abc', '/documents/-1', '/documents/1e3', '/documents/99999999999999999999', '/documents/1/files/..%2f..%2fdata', '/tag/%00', '/nothing']) {
    assert.equal((await w.cora.get(path)).status, 404, path)
  }
  const bad = await w.cora.get('/documents/%E0%A4%A')
  assert.equal(bad.status, 400)
  assert.ok(!/at .*\.js/.test(bad.page), 'no stack trace')
  assert.equal((await w.cora.request('/', { method: 'DELETE' })).status, 405)
  assert.equal((await w.cora.get('/?q[]=1&q[]=2')).status, 200)
})

test('an upload that outlives its session is refused', async t => {
  const w = await office(t)
  const form = new Response(Object.entries({ csrf: w.ada.token, title: 'Late' }).reduce((f, [k, v]) => (f.set(k, v), f), new FormData()))
  const type = form.headers.get('content-type')
  const file = `--${type.split('boundary=')[1]}\r\nContent-Disposition: form-data; name="file"; filename="a.pdf"\r\n\r\n${pdf('late').toString('latin1')}\r\n`
  const body = Buffer.concat([Buffer.from(file, 'latin1'), Buffer.from(await form.arrayBuffer())])
  const send = async between => {
    const request = http.request(`${w.base}/documents`, { method: 'POST', headers: { cookie: w.ada.cookie, 'content-type': type, 'content-length': body.length } })
    const answer = new Promise((done, fail) => request.on('response', r => { r.resume(); done(r.statusCode) }).on('error', fail))
    request.write(body.subarray(0, 50))
    await new Promise(done => setTimeout(done, 100))
    await between()
    request.end(body.subarray(50))
    return answer
  }
  assert.equal(await send(() => {}), 303)
  assert.equal(await send(() => client(w.base).request('/sign-out', { method: 'POST', body: new URLSearchParams({ csrf: w.ada.token }), headers: { cookie: w.ada.cookie } })), 401)
  assert.equal(w.store.list(1).length, 1)
})

test('one upload at a time per person and four in all', async t => {
  const w = await office(t)
  const open = []
  t.after(() => open.forEach(r => r.destroy()))
  const hang = async c => {
    const request = http.request(`${w.base}/documents`, { method: 'POST', headers: { cookie: c.cookie, 'content-type': 'multipart/form-data; boundary=x', 'content-length': 1000 } })
    request.on('error', () => {})
    request.write('--x\r\n')
    open.push(request)
    await new Promise(done => setTimeout(done, 100))
  }
  await hang(w.ada)
  assert.equal((await w.ada.upload('/documents', { title: 'x' }, pdf('x'))).status, 429)
  for (let i = 0; i < 3; i++) {
    const made = await w.store.addPerson(1, { name: `a${i}`, email: `a${i}@test.example`, role: 'author' })
    const c = client(w.base)
    c.cookie = `thesis=${await w.store.changePassword(made.id, made.password, 'a long enough test password', 'setup')}`
    await hang(c)
  }
  assert.equal((await w.ben.upload('/documents', { title: 'x' }, pdf('x'))).status, 503)
  open.pop().destroy()
  await new Promise(done => setTimeout(done, 200))
  assert.equal((await w.ben.upload('/documents', { title: 'x' }, pdf('x'))).status, 303, 'a broken upload frees its place')
})

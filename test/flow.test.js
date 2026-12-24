import test from 'node:test'
import assert from 'node:assert/strict'
import { office, client, pdf, PASSWORD } from './helpers.js'

const ok = (response, where) => { assert.equal(response.status, 303, response.page?.match(/role="alert">([^<]*)/)?.[1]); if (where) assert.equal(response.headers.get('location'), where) }

test('a document goes from submission through two rounds to acceptance', async t => {
  const w = await office(t)
  const first = pdf('Version one'), second = pdf('Version two')
  ok(await w.ada.upload('/documents', { title: '  A <b>title</b> & more ' }, first), '/documents/1')
  assert.match((await w.cora.get('/')).page, /Waiting for you[\s\S]*A &lt;b&gt;title&lt;\/b&gt; &amp; more/)
  ok(await w.cora.post('/documents/1/reviewers', { reviewer: w.ids.rex }))
  ok(await w.cora.post('/documents/1/reviewers', { reviewer: w.ids.ria }))
  ok(await w.cora.post('/documents/1/tag', { tag: '4021' }))
  const due = new Date(Date.now() + 5 * 86400_000).toLocaleDateString('en-CA')
  ok(await w.cora.post('/documents/1/due', { due }))
  assert.equal(w.store.document(1, 1).due, due)

  const file = await w.rex.get('/documents/1/files/1')
  assert.deepEqual(file.body_, first)
  assert.equal(file.headers.get('content-disposition'), 'attachment; filename="document-1-version-1.pdf"')
  assert.equal(file.headers.get('x-content-type-options'), 'nosniff')

  ok(await w.rex.post('/documents/1/decision', { version: 1, verdict: 'accept', note: '' }))
  assert.equal(w.status(1), 'in_review')
  assert.equal((await w.ada.upload('/documents/1/versions', { after: 1 }, second)).status, 409, 'no new version in the middle of a review')
  assert.equal((await w.ria.post('/documents/1/decision', { version: 1, verdict: 'changes', note: ' ' })).status, 400)
  ok(await w.ria.post('/documents/1/decision', { version: 1, verdict: 'changes', note: 'Explain table 2.' }))
  assert.equal(w.status(1), 'changes')
  assert.equal(w.store.document(1, 1).due, null, 'the next step gets its own due date')
  assert.match((await w.ada.get('/documents/1')).page, /Explain table 2\./)

  ok(await w.ada.post('/documents/1/comments', { text: 'Working on it.' }))
  ok(await w.ada.upload('/documents/1/versions', { after: 1 }, second))
  assert.equal((await w.rex.post('/documents/1/decision', { version: 1, verdict: 'accept' })).status, 409, 'a decision on an old version')
  ok(await w.rex.post('/documents/1/decision', { version: 2, verdict: 'accept' }))
  ok(await w.ria.post('/documents/1/decision', { version: 2, verdict: 'accept' }))
  assert.equal(w.status(1), 'accepted')
  assert.deepEqual((await w.ada.get('/documents/1/files/1')).body_, first, 'old versions stay')

  const names = { [w.ids.ada]: 'ada', [w.ids.rex]: 'rex', [w.ids.ria]: 'ria', 1: 'cora' }
  const events = w.store.db.prepare('SELECT who, kind, n FROM events WHERE doc = 1 ORDER BY id').all().map(e => `${names[e.who]} ${e.kind} ${e.n}`)
  assert.deepEqual(events, ['ada submitted 1', 'cora assigned 1', 'cora assigned 1', 'cora tag 1', 'cora due 1', 'rex accept 1', 'ria changes 1',
    'ada comment 1', 'ada version 2', 'rex accept 2', 'ria accept 2', 'ria accepted 2'])
  for (const statement of [`UPDATE events SET text = 'x'`, 'DELETE FROM events', `INSERT OR REPLACE INTO events VALUES (1, 1, 1, 1, 'comment', 'x', 1)`,
    `INSERT OR REPLACE INTO events (doc, n, who, kind, text, at) VALUES (1, 2, ${w.ids.rex}, 'changes', 'x', 1)`,
    `UPDATE versions SET name = 'x'`, 'DELETE FROM versions']) assert.throws(() => w.store.db.exec(statement), /append-only/, statement)
})

test('finding by tag, for a tag reader and by address', async t => {
  const w = await office(t)
  await w.ada.upload('/documents', { title: 'One' }, pdf('1'))
  await w.ben.upload('/documents', { title: 'Two' }, pdf('2'))
  ok(await w.cora.post('/documents/1/tag', { tag: '007' }))
  assert.equal((await w.cora.post('/documents/2/tag', { tag: '007' })).status, 409)
  assert.equal((await w.cora.post('/documents/2/tag', { tag: '1 OR 1=1' })).status, 400)
  for (const path of ['/?q=007', '/tag/007']) assert.equal((await w.ada.get(path)).headers.get('location'), '/documents/1')
  assert.equal((await w.ben.get('/tag/007')).status, 404)
  assert.match((await w.ben.get('/?q=007')).page, /Nothing matches/)
  assert.match((await w.cora.get(`/?q=${encodeURIComponent("' OR 1=1 --")}`)).page, /Nothing matches/)
  assert.match((await w.cora.get('/?q=tWo')).page, /<b>Two<\/b>/)
  await w.ada.upload('/documents', { title: '\u00d6l und \u00c9cole' }, pdf('3'))
  assert.match((await w.cora.get(`/?q=${encodeURIComponent('\u00f6l UND \u00e9')}`)).page, /cole<\/b>/)
})

test('reviewers can be removed, and the review completes without them', async t => {
  const w = await office(t)
  await w.ada.upload('/documents', { title: 'One' }, pdf('1'))
  for (const name of ['rex', 'ria']) ok(await w.cora.post('/documents/1/reviewers', { reviewer: w.ids[name] }))
  assert.equal((await w.cora.post('/documents/1/reviewers', { reviewer: w.ids.rex })).status, 409)
  assert.equal((await w.cora.post('/documents/1/reviewers', { reviewer: w.ids.ben })).status, 400, 'an author cannot review')
  ok(await w.rex.post('/documents/1/decision', { version: 1, verdict: 'accept' }))
  assert.equal((await w.cora.post('/documents/1/reviewers/remove', { reviewer: w.ids.rex })).status, 409, 'a decision cannot be dropped')
  ok(await w.cora.post('/documents/1/reviewers/remove', { reviewer: w.ids.ria }))
  assert.equal(w.status(1), 'accepted')
  assert.equal((await w.ria.get('/documents/1')).status, 404, 'access ends with the review')

  await w.ada.upload('/documents', { title: 'Two' }, pdf('2'))
  ok(await w.cora.post('/documents/2/reviewers', { reviewer: w.ids.rex }))
  ok(await w.cora.post('/documents/2/reviewers/remove', { reviewer: w.ids.rex }))
  assert.equal(w.status(2), 'submitted')
})

test('the page says what a removal or a closed account means', async t => {
  const w = await office(t)
  await w.ada.upload('/documents', { title: 'One' }, pdf('1'))
  for (const name of ['rex', 'ria']) ok(await w.cora.post('/documents/1/reviewers', { reviewer: w.ids[name] }))
  const warning = /Removing ria completes the review\. Version 1 then goes back to the author/
  assert.doesNotMatch((await w.cora.get('/documents/1')).page, /completes the review/)
  ok(await w.rex.post('/documents/1/decision', { version: 1, verdict: 'changes', note: 'n' }))
  assert.match((await w.cora.get('/documents/1')).page, warning)
  ok(await w.cora.post('/documents/1/reviewers/remove', { reviewer: w.ids.ria }))
  assert.equal(w.status(1), 'changes')
  assert.doesNotMatch((await w.cora.get('/')).page, /Waiting for you/)
  ok(await w.cora.post(`/people/${w.ids.ada}/active`, { active: 0 }))
  assert.match((await w.cora.get('/')).page, /Waiting for you/, 'nobody else can move it on')
  assert.match((await w.cora.get('/documents/1')).page, /ada<small class="late">Account closed/)
  assert.match((await w.cora.get('/documents/1')).page, /Your turn: the account of ada is closed/)
})

test('a replaced file keeps the due date, and a refused decision keeps its note', async t => {
  const w = await office(t)
  await w.ada.upload('/documents', { title: 'One' }, pdf('1'))
  ok(await w.cora.post('/documents/1/reviewers', { reviewer: w.ids.rex }))
  ok(await w.cora.post('/documents/1/due', { due: '2099-01-01' }))
  ok(await w.ada.upload('/documents/1/versions', { after: 1 }, pdf('2')))
  assert.equal(w.store.document(1, 1).due, '2099-01-01')
  const late = await w.rex.post('/documents/1/decision', { version: 1, verdict: 'changes', note: 'Long <b>thoughts' })
  assert.equal(late.status, 409)
  assert.match(late.page, /<textarea name="note"[^>]*>Long &lt;b&gt;thoughts<\/textarea>/)
  assert.equal(w.store.document(1, 1).reviews.length, 0)
})

test('due dates: only real days from today on, and late ones say so', async t => {
  const day = 86400_000, start = Date.parse('2027-03-10T12:00:00')
  const w = await office(t, { time: start })
  await w.ada.signIn('ada@test.example')
  await w.cora.signIn('cora@test.example')
  await w.ada.upload('/documents', { title: 'One' }, pdf('1'))
  for (const due of ['2027-02-30', '2027-03-09', 'soon', '2027-3-11']) assert.equal((await w.cora.post('/documents/1/due', { due })).status, 400, due)
  ok(await w.cora.post('/documents/1/due', { due: '2027-03-10' }))
  assert.match((await w.ada.get('/')).page, /10 Mar 2027, today/)
  w.setTime(start + 3 * day)
  await w.ada.signIn('ada@test.example')
  assert.match((await w.ada.get('/')).page, /10 Mar 2027, 3 days late/)
  await w.cora.signIn('cora@test.example')
  ok(await w.cora.post('/documents/1/due', { due: '' }))
  assert.equal(w.store.document(1, 1).due, null)
})

test('accounts: temporary password, own password, reset, closing', async t => {
  const w = await office(t)
  const page = (await w.cora.post('/people', { name: 'Nia', email: 'Nia@test.example', role: 'author' })).page
  const given = page.match(/<code>([^<]+)</)[1]
  assert.equal((await w.cora.post('/people', { name: 'Nia', email: 'nia@TEST.example', role: 'author' })).status, 409)
  assert.equal((await w.cora.post('/people', { name: 'Nia', email: 'x@test.example', role: 'admin' })).status, 400)
  const nia = client(w.base), other = client(w.base)
  await nia.signIn('nia@test.example', given)
  await other.signIn('nia@test.example', given)
  assert.equal((await nia.get('/')).headers.get('location'), '/password', 'nothing works before a new password is chosen')
  assert.equal((await nia.upload('/documents', { title: 'x' }, pdf('x'))).headers.get('location'), '/password')
  assert.equal((await nia.post('/password', { current: given, next: 'short' })).status, 400)
  assert.equal((await nia.post('/password', { current: 'wrong', next: PASSWORD })).status, 400)
  ok(await nia.post('/password', { current: given, next: PASSWORD }), '/')
  assert.equal((await nia.get('/')).status, 200)
  assert.equal((await other.get('/')).headers.get('location'), '/sign-in', 'other sessions end')

  const id = w.store.people(1).users.find(u => u.name === 'Nia').id
  assert.match((await w.cora.post(`/people/${id}/password`)).page, /<code>/)
  assert.equal((await nia.get('/')).headers.get('location'), '/sign-in')
  assert.equal((await nia.signIn('nia@test.example')).status, 401, 'the old password is gone')

  ok(await w.cora.post(`/people/${w.ids.ada}/active`, { active: 0 }))
  assert.equal((await w.ada.get('/')).headers.get('location'), '/sign-in')
  const session = w.ada.cookie
  assert.equal((await w.ada.signIn('ada@test.example')).status, 401)
  ok(await w.cora.post(`/people/${w.ids.ada}/active`, { active: 1 }))
  w.ada.cookie = session
  assert.equal((await w.ada.get('/')).headers.get('location'), '/sign-in', 'reopening does not bring old sessions back')
  assert.equal((await w.ada.signIn('ada@test.example')).status, 303)
  assert.equal((await w.cora.post('/people/1/active', { active: 0 })).status, 409, 'nobody locks themselves out')
  assert.ok(!JSON.stringify(w.store.db.prepare('SELECT * FROM users').all()).includes(PASSWORD))
})

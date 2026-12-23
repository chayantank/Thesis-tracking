import test from 'node:test'
import assert from 'node:assert/strict'
import { office, client, pdf } from './helpers.js'

// The whole table: every action, by everybody. ada is the author, rex reviews, ria and ben have nothing to do with it.
const ACTIONS = {
  see: c => c.get('/documents/1'),
  download: c => c.get('/documents/1/files/1'),
  comment: c => c.post('/documents/1/comments', { text: 'hello' }),
  version: c => c.upload('/documents/1/versions', { after: 1 }, pdf('next')),
  decide: c => c.post('/documents/1/decision', { version: 1, verdict: 'accept' }),
  assign: (c, w) => c.post('/documents/1/reviewers', { reviewer: w.ids.rob }),
  remove: (c, w) => c.post('/documents/1/reviewers/remove', { reviewer: w.ids.rex }),
  due: c => c.post('/documents/1/due', { due: '2099-01-01' }),
  tag: c => c.post('/documents/1/tag', { tag: '55' }),
  close: c => c.post('/documents/1/close', { reason: 'no' }),
  submit: c => c.upload('/documents', { title: 'new' }, pdf('new')),
  people: c => c.get('/people'),
  addPerson: c => c.post('/people', { name: 'Eve', email: 'eve@test.example', role: 'coordinator' }),
  resetPassword: (c, w) => c.post(`/people/${w.ids.rob}/password`),
  closeAccount: (c, w) => c.post(`/people/${w.ids.rob}/active`, { active: 0 }),
}
const ON_DOCUMENT = ['see', 'download', 'comment', 'version', 'decide', 'assign', 'remove', 'due', 'tag', 'close']
const OK = { see: 200, download: 200, people: 200, addPerson: 200, resetPassword: 200 }
const ALLOWED = {
  ada: ['see', 'download', 'comment', 'version', 'submit'],
  rex: ['see', 'download', 'comment', 'decide'],
  cora: ['see', 'download', 'comment', 'assign', 'remove', 'due', 'tag', 'close', 'people', 'addPerson', 'resetPassword', 'closeAccount'],
  ria: [], ben: ['submit'],
}
const snapshot = db => JSON.stringify(['documents', 'reviewers', 'events', 'users'].map(t => db.prepare(`SELECT * FROM ${t}`).all())
  .concat(db.prepare('SELECT doc, n, sha256 FROM versions').all()))

async function ready(t) {
  const w = await office(t)
  await w.ada.upload('/documents', { title: 'One' }, pdf('1'))
  await w.cora.post('/documents/1/reviewers', { reviewer: w.ids.rex })
  return w
}

test('every forbidden action is refused for every role and changes nothing', async t => {
  const w = await ready(t)
  const before = snapshot(w.store.db)
  let refused = 0
  for (const [name, allowed] of Object.entries(ALLOWED)) {
    for (const [action, run] of Object.entries(ACTIONS).filter(([a]) => !allowed.includes(a))) {
      const outsider = ['ria', 'ben'].includes(name) && ON_DOCUMENT.includes(action)
      // An outsider's upload is stopped by role first, everything else must look as if the document did not exist.
      const expected = outsider && !(action === 'version' && name === 'ria') ? 404 : 403
      assert.equal((await run(w[name], w)).status, expected, `${name} ${action}`)
      refused++
    }
  }
  assert.equal(refused, 5 * Object.keys(ACTIONS).length - Object.values(ALLOWED).flat().length)
  assert.equal(snapshot(w.store.db), before)
})

test('every allowed action works', async t => {
  for (const [name, actions] of Object.entries(ALLOWED)) {
    for (const action of actions) {
      await t.test(`${name} ${action}`, async t => {
        const w = await ready(t)
        const response = await ACTIONS[action](w[name], w)
        assert.equal(response.status, OK[action] ?? 303)
      })
    }
  }
})

test('without signing in there is nothing to see or do', async t => {
  const w = await ready(t)
  const before = snapshot(w.store.db)
  for (const [action, run] of Object.entries(ACTIONS)) {
    const response = await run(client(w.base), w)
    assert.ok(response.status === 401 || response.headers.get('location') === '/sign-in', `${action} ${response.status}`)
  }
  assert.equal(snapshot(w.store.db), before)
})

test('a finished document no longer changes, except for its tag', async t => {
  const w = await ready(t)
  await w.cora.post('/documents/1/close', { reason: 'Withdrawn by the author.' })
  for (const [name, actions] of Object.entries({ ada: ['comment', 'version'], rex: ['comment', 'decide'], cora: ['comment', 'assign', 'remove', 'due', 'close'] })) {
    for (const action of actions) assert.equal((await ACTIONS[action](w[name], w)).status, 409, `${name} ${action}`)
  }
  assert.equal((await ACTIONS.tag(w.cora, w)).status, 303)
})

test('pages show only the forms a person may use', async t => {
  const w = await ready(t)
  const forms = async c => [...(await c.get('/documents/1')).page.matchAll(/action="\/documents\/1\/([^"]+)"/g)].map(m => m[1]).sort()
  assert.deepEqual(await forms(w.ada), ['comments', 'versions'])
  assert.deepEqual(await forms(w.rex), ['comments', 'decision'])
  assert.deepEqual(await forms(w.cora), ['close', 'comments', 'due', 'reviewers', 'reviewers/remove', 'tag'])
})

test('lists and searches show only the documents a person may see', async t => {
  const w = await ready(t)
  await w.cora.post('/documents/1/tag', { tag: '55' })
  for (const [name, sees] of Object.entries({ ada: true, rex: true, cora: true, ria: false, ben: false })) {
    for (const path of ['/', '/?q=one', '/?q=ada']) {
      const { page } = await w[name].get(path)
      assert.equal(page.includes('/documents/1"'), sees, `${name} ${path}`)
      assert.equal(page.includes('class="count"'), sees, `${name} ${path}`)
    }
  }
  assert.equal((await w.ria.get('/tag/55')).page.replace(/value="[^"]*"/g, ''), (await w.ria.get('/tag/56')).page.replace(/value="[^"]*"/g, ''))
})

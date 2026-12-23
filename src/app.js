import express from 'express'
import { fileURLToPath } from 'node:url'
import { timingSafeEqual } from 'node:crypto'
import { csrfFor, MAX_FILE, Refused } from './store.js'
import * as pages from './pages.js'

const asset = name => fileURLToPath(new URL(`../public/${name}`, import.meta.url))
const LOCAL = ['localhost', '127.0.0.1']
const same = (a, b) => {
  const [x, y] = [Buffer.from(String(a)), Buffer.from(b)]
  return x.length === y.length && timingSafeEqual(x, y)
}
const int = value => /^\d{1,9}$/.test(value) ? Number(value) : -1

// publicUrl: the https address when a proxy on this machine puts the site on a network.
export function createApp(store, { publicUrl, demo } = {}) {
  const app = express()
  const secure = publicUrl?.startsWith('https:') ?? false
  const hosts = publicUrl ? [new URL(publicUrl).hostname, ...LOCAL] : LOCAL
  const COOKIE = secure ? '__Host-thesis' : 'thesis'
  const cookie = { httpOnly: true, sameSite: 'lax', secure, path: '/' }
  if (publicUrl) app.set('trust proxy', 'loopback')
  app.disable('x-powered-by')

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': `default-src 'none'; style-src 'self'; font-src 'self'; img-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin',
      'Cross-Origin-Opener-Policy': 'same-origin', 'Cache-Control': 'no-store',
      ...(secure && { 'Strict-Transport-Security': 'max-age=31536000' }),
    })
    // An unknown host name means that another site points its own name at this server.
    // req.hostname would believe X-Forwarded-Host, which a proxy may pass on from the visitor.
    if (!hosts.includes(req.headers.host?.replace(/:\d+$/, '').toLowerCase())) throw new Refused(421, 'This address does not belong to this server.')
    next()
  })
  for (const name of ['style.css', 'archivo.woff2']) {
    app.get(`/${name}`, (req, res) => res.sendFile(asset(name), { cacheControl: false, headers: { 'Cache-Control': 'no-cache' } }))
  }

  app.use((req, res, next) => {
    if (!['GET', 'HEAD', 'POST'].includes(req.method)) throw new Refused(405, 'This is not possible here.')
    if (req.method === 'POST') {
      const { origin, host, 'sec-fetch-site': site } = req.headers
      const ours = origin === undefined ? site === undefined || site === 'same-origin' : URL.canParse(origin) && new URL(origin).host === host
      if (!ours) throw new Refused(403, 'This request came from another site.')
    }
    const token = req.headers.cookie?.split(/; */).find(c => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1)
    const person = token && store.session(token)
    if (person) {
      Object.assign(req, { token, person })
      res.locals.csrf = pages.csrfField(csrfFor(token))
    }
    next()
  })

  const send = (req, res, title, body, status = 200) => res.status(status).type('html')
    .send(pages.layout({ title, person: req.person, csrf: res.locals.csrf, query: req.query.q, demo }, body))
  const form = express.urlencoded({ extended: false, limit: '64kb', parameterLimit: 20 })
  const checkCsrf = (req, res, next) => {
    // A slow upload can outlive its session.
    if (!store.session(req.token)) throw new Refused(401, 'You are signed out. Sign in and try again.')
    if (!same(req.body?.csrf, csrfFor(req.token))) throw new Refused(403, 'This form is out of date. Reload the page and try again.')
    next()
  }

  const showSignIn = (req, res, extra = {}, status) => send(req, res, 'Sign in', pages.signIn({ ...extra, accounts: demo }), status)
  app.get('/sign-in', (req, res) => req.person ? res.redirect('/') : showSignIn(req, res))
  app.post('/sign-in', form, async (req, res) => {
    const { email, password } = req.body ?? {}
    try {
      const token = await store.signIn(email, password, req.ip)
      if (req.token) store.signOut(req.token)
      res.cookie(COOKIE, token, cookie).redirect(303, '/')
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      showSignIn(req, res, { message: error.message, email }, error.status)
    }
  })

  // Everything below needs a signed-in person.
  app.use((req, res, next) => {
    if (req.person) return next()
    if (req.method === 'POST') throw new Refused(401, 'You are signed out. Sign in and try again.')
    res.redirect('/sign-in')
  })
  app.post('/sign-out', form, checkCsrf, (req, res) => {
    store.signOut(req.token)
    res.clearCookie(COOKIE, cookie).redirect(303, '/sign-in')
  })
  const showPassword = (req, res, message, status) => send(req, res, 'Password', pages.password({ csrf: res.locals.csrf, person: req.person, message }), status)
  app.get('/password', (req, res) => showPassword(req, res))
  app.post('/password', form, checkCsrf, async (req, res) => {
    try {
      const token = await store.changePassword(req.person.id, req.body.current, req.body.next, req.ip)
      res.cookie(COOKIE, token, cookie).redirect(303, '/')
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      showPassword(req, res, error.message, error.status)
    }
  })
  app.use((req, res, next) => req.person.temporary ? res.redirect(303, '/password') : next())

  app.get('/', (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : ''
    const docs = store.list(req.person.id, query)
    // A tag reader types the number and presses Enter, so an exact tag opens its document.
    const tagged = query && docs.find(d => d.tag === query)
    if (tagged) return res.redirect(`/documents/${tagged.id}`)
    send(req, res, 'Documents', pages.list({ person: req.person, docs, query, today: store.today() }))
  })
  app.get('/tag/:tag', (req, res) => res.redirect(`/documents/${store.byTag(req.person.id, req.params.tag)}`))

  // Who may upload is decided before the file is read. One upload at a time per person and four in all keep memory bounded.
  const uploading = new Set()
  const upload = [
    (req, res, next) => {
      store.mayUpload(req.person.id, req.params.id === undefined ? undefined : int(req.params.id))
      if (uploading.has(req.person.id)) throw new Refused(429, 'Another upload of yours is still running.')
      if (uploading.size >= 4) throw new Refused(503, 'Several uploads are running. Try again in a minute.')
      uploading.add(req.person.id)
      res.on('close', () => uploading.delete(req.person.id))
      next()
    },
    express.raw({ type: 'multipart/form-data', limit: MAX_FILE + 16_384, inflate: false }),
    async (req, res, next) => {
      if (!Buffer.isBuffer(req.body)) throw new Refused(400, 'No file arrived.')
      let fields
      try {
        fields = await new Response(req.body, { headers: { 'Content-Type': req.headers['content-type'] } }).formData()
      } catch { throw new Refused(400, 'The upload was damaged on its way. Try again.') }
      const file = fields.get('file')
      req.body = Object.fromEntries(['csrf', 'title', 'after'].map(name => [name, fields.get(name)]))
      req.file = file instanceof File ? { name: file.name, data: new Uint8Array(await file.arrayBuffer()) } : undefined
      next()
    },
    checkCsrf,
  ]

  const showNew = (req, res, extra, status) => {
    store.mayUpload(req.person.id)
    send(req, res, 'Submit a document', pages.newDocument({ csrf: res.locals.csrf, ...extra }), status)
  }
  app.get('/new', (req, res) => showNew(req, res))
  app.post('/documents', upload, (req, res) => {
    try {
      res.redirect(303, `/documents/${store.submit(req.person.id, req.body.title, req.file)}`)
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      showNew(req, res, { message: error.message, title: req.body.title }, error.status)
    }
  })

  const showDocument = (req, res, message, status) => {
    const doc = store.document(req.person.id, int(req.params.id))
    send(req, res, doc.title, pages.document({ csrf: res.locals.csrf, person: req.person, doc, today: store.today(), message, typed: req.body }), status)
  }
  app.get('/documents/:id', (req, res) => showDocument(req, res))
  app.get('/documents/:id/files/:n', (req, res) => {
    const [id, n] = [int(req.params.id), int(req.params.n)]
    const data = store.file(req.person.id, id, n)
    // Always a download with a name of our own, never shown inside the site.
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="document-${id}-version-${n}.pdf"`, 'Content-Security-Policy': `default-src 'none'; sandbox` })
    res.send(Buffer.from(data.buffer, data.byteOffset, data.byteLength))
  })
  const action = (path, work, before = [form, checkCsrf]) => app.post(`/documents/:id/${path}`, before, (req, res) => {
    const id = int(req.params.id)
    try {
      work(req.person.id, id, req.body, req.file)
    } catch (error) {
      if (!(error instanceof Refused) || error.status === 404) throw error
      return showDocument(req, res, error.message, error.status)
    }
    res.redirect(303, `/documents/${id}`)
  })
  action('versions', (me, id, body, file) => store.addVersion(me, id, int(body.after), file), upload)
  action('comments', (me, id, body) => store.comment(me, id, body.text))
  action('decision', (me, id, body) => store.decide(me, id, int(body.version), body.verdict, body.note))
  action('reviewers', (me, id, body) => store.assign(me, id, int(body.reviewer)))
  action('reviewers/remove', (me, id, body) => store.unassign(me, id, int(body.reviewer)))
  action('due', (me, id, body) => store.setDue(me, id, body.due))
  action('tag', (me, id, body) => store.setTag(me, id, body.tag))
  action('close', (me, id, body) => store.closeDocument(me, id, body.reason))

  const showPeople = (req, res, extra, status) =>
    send(req, res, 'People', pages.people({ csrf: res.locals.csrf, person: req.person, ...store.people(req.person.id), ...extra }), status)
  const peopleAction = (path, work) => app.post(path, form, checkCsrf, async (req, res) => {
    let created
    try {
      created = await work(req.person.id, int(req.params.id), req.body)
    } catch (error) {
      if (!(error instanceof Refused) || error.status === 404) throw error
      return showPeople(req, res, { message: error.message }, error.status)
    }
    if (created?.password) showPeople(req, res, { created })
    else res.redirect(303, '/people')
  })
  app.get('/people', (req, res) => showPeople(req, res))
  peopleAction('/people', (me, id, body) => store.addPerson(me, body))
  peopleAction('/people/:id/password', (me, id) => store.resetPassword(me, id))
  peopleAction('/people/:id/active', (me, id, body) => store.setActive(me, id, body.active === '1'))

  app.use(() => { throw new Refused(404, 'There is no such page, or it is not yours to see.') })
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error)
    const status = error.status ?? 500
    const message = error instanceof Refused ? error.message
      : status === 413 ? 'This is too large. A PDF may have up to 20 MB.'
      : status < 500 ? 'The request could not be read.' : 'Something went wrong on the server. Nothing was changed.'
    if (!(error instanceof Refused) && status >= 500) console.error(error)
    // The rest of a refused upload is not read.
    if (!req.complete) res.set('Connection', 'close')
    send(req, res, 'This did not work', pages.problem({ message }), status)
  })
  return app
}

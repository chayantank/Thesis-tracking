import { LIST_LIMIT, refusal } from './store.js'

class Safe { constructor(text) { this.text = text } }
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const show = value => value instanceof Safe ? value.text
  : Array.isArray(value) ? value.map(show).join('')
  : value === null || value === undefined || value === false ? ''
  : String(value).replace(/[&<>"']/g, c => ESCAPES[c])
// Everything put into a page through this tag is escaped, except other pieces made with it.
const html = (strings, ...values) => new Safe(strings.reduce((out, s, i) => out + show(values[i - 1]) + s))

const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const DATE_TIME = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const when = at => html`<time datetime="${new Date(at).toISOString()}">${DATE_TIME.format(at)}</time>`
const day = due => DATE.format(new Date(`${due}T12:00`))
const size = bytes => bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

const icon = path => html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`
const TICK = icon('M4 13l5 5L20 6')
const BACK = icon('M9 5L4 10l5 5M4 10h10a5 5 0 0 1 0 10h-3')
const RING = icon('M12 5a7 7 0 1 0 0 14a7 7 0 1 0 0-14')
const STOP = icon('M6 6l12 12M18 6L6 18')
const LATE = icon('M12 4v10M12 19v.5')
const NEXT = icon('M9 5l7 7-7 7')
const PREVIOUS = icon('M15 5l-7 7 7 7')
const FILE = icon('M6 3h8l5 5v13H6zM13 3v6h6')
const DOWN = icon('M12 4v11M6 10l6 6 6-6M5 20h14')

const STATUS = {
  submitted: ['Submitted', RING], in_review: ['In review', RING], changes: ['Changes needed', BACK],
  accepted: ['Accepted', TICK], closed: ['Closed', STOP],
}
const badge = status => html`<span class="badge ${status}">${STATUS[status][1]}${STATUS[status][0]}</span>`

// The way of a document in three stages, or two when it was closed before a review. The middle one also stands for a document that went back to its author.
const track = ({ status, reviewers }) => {
  const stages = status === 'closed' ? ['submitted', ...reviewers.length ? ['in_review'] : [], 'closed']
    : ['submitted', status === 'changes' ? 'changes' : 'in_review', 'accepted']
  const now = stages.indexOf(status)
  return html`<ol class="track" aria-label="Stages">${stages.map((stage, i) => i < now
    ? html`<li>${TICK}${STATUS[stage][0]}</li>`
    : html`<li class="${i === now ? stage : 'later'}"${i === now && html` aria-current="step"`}>${i === now && STATUS[stage][1]}${STATUS[stage][0]}</li>`)}</ol>`
}
const guide = html`<ol class="guide">
  <li class="submitted">${RING}<b>Submitted</b>The author hands in a PDF. The coordinator chooses the reviewers.</li>
  <li class="in_review">${RING}<b>In review</b>Each reviewer accepts the version or asks for changes.</li>
  <li class="changes">${BACK}<b>Changes needed</b>The author uploads the next version, and the review starts again.</li>
  <li class="accepted">${TICK}<b>Accepted</b>All reviewers agree. The document is finished.</li>
</ol>`
const alert = message => message && html`<p class="message" role="alert">${LATE}<span>${message}</span></p>`

function dueText(due, today) {
  if (!due) return html`<span class="quiet">No due date</span>`
  const days = Math.round((Date.parse(due) - Date.parse(today)) / 86400_000)
  if (days < 0) return html`<span class="late">${day(due)}, ${-days} ${days === -1 ? 'day' : 'days'} late</span>`
  return html`${day(due)}${days === 0 ? ', today' : days === 1 ? ', tomorrow' : ''}`
}

export function layout({ title, person, csrf, query = '', demo }, body) {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>${title} - Thesis tracking</title>
<link rel="icon" href="data:,">
<link rel="preload" href="/archivo.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/style.css">
</head>
<body>
<a class="skip" href="#main">Skip to the content</a>
<header>
  <a class="name" href="/">Thesis tracking</a>
  ${person && !person.temporary && html`<form class="search" action="/" role="search">
    <label class="hidden" for="q">Search by tag number, title or author</label>
    <input id="q" name="q" type="search" value="${query}" placeholder="Tag, title or author" maxlength="200" autocomplete="off">
    <button>Find</button>
  </form>`}
  ${person && html`<nav aria-label="Account">
    ${person.role === 'coordinator' && !person.temporary && html`<a href="/people">People</a>`}
    <details class="menu"><summary><span>${person.name}<small>${person.role}</small></span></summary><div>
      <a href="/password">Change password</a>
      <form method="post" action="/sign-out">${csrf}<button>Sign out</button></form></div></details>
  </nav>`}
</header>
<main id="main">${body}</main>
${demo && html`<footer>Demo. All people and documents are invented, and everything is reset when the server restarts.</footer>`}
</body>
</html>`.text
}

export const csrfField = token => html`<input type="hidden" name="csrf" value="${token}">`

const DUTY = { author: 'Author, submits documents', reviewer: 'Reviewer, decides on documents', coordinator: 'Coordinator, chooses reviewers and dates' }

export const signIn = ({ message, email = '', accounts }) => {
  const form = html`<form method="post" action="/sign-in" class="stack">
    <label>Email address<input name="email" type="email" value="${email}" autocomplete="username" required></label>
    <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
    <button class="main">Sign in</button>
    <p class="quiet">Accounts are created by a coordinator, who can also give you a new password.</p>
  </form>`
  return html`<div class="pair">
<div><h1>${accounts ? 'Look around as' : 'Sign in'}</h1>
  ${alert(message)}
  ${accounts ? html`<ul class="accounts">${accounts.map(a => html`<li><form method="post" action="/sign-in">
    <input type="hidden" name="email" value="${a.email}"><input type="hidden" name="password" value="${a.password}">
    <button><span><b>${a.name}</b>${DUTY[a.role]}</span>${NEXT}</button></form></li>`)}</ul>
  <details${message && ' open'}><summary>Sign in with an email address</summary>${form}</details>` : form}</div>
<section><h2>From submission to decision</h2>${guide}</section>
</div>`
}

export const password = ({ csrf, person, message }) => html`
<div class="narrow">
  <h1>${person.temporary ? 'Choose your password' : 'Change your password'}</h1>
  ${alert(message)}
  <form method="post" action="/password" class="stack">${csrf}
    <input type="hidden" name="username" value="${person.email}" autocomplete="username">
    <label>${person.temporary ? 'The password you were given' : 'Current password'}<input name="current" type="password" autocomplete="current-password" required></label>
    <label>New password<input name="next" type="password" minlength="12" maxlength="200" autocomplete="new-password" aria-describedby="rule" required></label>
    <p id="rule" class="quiet">At least 12 characters. This signs you out everywhere else.</p>
    <button class="main">Save password</button>
  </form>
</div>`

const row = (doc, today) => html`<li><a class="row ${doc.mine && 'mine'}" href="/documents/${doc.id}">
  <span class="title"><b>${doc.title}</b><span class="quiet">${doc.author_name}, version ${doc.version}${doc.tag && `, tag ${doc.tag}`}</span></span>
  <span>${badge(doc.status)}</span>
  <span class="wait">${doc.waiting && html`<small>Waiting for</small>${doc.waiting}`}</span>
  <span class="wait">${doc.waiting && html`<small>Due</small>${dueText(doc.due, today)}`}</span></a></li>`

export function list({ person, docs, query, today }) {
  const more = docs.length > LIST_LIMIT
  docs = docs.slice(0, LIST_LIMIT)
  const finished = d => d.status === 'accepted' || d.status === 'closed'
  const groups = [
    ['Waiting for you', docs.filter(d => d.mine)],
    ['Waiting for others', docs.filter(d => !d.mine && !finished(d))],
    ['Finished', docs.filter(finished)],
  ]
  return html`
<div class="top"><h1>${query ? html`Results for "${query}"` : 'Documents'}</h1>
  ${person.role === 'author' && html`<a class="button ${!docs.some(d => d.mine) && 'main'}" href="/new">Submit a document</a>`}</div>
${!docs.length && html`<p class="empty">${query ? html`Nothing matches. <a href="/">Show all documents</a>`
    : { author: 'You have not submitted a document yet.', reviewer: 'No document has been sent to you for review yet.', coordinator: html`No document has been submitted yet. Create accounts under <a href="/people">People</a> first.` }[person.role]}</p>${!query && guide}`}
${groups.map(([name, docs]) => docs.length > 0 && html`<section><h2>${name} <span class="count">${docs.length}</span></h2>
  <ul class="rows">${docs.map(d => row(d, today))}</ul></section>`)}
${more && html`<p class="empty">Only the first ${LIST_LIMIT} documents are shown. Use the search to find the others.</p>`}`
}

const filePicker = html`<label>PDF file, at most 20 MB<input name="file" type="file" accept="application/pdf,.pdf" required></label>`

export const newDocument = ({ csrf, message, title = '' }) => html`<div class="pair">
<div><h1>Submit a document</h1>
  ${alert(message)}
  <form method="post" action="/documents" enctype="multipart/form-data" class="stack">${csrf}
    <label>Title<input name="title" value="${title}" maxlength="200" required></label>
    ${filePicker}
    <button class="main">Submit</button>
    <p class="quiet">The coordinator and the reviewers they choose can read it. Nobody else can.</p>
  </form></div>
<section><h2>What happens next</h2>${guide}</section>
</div>`

const EVENTS = {
  submitted: () => ['submitted the document'],
  version: e => [`uploaded version ${e.n}`],
  assigned: e => [`sent version ${e.n} to ${e.text} for review`],
  unassigned: e => [`removed ${e.text} from the reviewers`],
  due: e => [e.text ? `set the due date to ${day(e.text)}` : 'removed the due date'],
  tag: e => [e.text ? `put tag ${e.text} on the paper copy` : 'removed the tag'],
  comment: e => [`commented on version ${e.n}`, html`<p class="said">${e.text}</p>`],
  accept: e => [`accepted version ${e.n}`, e.text && html`<p class="said">${e.text}</p>`],
  changes: e => [`asked for changes to version ${e.n}`, html`<p class="said">${e.text}</p>`],
  accepted: e => [`completed the review. Version ${e.n} is accepted.`],
  closed: e => ['closed the document without acceptance', html`<p class="said">${e.text}</p>`],
  account_created: e => [`created the account of ${e.text}`],
  account_opened: e => [`reopened the account of ${e.text}`],
  account_closed: e => [`closed the account of ${e.text}`],
  password_reset: e => [`gave ${e.text} a new password`],
  password_changed: () => ['changed their password'],
}
const MARK = { accept: TICK, accepted: TICK, changes: BACK, closed: STOP }
const event = e => {
  const [what, more] = EVENTS[e.kind](e)
  return html`<li class="${e.kind}">${MARK[e.kind]}<div><b>${e.name ?? 'Setup'}</b> ${what} ${when(e.at)}${more}</div></li>`
}

export function document({ csrf, person, doc, today, message, typed = {} }) {
  const may = action => !refusal(person, doc, action)
  const post = action => html`method="post" action="/documents/${doc.id}/${action}"`
  const finished = doc.status === 'accepted' || doc.status === 'closed'
  const coordinator = person.role === 'coordinator'
  const current = doc.reviews.filter(r => r.n === doc.version)
  const pending = doc.status === 'in_review' ? doc.reviewers.filter(r => !current.some(c => c.who === r.id)) : []
  // Removing the only reviewer who has not decided completes the review, and that cannot be taken back.
  const last = pending.length === 1 && current.length > 0 && pending[0]
  const next = {
    submitted: 'The coordinator chooses the reviewers.', in_review: `Waiting for ${pending.map(r => r.id === person.id ? 'you' : r.name).join(', ')}.`,
    changes: `Waiting for a new version from ${doc.author === person.id ? 'you' : doc.author_name}.`, accepted: `Version ${doc.version} is accepted.`, closed: 'Closed without acceptance.',
  }[doc.status]
  // The same cases in which the list says that the coordinator has to act.
  const gone = coordinator && (doc.status === 'in_review' ? doc.reviewers.find(r => !r.active) : doc.status === 'changes' && !doc.author_active && { name: doc.author_name })
  const chooseReviewer = first => doc.candidates.length > 0 ? html`<form ${post('reviewers')} class="inline">${csrf}
      <label>${first ? 'Send to' : 'Add a reviewer'}<select name="reviewer" required><option value="">Choose a reviewer</option>${doc.candidates.map(c => html`<option value="${c.id}">${c.name}</option>`)}</select></label>
      <button class="${first && 'main'}" aria-label="Add reviewer">Add</button></form>`
    : html`<p class="quiet">There is no other reviewer. Create accounts under <a href="/people">People</a>.</p>`
  const mark = r => {
    const kind = current.find(c => c.who === r.id)?.kind
    if (kind) return html`<span class="mark ${kind}">${kind === 'accept' ? TICK : BACK}${kind === 'accept' ? 'Accepted' : 'Asked for changes'}</span>`
    return html`<span class="mark">${RING}${{ in_review: 'Has not decided yet', closed: 'Did not decide' }[doc.status] ?? 'Reads the next version'}</span>`
  }
  const outcome = n => n === doc.version ? badge(doc.status)
    : doc.reviews.some(r => r.n === n && r.kind === 'changes') ? badge('changes') : html`<span class="badge">Replaced</span>`
  const uploadForm = html`<form ${post('versions')} enctype="multipart/form-data" class="stack">${csrf}<input type="hidden" name="after" value="${doc.version}">
      ${filePicker}
      <button class="${doc.status === 'changes' && 'main'}">Upload version ${doc.version + 1}</button></form>`

  return html`
<div class="head"><div><a class="back" href="/">${PREVIOUS}Documents</a>
  <h1>${doc.title}</h1></div>
  ${track(doc)}
  <p>${next}${pending.length > 0 && !!doc.due && html` Due ${dueText(doc.due, today)}`}</p></div>
${alert(message)}
<div class="columns">
<div class="act">
  ${may('decide') && html`<section class="turn"><h2>Your turn: decide on version ${doc.version}</h2>
    <form ${post('decision')} class="decide">${csrf}<input type="hidden" name="version" value="${doc.version}">
      <div class="stack"><a class="button" href="/documents/${doc.id}/files/${doc.version}">${DOWN}Download version ${doc.version}</a>
      <fieldset><legend>Decision</legend>
        <label class="choice accept"><input type="radio" name="verdict" value="accept" required>${TICK}Accept</label>
        <label class="choice changes"><input type="radio" name="verdict" value="changes">${BACK}Ask for changes</label></fieldset></div>
      <div class="stack"><label>Note to the author<textarea name="note" rows="4" maxlength="5000" aria-describedby="note-rule">${typed.note}</textarea></label>
      <p id="note-rule">Needed when you ask for changes. A decision cannot be taken back.</p>
      <button class="main">Send decision</button></div>
    </form></section>`}
  ${may('version') && doc.status === 'changes' && html`<section class="turn"><h2>Your turn: upload version ${doc.version + 1}</h2>
    ${current.filter(r => r.kind === 'changes').map(r => html`<div><b>${r.name}</b> asked for changes<p class="said">${r.text}</p></div>`)}
    ${uploadForm}</section>`}
  ${may('assign') && doc.status === 'submitted' && html`<section class="turn"><h2>Your turn: choose the reviewers</h2>
    <p>The review starts with the first one. You can add more afterwards.</p>${chooseReviewer(true)}</section>`}
  ${gone && html`<section class="turn"><h2>Your turn: the account of ${gone.name} is closed</h2>
    <p>${doc.status === 'changes' ? 'Nobody can upload the next version. Close the document' : 'Nobody can review from a closed account. Choose another reviewer'}, or reopen the account under <a href="/people">People</a>.</p></section>`}
</div>
<aside>
  <section><h2>Reviewers</h2>
    ${doc.reviewers.length > 0 ? html`<ul class="reviewers">${doc.reviewers.map(r => html`<li><div><b>${r.name}</b>${!r.active && html`<small class="late">Account closed</small>`}${mark(r)}</div>
      ${may('assign') && !(doc.status === 'in_review' && current.some(c => c.who === r.id)) && html`<form ${post('reviewers/remove')}>${csrf}<button name="reviewer" value="${r.id}" aria-label="Remove ${r.name}">Remove</button></form>`}</li>`)}</ul>`
      : html`<p class="quiet">${finished ? 'None.' : 'Not chosen yet.'}</p>`}
    ${may('assign') && last && html`<p class="quiet">Removing ${last.name} completes the review. Version ${doc.version} ${current.some(c => c.kind === 'changes') ? 'then goes back to the author for changes' : 'is then accepted'}, and this cannot be undone.</p>`}
    ${may('assign') && doc.status !== 'submitted' && chooseReviewer()}</section>
  <section><h2>Details</h2><dl>
    <div><dt>Author</dt><dd>${doc.author_name}${!doc.author_active && html`<small class="late">Account closed</small>`}</dd></div>
    ${!finished && html`<div><dt>Due</dt><dd>${dueText(doc.due, today)}</dd></div>`}
    <div><dt>Paper copy</dt><dd>${doc.tag ? `Tag ${doc.tag}` : html`<span class="quiet">No tag</span>`}</dd></div></dl>
    ${may('due') && html`<details${typed.due !== undefined && ' open'}><summary>Change due date</summary><form ${post('due')} class="inline">${csrf}<label>Due date<input type="date" name="due" value="${doc.due}" min="${today}"></label><button aria-label="Save due date">Save</button></form></details>`}
    ${may('tag') && html`<details${typed.tag !== undefined && ' open'}><summary>Change tag</summary><form ${post('tag')} class="inline">${csrf}<label>Tag on the paper copy<input name="tag" value="${doc.tag}" inputmode="numeric" pattern="[0-9]{1,24}" title="Up to 24 digits" autocomplete="off"></label><button aria-label="Save tag">Save</button></form></details>`}
    ${may('version') && doc.status !== 'changes' && html`<details${typed.after !== undefined && ' open'}><summary>Replace the file</summary>${uploadForm}</details>`}
    ${may('close') && html`<details${typed.reason !== undefined && ' open'}><summary>Close without acceptance</summary><form ${post('close')} class="stack">${csrf}
      <label>Reason, visible to the author and the reviewers<textarea name="reason" rows="2" maxlength="5000" required>${typed.reason}</textarea></label>
      <p class="quiet">This cannot be undone.</p><button>Close document</button></form></details>`}</section>
</aside>
<section class="story"><h2>Versions and history</h2>
  ${may('comment') && html`<form ${post('comments')} class="say">${csrf}
    <label>Comment, visible to everyone on this document<textarea name="text" rows="1" maxlength="5000" required>${typed.text}</textarea></label><button>Add comment</button></form>`}
  <ol class="versions">${doc.versions.map(v => html`<li>
    <div class="edition"><h3>Version ${v.n}</h3>${outcome(v.n)}
      <a class="file" href="/documents/${doc.id}/files/${v.n}">${FILE}<span><b>${v.name}</b><small>${size(v.size)}, ${when(v.at)}</small></span><span class="get">${DOWN}<span>Download<span class="hidden"> version ${v.n}</span></span></span></a></div>
    <ol class="history">${doc.events.filter(e => e.n === v.n).map(event)}</ol></li>`)}</ol></section>
</div>`
}

export const people = ({ csrf, person, users, events, message, created }) => html`
<div class="top"><h1>People</h1><a class="button jump" href="#new">New account</a></div>
${alert(message)}
${created && html`<div class="turn" role="status"><h2>Password for ${created.name}</h2>
  <p>Give it to them in private. It is shown only now, and they choose their own when they first sign in.</p>
  <p>${created.email}</p><p><code>${created.password}</code></p></div>`}
<div class="columns people">
<section><h2>Accounts <span class="count">${users.length}</span></h2>
  <ul class="rows">${users.map(u => html`<li class="person"><div><b>${u.name}</b><small>${u.email}</small></div>
  <div>${u.role}${!u.active && html`<small class="late">Account closed</small>`}${!!u.active && !!u.temporary && html`<small>Has not signed in yet</small>`}</div>
  ${u.id !== person.id && html`<div class="buttons">
    ${!!u.active && html`<form method="post" action="/people/${u.id}/password">${csrf}<button aria-label="New password for ${u.name}">New password</button></form>`}
    <form method="post" action="/people/${u.id}/active">${csrf}<button name="active" value="${u.active ? 0 : 1}" aria-label="${u.active ? 'Close' : 'Reopen'} the account of ${u.name}">${u.active ? 'Close' : 'Reopen'}</button></form></div>`}</li>`)}</ul>
  <p class="quiet">A new password replaces the old one at once and signs the person out. A closed account keeps its documents and can be reopened.</p></section>
<aside id="new"><section><h2>New account</h2><form method="post" action="/people" class="stack">${csrf}
  <label>Name<input name="name" maxlength="100" autocomplete="off" required></label>
  <label>Email address<input name="email" type="email" maxlength="200" autocomplete="off" required></label>
  <label>Role<select name="role" required><option value="author">Author: submits documents</option><option value="reviewer">Reviewer: decides on documents sent to them</option><option value="coordinator">Coordinator: runs the office, sees everything</option></select></label>
  <button class="main">Create account</button></form></section></aside>
<section class="story"><h2>Account history</h2><ol class="history">${events.map(event)}</ol></section>
</div>`

export const problem = ({ message }) => html`<div class="narrow"><h1>This did not work</h1>${alert(message)}<p><a class="button" href="/">Back to the documents</a></p></div>`

# Thesis tracking

Follows a thesis, or any other document, from submission through review to a decision, and keeps a record of who did what and when.

![A document in review, seen by a reviewer: the three stages with the current one in blue, a yellow block with the decision that is due, the reviewers, and the history under each version](docs/document.png)

- **Authors** submit a PDF and upload the next version when changes are needed.
- **Reviewers** read the documents sent to them, comment, and accept a version or ask for changes.
- **Coordinators** create the accounts, choose the reviewers, set due dates and note the tag number of the paper copy.

The list starts with what is waiting for you. Yellow marks your next step, and every other colour stands for a status that is also written out. A tag reader that types a number and presses Enter in the search field opens the document that belongs to that paper copy.

## Try it

Needs Node.js 22.13 or newer.

```
npm ci
npm run demo
```

The demo runs on your own computer and prints its address. Open it in a browser and choose a person. The people and documents are invented. The demo lives in memory, gets new passwords at each start, and forgets everything when it stops.

## Use it

```
npm run add-coordinator -- "Full name" name@example.org
npm start
```

The first command prints a password for the first sign-in. The coordinator then creates the other accounts under People.

| Setting | Meaning | Default |
|---|---|---|
| `PORT` | Port on 127.0.0.1 | 4412 |
| `THESIS_DB` | The database file, which also holds the PDFs | `data/thesis.db` |
| `PUBLIC_URL` | The https address, when a proxy on the same machine puts the site on a network | none |

The server only listens on its own machine. To let others in, put a proxy with https in front, set `PUBLIC_URL`, and let the proxy pass on `Host` and set `X-Forwarded-For`.

Times and due dates follow the time zone of the server. The variable `TZ` changes it, for example `TZ=Asia/Kolkata npm start`.

To make a backup while it runs: `(umask 077; sqlite3 data/thesis.db ".backup copy.db")`. That one file is everything, and with this umask only you can read it.

To restore: stop the server, delete `data/thesis.db`, `data/thesis.db-wal` and `data/thesis.db-shm`, copy the backup to `data/thesis.db` and start again. A `-wal` file that stays behind would bring later changes back.

## How a document moves

```mermaid
flowchart LR
  S[Submitted] -->|coordinator adds a reviewer| R[In review]
  R -->|all decided, someone asks for changes| C[Changes needed]
  C -->|author uploads the next version| R
  R -->|all accept| A[Accepted]
  S & R & C -->|coordinator closes it with a reason| X[Closed]
```

Each reviewer decides once per version. The author sees the notes at once, and can upload the next version when all reviews are in. A decision on a version that has been replaced is refused.

## Who may do what

| | Author | Reviewer | Coordinator |
|---|---|---|---|
| See, download, comment | own documents | documents sent to them | all |
| Submit, upload a version | own documents | | |
| Decide | | documents sent to them | |
| Reviewers, due date, tag, closing | | | all |
| Accounts | | | all |

The table is one function, `refusal` in [src/store.js](src/store.js). Every change loads the person and the document again inside its database transaction and asks that function first. The pages use the same function to choose which forms to show. A document you may not see gives the same answer as one that does not exist.

## Security

- Passwords are hashed with scrypt (N = 32768, r = 8, p = 3). New accounts get a random password that must be changed at the first sign-in.
- Sessions last 12 hours. The database holds only a hash of each. They end on the server at sign-out, at a new password and when an account is closed.
- Within 15 minutes, 5 failed sign-ins for one account from one address are allowed, 30 from one address and 50 for one account. After those 50, an address that has not failed yet still gets one attempt, so strangers elsewhere cannot lock the owner out. An IPv6 network (/64) counts as one address.
- Each form carries a token of its session, and requests that come from another site are refused.
- All queries have bound parameters. All text is escaped, and the pages contain no JavaScript, which their security policy also forbids.
- Only PDF files up to 20 MB are accepted. They are stored in the database, never as files under a name somebody chose, and are always sent as a download.
- The history and the stored versions can only be added to. The database itself refuses to change or delete an entry.

## Tests

`npm test` starts real servers and goes through the whole flow for each role, every forbidden action for each role, damaged and hostile uploads, two reviewers who decide at the same moment in two server processes, accounts that are closed while a request runs, a full disk, and a server that is killed in the middle of an upload.

## Limits

- The PDF check looks at the beginning and the end of a file. It does not scan for viruses, and a PDF can carry active content, so open files in a current reader.
- No emails are sent. People see what is waiting for them when they sign in.
- A decision, an accepted document and a closed document are final. Titles cannot be edited.
- Somebody with access to the database file can read every document and can change the history. Protect the machine and the backups.
- Each author can store up to 500 MB. Four uploads can run at the same time. With four files of 20 MB at once the server used up to 344 MB of memory on a Mac with an M2. Downloads have no such limit: each one that runs takes up to about 20 MB more. Lists show 200 documents, the search finds the rest.
- Somebody on the same network address as you can use up its sign-in attempts. You then have to wait or use another network.
- Forgotten passwords are replaced by a coordinator. If the only coordinator is locked out, `add-coordinator` creates another.
- SQLite is still marked as experimental in Node.js 22.

## Origin

Started in a team in 2022 as a tracker that looks up a thesis by its RFID tag, and finished in December 2026. An AI assistant helped to build it.

## Licence

No licence has been chosen yet, so the usual copyright applies. The typeface Archivo is under the [SIL Open Font License](public/archivo-OFL.txt).

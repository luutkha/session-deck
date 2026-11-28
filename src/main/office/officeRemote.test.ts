import { describe, expect, it } from 'vitest'
import type { OfficeAnswerInput, OfficeQuestion } from '../../shared/officeTypes'
import { createOfficeRemote, newRemoteToken, type OfficeRemoteDeps, type RemoteHandler } from './officeRemote'

const TOKEN = 'tok_0123456789abcdefghijklmnopqrstuvwxyzABCD'

const TITLES = new Map<string, string>([['task-1', 'Build API']])

const OPTIONS = [
  { id: 'pg', label: 'Postgres', description: 'Managed' },
  { id: 'lite', label: 'SQLite' }
]

function question(extra: Partial<OfficeQuestion> = {}): OfficeQuestion {
  return { id: 'q1', task: 'task-1', askedBy: 'techlead', text: 'How?', context: '', status: 'open', createdAt: 1, ...extra }
}

const QUESTIONS: readonly OfficeQuestion[] = [
  question({
    id: 'q-single',
    task: 'task-1',
    text: 'Which database?',
    context: 'Both work.',
    kind: 'single',
    options: OPTIONS,
    recommended: 'pg'
  }),
  question({
    id: 'q-multi',
    task: 'task-1',
    text: 'Which tests?',
    kind: 'multi',
    options: [
      { id: 'unit', label: 'Unit' },
      { id: 'e2e', label: 'End to end' }
    ]
  }),
  question({ id: 'q-confirm', task: 'task-2', text: 'Ship it?', kind: 'confirm', recommended: 'no' }),
  question({ id: 'q-text', task: 'task-2', text: 'Anything else?' })
]

interface Fake {
  readonly deps: OfficeRemoteDeps
  readonly answers: (readonly OfficeAnswerInput[])[]
  readonly errors: readonly string[]
  readonly listenCalls: readonly { readonly port: number; readonly host: string }[]
  readonly closes: () => number
  readonly captured: () => RemoteHandler | null
}

function setup(overrides: Partial<OfficeRemoteDeps> = {}): Fake {
  const answers: (readonly OfficeAnswerInput[])[] = []
  const errors: string[] = []
  const listenCalls: { port: number; host: string }[] = []
  let closes = 0
  let captured: RemoteHandler | null = null

  const deps: OfficeRemoteDeps = {
    listOpen: async () => QUESTIONS,
    answer: async (batch) => {
      answers.push(batch)
    },
    taskTitle: (taskId) => TITLES.get(taskId),
    token: TOKEN,
    addresses: () => ['192.168.1.10', '10.0.0.4'],
    createServer: (handler) => {
      captured = handler
      return {
        listen: async (port, host) => {
          listenCalls.push({ port, host })
        },
        close: async () => {
          closes += 1
        }
      }
    },
    onError: (message) => {
      errors.push(message)
    },
    ...overrides
  }

  return { deps, answers, errors, listenCalls, closes: () => closes, captured: () => captured }
}

function formOf(values: Readonly<Record<string, string | readonly string[]>>): string {
  const form = new URLSearchParams({ t: TOKEN })
  for (const [key, value] of Object.entries(values)) {
    if (Array.isArray(value)) for (const item of value) form.append(key, item as string)
    else form.append(key, value as string)
  }
  return form.toString()
}

describe('createOfficeRemote', () => {
  it('refuses a missing, wrong or differently sized token with 403 and no question data', async () => {
    const fake = setup()
    const remote = createOfficeRemote(fake.deps)

    for (const url of ['/', '/?t=', '/?t=nope', `/?t=${TOKEN}x`, `/?t=${TOKEN.slice(1)}`]) {
      const answer = await remote.handle({ method: 'GET', url, body: '' })
      expect(answer.status).toBe(403)
      expect(answer.body).not.toContain('Which database?')
      expect(answer.body).not.toContain('<form')
    }

    const posted = await remote.handle({ method: 'POST', url: '/answer', body: 'q.q-single.sel=pg' })
    expect(posted.status).toBe(403)
    // The query string is not the POST's token: only the form's hidden field counts.
    const inQuery = await remote.handle({ method: 'POST', url: `/answer?t=${TOKEN}`, body: 'q.q-single.sel=pg' })
    expect(inQuery.status).toBe(403)
    const wrongInBody = await remote.handle({ method: 'POST', url: '/answer', body: `t=${TOKEN.slice(1)}` })
    expect(wrongInBody.status).toBe(403)
    expect(fake.answers).toEqual([])
  })

  it('adds the security headers to every response', async () => {
    const fake = setup()
    const remote = createOfficeRemote(fake.deps)
    const page = await remote.handle({ method: 'GET', url: `/?t=${TOKEN}`, body: '' })
    const refused = await remote.handle({ method: 'GET', url: '/', body: '' })
    const missing = await remote.handle({ method: 'GET', url: '/nope', body: '' })

    for (const answer of [page, refused, missing]) {
      expect(answer.headers['Cache-Control']).toBe('no-store')
      expect(answer.headers['X-Content-Type-Options']).toBe('nosniff')
      expect(answer.headers['Referrer-Policy']).toBe('no-referrer')
      expect(answer.headers['Content-Security-Policy']).toBe(
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'"
      )
    }
  })

  it('lists the open questions grouped by task, one form per task', async () => {
    const fake = setup()
    const answer = await createOfficeRemote(fake.deps).handle({ method: 'GET', url: `/?t=${TOKEN}`, body: '' })

    expect(answer.status).toBe(200)
    expect(answer.headers['Content-Type']).toContain('text/html')
    const body = answer.body
    expect(body).toContain('<meta name="viewport"')
    expect(body).toContain('Build API')
    expect(body).toContain('task-2')
    expect(body.match(/<form /g)).toHaveLength(2)
    expect(body.indexOf('Which database?')).toBeLessThan(body.indexOf('Which tests?'))
    expect(body).toContain(`<input type="hidden" name="t" value="${TOKEN}">`)

    expect(body).toContain('type="radio" name="q.q-single.sel" value="pg" checked')
    expect(body).toContain('type="checkbox" name="q.q-multi.sel" value="unit"')
    expect(body).toContain('type="radio" name="q.q-confirm.sel" value="no" checked')
    expect(body).toContain('<textarea name="q.q-text.text"')
    expect(body).toContain('Postgres')
    expect(body).toContain('Both work.')
    expect(body).toContain('recommended')
    expect(body).not.toContain('Answers sent')
  })

  it('defers to the task title and falls back to the task id', async () => {
    const fake = setup({ taskTitle: (taskId) => (taskId === 'task-1' ? '  ' : undefined) })
    const body = (await createOfficeRemote(fake.deps).handle({ method: 'GET', url: `/?t=${TOKEN}`, body: '' })).body
    expect(body).toContain('<h2>task-1</h2>')
    expect(body).toContain('<h2>task-2</h2>')
  })

  it('escapes every text into the page, and shows no open questions when there are none', async () => {
    const nasty = '<script>alert("x")</script>'
    const fake = setup({
      listOpen: async () => [
        question({
          id: 'q1',
          task: 'task-1',
          text: `Text ${nasty}`,
          context: `Ctx ${nasty}`,
          kind: 'single',
          options: [{ id: 'a"b', label: `Label ${nasty}` }],
          recommended: 'a"b'
        })
      ],
      taskTitle: () => `Title ${nasty}`
    })
    const body = (await createOfficeRemote(fake.deps).handle({ method: 'GET', url: `/?t=${TOKEN}`, body: '' })).body

    expect(body).not.toContain('<script>')
    expect(body).toContain('&lt;script&gt;')
    expect(body).toContain('&quot;x&quot;')
    expect(body).toContain('Title &lt;script&gt;')
    expect(body).toContain('value="a&quot;b"')

    const empty = setup({ listOpen: async () => [] })
    const emptyBody = (await createOfficeRemote(empty.deps).handle({ method: 'GET', url: `/?t=${TOKEN}`, body: '' })).body
    expect(emptyBody).toContain('No open questions')
    expect(emptyBody).not.toContain('<form')
  })

  it('builds single, multi, confirm and text answers from the form', async () => {
    const fake = setup()
    const body = formOf({
      'q.q-single.sel': 'pg',
      'q.q-multi.sel': ['unit', 'e2e'],
      'q.q-confirm.sel': 'no',
      'q.q-text.text': '  Use tabs.  '
    })

    const answer = await createOfficeRemote(fake.deps).handle({ method: 'POST', url: '/answer', body })

    expect(answer.status).toBe(303)
    expect(answer.headers.Location).toBe(`/?t=${TOKEN}&ok=1`)
    expect(fake.answers).toEqual([
      [
        { questionId: 'q-single', selected: ['pg'], text: '' },
        { questionId: 'q-multi', selected: ['unit', 'e2e'], text: '' },
        { questionId: 'q-confirm', selected: ['no'], text: '' },
        { questionId: 'q-text', selected: [], text: 'Use tabs.' }
      ]
    ])
  })

  it('takes an "other" text for a single question and ignores ids that are not open', async () => {
    const fake = setup({
      listOpen: async () => [
        question({ id: 'q-other', task: 'task-1', text: 'Which cache?', kind: 'single', options: OPTIONS, allowOther: true })
      ]
    })
    const remote = createOfficeRemote(fake.deps)

    const page = await remote.handle({ method: 'GET', url: `/?t=${TOKEN}`, body: '' })
    expect(page.body).toContain('<input type="text" name="q.q-other.text"')

    const answer = await remote.handle({
      method: 'POST',
      url: '/answer',
      body: formOf({ 'q.gone.sel': 'x', 'q.q-other.text': 'Redis' })
    })
    expect(answer.status).toBe(303)
    expect(fake.answers).toEqual([[{ questionId: 'q-other', selected: [], text: 'Redis' }]])
  })

  it('shows the hub error again on the page with status 400', async () => {
    const fake = setup({
      answer: async () => {
        throw new Error('Question q-single: "<pg>" is not one of its options.')
      }
    })
    const answer = await createOfficeRemote(fake.deps).handle({
      method: 'POST',
      url: '/answer',
      body: formOf({ 'q.q-single.sel': 'pg' })
    })

    expect(answer.status).toBe(400)
    expect(answer.body).toContain('&quot;&lt;pg&gt;&quot; is not one of its options.')
    expect(answer.body).toContain('Which database?')
    expect(answer.body).not.toContain('Answers sent')
  })

  it('skips questions left blank (an empty textarea is always posted) and refuses a form with no answer', async () => {
    const fake = setup()
    const remote = createOfficeRemote(fake.deps)

    const partial = await remote.handle({
      method: 'POST',
      url: '/answer',
      body: formOf({ 'q.q-single.sel': 'pg', 'q.q-text.text': '   ' })
    })
    expect(partial.status).toBe(303)
    expect(fake.answers).toEqual([[{ questionId: 'q-single', selected: ['pg'], text: '' }]])

    const empty = await remote.handle({ method: 'POST', url: '/answer', body: formOf({ 'q.q-text.text': '' }) })
    expect(empty.status).toBe(400)
    expect(empty.body).toContain('Pick or type at least one answer.')
    expect(fake.answers).toHaveLength(1)
  })

  it('shows the sent banner after ok=1', async () => {
    const fake = setup()
    const body = (await createOfficeRemote(fake.deps).handle({ method: 'GET', url: `/?t=${TOKEN}&ok=1`, body: '' })).body
    expect(body).toContain('Answers sent')
  })

  it('returns 404 for any other path or method', async () => {
    const fake = setup()
    const remote = createOfficeRemote(fake.deps)
    for (const request of [
      { method: 'GET', url: `/other?t=${TOKEN}` },
      { method: 'GET', url: `/answer?t=${TOKEN}` },
      { method: 'POST', url: `/?t=${TOKEN}`, body: 't=x' },
      { method: 'PUT', url: `/?t=${TOKEN}` }
    ]) {
      const answer = await remote.handle({ method: request.method, url: request.url, body: request.body ?? '' })
      expect(answer.status).toBe(404)
    }
  })

  it('builds one link per address while running, and none after stop', async () => {
    const fake = setup()
    const remote = createOfficeRemote(fake.deps)
    expect(remote.view()).toEqual({ enabled: false, urls: [] })

    await remote.start(47821)
    expect(fake.listenCalls).toEqual([{ port: 47821, host: '0.0.0.0' }])
    expect(fake.captured()).toBe(remote.handle)
    expect(remote.view()).toEqual({
      enabled: true,
      urls: [`http://192.168.1.10:47821/?t=${TOKEN}`, `http://10.0.0.4:47821/?t=${TOKEN}`]
    })

    await remote.stop()
    await remote.stop()
    expect(fake.closes()).toBe(1)
    expect(remote.view()).toEqual({ enabled: false, urls: [] })
  })

  it('keeps a start failure in the view and rethrows it', async () => {
    const fake = setup({
      createServer: () => ({
        listen: async () => {
          throw new Error('EADDRINUSE 0.0.0.0:47821')
        },
        close: async () => {}
      })
    })
    const remote = createOfficeRemote(fake.deps)

    await expect(remote.start(47821)).rejects.toThrow('EADDRINUSE')
    const view = remote.view()
    expect(view.enabled).toBe(false)
    expect(view.urls).toEqual([])
    expect(view.error).toContain('EADDRINUSE 0.0.0.0:47821')
    expect(fake.errors).toHaveLength(1)
  })

  it('reports a failing question list as a plain 500 page', async () => {
    const fake = setup({
      listOpen: async () => {
        throw new Error('question file is unreadable')
      }
    })
    const answer = await createOfficeRemote(fake.deps).handle({ method: 'GET', url: `/?t=${TOKEN}`, body: '' })
    expect(answer.status).toBe(500)
    expect(answer.body).not.toContain('question file is unreadable')
    expect(fake.errors).toEqual(['Phone answers page: question file is unreadable'])
  })
})

describe('newRemoteToken', () => {
  it('makes 32 random bytes as url-safe base64', () => {
    const sizes: number[] = []
    const token = newRemoteToken((n) => {
      sizes.push(n)
      return Buffer.alloc(n, 7)
    })
    expect(sizes).toEqual([32])
    expect(token).toHaveLength(43)
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/)
  })
})

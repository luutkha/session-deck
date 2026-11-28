// Office mode (D101): who answers which question. Pure keyword routing, no IO and no model call: the Tech Lead asks the
// specialist that owns the topic, and only what no role owns goes to the real person through the Question hub.
import type { OfficeRole } from './officeTypes'

export type QuestionTopic = 'infra' | 'database' | 'requirements' | 'process' | 'other'

/**
 * Keywords per topic, checked in this order. Database before infra matters: "deploy the schema" is a database question
 * even though it also names a deployment. Matching is plain substring on lowercased text, deliberately simple.
 */
const TOPIC_KEYWORDS: ReadonlyArray<readonly [QuestionTopic, readonly string[]]> = [
  [
    'database',
    ['database', 'db', 'sql', 'schema', 'migration', 'index', 'query', 'table', 'postgres', 'mysql', 'mongo', 'redis']
  ],
  [
    'infra',
    [
      'deploy',
      'docker',
      'kubernetes',
      'k8s',
      'ci/cd',
      'pipeline',
      'server',
      'aws',
      'azure',
      'gcp',
      'network',
      'hosting',
      'environment',
      'infra'
    ]
  ],
  ['requirements', ['requirement', 'acceptance', 'user story', 'scope', 'business rule', 'stakeholder']],
  ['process', ['priority', 'deadline', 'estimate', 'assign']]
]

/** What topic a question is about. Unknown text is 'other', which from an adviser still goes to the Tech Lead. */
export function classifyQuestion(text: string): QuestionTopic {
  const lower = text.toLowerCase()
  for (const [topic, keywords] of TOPIC_KEYWORDS) {
    if (keywords.some((keyword) => lower.includes(keyword))) return topic
  }
  return 'other'
}

/** Who should answer `topic` when `from` asks. 'human' means no role owns it: the real person must decide. */
export function routeQuestion(from: OfficeRole, topic: QuestionTopic): OfficeRole | 'human' {
  // A developer only ever talks to its Tech Lead, whatever the topic: the user must not be bypassed (D101).
  if (from === 'developer') return 'techlead'
  if (from === 'techlead') {
    switch (topic) {
      case 'infra':
        return 'sa'
      case 'database':
        return 'dba'
      case 'requirements':
        return 'ba'
      // Priority, deadlines and "other" are the real person's business, never the Tech Lead's guess.
      case 'process':
      case 'other':
        return 'human'
    }
  }
  // The advisers (and any future non-techlead role) escalate through the Tech Lead.
  return 'techlead'
}

/**
 * The next role that may answer, skipping roles that already had a turn. When the routed role is already in
 * `alreadyAsked`, the ask ladder is exhausted and the question goes to the real person instead of looping.
 */
export function nextAsk(
  from: OfficeRole,
  topic: QuestionTopic,
  alreadyAsked: readonly OfficeRole[]
): OfficeRole | 'human' {
  const next = routeQuestion(from, topic)
  if (next === 'human') return 'human'
  return alreadyAsked.includes(next) ? 'human' : next
}

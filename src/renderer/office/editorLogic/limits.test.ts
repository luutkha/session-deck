// Office Setup screen: the caps the renderer mirrors from main (D120). A form that accepts a value main refuses
// would fail only after a save round-trip, so these numbers must stay equal to main's.

import { describe, expect, it } from 'vitest'
import {
  DEV_INSTRUCTIONS_MAX,
  TEMPLATE_PROMPT_MAX,
  TEMPLATE_SUMMARY_MAX,
  TEMPLATE_TITLE_MAX
} from './limits'

describe('limits', () => {
  it('mirror the main config file', () => {
    expect(TEMPLATE_TITLE_MAX).toBe(60)
    expect(TEMPLATE_SUMMARY_MAX).toBe(200)
    expect(TEMPLATE_PROMPT_MAX).toBe(12000)
    expect(DEV_INSTRUCTIONS_MAX).toBe(4000)
  })
})

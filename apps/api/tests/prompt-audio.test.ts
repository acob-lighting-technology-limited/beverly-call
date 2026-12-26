import { describe, expect, it } from 'vitest'
import { promptAudio } from '../src/routing/ivr.js'
import { renderAction } from '../src/telephony/africastalking.js'

const audio = promptAudio('https://cdn.test/prompts/', 'menu, ha/hold')

describe('recorded caller prompts', () => {
  it('plays the recording that exists for the caller language', () => {
    expect(renderAction({ kind: 'language_menu', callbackUrl: 'https://x.test' }, 'u', audio)).toContain('<Play url="https://cdn.test/prompts/menu.mp3"/>')
    expect(renderAction({ kind: 'dial_agent', clientName: 'cc1', language: 'ha' }, 'u', audio)).toContain('<Play url="https://cdn.test/prompts/ha/hold.mp3"/>')
  })
  it('speaks English when there is no recording', () => {
    expect(renderAction({ kind: 'no_agent', language: 'ha' }, 'u', audio)).toContain('<Say>All of our agents are busy')
    expect(renderAction({ kind: 'dial_agent', clientName: 'cc1', language: 'yo' }, 'u')).toContain('<Say>Please hold')
  })
})

describe('what a caller on hold hears', () => {
  const queued = (language: 'en' | 'ha', files?: string): string =>
    renderAction({ kind: 'queue', name: language, language, timeoutUrl: 'https://x.test/t' }, 'u', files ? promptAudio('https://cdn.test', files) : undefined)

  it('is told they will be called back if they hang up', () => {
    expect(queued('en')).toContain('we will call you back')
    expect(queued('en', 'en/hold')).toContain('we will call you back')
  })

  it('hears the waiting recording, else their own hold recording', () => {
    expect(queued('ha', 'ha/waiting,ha/hold')).toContain('<Play url="https://cdn.test/ha/waiting.mp3"/>')
    expect(queued('ha', 'ha/hold')).toContain('<Play url="https://cdn.test/ha/hold.mp3"/>')
  })
})

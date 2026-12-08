import { describe, expect, it } from 'vitest'
import { readReply } from '../src/lib/phone-tap'

describe('replies from the phone service', () => {
  it('reads an error the library would swallow', () => {
    expect(readReply('{"x":"event","plugindata":{"data":{"error_code":478,"error":"Unauthorised number"}}}')).toEqual({ failed: true, code: '478', reason: 'Unauthorised number' })
  })
  it('reads a call event with its reason', () => {
    expect(readReply('{"plugindata":{"data":{"result":{"event":"hangup","code":486,"reason":"Busy Here"}}}}')).toEqual({ event: 'hangup', code: '486', reason: 'Busy Here', failed: false })
  })
  it('ignores keep-alives, junk and the audio setup', () => {
    expect(readReply('{"x":"ack"}')).toBeNull()
    expect(readReply('not json')).toBeNull()
    expect(readReply('{"jsep":{"error":"x"}}')).toBeNull()
  })
})

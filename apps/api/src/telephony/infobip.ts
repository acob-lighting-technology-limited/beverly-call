import type { Env } from '../config/env.js'
import type { FetchLike } from '../beverly/beverly-auth.js'
import { ProviderUnavailable, toE164, type CommunicationsProvider } from './provider.js'

/**
 * Infobip, SMS only for now. TODO(debt): endpoint and payload follow Infobip's public docs from memory (SMS API v2,
 * `Authorization: App <key>`); verify against a live account before go-live.
 *
 * Voice is deliberately not wired. Infobip's Calls API is command driven: the webhook only reports events (call
 * received, established, DTMF collected, finished) and the app answers by POSTing commands (say, collect, connect) to
 * the call. That fits CarrierWebhooks.reply(), which may issue those commands and return an empty 200, so an Infobip
 * voice adapter goes in this file as `infobipWebhooks()` returning a CarrierWebhooks. Add it to telephony/index.ts
 * and set TELEPHONY_PROVIDER=infobip once it has been built against a sandbox.
 */
export function infobipSms(env: Env, f: FetchLike = fetch): CommunicationsProvider {
  const base = env.INFOBIP_BASE_URL?.replace(/\/$/, ''), key = env.INFOBIP_API_KEY
  const configured = Boolean(base && key)
  const unsupported = (what: string) => async (): Promise<never> => { throw new ProviderUnavailable(`${what} is not available on this carrier`) }
  return {
    configured,
    async sendSms(to, text) {
      if (!base || !key) throw new ProviderUnavailable('Carrier credentials are not configured')
      const r = await f(`${base}/sms/2/text/advanced`, {
        method: 'POST', headers: { authorization: `App ${key}`, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ messages: [{ destinations: [{ to: toE164(to).replace('+', '') }], text, ...(env.INFOBIP_SENDER ? { from: env.INFOBIP_SENDER } : {}) }] }),
      })
      if (!r.ok) throw new ProviderUnavailable(`SMS failed (${r.status})`)
      const body = (await r.json()) as { messages?: { messageId?: string; status?: { groupName?: string } }[] }
      const m = body.messages?.[0]
      return { ref: m?.messageId ?? null, status: m?.status?.groupName ?? 'Sent' }
    },
    makeCall: unsupported('Calls'),
    webrtcToken: unsupported('The softphone token'),
  }
}

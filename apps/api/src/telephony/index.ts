import type { Env } from '../config/env.js'
import type { FetchLike } from '../beverly/beverly-auth.js'
import { africasTalking, africasTalkingProvider } from './africastalking.js'
import { infobipSms } from './infobip.js'
import { jambonz } from './jambonz.js'
import type { Carrier } from './carrier.js'

/** The shared secret carriers send on callbacks. CARRIER_WEBHOOK_SECRET, or the older AT_WEBHOOK_SECRET. */
export const webhookSecret = (env: Env): string | undefined => env.CARRIER_WEBHOOK_SECRET ?? env.AT_WEBHOOK_SECRET

/**
 * The one place a carrier is chosen. TELEPHONY_PROVIDER picks voice (and the default for everything else);
 * SMS_PROVIDER can send texts through a different carrier, for voice platforms that have no SMS.
 * To add a carrier: implement CommunicationsProvider and CarrierWebhooks in its own file, then add a case here.
 */
export function createCarrier(env: Env, f?: FetchLike): Carrier {
  const secret = webhookSecret(env)
  const voice = env.TELEPHONY_PROVIDER === 'jambonz' ? jambonz(env, secret, f) : africasTalking(env, secret, f)
  if (!env.SMS_PROVIDER) return voice
  const sms = env.SMS_PROVIDER === 'infobip' ? infobipSms(env, f) : africasTalkingProvider(env, f)
  return { ...voice, provider: { ...voice.provider, sendSms: (to, text) => sms.sendSms(to, text) } }
}

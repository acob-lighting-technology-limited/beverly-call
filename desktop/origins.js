/** The only addresses this app will load or trust. Anything else opens in the normal browser. */
const APP_URL = 'https://beverly-call.vercel.app'
const TRUSTED = ['https://beverly-call.vercel.app', 'https://call.acoblighting.com']

function trusted(url, extra) {
  try {
    const { origin } = new URL(url)
    return TRUSTED.includes(origin) || (!!extra && origin === new URL(extra).origin)
  } catch { return false }
}

module.exports = { APP_URL, TRUSTED, trusted }

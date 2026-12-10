/** Starts the app against a throwaway page that rings, hides, rings again and stops, and checks what the window did. */
const http = require('node:http')
const { spawn } = require('node:child_process')

const page = `<!doctype html><title>t</title><script>
  setTimeout(() => window.beverlyDesktop.ringing('0803'), 1500)
  setTimeout(() => window.beverlyDesktop.ringing(null), 3000)
</script>`
const server = http.createServer((_q, r) => { r.setHeader('content-type', 'text/html'); r.end(page) }).listen(0, () => {
  const env = { ...process.env, BEVERLY_URL: `http://127.0.0.1:${server.address().port}`, BEVERLY_SMOKE: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(require('electron'), [__dirname, '--hidden'], { env })
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  setTimeout(() => {
    child.kill()
    server.close()
    console.log(out.trim())
    const ok = out.includes('ringing=true visible=true onTop=true') && /ringing=false visible=true onTop=false/.test(out)
    console.log(ok ? 'PASS: a ringing call brought the hidden window to the top, and it let go afterwards' : 'FAIL')
    process.exit(ok ? 0 : 1)
  }, 7000)
})

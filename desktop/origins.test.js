const test = require('node:test')
const assert = require('node:assert')
const { trusted } = require('./origins')

test('trusts only the Beverly Call addresses', () => {
  assert.ok(trusted('https://beverly-call.vercel.app/call'))
  assert.ok(trusted('https://call.acoblighting.com/'))
  for (const bad of ['http://beverly-call.vercel.app', 'https://beverly-call.vercel.app.evil.com', 'https://acoblighting.com', 'file:///C:/x', '', undefined]) assert.ok(!trusted(bad), String(bad))
  assert.ok(trusted('http://127.0.0.1:5000/x', 'http://127.0.0.1:5000'))
})

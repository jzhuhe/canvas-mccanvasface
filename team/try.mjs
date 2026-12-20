import { DatabaseSync } from 'node:sqlite'
import { betterAuth } from 'better-auth'
import { emailOTP } from 'better-auth/plugins'
import { getMigrations } from 'better-auth/db/migration'
const codes = []
const auth = betterAuth({ database: new DatabaseSync(':memory:'), secret: 'x'.repeat(40), baseURL: 'http://127.0.0.1:1', telemetry: { enabled: false },
  plugins: [emailOTP({ disableSignUp: true, storeOTP: 'hashed', sendVerificationOTP: async m => { codes.push(m) } })] })
await (await getMigrations(auth.options)).runMigrations()
const c = await auth.$context
await c.internalAdapter.createUser({ email: 'ana@example.com', name: 'Ana', emailVerified: true })
for (const email of ['ana@example.com', 'stranger@example.com']) console.log(email, JSON.stringify(await auth.api.sendVerificationOTP({ body: { email, type: 'sign-in' } }).catch(e => e.message)))
console.log('codes sent to', codes.map(x => x.email).join())
const r = await auth.api.signInEmailOTP({ body: { email: 'ana@example.com', otp: codes[0].otp }, asResponse: true })
console.log('sign-in', r.status, (r.headers.get('set-cookie') || '').replace(/=[^;]+;/, '=…;').slice(0, 120))

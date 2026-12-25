/** The Cloud API with SMS sign-in delivered to the simulated phone. The shipped entry has no SMS provider yet. */
import { SmsService } from '../../api/src/auth/sms.ts'
import { startApi } from '../../api/src/server.ts'

const fakes = process.env.LOCAL_FAKES_URL
const secret = process.env.LOCAL_SMS_SECRET
if (!fakes || !secret) throw new Error('LOCAL_FAKES_URL and LOCAL_SMS_SECRET are required')

await startApi({
  sms: db => new SmsService(db, {
    verifyCaptcha: async token => token === 'local',
    async send(phone, code) {
      // `fetch` is replaced for providers only, and this is the simulated phone itself.
      await Bun.fetch(fakes + '/sms', { method: 'POST', body: JSON.stringify({ phone, code }) })
    },
  }, new TextEncoder().encode(secret)),
})

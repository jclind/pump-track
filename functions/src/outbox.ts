// Sends the friend emails that triggers.ts queues in `outbox`. Row 14 of the
// backend overhaul plan. Replaces the firestore-send-email extension.
import { onDocumentCreated } from 'firebase-functions/v2/firestore'
import { defineSecret } from 'firebase-functions/params'
import * as logger from 'firebase-functions/logger'
import { getFirestore, DocumentReference } from 'firebase-admin/firestore'
import { TRIGGER_OPTS } from './options'
import { isStaleEvent } from './triggers'

// The Gmail account friend emails come from, and its app password.
const SMTP_USER = defineSecret('SMTP_USER')
const SMTP_PASSWORD = defineSecret('SMTP_PASSWORD')

// Google shows an app password in groups of four, and a piped secret can end
// in a newline. Neither is part of the value.
const secretValue = (secret: { value: () => string }) => secret.value().replace(/\s/g, '')

const TIMEOUT_SECONDS = 60
// As long as one run can last, so an expired lease means that run is over.
export const LEASE_MS = TIMEOUT_SECONDS * 1000
// Well under TIMEOUT_SECONDS. nodemailer's own defaults go up to 10 minutes.
const SMTP_TIMEOUT_MS = 15 * 1000

const onEmulator = () =>
  process.env.FUNCTIONS_EMULATOR === 'true' || !!process.env.FIRESTORE_EMULATOR_HOST

type Mail = { to: string[]; message: { subject: string; html: string; text: string } }
type Transport = { sendMail: (mail: Mail['message'] & { from: string; to: string[] }) => Promise<unknown> }

// Loaded here and not at the top, so the other functions start without it.
// The emulator gets a transport that builds the message and sends nothing.
export const getTransport = async () => {
  const { createTransport } = await import('nodemailer')
  if (onEmulator()) return createTransport({ jsonTransport: true })
  return createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user: secretValue(SMTP_USER), pass: secretValue(SMTP_PASSWORD) },
    connectionTimeout: SMTP_TIMEOUT_MS,
    greetingTimeout: SMTP_TIMEOUT_MS,
    socketTimeout: SMTP_TIMEOUT_MS,
  })
}

// Takes the lease, sends, then marks SUCCESS. A run that finds a live lease
// throws so the platform retries it later. Returning there would end the
// retries, and a crash before the send would lose the email. A crash after
// the send but before SUCCESS sends it twice, which is rare and accepted.
export const deliverOutboxMail = async (
  ref: DocumentReference, transport: Transport, from: string, now = Date.now(),
) => {
  const mail = await getFirestore().runTransaction(async tx => {
    const data = (await tx.get(ref)).data()
    if (!data || data.delivery?.state === 'SUCCESS') return null
    if (data.delivery?.state === 'PROCESSING' && data.delivery.leaseExpireTime > now) {
      throw new Error(`lease held on outbox/${ref.id}`)
    }
    tx.update(ref, { delivery: { state: 'PROCESSING', leaseExpireTime: now + LEASE_MS } })
    return data as Mail
  })
  if (!mail) return
  await transport.sendMail({ from, to: mail.to, ...mail.message })
  await ref.update({ delivery: { state: 'SUCCESS', endTime: Date.now() } })
}

export const processOutbox = onDocumentCreated(
  {
    ...TRIGGER_OPTS,
    document: 'outbox/{id}',
    timeoutSeconds: TIMEOUT_SECONDS,
    // The emulator sends nothing, so it needs no secrets.
    secrets: onEmulator() ? [] : [SMTP_USER, SMTP_PASSWORD],
  },
  async event => {
    if (isStaleEvent(event)) {
      logger.error('outbox email not sent, event too old', { outboxId: event.params.id })
      return
    }
    if (!event.data) return
    const transport = await getTransport()
    const from = onEmulator() ? 'PumpTrack <emulator@example.com>' : `PumpTrack <${secretValue(SMTP_USER)}>`
    await deliverOutboxMail(event.data.ref, transport, from)
  })

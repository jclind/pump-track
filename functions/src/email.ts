import { getFirestore } from 'firebase-admin/firestore'
import { getAuth } from 'firebase-admin/auth'

const firestore = getFirestore()

// Names and usernames come from users, so escape them before they go into
// email HTML.
const escapeHtml = (value: string | null | undefined) =>
  (value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

// Friend emails
export type FriendEmailKind = 'request' | 'accepted'

const FRIEND_EMAIL_COPY: Record<
  FriendEmailKind,
  {
    subject: string
    heading: string
    intro: (name: string) => string
    button: string
  }
> = {
  request: {
    subject: 'New Friend Request',
    heading: 'Friend Request',
    intro: name => `You have received a friend request from ${name} on PumpTrack.`,
    button: 'Accept Request',
  },
  accepted: {
    subject: 'Friend Request Accepted',
    heading: 'Friend Request Accepted',
    intro: name => `${name} accepted your friend request on PumpTrack.`,
    button: 'View Profile',
  },
}

export const buildFriendEmail = (
  kind: FriendEmailKind,
  recipientName: string,
  senderName: string,
  senderUsername: string,
  senderPhoto: string
) => {
  const copy = FRIEND_EMAIL_COPY[kind]
  const profileUrl = `https://pumptrack.netlify.app/user/${encodeURIComponent(
    senderUsername
  )}`
  const htmlSenderName = escapeHtml(senderName)

  const html = `<body style="background-color: #09090b; margin: 0; padding: 0; font-family: Arial, sans-serif; color: #ffffff;">

    <table cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width: 600px; margin: 0 auto;">
        <tr>
            <td align="center" bgcolor="#17171b" style="padding: 40px;">
                <img src="https://firebasestorage.googleapis.com/v0/b/workout-tracker-69161.appspot.com/o/PumpTrack-logos_white.png?alt=media&token=7e25e8e4-b95c-4713-ba52-2a1b98f6b956" alt="PumpTrack Logo" width="150" style="display: block; margin: 0 auto;">
                <h2 style="color: #855ae1; margin-top: 30px;">${copy.heading}</h2>
                <p style="margin-top: 20px;">Hello ${escapeHtml(recipientName)},</p>
                <p style="color: #8e8e8e;">${copy.intro(htmlSenderName)}</p>

                <div style="border: 1px solid #555; padding: 20px; margin-top: 30px; text-align: center;">
                    <img src="${escapeHtml(senderPhoto)}" alt="Friend's Profile Picture" width="80" style="border-radius: 50%;">
                    <h3 style="color: #855ae1; margin-top: 10px;">${htmlSenderName}</h3>
                    <p style="color: #8e8e8e;">@${escapeHtml(senderUsername)}</p>
                    <a href="${escapeHtml(profileUrl)}" style="display: inline-block; background-color: #855ae1; color: #ffffff; padding: 10px 20px; text-decoration: none; border-radius: 5px; margin-top: 10px;">${copy.button}</a>
                </div>

                <p style="color: #8e8e8e; margin-top: 20px;">If you have any questions or need assistance, feel free to contact our support team.</p>
                <p style="color: #8e8e8e;">Best regards,</p>
                <p style="color: #8e8e8e;">The PumpTrack Team</p>
            </td>
        </tr>
        <tr>
            <td align="center" bgcolor="#3b3b3f" style="padding: 30px; font-size: 12px; color: rgb(119, 119, 119);">
                <p style="margin: 0;">This email was sent from an automated system. Please do not reply to this email.</p>
                <p style="margin: 10px 0 0;">You are receiving this email because you have a registered account on PumpTrack. If you believe you received this email in error, please disregard it.</p>
            </td>
        </tr>
    </table>

</body>`

  const text = `${copy.heading}

Hello ${recipientName},

${copy.intro(senderName)}

${senderName}
@${senderUsername}

${copy.button}: ${profileUrl}

If you have any questions or need assistance, feel free to contact our support team.

Best regards,
The PumpTrack Team

This email was sent from an automated system. Please do not reply to this email.

You are receiving this email because you have a registered account on PumpTrack. If you believe you received this email in error, please disregard it.`

  return { subject: copy.subject, html, text }
}

// Called only after the friend operation has committed. A failed email is
// logged and never fails the operation.
export const sendFriendEmail = async (
  kind: FriendEmailKind,
  senderUID: string,
  recipientUID: string,
  senderUsername: string
) => {
  try {
    const [recipient, sender] = await Promise.all([
      getAuth().getUser(recipientUID),
      getAuth().getUser(senderUID),
    ])
    if (!recipient.email) return
    const message = buildFriendEmail(
      kind,
      recipient.displayName ?? '',
      sender.displayName ?? '',
      senderUsername,
      sender.photoURL ?? ''
    )
    await firestore.collection('mail').add({ to: [recipient.email], message })
  } catch (error) {
    console.error(`Error sending friend ${kind} email:`, error)
  }
}


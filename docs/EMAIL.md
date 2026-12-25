# Email from Soma

Soma sends two kinds of email, both to staff and never to patients: sign-in codes and invitations. Both go through the provider chosen in the admin (**AI and connections → Connections → Email**). Brevo is in use. ZeptoMail also works.

## Setting it up (owner)

Already done on 24 December 2026 for the test site, with the sender `noreply@anatomlabs.in`. For a new Brevo account or a new domain:

1. In Brevo, open the account menu, then **Settings → Senders, Domains, IPs → Domains → Add a domain**. Enter `anatomlabs.in`.
2. Choose **Authenticate the domain yourself**. Brevo shows three or four DNS records.
3. In Cloudflare, open `anatomlabs.in`, then **DNS → Records → Add record**. Copy each record's type, name and value from Brevo. For the DKIM records of type CNAME, turn **Proxy status** off and CNAME flattening off, or the check fails.
4. Back in Brevo, press **Authenticate this email domain**. It can take up to 48 hours.
5. In Brevo, under **Senders**, add `noreply@anatomlabs.in` with the name `Soma by AnAtom`.
6. In Brevo, under **SMTP & API → API keys**, make a key.
7. In our admin, open **AI and connections → Connections → Email**, choose Brevo, enter the sender's address and name, and type the key there yourself. Never send the key in a chat or an email. Press **Test**.

The steps in Brevo are from [its help page](https://help.brevo.com/hc/en-us/articles/12163873383186), read on 24 December 2026.

## The address in the invitation

It is the **first** address in the API's setting `WEB_ORIGIN`, so the clinic site must come first and the admin site after it. An invitation holds no sign-in code and no link that signs anyone in.

## Limits

| | |
|---|---|
| Brevo's free plan | 300 emails a day, sign-in codes and invitations together |
| One person, from one clinic | 1 a minute, 5 in 24 hours |
| One clinic | 30 in 24 hours |

The last two are counted in the database (`app.start_invite_email`), so all servers share them. When a limit is reached, the invitation is still saved and the screen says that no email was sent.

## When an email was not sent

The invitation works anyway: the person signs in with the invited address. The team list shows **email not sent**, and **Send again** tries once more. The admin's History and the clinic's activity log show each email that was started and each one that failed, without the address.

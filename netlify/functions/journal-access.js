// The Stop Loss Journal: access for subscribers.
//
// Stripe is the record of who is subscribed, so there is no database to keep in sync.
// Actions (POST JSON body):
//   {action:'checkout', session_id}  after Stripe checkout: verify the session, return a token, email a sign-in link
//   {action:'check', token}          on every visit: is this member's subscription still active? returns a fresh token
//   {action:'login', email}          "email my link": sends a sign-in link if that email has an active subscription
//   {action:'portal', token}         opens Stripe's page to update the card or cancel
//   {action:'config'}                the checkout link for the "Start my free month" button
//
// Environment variables (Netlify → Project configuration → Environment variables):
//   STRIPE_SECRET_KEY     Stripe secret key (sk_live_…)
//   JOURNAL_PRICE_ID      the $20/year price (price_…)
//   JOURNAL_LINK_SECRET   any long random string; signs members' sign-in links
//   JOURNAL_CHECKOUT_URL  the Stripe Payment Link ($20/year, 30-day free trial)
//   BREVO_API_KEY         already set for brevo-subscribe
//   URL                   set by Netlify automatically

const crypto = require('crypto');
const Stripe = require('stripe');

const ACTIVE = ['trialing', 'active', 'past_due'];
const TOKEN_DAYS = 14;       // how long a device stays signed in without reaching us
const LINK_DAYS = 7;         // how long an emailed sign-in link works
const SENDER = { name: 'Gabrielle | DotCom Trading', email: 'info@dotcomtrading.tech' };

const json = (statusCode, body) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  body: JSON.stringify(body)
});

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');

function sign(email, days) {
  const payload = b64url(JSON.stringify({ e: email, exp: Math.floor(Date.now() / 1000) + days * 86400 }));
  const sig = b64url(crypto.createHmac('sha256', process.env.JOURNAL_LINK_SECRET).update(payload).digest());
  return payload + '.' + sig;
}

function verify(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const want = b64url(crypto.createHmac('sha256', process.env.JOURNAL_LINK_SECRET).update(payload).digest());
  const a = Buffer.from(sig || ''), b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(fromB64url(payload));
    if (!data.e || !data.exp || data.exp * 1000 < Date.now()) return null;
    return data.e;
  } catch (e) { return null; }
}

const hasJournalPrice = (sub) =>
  (sub.items && sub.items.data || []).some((i) => i.price && i.price.id === process.env.JOURNAL_PRICE_ID);

// Find a customer with this email who has an active or trialing journal subscription.
async function findActive(stripe, email) {
  // Stripe's email filter is case-sensitive, so also try lowercase and a search
  const seen = new Set();
  const customers = [];
  for (const e of [...new Set([email, email.toLowerCase()])]) {
    const res = await stripe.customers.list({ email: e, limit: 10 });
    res.data.forEach((c) => { if (!seen.has(c.id)) { seen.add(c.id); customers.push(c); } });
  }
  if (!customers.length && stripe.customers.search) {
    try {
      const q = "email:'" + email.replace(/\\/g, '').replace(/'/g, "\\'") + "'";
      const res = await stripe.customers.search({ query: q, limit: 10 });
      res.data.forEach((c) => { if (!seen.has(c.id) && (c.email || '').toLowerCase() === email.toLowerCase()) { seen.add(c.id); customers.push(c); } });
    } catch (e) { /* search not available on every account */ }
  }
  for (const c of customers) {
    const subs = await stripe.subscriptions.list({ customer: c.id, status: 'all', limit: 20 });
    const sub = subs.data.find((s) => ACTIVE.includes(s.status) && hasJournalPrice(s));
    if (sub) return { customerId: c.id, email: c.email || email, status: sub.status };
  }
  return null;
}

async function sendLink(email, token, isWelcome) {
  if (!process.env.BREVO_API_KEY) return;
  const link = (process.env.URL || 'https://dotcomtrading.netlify.app') + '/journal?t=' + encodeURIComponent(token);
  const subject = isWelcome ? 'Your Stop Loss Journal is ready' : 'Your Stop Loss Journal sign-in link';
  const intro = isWelcome
    ? 'Welcome! Your free month has started. Tap the button to open your journal on any phone or computer.'
    : 'Here is your sign-in link. Tap the button to open your journal on this device.';
  const html = `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#f4f4f4;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f4f4f4;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;width:100%;background:#ffffff;">
<tr><td style="padding:28px 32px 8px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.7;color:#1a1a1a;">
<p style="margin:0 0 16px;">Hey there,</p>
<p style="margin:0 0 16px;">${intro}</p>
</td></tr>
<tr><td align="center" style="padding:8px 32px 20px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" style="background:#f61c68;border-radius:6px;">
<a href="${link}" style="display:inline-block;padding:14px 28px;font-family:Arial,Helvetica,sans-serif;font-size:17px;font-weight:bold;color:#ffffff;text-decoration:none;">Open my journal</a>
</td></tr></table></td></tr>
<tr><td style="padding:0 32px 24px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.7;color:#1a1a1a;">
<p style="margin:0 0 12px;">This link works for ${LINK_DAYS} days. Anytime you need a new one, go to the journal and tap "Email my link".</p>
<p style="margin:0 0 12px;">Your trades are saved privately on each device. Use Backup in the journal to move them to a new phone or computer.</p>
<p style="margin:0 0 16px;">Gabrielle</p>
<p style="margin:0;font-size:13px;color:#666666;">Education only, not financial advice. Trading involves risk and results vary.</p>
</td></tr></table></td></tr></table></body></html>`;
  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'api-key': process.env.BREVO_API_KEY },
      body: JSON.stringify({ sender: SENDER, to: [{ email }], subject, htmlContent: html, tags: ['stop-loss-journal'] })
    });
    if (!res.ok) console.error('journal email error', res.status, await res.text());
  } catch (err) {
    console.error('journal email failed', err);
  }
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });

  let body;
  try { body = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'Invalid JSON' }); }
  if (body.action === 'config') return json(200, { checkout: process.env.JOURNAL_CHECKOUT_URL || '' });

  if (!process.env.STRIPE_SECRET_KEY || !process.env.JOURNAL_PRICE_ID || !process.env.JOURNAL_LINK_SECRET) {
    console.error('journal-access: missing STRIPE_SECRET_KEY, JOURNAL_PRICE_ID or JOURNAL_LINK_SECRET');
    return json(500, { error: 'Not configured yet' });
  }
  const stripe = Stripe(process.env.STRIPE_SECRET_KEY);

  try {
    switch (body.action) {
      case 'checkout': {
        if (typeof body.session_id !== 'string' || !body.session_id.startsWith('cs_')) return json(400, { error: 'Bad session' });
        const s = await stripe.checkout.sessions.retrieve(body.session_id, { expand: ['subscription'] });
        const sub = s.subscription;
        const email = s.customer_details && s.customer_details.email;
        if (s.status !== 'complete' || s.mode !== 'subscription' || !sub || !email || !ACTIVE.includes(sub.status) || !hasJournalPrice(sub)) {
          return json(403, { error: 'No active journal subscription for this checkout' });
        }
        // Email the sign-in link once, right after checkout
        if (Date.now() / 1000 - s.created < 3600) await sendLink(email, sign(email, LINK_DAYS), true);
        return json(200, { token: sign(email, TOKEN_DAYS) });
      }

      case 'check': {
        const email = verify(body.token);
        if (!email) return json(403, { error: 'Sign-in expired' });
        const found = await findActive(stripe, email);
        if (!found) return json(403, { error: 'No active subscription' });
        return json(200, { token: sign(email, TOKEN_DAYS), status: found.status });
      }

      case 'login': {
        const email = typeof body.email === 'string' ? body.email.trim() : '';
        if (email.includes('@') && email.length < 200) {
          const found = await findActive(stripe, email);
          if (found) await sendLink(found.email, sign(found.email, LINK_DAYS), false);
        }
        // Same answer either way, so this can't be used to look up who is a member
        return json(200, { ok: true });
      }

      case 'portal': {
        const email = verify(body.token);
        if (!email) return json(403, { error: 'Sign-in expired' });
        const found = await findActive(stripe, email);
        if (!found) return json(403, { error: 'No active subscription' });
        const portal = await stripe.billingPortal.sessions.create({
          customer: found.customerId,
          return_url: (process.env.URL || 'https://dotcomtrading.netlify.app') + '/journal'
        });
        return json(200, { url: portal.url });
      }

      default:
        return json(400, { error: 'Unknown action' });
    }
  } catch (err) {
    console.error('journal-access error', err && err.message);
    // A checkout code Stripe doesn't recognise is "no access", not an outage
    if (err && err.type === 'StripeInvalidRequestError') return json(403, { error: 'Not found' });
    return json(502, { error: 'Could not reach billing right now' });
  }
};

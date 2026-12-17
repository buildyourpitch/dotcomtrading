// Stripe calls this after every completed checkout (checkout.session.completed).
// For the Auto Journal Kit it emails the buyer their kit. Other products are ignored.
const Stripe = require('stripe');

const KIT_PAYMENT_LINK = 'plink_1Um2m6GceFGn2FxBfs3w6795';
const KIT_TEMPLATE_ID = 0; // Brevo template "Auto Journal Kit purchase" (set once the template is created)
const KIT_PDF = 'https://dotcomtrading.netlify.app/auto-journal-kit-guide-99b1ed3c39.pdf';

exports.handler = async (event) => {
  const { STRIPE_WEBHOOK_SECRET, BREVO_API_KEY } = process.env;
  if (!STRIPE_WEBHOOK_SECRET || !BREVO_API_KEY) {
    console.error('Missing STRIPE_WEBHOOK_SECRET or BREVO_API_KEY env vars');
    return { statusCode: 500, body: 'Server not configured' };
  }

  // Only trust messages Stripe signed
  let stripeEvent;
  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64') : event.body;
    stripeEvent = Stripe.webhooks.constructEvent(raw, event.headers['stripe-signature'], STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Webhook signature check failed:', err.message);
    return { statusCode: 400, body: 'Bad signature' };
  }

  const session = stripeEvent.data.object;
  const isKit = stripeEvent.type === 'checkout.session.completed' && session.payment_link === KIT_PAYMENT_LINK;
  // "no_payment_required" = a 100% off code, which is how we run test purchases
  const isPaid = ['paid', 'no_payment_required'].includes(session.payment_status);
  if (!isKit || !isPaid) return { statusCode: 200, body: 'Ignored' };

  const email = session.customer_details && session.customer_details.email;
  if (!email) {
    console.error('Kit purchase without an email:', session.id);
    return { statusCode: 200, body: 'No email' };
  }

  // A failure returns 500 so Stripe tries again later and the buyer still gets the email
  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'api-key': BREVO_API_KEY },
      body: JSON.stringify({
        templateId: KIT_TEMPLATE_ID,
        to: [{ email }],
        attachment: [{ url: KIT_PDF, name: 'Auto Journal Kit - Setup Guide.pdf' }]
      })
    });
    if (!res.ok) throw new Error(`Brevo ${res.status}: ${await res.text()}`);
  } catch (err) {
    console.error('Kit email failed for', session.id, err.message);
    return { statusCode: 500, body: 'Email failed' };
  }
  return { statusCode: 200, body: 'Kit email sent' };
};

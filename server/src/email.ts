import nodemailer from 'nodemailer';
import { config } from './config.js';

export type EnquiryPayload = {
  kind: string;
  name?: string;
  email?: string;
  phone?: string;
  occasion?: string;
  preferredDate?: string;
  checkIn?: string;
  checkOut?: string;
  guests?: string | number;
  message?: string;
  property?: string;
};

const escapeHtml = (value: unknown) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#039;');

export async function sendEnquiry(payload: EnquiryPayload) {
  if (!config.smtpUser || !config.smtpPass) {
    throw new Error('Gmail SMTP is not configured');
  }

  const transporter = nodemailer.createTransport({
    host: config.smtpHost,
    port: config.smtpPort,
    secure: config.smtpPort === 465,
    auth: { user: config.smtpUser, pass: config.smtpPass },
  });

  const labels: Array<[string, unknown]> = [
    ['Query type', payload.kind],
    ['Name', payload.name],
    ['Email', payload.email],
    ['Phone', payload.phone],
    ['Occasion', payload.occasion],
    ['Preferred date', payload.preferredDate],
    ['Check-in', payload.checkIn],
    ['Check-out', payload.checkOut],
    ['Guests', payload.guests],
    ['Property', payload.property],
    ['Message', payload.message],
  ];
  const filled = labels.filter(([, value]) => value !== undefined && value !== null && String(value).trim());

  const text = [
    'NEW MODARO WEBSITE QUERY',
    '',
    ...filled.map(([label, value]) => `${label}: ${value}`),
    '',
    `Submitted: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`,
  ].join('\n');

  const rows = filled.map(([label, value]) => `
    <tr>
      <td style="padding:10px 12px;border-bottom:1px solid #eee;vertical-align:top;color:#183b32;font-weight:700;width:140px">${escapeHtml(label)}</td>
      <td style="padding:10px 12px;border-bottom:1px solid #eee;white-space:pre-wrap">${escapeHtml(value)}</td>
    </tr>`).join('');

  const html = `
    <div style="background:#f4f0e6;padding:32px;font-family:Arial,sans-serif;color:#202720">
      <div style="max-width:620px;margin:auto;background:#fff;padding:28px;border-top:4px solid #d6b46a">
        <h1 style="margin:0 0 6px;font-family:Georgia,serif;color:#183b32">New website enquiry</h1>
        <p style="margin:0 0 22px;color:#777">MODARO — The Luxury Stay</p>
        <table style="width:100%;border-collapse:collapse;font-size:15px">${rows}</table>
        <p style="margin:22px 0 0;font-size:12px;color:#777">Submitted: ${escapeHtml(new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }))}</p>
      </div>
    </div>`;

  await transporter.sendMail({
    from: `"MODARO Website" <${config.smtpUser}>`,
    to: config.enquiryEmail,
    replyTo: payload.email ? String(payload.email) : undefined,
    subject: `New ${payload.kind} enquiry — MODARO`,
    text,
    html,
  });
}

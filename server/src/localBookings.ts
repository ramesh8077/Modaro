import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { z } from 'zod';
import { ApiError, config, fail } from './config.js';
import { createStandaloneOrder, verifyRazorpaySignature } from './payments.js';
import { localDate, nightsBetween } from './pricing.js';
import { equal, guestToken, hash, readQuote, signQuote } from './security.js';
import type { guestSchema, holdSchema, Search } from './validation.js';

export const VILLA_PROPERTY_ID = '640000000000000000000001';
export const VILLA_UNIT_ID = '640000000000000000000002';
const NIGHTLY_RATE_PAISE = 1_700_000; // ₹17,000 per night

const POLICIES = {
  checkInTime: '14:00',
  checkOutTime: '11:00',
  houseRules: [
    'Whole-villa overnight stays only.',
    'Respect quiet hours outdoors late at night.',
    'Celebration enquiries are reviewed separately.',
  ],
  cancellationSummary: 'Free cancellation up to 7 days before check-in.',
  freeCancellationDays: 7,
  lateRefundBasisPoints: 0,
  version: 'v1',
};

const PROPERTY = {
  _id: VILLA_PROPERTY_ID,
  name: 'Villa Modaro',
  slug: 'villa-modaro',
  description: 'Three-bedroom luxury villa with plunge pool, landscaped gardens, live bar, and pickleball court.',
  location: 'MODARO, Simla Bypass Road, Herbertpur, Vikasnagar, Dehradun, Uttarakhand 248142',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  amenities: ['Plunge Pool', 'Landscaped Gardens', 'Pickleball Court', 'Live Bar', 'Bonfire Lawn'],
  photos: [],
  policies: POLICIES,
  status: 'PUBLISHED',
  verified: true,
  isDemo: false,
};

const UNIT = {
  _id: VILLA_UNIT_ID,
  propertyId: VILLA_PROPERTY_ID,
  name: 'Whole Villa — 3 Bedrooms',
  maxGuests: 9,
  maxAdults: 6,
  maxChildren: 3,
  enabled: true,
};

type LocalBooking = {
  _id: string;
  reference: string;
  unitId: string;
  propertyId: string;
  checkIn: string;
  checkOut: string;
  dates: string[];
  adults: number;
  children: number;
  status: 'HOLD' | 'PENDING_PAYMENT' | 'CONFIRMED' | 'EXPIRED' | 'CANCELLED';
  expiresAt: string;
  quote: any;
  policy: typeof POLICIES;
  propertySnapshot: {
    name: string;
    location: string;
    timezone: string;
    unitName: string;
    isDemo: boolean;
  };
  guest?: { name: string; email: string; phone: string; requests: string };
  acceptedAt?: string;
  tokenHash: string;
  idempotencyKey: string;
  requestHash: string;
  paymentStatus: string;
  orderId?: string;
  paymentId?: string;
  confirmedAt?: string;
};

const STORE_FILE = resolve(config.dataDir, 'local-bookings.json');

function readStore(): LocalBooking[] {
  try {
    if (!existsSync(STORE_FILE)) return [];
    const parsed = JSON.parse(readFileSync(STORE_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeStore(rows: LocalBooking[]) {
  mkdirSync(config.dataDir, { recursive: true });
  writeFileSync(STORE_FILE, JSON.stringify(rows, null, 2), 'utf8');
}

function reclaimExpired(rows: LocalBooking[], nowMs = Date.now()): boolean {
  let changed = false;
  for (const row of rows) {
    if ((row.status === 'HOLD' || row.status === 'PENDING_PAYMENT') && Date.parse(row.expiresAt) <= nowMs) {
      row.status = 'EXPIRED';
      changed = true;
    }
  }
  return changed;
}

function hasDateConflict(rows: LocalBooking[], unitId: string, dates: string[], excludeId?: string) {
  const dateSet = new Set(dates);
  return rows.some((row) => {
    if (row._id === excludeId || row.unitId !== unitId) return false;
    if (row.status === 'CONFIRMED') return row.dates.some((d) => dateSet.has(d));
    if ((row.status === 'HOLD' || row.status === 'PENDING_PAYMENT') && Date.parse(row.expiresAt) > Date.now()) {
      return row.dates.some((d) => dateSet.has(d));
    }
    return false;
  });
}

function buildQuote(input: Search & { unitId: string }) {
  if (input.checkIn < localDate(PROPERTY.timezone)) {
    fail(422, 'PAST_DATE', 'Check-in cannot be in the past.');
  }
  if (input.adults > UNIT.maxAdults || input.children > UNIT.maxChildren || input.adults + input.children > UNIT.maxGuests) {
    fail(422, 'GUEST_LIMIT', `Villa Modaro accommodates up to ${UNIT.maxGuests} guests (${UNIT.maxAdults} adults, ${UNIT.maxChildren} children).`);
  }
  const dates = nightsBetween(input.checkIn, input.checkOut);
  const nightly = dates.map((date) => ({ date, amount: NIGHTLY_RATE_PAISE }));
  const subtotal = nightly.reduce((sum, item) => sum + item.amount, 0);
  const quote = {
    nightly,
    nights: dates.length,
    subtotal,
    fees: [],
    taxes: [],
    total: subtotal,
    currency: PROPERTY.currency,
    isDemo: false,
  };
  const canonicalInput = {
    propertyId: input.propertyId || VILLA_PROPERTY_ID,
    unitId: input.unitId,
    checkIn: input.checkIn,
    checkOut: input.checkOut,
    adults: input.adults,
    children: input.children,
  };
  const digest = hash(JSON.stringify({ input: canonicalInput, quote, policies: POLICIES }));
  const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
  return {
    dates,
    digest,
    quote: {
      ...quote,
      expiresAt,
      token: signQuote({ digest, expiresAt, input }),
    },
  };
}

function toView(row: LocalBooking) {
  const { tokenHash: _t, idempotencyKey: _i, requestHash: _r, ...rest } = row;
  return rest;
}

export function localProperties() {
  return { properties: [PROPERTY] };
}

export function localAvailability(input: Search) {
  if (input.propertyId && input.propertyId !== VILLA_PROPERTY_ID) {
    return { results: [], checkedAt: new Date().toISOString() };
  }
  if (input.unitId && input.unitId !== VILLA_UNIT_ID) {
    return { results: [], checkedAt: new Date().toISOString() };
  }
  const rows = readStore();
  if (reclaimExpired(rows)) writeStore(rows);

  try {
    const priced = buildQuote({ ...input, unitId: VILLA_UNIT_ID });
    const conflict = hasDateConflict(rows, VILLA_UNIT_ID, priced.dates);
    return {
      results: [{
        property: PROPERTY,
        unit: UNIT,
        available: !conflict,
        quote: priced.quote,
        reason: conflict ? 'These dates are already reserved. Please choose different dates.' : undefined,
      }],
      checkedAt: new Date().toISOString(),
    };
  } catch (error: any) {
    if (!error.status || error.status >= 500) throw error;
    return {
      results: [{
        property: PROPERTY,
        unit: UNIT,
        available: false,
        reason: error.message,
      }],
      checkedAt: new Date().toISOString(),
    };
  }
}

export function localCreateHold(input: z.infer<typeof holdSchema>, key: string) {
  if (input.unitId !== VILLA_UNIT_ID) fail(404, 'UNIT_UNAVAILABLE', 'This accommodation is not bookable.');
  const { quoteToken, ...criteria } = input;
  const requestHash = hash(JSON.stringify(criteria));
  const token = guestToken(key);
  const rows = readStore();
  reclaimExpired(rows);

  const existing = rows.find((row) => row.idempotencyKey === key);
  if (existing) {
    if (existing.requestHash !== requestHash) fail(409, 'IDEMPOTENCY_MISMATCH', 'Use a new request key for a different stay.');
    writeStore(rows);
    return { reservation: toView(existing), token };
  }

  const signed = readQuote(quoteToken);
  const priced = buildQuote(criteria);
  if (signed.digest !== priced.digest || Date.parse(signed.expiresAt) <= Date.now()) {
    throw new ApiError(409, 'QUOTE_CHANGED', 'Please review this refreshed quote before booking.', { quote: priced.quote });
  }
  if (hasDateConflict(rows, VILLA_UNIT_ID, priced.dates)) {
    fail(409, 'DATES_UNAVAILABLE', 'These dates have just been reserved. Please search again.');
  }

  const booking: LocalBooking = {
    _id: randomBytes(12).toString('hex'),
    reference: 'VM-' + randomBytes(5).toString('hex').toUpperCase(),
    unitId: VILLA_UNIT_ID,
    propertyId: VILLA_PROPERTY_ID,
    checkIn: input.checkIn,
    checkOut: input.checkOut,
    dates: priced.dates,
    adults: input.adults,
    children: input.children,
    status: 'HOLD',
    expiresAt: new Date(Date.now() + config.holdMs).toISOString(),
    quote: priced.quote,
    policy: POLICIES,
    propertySnapshot: {
      name: PROPERTY.name,
      location: PROPERTY.location,
      timezone: PROPERTY.timezone,
      unitName: UNIT.name,
      isDemo: false,
    },
    tokenHash: hash(token),
    idempotencyKey: key,
    requestHash,
    paymentStatus: 'UNPAID',
  };
  rows.push(booking);
  writeStore(rows);
  return { reservation: toView(booking), token };
}

function getAuthorized(id: string, token: string, rows: LocalBooking[]) {
  const row = rows.find((entry) => entry._id === id);
  if (!row || !token || !equal(row.tokenHash, hash(token))) {
    fail(404, 'NOT_FOUND', 'Booking not found or access link is invalid.');
  }
  return row;
}

export function localGetBooking(id: string, token: string) {
  const rows = readStore();
  if (reclaimExpired(rows)) writeStore(rows);
  return toView(getAuthorized(id, token, rows));
}

export function localSaveGuest(id: string, token: string, guest: z.infer<typeof guestSchema>) {
  const rows = readStore();
  reclaimExpired(rows);
  const booking = getAuthorized(id, token, rows);
  if (!['HOLD', 'PENDING_PAYMENT'].includes(booking.status) || Date.parse(booking.expiresAt) <= Date.now()) {
    writeStore(rows);
    fail(409, 'HOLD_EXPIRED', 'Your hold has expired. Please check availability again.');
  }
  booking.guest = {
    name: guest.name,
    email: guest.email,
    phone: guest.phone,
    requests: guest.requests,
  };
  booking.acceptedAt = new Date().toISOString();
  writeStore(rows);
  return toView(booking);
}

export async function localCreateOrder(id: string, token: string) {
  const rows = readStore();
  reclaimExpired(rows);
  const booking = getAuthorized(id, token, rows);
  if (!['HOLD', 'PENDING_PAYMENT'].includes(booking.status) || Date.parse(booking.expiresAt) <= Date.now()) {
    writeStore(rows);
    fail(409, 'HOLD_EXPIRED', 'Your hold expired. Please check availability again.');
  }
  if (!booking.guest || !booking.acceptedAt) {
    fail(422, 'GUEST_REQUIRED', 'Complete guest details and accept the policies first.');
  }
  if (!booking.orderId) {
    const order = await createStandaloneOrder({
      amount: booking.quote.total,
      currency: booking.quote.currency,
      receipt: booking.reference,
    });
    booking.orderId = order.order_id;
    booking.status = 'PENDING_PAYMENT';
    writeStore(rows);
  }
  return {
    orderId: booking.orderId,
    amount: booking.quote.total,
    currency: booking.quote.currency,
    mode: 'RAZORPAY_TEST',
    keyId: config.razorKey,
  };
}

export function localVerifyPayment(
  id: string,
  token: string,
  input: { paymentId?: unknown; orderId?: unknown; signature?: unknown },
) {
  const rows = readStore();
  reclaimExpired(rows);
  const booking = getAuthorized(id, token, rows);
  const paymentId = typeof input.paymentId === 'string' ? input.paymentId.trim() : '';
  const orderId = typeof input.orderId === 'string' ? input.orderId.trim() : '';
  const sig = typeof input.signature === 'string' ? input.signature.trim() : '';
  if (!paymentId || !orderId || !sig) {
    fail(400, 'MISSING_FIELDS', 'paymentId, orderId, and signature are required.');
  }
  if (!booking.orderId || booking.orderId !== orderId || !verifyRazorpaySignature(booking.orderId, paymentId, sig)) {
    fail(400, 'SIGNATURE_INVALID', 'Payment signature verification failed.');
  }
  if (booking.status !== 'CONFIRMED') {
    if (hasDateConflict(rows, booking.unitId, booking.dates, booking._id)) {
      fail(409, 'DATES_UNAVAILABLE', 'These dates were reserved by another guest.');
    }
    booking.status = 'CONFIRMED';
    booking.paymentStatus = 'CAPTURED';
    booking.paymentId = paymentId;
    booking.confirmedAt = new Date().toISOString();
    writeStore(rows);
  }
  return toView(booking);
}

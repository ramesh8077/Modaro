import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, LoaderCircle, MapPin, Users, ShieldCheck, CheckCircle2 } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { bookingApi } from "../services/bookingApi";
import { submitEnquiry } from "../services/enquiryService";
import { openRazorpayCheckout } from "../lib/razorpay";

const dateValue = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const tomorrow = () => { const d = new Date(); d.setDate(d.getDate() + 1); return dateValue(d); };
const nextDay = (date) => { const d = new Date(`${date}T00:00:00`); d.setDate(d.getDate() + 1); return dateValue(d); };
const money = (amount, currency = "INR") => new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 0 }).format(amount / 100);
const isObjectId = (value) => /^[a-f\d]{24}$/i.test(String(value || ""));

export default function BookingSearch({ embedded = false }) {
  const [params, setParams] = useSearchParams();
  const [properties, setProperties] = useState([]);
  const initialCheckIn = params.get("checkIn") || tomorrow();
  const initialCheckOut = params.get("checkOut") && params.get("checkOut") > initialCheckIn
    ? params.get("checkOut")
    : nextDay(initialCheckIn);

  const [form, setForm] = useState({
    propertyId: isObjectId(params.get("propertyId")) ? params.get("propertyId") : "",
    checkIn: initialCheckIn,
    checkOut: initialCheckOut,
    adults: params.get("adults") || "2",
    children: params.get("children") || "0",
  });
  const [results, setResults] = useState(null);
  const [booking, setBooking] = useState(null);
  const [phase, setPhase] = useState("search");
  const [guest, setGuest] = useState({
    name: params.get("name") || "",
    email: params.get("email") || "",
    phone: params.get("phone") || "",
    requests: "",
    acceptedPolicies: false,
  });
  const [stayEnquiry, setStayEnquiry] = useState({ name: "", email: "", phone: "", message: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [enquirySent, setEnquirySent] = useState(false);
  const autoChecked = useRef(false);

  const nights = useMemo(() => {
    const n = (Date.parse(form.checkOut) - Date.parse(form.checkIn)) / 86400000;
    return Number.isInteger(n) && n > 0 ? n : 0;
  }, [form.checkIn, form.checkOut]);

  useEffect(() => {
    bookingApi.properties()
      .then((body) => {
        const list = body.properties || [];
        setProperties(list);
        if (list.length) {
          setForm((current) => ({ ...current, propertyId: current.propertyId || list[0]._id }));
        }
      })
      .catch(() => { /* Availability search still works without preloaded properties. */ });
  }, []);

  const change = (key, value) => setForm((current) => ({
    ...current,
    [key]: value,
    ...(key === "checkIn" && current.checkOut <= value ? { checkOut: nextDay(value) } : {}),
  }));

  const runAvailabilityCheck = useCallback(async (criteria) => {
    setError("");
    setEnquirySent(false);
    const n = (Date.parse(criteria.checkOut) - Date.parse(criteria.checkIn)) / 86400000;
    if (!Number.isInteger(n) || n <= 0) {
      setError("Choose a checkout date after check-in.");
      return;
    }
    setBusy(true);
    try {
      const query = {
        ...(isObjectId(criteria.propertyId) ? { propertyId: criteria.propertyId } : {}),
        checkIn: criteria.checkIn,
        checkOut: criteria.checkOut,
        adults: String(criteria.adults),
        children: String(criteria.children),
      };
      setParams(query);
      const data = await bookingApi.availability(query);
      setResults(data);
      setPhase("results");
    } catch (e) {
      setError(e.message || "Could not check availability right now.");
    } finally {
      setBusy(false);
    }
  }, [setParams]);

  useEffect(() => {
    if (autoChecked.current) return;
    if (params.get("autoCheck") === "1" && params.get("checkIn") && params.get("checkOut")) {
      autoChecked.current = true;
      runAvailabilityCheck(form);
    }
  }, [params, form, runAvailabilityCheck]);

  const search = async (event) => {
    event.preventDefault();
    await runAvailabilityCheck(form);
  };

  const reserve = async (item) => {
    if (!item.available) return;
    setBusy(true);
    setError("");
    try {
      const hold = await bookingApi.hold({
        ...(isObjectId(form.propertyId) ? { propertyId: form.propertyId } : {}),
        unitId: item.unit._id,
        quoteToken: item.quote.token,
        checkIn: form.checkIn,
        checkOut: form.checkOut,
        adults: Number(form.adults),
        children: Number(form.children),
      });
      setBooking(hold);
      setPhase("checkout");
    } catch (e) {
      if (e.code === "DATES_UNAVAILABLE" || e.code === "QUOTE_CHANGED") {
        try {
          const refreshed = await bookingApi.availability({
            ...(isObjectId(form.propertyId) ? { propertyId: form.propertyId } : {}),
            checkIn: form.checkIn,
            checkOut: form.checkOut,
            adults: String(form.adults),
            children: String(form.children),
          });
          setResults(refreshed);
          setPhase("results");
        } catch { /* Keep the original booking conflict visible. */ }
      }
      setError(e.message || "Could not hold these dates.");
    } finally {
      setBusy(false);
    }
  };

  const submitGuest = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await bookingApi.guest(booking.reservation._id, booking.token, guest);
      const order = await bookingApi.order(booking.reservation._id, booking.token);
      if (order.mode === "DEVELOPMENT_SIMULATOR") {
        const done = await bookingApi.simulate(booking.reservation._id, booking.token, "success");
        setBooking({ ...booking, reservation: done.reservation });
        setPhase("confirmation");
      } else {
        const outcome = await openRazorpayCheckout({
          keyId: order.keyId,
          orderId: order.orderId,
          amount: order.amount,
          currency: order.currency,
          description: `Villa Modaro Stay (${form.checkIn} to ${form.checkOut})`,
          prefill: { name: guest.name, email: guest.email, contact: guest.phone },
          notes: {
            reference: booking.reservation.reference,
            checkIn: form.checkIn,
            checkOut: form.checkOut,
          },
        });
        if (outcome.status === "dismissed") {
          setError("Payment cancelled. Your hold is still active if you would like to try again.");
          return;
        }
        const verified = await bookingApi.verifyPayment(booking.reservation._id, booking.token, {
          paymentId: outcome.response.razorpay_payment_id,
          orderId: outcome.response.razorpay_order_id,
          signature: outcome.response.razorpay_signature,
        });
        setBooking({ ...booking, reservation: verified.reservation });
        setPhase("confirmation");
        submitEnquiry({
          kind: "booking",
          name: guest.name,
          email: guest.email,
          phone: guest.phone,
          checkIn: form.checkIn,
          checkOut: form.checkOut,
          guests: Number(form.adults) + Number(form.children),
          property: `Villa Modaro — ${booking.reservation.reference}`,
          message: `Confirmed via Razorpay (${outcome.response.razorpay_payment_id}). ${guest.requests || ""}`.trim(),
        }).catch(() => { /* Non-blocking email notification. */ });
      }
    } catch (e) {
      setError(e.message || "Payment could not be completed.");
    } finally {
      setBusy(false);
    }
  };

  const submitStayEnquiry = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setEnquirySent(false);
    if (!stayEnquiry.name.trim()) { setBusy(false); return setError("Please enter your name."); }
    if (!/^\S+@\S+\.\S+$/.test(stayEnquiry.email)) { setBusy(false); return setError("Please enter a valid email address."); }
    try {
      await submitEnquiry({
        kind: "booking",
        name: stayEnquiry.name,
        email: stayEnquiry.email,
        phone: stayEnquiry.phone,
        checkIn: form.checkIn,
        checkOut: form.checkOut,
        guests: Number(form.adults) + Number(form.children),
        property: "Villa Modaro — Whole-villa stay",
        message: stayEnquiry.message,
      });
      setEnquirySent(true);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const reset = () => {
    setResults(null);
    setBooking(null);
    setPhase("search");
    setError("");
    setEnquirySent(false);
  };

  const card = (
    <section id="booking" className={embedded ? "relative z-10 -mt-10 mx-0 bg-ivory px-6 pb-8 pt-5 lg:-mt-16 lg:px-12 lg:pb-12 lg:pt-8" : "relative z-10 mx-auto -mt-16 max-w-[1440px] px-6 pb-20 lg:-mt-20 lg:px-12 lg:pb-28"}>
      <div
        style={embedded ? { maxWidth: "none" } : undefined}
        className={`relative overflow-hidden rounded-none border border-[#a8844e] border-t-[3px] border-t-[#c8a463] p-6 shadow-[0_30px_80px_rgba(15,24,20,0.32)] sm:p-8 lg:p-9 ${phase === "search" ? "bg-[#17241f] text-[#fbf7ed]" : "bg-white text-charcoal"} ${embedded ? "mx-auto w-full" : ""}`}
      >
        {phase !== "search" && phase !== "enquiry" && (
          <button type="button" onClick={reset} className="mb-6 inline-flex min-h-11 items-center gap-2 border border-charcoal/15 px-4 text-sm text-charcoal transition hover:border-brass hover:bg-brass">
            <ChevronLeft size={16} /> New search
          </button>
        )}

        {phase === "search" && (
          <>
            <div className="mb-7 flex flex-wrap items-end justify-between gap-4 border-b border-white/15 pb-5">
              <div>
                <p className="flex items-center gap-2 text-[11px] font-semibold tracking-[0.28em] text-[#dfbd7e]">
                  <span className="h-px w-7 bg-[#c8a463]" /> PLAN YOUR STAY
                </p>
                <h2 className="mt-2 font-display text-4xl tracking-[-0.025em] text-[#fffdf7] sm:text-[2.75rem]">Find Your Dates</h2>
              </div>
              <div className="hidden items-center gap-3 rounded-full border border-[#c8a463]/50 bg-white/[0.06] px-4 py-2 text-xs font-medium text-[#eee4d2] sm:flex">
                <ShieldCheck className="text-[#dfbd7e]" size={17} aria-hidden /> Live availability &amp; Razorpay checkout
              </div>
            </div>
            <form onSubmit={search} className="grid gap-x-4 gap-y-5 md:grid-cols-2 lg:grid-cols-[1.45fr_1fr_1fr_.62fr_.62fr_auto] lg:items-end">
              <label className="grid gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#e4ddcf]">
                Property
                <select value={form.propertyId} onChange={(e) => change("propertyId", e.target.value)} className="field !min-h-[54px] !border-[#d7cfbf] !bg-[#fffefa] !px-4 !text-[#202720] shadow-[0_3px_8px_rgba(0,0,0,0.16)] transition hover:!border-[#d2ae6c] focus:!border-[#d2ae6c] focus:!outline-none focus:!ring-2 focus:!ring-[#d2ae6c]/35">
                  {properties.length ? properties.map((p) => <option key={p._id} value={p._id}>{p.name}</option>) : <option value="">Villa Modaro</option>}
                </select>
              </label>
              <label className="grid gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#e4ddcf]">
                Check-in
                <input className="field !min-h-[54px] !border-[#d7cfbf] !bg-[#fffefa] !px-4 !text-[#202720] shadow-[0_3px_8px_rgba(0,0,0,0.16)] transition hover:!border-[#d2ae6c] focus:!border-[#d2ae6c] focus:!outline-none focus:!ring-2 focus:!ring-[#d2ae6c]/35" type="date" min={tomorrow()} value={form.checkIn} onChange={(e) => change("checkIn", e.target.value)} required />
              </label>
              <label className="grid gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#e4ddcf]">
                Check-out
                <input className="field !min-h-[54px] !border-[#d7cfbf] !bg-[#fffefa] !px-4 !text-[#202720] shadow-[0_3px_8px_rgba(0,0,0,0.16)] transition hover:!border-[#d2ae6c] focus:!border-[#d2ae6c] focus:!outline-none focus:!ring-2 focus:!ring-[#d2ae6c]/35" type="date" min={nextDay(form.checkIn)} value={form.checkOut} onChange={(e) => change("checkOut", e.target.value)} required />
              </label>
              <label className="grid gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#e4ddcf]">
                Adults (max 6)
                <input className="field !min-h-[54px] !border-[#d7cfbf] !bg-[#fffefa] !px-4 !text-[#202720] shadow-[0_3px_8px_rgba(0,0,0,0.16)] transition hover:!border-[#d2ae6c] focus:!border-[#d2ae6c] focus:!outline-none focus:!ring-2 focus:!ring-[#d2ae6c]/35" type="number" min="1" max="6" value={form.adults} onChange={(e) => change("adults", e.target.value)} required />
              </label>
              <label className="grid gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#e4ddcf]">
                Children (max 3)
                <input className="field !min-h-[54px] !border-[#d7cfbf] !bg-[#fffefa] !px-4 !text-[#202720] shadow-[0_3px_8px_rgba(0,0,0,0.16)] transition hover:!border-[#d2ae6c] focus:!border-[#d2ae6c] focus:!outline-none focus:!ring-2 focus:!ring-[#d2ae6c]/35" type="number" min="0" max="3" value={form.children} onChange={(e) => change("children", e.target.value)} required />
              </label>
              <button className="btn h-[54px] !min-h-[54px] justify-center bg-[#d2ae6c] px-6 font-semibold text-[#17241f] shadow-[0_8px_20px_rgba(0,0,0,0.24)] transition hover:bg-[#f0d9aa] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white md:col-span-2 lg:col-span-1" disabled={busy}>
                {busy ? <LoaderCircle className="animate-spin" size={18} /> : "Check Availability"}
              </button>
            </form>
          </>
        )}

        {phase === "results" && (
          <>
            <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="text-xs tracking-[0.25em] text-brass">AVAILABILITY CHECKED</p>
                <h2 className="mt-2 font-display text-4xl">Choose your stay.</h2>
                <p className="mt-2 text-sm text-olive">{form.checkIn} → {form.checkOut} · {nights} {nights === 1 ? "night" : "nights"} · {Number(form.adults) + Number(form.children)} guests</p>
              </div>
              <button type="button" onClick={() => setPhase("search")} className="btn border border-charcoal/20 px-4 text-sm">
                Change dates
              </button>
            </div>
            <div className="grid gap-4">
              {results?.results?.map((item) => (
                <article key={item.unit._id} className="grid gap-5 border-t border-charcoal/15 py-6 lg:grid-cols-[1.2fr_1fr_auto] lg:items-center">
                  <div>
                    <div className="flex flex-wrap items-center gap-3">
                      <p className="text-xs uppercase tracking-[0.2em] text-brass">{item.property?.name || "Villa Modaro"}</p>
                      <span className={`px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.14em] ${item.available ? "bg-emerald-100 text-emerald-900" : "bg-red-100 text-red-900"}`}>
                        {item.available ? "Available" : "Unavailable"}
                      </span>
                    </div>
                    <h3 className="mt-2 font-display text-3xl">{item.unit.name}</h3>
                    <p className="mt-2 flex items-center gap-2 text-sm text-olive"><MapPin size={15} />{item.property?.location}</p>
                  </div>
                  <div className="text-sm">
                    <p className="flex items-center gap-2"><Users size={15} /> {item.unit.maxAdults ?? 6} adults + {item.unit.maxChildren ?? 3} children</p>
                    {item.available ? (
                      <>
                        <p className="mt-2 text-base">
                          {item.quote.nights} {item.quote.nights === 1 ? "night" : "nights"} · <strong className="text-lg">{money(item.quote.total, item.quote.currency)}</strong>
                        </p>
                        <p className="mt-1 text-xs text-olive">Plunge pool · Pickleball · Live bar · Bonfire lawn</p>
                      </>
                    ) : (
                      <p className="mt-2 text-red-800">{item.reason || "Unavailable for these dates."}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-3">
                    {item.available ? (
                      <button type="button" disabled={busy} onClick={() => reserve(item)} className="btn bg-brass px-7 text-charcoal hover:bg-forest hover:text-ivory disabled:cursor-not-allowed disabled:opacity-40">
                        {busy ? <LoaderCircle className="animate-spin" size={18} /> : "Book Now"}
                      </button>
                    ) : (
                      <button type="button" onClick={() => { setError(""); setPhase("enquiry"); }} className="btn border border-charcoal/20 px-5 text-sm">
                        Send Enquiry Instead
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </div>
            {!results?.results?.length && (
              <div className="py-8 text-center">
                <p>No villa availability was returned for these dates.</p>
                <button type="button" onClick={() => setPhase("enquiry")} className="btn mt-4">Send Stay Enquiry</button>
              </div>
            )}
          </>
        )}

        {phase === "checkout" && booking && (
          <>
            <p className="text-xs tracking-[0.25em] text-brass">VILLA AVAILABLE · HOLD RESERVED</p>
            <h2 className="mt-2 font-display text-4xl">Complete your booking.</h2>
            <div className="mt-4 flex flex-wrap gap-x-8 gap-y-2 border-y border-charcoal/10 py-3 text-sm text-olive">
              <span>Villa: <strong className="text-charcoal">{booking.reservation.propertySnapshot?.name} — {booking.reservation.propertySnapshot?.unitName}</strong></span>
              <span>Dates: <strong className="text-charcoal">{booking.reservation.checkIn} → {booking.reservation.checkOut}</strong></span>
              <span>Total: <strong className="text-charcoal">{money(booking.reservation.quote.total, booking.reservation.quote.currency)}</strong></span>
              <span>Reference: <strong className="text-charcoal">{booking.reservation.reference}</strong></span>
              <span>Held until {new Date(booking.reservation.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
            </div>
            <form onSubmit={submitGuest} className="mt-8 grid gap-4 lg:grid-cols-2">
              <label className="grid gap-2 text-sm">Full name<input className="field" value={guest.name} onChange={(e) => setGuest({ ...guest, name: e.target.value })} required /></label>
              <label className="grid gap-2 text-sm">Email<input className="field" type="email" value={guest.email} onChange={(e) => setGuest({ ...guest, email: e.target.value })} required /></label>
              <label className="grid gap-2 text-sm">Phone<input className="field" type="tel" value={guest.phone} onChange={(e) => setGuest({ ...guest, phone: e.target.value })} placeholder="+91 98765 43210" required /></label>
              <label className="grid gap-2 text-sm">Special requests<input className="field" value={guest.requests} onChange={(e) => setGuest({ ...guest, requests: e.target.value })} /></label>
              <label className="flex items-start gap-3 text-sm lg:col-span-2">
                <input type="checkbox" checked={guest.acceptedPolicies} onChange={(e) => setGuest({ ...guest, acceptedPolicies: e.target.checked })} required />
                I accept the Villa Modaro booking &amp; cancellation policies.
              </label>
              <div className="flex flex-wrap items-center gap-4 lg:col-span-2">
                <button className="btn w-fit bg-forest text-ivory hover:bg-charcoal" disabled={busy}>
                  {busy ? <><LoaderCircle className="mr-2 animate-spin" size={18} /> Processing Razorpay...</> : `Book Now & Pay ${money(booking.reservation.quote.total, booking.reservation.quote.currency)} via Razorpay`}
                </button>
                <span className="text-xs text-olive">Secured by Razorpay Standard Checkout</span>
              </div>
            </form>
          </>
        )}

        {phase === "confirmation" && booking && (
          <div className="py-8 text-center">
            <CheckCircle2 className="mx-auto text-emerald-700" size={44} aria-hidden />
            <p className="mt-4 text-xs tracking-[0.25em] text-brass">
              {booking.reservation.propertySnapshot?.isDemo ? "DEVELOPMENT PAYMENT CONFIRMED" : "BOOKING CONFIRMED · RAZORPAY VERIFIED"}
            </p>
            <h2 className="mt-2 font-display text-5xl">Your stay is booked.</h2>
            <p className="mx-auto mt-4 max-w-xl text-olive">
              Reference <strong>{booking.reservation.reference}</strong> for {booking.reservation.checkIn} → {booking.reservation.checkOut} ({money(booking.reservation.quote.total, booking.reservation.quote.currency)}).
              {booking.reservation.paymentId ? ` Razorpay Payment ID: ${booking.reservation.paymentId}.` : ""}
            </p>
          </div>
        )}

        {phase === "enquiry" && (
          <div className="-m-6 overflow-hidden bg-charcoal text-ivory sm:-m-8 lg:-m-9">
            <div className="grid lg:grid-cols-[.75fr_1.25fr]">
              <div className="border-b border-ivory/10 px-6 py-10 sm:px-8 lg:border-b-0 lg:border-r lg:px-10 lg:py-12">
                <p className="flex items-center gap-3 text-[11px] font-medium uppercase tracking-[0.28em] text-brass"><span className="h-px w-8 bg-brass" /> Stay enquiry</p>
                <h2 className="mt-5 max-w-md font-display text-[clamp(2.2rem,4vw,3.8rem)] leading-[1.05]">Ask about<br />alternate dates</h2>
                <p className="mt-5 max-w-sm text-sm leading-7 text-ivory/60">Share your preferred dates or celebration plans and our team will assist you directly.</p>
                <div className="mt-8 grid gap-3 border-t border-ivory/10 pt-6 text-sm">
                  <div className="flex justify-between gap-4"><span className="text-ivory/45">Check-in</span><strong className="font-normal text-ivory">{form.checkIn}</strong></div>
                  <div className="flex justify-between gap-4"><span className="text-ivory/45">Check-out</span><strong className="font-normal text-ivory">{form.checkOut}</strong></div>
                  <div className="flex justify-between gap-4"><span className="text-ivory/45">Guests</span><strong className="font-normal text-ivory">{Number(form.adults) + Number(form.children)}</strong></div>
                </div>
                <button type="button" onClick={reset} className="mt-8 inline-flex min-h-11 items-center gap-2 border border-ivory/20 px-4 text-sm text-ivory transition hover:border-brass hover:bg-brass hover:text-charcoal"><ChevronLeft size={16} /> New search</button>
              </div>
              <div className="px-6 py-10 sm:px-8 lg:px-10 lg:py-12">
                {enquirySent ? (
                  <div role="status" className="border border-brass/50 bg-white/[0.04] p-6 sm:p-8">
                    <span className="grid size-11 place-items-center rounded-full border border-brass/50 text-xl text-brass" aria-hidden="true">✓</span>
                    <p className="mt-5 font-display text-3xl text-ivory">Your enquiry has been sent</p>
                    <p className="mt-3 max-w-md text-sm leading-7 text-ivory/60">Thank you. We will contact you on your provided email or phone number.</p>
                    <button type="button" onClick={reset} className="btn mt-7 border border-ivory/30 text-ivory hover:border-brass hover:bg-brass hover:text-charcoal">Check Other Dates</button>
                  </div>
                ) : (
                  <form onSubmit={submitStayEnquiry} className="grid gap-x-5 gap-y-6 sm:grid-cols-2">
                    <div className="sm:col-span-2">
                      <p className="text-xl font-display">Tell us a little about your plans</p>
                      <p className="mt-2 text-xs uppercase tracking-[0.18em] text-ivory/40"><span className="text-brass">*</span> Required fields</p>
                    </div>
                    <label className="grid gap-2 text-sm text-ivory/75"><span>Full name <b className="font-normal text-brass">*</b></span><input className="min-h-[52px] w-full border border-ivory/20 bg-white/[0.045] px-4 text-ivory outline-none placeholder:text-ivory/35 focus:border-brass focus:ring-2 focus:ring-brass/20" value={stayEnquiry.name} onChange={(e) => setStayEnquiry({ ...stayEnquiry, name: e.target.value })} autoComplete="name" placeholder="Your full name" required /></label>
                    <label className="grid gap-2 text-sm text-ivory/75"><span>Email <b className="font-normal text-brass">*</b></span><input className="min-h-[52px] w-full border border-ivory/20 bg-white/[0.045] px-4 text-ivory outline-none placeholder:text-ivory/35 focus:border-brass focus:ring-2 focus:ring-brass/20" type="email" value={stayEnquiry.email} onChange={(e) => setStayEnquiry({ ...stayEnquiry, email: e.target.value })} autoComplete="email" placeholder="you@example.com" required /></label>
                    <label className="grid gap-2 text-sm text-ivory/75 sm:col-span-2">Phone <span className="font-normal text-ivory/35">(optional)</span><input className="min-h-[52px] w-full border border-ivory/20 bg-white/[0.045] px-4 text-ivory outline-none placeholder:text-ivory/35 focus:border-brass focus:ring-2 focus:ring-brass/20" type="tel" value={stayEnquiry.phone} onChange={(e) => setStayEnquiry({ ...stayEnquiry, phone: e.target.value })} autoComplete="tel" placeholder="+91 00000 00000" /></label>
                    <label className="grid gap-2 text-sm text-ivory/75 sm:col-span-2">Message <span className="font-normal text-ivory/35">(optional)</span><textarea className="min-h-32 w-full resize-y border border-ivory/20 bg-white/[0.045] px-4 py-3 text-ivory outline-none placeholder:text-ivory/35 focus:border-brass focus:ring-2 focus:ring-brass/20" value={stayEnquiry.message} onChange={(e) => setStayEnquiry({ ...stayEnquiry, message: e.target.value })} placeholder="Tell us what would make this stay special..." /></label>
                    <div className="flex flex-wrap items-center gap-4 border-t border-ivory/10 pt-6 sm:col-span-2">
                      <button className="btn min-h-12 bg-brass px-6 text-charcoal hover:bg-ivory disabled:cursor-not-allowed disabled:opacity-60" disabled={busy}>{busy ? "Sending..." : "Send Enquiry"} <span aria-hidden="true" className="ml-2">↗</span></button>
                      <span className="text-xs text-ivory/40">No booking is confirmed at this step.</span>
                    </div>
                  </form>
                )}
              </div>
            </div>
          </div>
        )}

        {error && (
          <div role="alert" className="mt-6 flex items-start gap-3 border-l-4 border-red-600 bg-[#fff5f3] px-4 py-3.5 text-sm leading-6 text-[#842a25] shadow-sm">
            <span className="mt-px grid h-5 w-5 shrink-0 place-items-center rounded-full bg-red-100 text-xs font-bold text-red-700" aria-hidden="true">!</span>
            <p>{error}</p>
          </div>
        )}
      </div>
    </section>
  );

  if (embedded) return card;

  return (
    <>
      <div className="bg-forest pb-28 pt-36 text-ivory lg:pb-32 lg:pt-44">
        <div className="mx-auto max-w-[1440px] px-6 lg:px-12">
          <p className="mb-4 text-xs tracking-[0.3em] text-brass">BOOK YOUR STAY</p>
          <h1 className="max-w-3xl font-display text-[clamp(2.4rem,5.5vw,4.75rem)] leading-[1.03] text-ivory">Reserve your time at Villa Modaro</h1>
          <p className="mt-5 text-base leading-7 text-white/85 sm:text-lg sm:leading-9">Choose your dates and guests to check live availability and book your private stay in Herbertpur, Vikasnagar.</p>
        </div>
      </div>
      {card}
    </>
  );
}

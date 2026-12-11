import { useMemo, useState } from "react";
import { ChevronLeft, LoaderCircle, MapPin, Users, ShieldCheck } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { bookingApi } from "../services/bookingApi";
import { submitEnquiry } from "../services/enquiryService";
import { openRazorpayCheckout } from "../lib/razorpay";

const dateValue = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const tomorrow = () => { const d = new Date(); d.setDate(d.getDate() + 1); return dateValue(d); };
const nextDay = (date) => { const d = new Date(`${date}T00:00:00`); d.setDate(d.getDate() + 1); return dateValue(d); };
const money = (amount, currency = "INR") => new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 0 }).format(amount / 100);

export default function BookingSearch({ embedded = false }) {
  const [params, setParams] = useSearchParams();
  const properties = [{ _id: "Villa Modaro", name: "Villa Modaro" }];
  const [form, setForm] = useState({ propertyId: params.get("propertyId") || "Villa Modaro", checkIn: params.get("checkIn") || tomorrow(), checkOut: params.get("checkOut") || nextDay(params.get("checkIn") || tomorrow()), adults: params.get("adults") || "2", children: params.get("children") || "0" });
  const [results, setResults] = useState(null); const [booking, setBooking] = useState(null); const [phase, setPhase] = useState("search"); const [showStayOptions, setShowStayOptions] = useState(false); const [enquiryMode, setEnquiryMode] = useState("enquiry"); const [depositInr, setDepositInr] = useState("5000"); const [paymentReceipt, setPaymentReceipt] = useState(null); const [guest, setGuest] = useState({ name: "", email: "", phone: "", requests: "", acceptedPolicies: false }); const [stayEnquiry, setStayEnquiry] = useState({ name: "", email: "", phone: "", message: "" }); const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [enquirySent, setEnquirySent] = useState(false);
  const nights = useMemo(() => { const n = (Date.parse(form.checkOut) - Date.parse(form.checkIn)) / 86400000; return Number.isInteger(n) && n > 0 ? n : 0; }, [form.checkIn, form.checkOut]);
  const change = (key, value) => setForm((current) => ({ ...current, [key]: value, ...(key === "checkIn" && current.checkOut <= value ? { checkOut: nextDay(value) } : {}) }));
  const search = async (event) => {
    event.preventDefault();
    setError(""); setEnquirySent(false);
    if (!nights) return setError("Choose a checkout date after check-in.");
    setParams({ ...form, adults: String(form.adults), children: String(form.children) });
    setShowStayOptions(false);
    setPhase("enquiry");
  };
  const submitStayEnquiry = async (event) => {
    event.preventDefault();
    setBusy(true); setError(""); setEnquirySent(false);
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
  const reserve = async (item) => { if (!item.available) return; setBusy(true); setError(""); try { const hold = await bookingApi.hold({ ...form, unitId: item.unit._id, quoteToken: item.quote.token, adults: Number(form.adults), children: Number(form.children) }); setBooking(hold); setPhase("checkout"); } catch (e) { if (e.code === "DATES_UNAVAILABLE" || e.code === "QUOTE_CHANGED") { try { const refreshed = await bookingApi.availability({ ...form, adults: String(form.adults), children: String(form.children) }); setResults(refreshed); setPhase("results"); } catch { /* Keep the original booking conflict visible. */ } } if (e.code !== "BOOKING_UNAVAILABLE") setError(e.message); } finally { setBusy(false); } };
  const submitGuest = async (event) => {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      await bookingApi.guest(booking.reservation._id, booking.token, guest);
      try {
        await submitEnquiry({
          kind: "booking",
          name: guest.name,
          email: guest.email,
          phone: guest.phone,
          checkIn: form.checkIn,
          checkOut: form.checkOut,
          guests: Number(form.adults) + Number(form.children),
          property: "Villa Modaro — Whole-villa stay",
          message: guest.requests,
        });
      } catch (emailError) {
        setError(`Booking details were saved, but the email enquiry could not be sent: ${emailError.message}`);
      }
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
          description: `Villa Modaro Reservation (${booking.reservation.reference})`,
          prefill: { name: guest.name, email: guest.email, contact: guest.phone },
          notes: { reference: booking.reservation.reference },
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
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const payBookingAdvance = async (event) => {
    event.preventDefault();
    setBusy(true); setError(""); setPaymentReceipt(null);
    if (!stayEnquiry.name.trim()) { setBusy(false); return setError("Please enter your name."); }
    if (!/^\S+@\S+\.\S+$/.test(stayEnquiry.email)) { setBusy(false); return setError("Please enter a valid email address."); }
    const amountPaise = Math.round(Number(depositInr) * 100);
    if (!Number.isSafeInteger(amountPaise) || amountPaise < 100) {
      setBusy(false);
      return setError("Minimum payment amount is ₹1 (100 paise).");
    }
    try {
      const order = await bookingApi.createOrder({
        amount: amountPaise,
        currency: "INR",
        receipt: `stay_${form.checkIn}_${Date.now()}`.slice(0, 40),
      });
      const outcome = await openRazorpayCheckout({
        orderId: order.order_id,
        amount: order.amount,
        currency: order.currency,
        description: `Villa Modaro Advance (${form.checkIn} to ${form.checkOut})`,
        prefill: {
          name: stayEnquiry.name.trim(),
          email: stayEnquiry.email.trim(),
          contact: stayEnquiry.phone.trim(),
        },
        notes: { checkIn: form.checkIn, checkOut: form.checkOut },
      });
      if (outcome.status === "dismissed") {
        setError("Payment cancelled. No amount was charged.");
        return;
      }
      const verified = await bookingApi.verifyStandalonePayment(outcome.response);
      setPaymentReceipt({
        order_id: verified.order_id,
        payment_id: verified.payment_id,
        amount: order.amount,
        currency: order.currency,
      });
    } catch (e) {
      setError(e.message || "Payment could not be completed.");
    } finally {
      setBusy(false);
    }
  };
  const reset = () => { setResults(null); setShowStayOptions(false); setBooking(null); setPhase("search"); setError(""); setEnquirySent(false); setPaymentReceipt(null); };

  const card = <section id="booking" className={embedded ? "relative z-10 -mt-10 mx-0 bg-ivory px-6 pb-8 pt-5 lg:-mt-16 lg:px-12 lg:pb-12 lg:pt-8" : "relative z-10 mx-auto -mt-16 max-w-[1440px] px-6 pb-20 lg:-mt-20 lg:px-12 lg:pb-28"}>
    <div
      style={embedded ? { maxWidth: "none" } : undefined}
      onClick={(event) => {
        const link = event.target.closest("a");
        if (link?.textContent?.includes("Enquire About This Stay")) setPhase("enquiry");
      }}
      className={`relative overflow-hidden rounded-none border border-[#a8844e] border-t-[3px] border-t-[#c8a463] p-6 shadow-[0_30px_80px_rgba(15,24,20,0.32)] sm:p-8 lg:p-9 ${phase === "search" ? "bg-[#17241f] text-[#fbf7ed]" : "bg-white text-charcoal"} ${embedded ? "mx-auto w-full" : ""}`}
    >
      {phase !== "search" && phase !== "enquiry" && <button type="button" onClick={reset} className="mb-6 inline-flex min-h-11 items-center gap-2 border border-charcoal/15 px-4 text-sm text-charcoal transition hover:border-brass hover:bg-brass"><ChevronLeft size={16} /> New search</button>}
      {phase === "search" && <><div className="mb-7 flex items-end justify-between gap-4 border-b border-white/15 pb-5"><div><p className="flex items-center gap-2 text-[11px] font-semibold tracking-[0.28em] text-[#dfbd7e]"><span className="h-px w-7 bg-[#c8a463]" /> PLAN YOUR STAY</p><h2 className="mt-2 font-display text-4xl tracking-[-0.025em] text-[#fffdf7] sm:text-[2.75rem]">Find Your Dates</h2></div>{!embedded ? <button type="button" onClick={() => { setError(""); setEnquiryMode("payment"); setPhase("enquiry"); }} className="inline-flex items-center gap-2 rounded-full border border-[#c8a463]/60 bg-white/[0.06] px-4 py-2 text-xs font-medium text-[#eee4d2] transition hover:border-[#dfbd7e] hover:bg-[#d2ae6c] hover:text-[#17241f]"><ShieldCheck size={16} aria-hidden /> Pay Booking Advance</button> : <div className="hidden items-center gap-3 rounded-full border border-[#c8a463]/50 bg-white/[0.06] px-4 py-2 text-xs font-medium text-[#eee4d2] sm:flex"><ShieldCheck className="text-[#dfbd7e]" size={17} aria-hidden /> Secure booking enquiry</div>}</div><form onSubmit={search} className="grid gap-x-4 gap-y-5 md:grid-cols-2 lg:grid-cols-[1.45fr_1fr_1fr_.62fr_.62fr_auto] lg:items-end"><label className="grid gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#e4ddcf]">Property<select value={form.propertyId} onChange={(e) => change("propertyId", e.target.value)} className="field !min-h-[54px] !border-[#d7cfbf] !bg-[#fffefa] !px-4 !text-[#202720] shadow-[0_3px_8px_rgba(0,0,0,0.16)] transition hover:!border-[#d2ae6c] focus:!border-[#d2ae6c] focus:!outline-none focus:!ring-2 focus:!ring-[#d2ae6c]/35">{properties.length ? properties.map((p) => <option key={p._id} value={p._id}>{p.name}</option>) : <option value="">Villa Modaro</option>}</select></label><label className="grid gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#e4ddcf]">Check-in<input className="field !min-h-[54px] !border-[#d7cfbf] !bg-[#fffefa] !px-4 !text-[#202720] shadow-[0_3px_8px_rgba(0,0,0,0.16)] transition hover:!border-[#d2ae6c] focus:!border-[#d2ae6c] focus:!outline-none focus:!ring-2 focus:!ring-[#d2ae6c]/35" type="date" min={tomorrow()} value={form.checkIn} onChange={(e) => change("checkIn", e.target.value)} required /></label><label className="grid gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#e4ddcf]">Check-out<input className="field !min-h-[54px] !border-[#d7cfbf] !bg-[#fffefa] !px-4 !text-[#202720] shadow-[0_3px_8px_rgba(0,0,0,0.16)] transition hover:!border-[#d2ae6c] focus:!border-[#d2ae6c] focus:!outline-none focus:!ring-2 focus:!ring-[#d2ae6c]/35" type="date" min={nextDay(form.checkIn)} value={form.checkOut} onChange={(e) => change("checkOut", e.target.value)} required /></label><label className="grid gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#e4ddcf]">Adults<input className="field !min-h-[54px] !border-[#d7cfbf] !bg-[#fffefa] !px-4 !text-[#202720] shadow-[0_3px_8px_rgba(0,0,0,0.16)] transition hover:!border-[#d2ae6c] focus:!border-[#d2ae6c] focus:!outline-none focus:!ring-2 focus:!ring-[#d2ae6c]/35" type="number" min="1" max="100" value={form.adults} onChange={(e) => change("adults", e.target.value)} required /></label><label className="grid gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#e4ddcf]">Children<input className="field !min-h-[54px] !border-[#d7cfbf] !bg-[#fffefa] !px-4 !text-[#202720] shadow-[0_3px_8px_rgba(0,0,0,0.16)] transition hover:!border-[#d2ae6c] focus:!border-[#d2ae6c] focus:!outline-none focus:!ring-2 focus:!ring-[#d2ae6c]/35" type="number" min="0" max="100" value={form.children} onChange={(e) => change("children", e.target.value)} required /></label><button className="btn h-[54px] !min-h-[54px] justify-center bg-[#d2ae6c] px-6 font-semibold text-[#17241f] shadow-[0_8px_20px_rgba(0,0,0,0.24)] transition hover:bg-[#f0d9aa] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white md:col-span-2 lg:col-span-1" disabled={busy}>{busy ? <LoaderCircle className="animate-spin" size={18} /> : "Check Availability"}</button></form>{showStayOptions && <div className="mt-8 border-t border-white/15 pt-6"><p className="text-xs tracking-[0.25em] text-[#dfbd7e]">STAY OPTIONS</p><div className="mt-4 grid gap-4 lg:grid-cols-2"><article className="border border-white/20 p-5"><p className="text-xs uppercase tracking-[0.2em] text-[#dfbd7e]">Villa Modaro</p><h3 className="mt-1 font-display text-3xl text-white">Whole-villa stay</h3><p className="mt-2 text-sm text-white/70">Private pool, landscaped gardens and pickleball for up to 6 guests plus kids.</p><button type="button" onClick={() => setPhase("enquiry")} className="btn mt-5 bg-[#d2ae6c] text-charcoal hover:bg-white">Enquire About This Stay</button></article></div></div>}</>}
      {phase === "enquiry" && (
        <div className="-m-6 overflow-hidden bg-charcoal text-ivory sm:-m-8 lg:-m-9">
          <div className="grid lg:grid-cols-[.75fr_1.25fr]">
            <div className="border-b border-ivory/10 px-6 py-10 sm:px-8 lg:border-b-0 lg:border-r lg:px-10 lg:py-12">
              <p className="flex items-center gap-3 text-[11px] font-medium uppercase tracking-[0.28em] text-brass"><span className="h-px w-8 bg-brass" /> {enquiryMode === "payment" ? "Razorpay Secure Checkout" : "Direct stay enquiry"}</p>
              <h2 className="mt-5 max-w-md font-display text-[clamp(2.2rem,4vw,3.8rem)] leading-[1.05]">Plan your time<br />at Villa Modaro</h2>
              <p className="mt-5 max-w-sm text-sm leading-7 text-ivory/60">{enquiryMode === "payment" ? "Pay a booking advance securely via Razorpay Standard Checkout (UPI, cards, netbanking)." : "Share your details and preferred stay. Our team will receive your enquiry directly and get back to you."}</p>
              <div className="mt-8 grid gap-3 border-t border-ivory/10 pt-6 text-sm">
                <div className="flex justify-between gap-4"><span className="text-ivory/45">Check-in</span><strong className="font-normal text-ivory">{form.checkIn}</strong></div>
                <div className="flex justify-between gap-4"><span className="text-ivory/45">Check-out</span><strong className="font-normal text-ivory">{form.checkOut}</strong></div>
                <div className="flex justify-between gap-4"><span className="text-ivory/45">Guests</span><strong className="font-normal text-ivory">{Number(form.adults) + Number(form.children)}</strong></div>
              </div>
              <button type="button" onClick={reset} className="mt-8 inline-flex min-h-11 items-center gap-2 border border-ivory/20 px-4 text-sm text-ivory transition hover:border-brass hover:bg-brass hover:text-charcoal"><ChevronLeft size={16} /> New search</button>
            </div>
            <div className="px-6 py-10 sm:px-8 lg:px-10 lg:py-12">
          <div className="mb-7 flex flex-wrap gap-2 border-b border-ivory/10 pb-5" role="tablist" aria-label="Booking action">
            <button type="button" role="tab" aria-selected={enquiryMode === "enquiry"} onClick={() => { setEnquiryMode("enquiry"); setError(""); }} className={`min-h-10 px-4 text-xs font-semibold uppercase tracking-[0.16em] transition ${enquiryMode === "enquiry" ? "bg-brass text-charcoal" : "border border-ivory/20 text-ivory/75 hover:border-brass hover:text-ivory"}`}>Send Enquiry</button>
            <button type="button" role="tab" aria-selected={enquiryMode === "payment"} onClick={() => { setEnquiryMode("payment"); setError(""); }} className={`min-h-10 px-4 text-xs font-semibold uppercase tracking-[0.16em] transition ${enquiryMode === "payment" ? "bg-brass text-charcoal" : "border border-ivory/20 text-ivory/75 hover:border-brass hover:text-ivory"}`}>Pay Booking Advance</button>
          </div>
          {enquiryMode === "payment" ? (
            paymentReceipt ? (
              <div role="status" className="border border-brass/50 bg-white/[0.04] p-6 sm:p-8">
                <span className="grid size-11 place-items-center rounded-full border border-brass/50 text-xl text-brass" aria-hidden="true">✓</span>
                <p className="mt-5 font-display text-3xl text-ivory">Payment verified</p>
                <p className="mt-3 max-w-md text-sm leading-7 text-ivory/70">Thank you. Your advance payment of {money(paymentReceipt.amount, paymentReceipt.currency)} has been verified with Razorpay.</p>
                <dl className="mt-5 grid gap-2 border-t border-ivory/10 pt-4 text-xs text-ivory/70">
                  <div className="flex justify-between gap-4"><dt>Payment ID</dt><dd className="font-mono text-ivory">{paymentReceipt.payment_id}</dd></div>
                  <div className="flex justify-between gap-4"><dt>Order ID</dt><dd className="font-mono text-ivory">{paymentReceipt.order_id}</dd></div>
                </dl>
                <button type="button" onClick={reset} className="btn mt-7 border border-ivory/30 text-ivory hover:border-brass hover:bg-brass hover:text-charcoal">Book Another Stay</button>
              </div>
            ) : (
              <form onSubmit={payBookingAdvance} className="grid gap-x-5 gap-y-6 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <p className="text-xl font-display">Complete advance payment</p>
                  <p className="mt-2 text-xs uppercase tracking-[0.18em] text-ivory/40"><span className="text-brass">*</span> Required fields · Minimum ₹1</p>
                </div>
                <label className="grid gap-2 text-sm text-ivory/75"><span>Full name <b className="font-normal text-brass">*</b></span><input className="min-h-[52px] w-full border border-ivory/20 bg-white/[0.045] px-4 text-ivory outline-none placeholder:text-ivory/35 focus:border-brass focus:ring-2 focus:ring-brass/20" value={stayEnquiry.name} onChange={(e) => setStayEnquiry({ ...stayEnquiry, name: e.target.value })} autoComplete="name" placeholder="Your full name" required /></label>
                <label className="grid gap-2 text-sm text-ivory/75"><span>Email <b className="font-normal text-brass">*</b></span><input className="min-h-[52px] w-full border border-ivory/20 bg-white/[0.045] px-4 text-ivory outline-none placeholder:text-ivory/35 focus:border-brass focus:ring-2 focus:ring-brass/20" type="email" value={stayEnquiry.email} onChange={(e) => setStayEnquiry({ ...stayEnquiry, email: e.target.value })} autoComplete="email" placeholder="you@example.com" required /></label>
                <label className="grid gap-2 text-sm text-ivory/75">Phone <span className="font-normal text-ivory/35">(optional)</span><input className="min-h-[52px] w-full border border-ivory/20 bg-white/[0.045] px-4 text-ivory outline-none placeholder:text-ivory/35 focus:border-brass focus:ring-2 focus:ring-brass/20" type="tel" value={stayEnquiry.phone} onChange={(e) => setStayEnquiry({ ...stayEnquiry, phone: e.target.value })} autoComplete="tel" placeholder="+91 00000 00000" /></label>
                <label className="grid gap-2 text-sm text-ivory/75"><span>Advance amount (INR) <b className="font-normal text-brass">*</b></span><input className="min-h-[52px] w-full border border-ivory/20 bg-white/[0.045] px-4 text-ivory outline-none placeholder:text-ivory/35 focus:border-brass focus:ring-2 focus:ring-brass/20" type="number" min="1" step="1" value={depositInr} onChange={(e) => setDepositInr(e.target.value)} required /></label>
                <div className="flex flex-wrap items-center gap-4 border-t border-ivory/10 pt-6 sm:col-span-2">
                  <button type="submit" className="btn min-h-12 bg-brass px-6 text-charcoal hover:bg-ivory disabled:cursor-not-allowed disabled:opacity-60" disabled={busy}>{busy ? <><LoaderCircle className="mr-2 animate-spin" size={18} /> Processing...</> : `Pay ${money(Math.max(100, Math.round((Number(depositInr) || 0) * 100)), "INR")} via Razorpay`}</button>
                  <span className="text-xs text-ivory/45">Secured by Razorpay Standard Checkout</span>
                </div>
              </form>
            )
          ) : enquirySent ? (
            <div role="status" className="border border-brass/50 bg-white/[0.04] p-6 sm:p-8">
              <span className="grid size-11 place-items-center rounded-full border border-brass/50 text-xl text-brass" aria-hidden="true">✓</span>
              <p className="mt-5 font-display text-3xl text-ivory">Your enquiry has been sent</p>
              <p className="mt-3 max-w-md text-sm leading-7 text-ivory/60">Thank you. We will contact you on your provided email or phone number.</p>
              <button type="button" onClick={reset} className="btn mt-7 border border-ivory/30 text-ivory hover:border-brass hover:bg-brass hover:text-charcoal">Make Another Enquiry</button>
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
      {phase === "results" && <><div className="mb-6 flex flex-wrap items-end justify-between gap-4"><div><p className="text-xs tracking-[0.25em] text-brass">AVAILABILITY CHECKED</p><h2 className="mt-2 font-display text-4xl">Choose your stay.</h2><p className="mt-2 text-sm text-olive">{form.checkIn} → {form.checkOut} · {nights} {nights === 1 ? "night" : "nights"}</p></div><button type="button" onClick={() => setPhase("search")} className="text-sm underline underline-offset-4">Change dates</button></div><div className="grid gap-4">{results?.results?.map((item) => <article key={item.unit._id} className="grid gap-5 border-t border-charcoal/15 py-5 lg:grid-cols-[1fr_1.2fr_auto] lg:items-center"><div><p className="text-xs uppercase tracking-[0.2em] text-brass">{item.property?.name}</p><h3 className="mt-1 font-display text-3xl">{item.unit.name}</h3><p className="mt-2 flex items-center gap-2 text-sm text-olive"><MapPin size={15} />{item.property?.location}</p></div><div className="text-sm"><p className="flex items-center gap-2"><Users size={15} /> Up to {item.unit.maxGuests} guests</p>{item.available ? <p className="mt-2">{item.quote.nights} nights · <strong>{money(item.quote.total, item.quote.currency)}</strong></p> : <p className="mt-2 text-red-800">{item.reason || "Unavailable for these dates."}</p>}</div><button type="button" disabled={!item.available || busy} onClick={() => reserve(item)} className="btn bg-brass text-charcoal hover:bg-forest hover:text-ivory disabled:cursor-not-allowed disabled:opacity-40">{item.available ? "Reserve" : "Unavailable"}</button></article>)}</div>{!results?.results?.length && <p className="py-8 text-center">No published property is available yet.</p>}</>}
      {phase === "checkout" && booking && <><p className="text-xs tracking-[0.25em] text-brass">YOUR HOLD IS RESERVED</p><h2 className="mt-2 font-display text-4xl">Complete your stay.</h2><p className="mt-2 text-sm text-olive">Reference {booking.reservation.reference} · held until {new Date(booking.reservation.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</p><form onSubmit={submitGuest} className="mt-8 grid gap-4 lg:grid-cols-2"><label className="grid gap-2 text-sm">Full name<input className="field" value={guest.name} onChange={(e) => setGuest({ ...guest, name: e.target.value })} required /></label><label className="grid gap-2 text-sm">Email<input className="field" type="email" value={guest.email} onChange={(e) => setGuest({ ...guest, email: e.target.value })} required /></label><label className="grid gap-2 text-sm">Phone<input className="field" value={guest.phone} onChange={(e) => setGuest({ ...guest, phone: e.target.value })} required /></label><label className="grid gap-2 text-sm">Special requests<input className="field" value={guest.requests} onChange={(e) => setGuest({ ...guest, requests: e.target.value })} /></label><label className="flex items-start gap-3 text-sm lg:col-span-2"><input type="checkbox" checked={guest.acceptedPolicies} onChange={(e) => setGuest({ ...guest, acceptedPolicies: e.target.checked })} required />I accept the property policies shown for this booking.</label><button className="btn w-fit bg-forest text-ivory hover:bg-charcoal" disabled={busy}>{busy ? <LoaderCircle className="animate-spin" size={18} /> : "Continue to payment"}</button></form></>}
      {phase === "confirmation" && booking && <div className="py-8 text-center"><p className="text-xs tracking-[0.25em] text-brass">{booking.reservation.propertySnapshot?.isDemo ? "DEVELOPMENT PAYMENT CONFIRMED" : "PAYMENT VERIFIED"}</p><h2 className="mt-2 font-display text-5xl">Your stay is confirmed.</h2><p className="mx-auto mt-4 max-w-xl text-olive">Reference {booking.reservation.reference}.{booking.reservation.propertySnapshot?.isDemo ? " This is a labelled development booking." : " Your payment has been verified with Razorpay."}</p></div>}
      {error && <div role="alert" className="mt-6 flex items-start gap-3 border-l-4 border-red-600 bg-[#fff5f3] px-4 py-3.5 text-sm leading-6 text-[#842a25] shadow-sm"><span className="mt-px grid h-5 w-5 shrink-0 place-items-center rounded-full bg-red-100 text-xs font-bold text-red-700" aria-hidden="true">!</span><p>{error}</p></div>}
    </div>
  </section>;

  if (embedded) return card;

  return <>
    {/* Dark hero band: white header links yahan visible rehte hain, aur card isse thoda overlap karta hai. */}
    <div className="bg-forest pb-28 pt-36 text-ivory lg:pb-32 lg:pt-44">
      <div className="mx-auto max-w-[1440px] px-6 lg:px-12">
        <p className="mb-4 text-xs tracking-[0.3em] text-brass">BOOK YOUR STAY</p>
        <h1 className="max-w-3xl font-display text-[clamp(2.4rem,5.5vw,4.75rem)] leading-[1.03] text-ivory">Reserve your time at Villa Modaro</h1>
       <p className="mt-5 text-base leading-7 text-white/85 sm:text-lg sm:leading-9">Choose your dates and guests to check availability for a private stay in Herbertpur, Vikasnagar.</p>
      </div>
    </div>
    {card}
  </>;
}
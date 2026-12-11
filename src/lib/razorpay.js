import { razorpayLogo } from "../assets/razorpayLogo";

/**
 * Opens the Razorpay Standard Checkout modal and resolves with the outcome.
 * Only uses the public VITE_RAZORPAY_KEY_ID (never the key secret).
 */
export function openRazorpayCheckout({
  keyId,
  orderId,
  amount,
  currency = "INR",
  name = "Villa Modaro",
  description = "Villa Modaro Stay Booking",
  image = razorpayLogo,
  prefill = {},
  notes = {},
}) {
  return new Promise((resolve, reject) => {
    const key = keyId || import.meta.env.VITE_RAZORPAY_KEY_ID;
    if (!key) {
      reject(new Error("Razorpay public key is not configured."));
      return;
    }
    if (typeof window === "undefined" || typeof window.Razorpay !== "function") {
      reject(new Error("Razorpay checkout script is unavailable. Please check your connection and try again."));
      return;
    }

    let settled = false;
    const rzp = new window.Razorpay({
      key,
      amount,
      currency,
      name,
      description,
      image,
      order_id: orderId,
      prefill,
      notes,
      theme: { color: "#17241f" },
      handler: (response) => {
        settled = true;
        resolve({ status: "paid", response });
      },
      modal: {
        ondismiss: () => {
          if (!settled) {
            settled = true;
            resolve({ status: "dismissed" });
          }
        },
      },
    });

    rzp.on("payment.failed", (failure) => {
      if (!settled) {
        settled = true;
        const message =
          failure?.error?.description ||
          failure?.error?.reason ||
          "Payment failed. Please try again.";
        reject(new Error(message));
      }
    });

    rzp.open();
  });
}

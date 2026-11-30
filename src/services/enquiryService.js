export function prepareEnquiry(kind, values) {
  return { kind, status: "not_sent", preparedAt: new Date().toISOString(), ...values };
}
export function enquirySummary(p) {
  return [
    `Villa Modaro ${p.kind} enquiry`, `Occasion: ${p.occasion}`, p.preferredDate && `Preferred date: ${p.preferredDate}`,
    `Name: ${p.name}`, `Email: ${p.email}`, p.message && `Plans: ${p.message}`,
    "(Enquiry only. Availability and arrangements are not confirmed.)",
  ].filter(Boolean).join("\n");
}
export async function submitEnquiry(payload) {
  const API = import.meta.env.VITE_BOOKING_API_URL || "/api";
  const response = await fetch(`${API}/enquiries`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.message || "Query could not be sent. Please try again.");
  return body;
}

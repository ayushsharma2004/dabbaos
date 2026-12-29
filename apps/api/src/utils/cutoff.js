// Returns today's date in India (IST) as "YYYY-MM-DD"
export function getTodayIST() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
  }).format(new Date());
}

// Calculates exact cutoff timestamp in IST (+05:30)
export function getCutoffDate(serviceDate, deliveryTime, mealSlot) {
  if (mealSlot === "MORNING") {
    // Previous night at 21:00 IST (midnight of serviceDate minus 3 hours)
    const serviceMidnightIST = new Date(`${serviceDate}T00:00:00+05:30`);
    return new Date(serviceMidnightIST.getTime() - 3 * 60 * 60 * 1000);
  }

  // AFTERNOON, EVENING, NIGHT: 4 hours before scheduled delivery time
  const deliveryTimeIST = new Date(`${serviceDate}T${deliveryTime}:00+05:30`);
  return new Date(deliveryTimeIST.getTime() - 4 * 60 * 60 * 1000);
}

export function formatIST(date) {
  return date.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

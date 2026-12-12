// A starting service menu for a new account, by trade. The worker edits it in Services.
// Example prices are only filled in for Jamaican dollars; other currencies start at 0 for the worker to set.
const MENUS = {
  barber: [
    ['Haircut', 45, 2000, 3], ['Haircut and beard', 60, 2800, 3], ['Beard trim', 20, 1000, 2], ['Kids cut', 30, 1500, 3], ['Lineup', 15, 800, 2],
  ],
  hair: [
    ['Wash and set', 90, 4500, 4], ['Silk press', 120, 7000, 4], ['Braids', 240, 12000, 6], ['Retwist', 120, 6000, 5], ['Treatment', 60, 3500, 4],
  ],
  makeup: [
    ['Full makeup', 75, 8000, null], ['Soft glam', 60, 6000, null], ['Bridal makeup', 120, 20000, null], ['Lashes', 30, 3000, 3],
  ],
  hair_makeup: [
    ['Hair styling', 120, 7000, 4], ['Full makeup', 75, 8000, null], ['Bridal hair and makeup', 240, 35000, null], ['Wash and set', 90, 4500, 4],
  ],
  nails: [['Manicure', 45, 2500, 3], ['Pedicure', 60, 3500, 4], ['Acrylic full set', 120, 6000, 3], ['Fill', 75, 4000, 2]],
  lashes: [['Classic full set', 120, 7000, 3], ['Volume full set', 150, 9000, 3], ['Lash fill', 60, 4000, 2]],
  other: [['Appointment', 60, 0, null]],
};

export function defaultServices(trade, currency) {
  const list = MENUS[trade] || MENUS.other;
  return list.map(([name, duration_min, jmd, rebook_weeks]) => ({
    name, duration_min, rebook_weeks,
    price_cents: currency === 'JMD' ? jmd * 100 : 0,
  }));
}

// The home page demo: a short walk through the real Marlon Tow screens (new tow, dropped off, the bill, payment and
// the QR receipt). It is drawn with plain HTML, so it plays the same on any computer, laptop, tablet or phone, needs
// no sound, and starts only when the visitor taps Play (nothing autoplays). Sample company, car and money.
(function () {
  var root = document.getElementById('demo');
  if (!root) return;
  var screenEl = root.querySelector('#demo-screen');
  var capEl = root.querySelector('#demo-cap');
  var bar = root.querySelector('#demo-prog');
  var playBtn = root.querySelector('#demo-play');
  var bigPlay = root.querySelector('#demo-big');
  var againBtn = root.querySelector('#demo-again');
  var chapters = root.querySelectorAll('[data-ch]');
  var QR = '<svg viewBox="0 0 41 41" class="d-qr" role="img" aria-label="QR code"><rect width="41" height="41" fill="#fff"/><path fill="#000" d="M4 4h1v1h-1zM5 4h1v1h-1zM6 4h1v1h-1zM7 4h1v1h-1zM8 4h1v1h-1zM9 4h1v1h-1zM10 4h1v1h-1zM15 4h1v1h-1zM16 4h1v1h-1zM17 4h1v1h-1zM20 4h1v1h-1zM21 4h1v1h-1zM22 4h1v1h-1zM26 4h1v1h-1zM30 4h1v1h-1zM31 4h1v1h-1zM32 4h1v1h-1zM33 4h1v1h-1zM34 4h1v1h-1zM35 4h1v1h-1zM36 4h1v1h-1zM4 5h1v1h-1zM10 5h1v1h-1zM12 5h1v1h-1zM13 5h1v1h-1zM15 5h1v1h-1zM16 5h1v1h-1zM22 5h1v1h-1zM24 5h1v1h-1zM30 5h1v1h-1zM36 5h1v1h-1zM4 6h1v1h-1zM6 6h1v1h-1zM7 6h1v1h-1zM8 6h1v1h-1zM10 6h1v1h-1zM12 6h1v1h-1zM13 6h1v1h-1zM14 6h1v1h-1zM16 6h1v1h-1zM18 6h1v1h-1zM19 6h1v1h-1zM23 6h1v1h-1zM25 6h1v1h-1zM26 6h1v1h-1zM28 6h1v1h-1zM30 6h1v1h-1zM32 6h1v1h-1zM33 6h1v1h-1zM34 6h1v1h-1zM36 6h1v1h-1zM4 7h1v1h-1zM6 7h1v1h-1zM7 7h1v1h-1zM8 7h1v1h-1zM10 7h1v1h-1zM12 7h1v1h-1zM14 7h1v1h-1zM18 7h1v1h-1zM20 7h1v1h-1zM22 7h1v1h-1zM24 7h1v1h-1zM26 7h1v1h-1zM28 7h1v1h-1zM30 7h1v1h-1zM32 7h1v1h-1zM33 7h1v1h-1zM34 7h1v1h-1zM36 7h1v1h-1zM4 8h1v1h-1zM6 8h1v1h-1zM7 8h1v1h-1zM8 8h1v1h-1zM10 8h1v1h-1zM14 8h1v1h-1zM15 8h1v1h-1zM16 8h1v1h-1zM18 8h1v1h-1zM19 8h1v1h-1zM20 8h1v1h-1zM24 8h1v1h-1zM27 8h1v1h-1zM28 8h1v1h-1zM30 8h1v1h-1zM32 8h1v1h-1zM33 8h1v1h-1zM34 8h1v1h-1zM36 8h1v1h-1zM4 9h1v1h-1zM10 9h1v1h-1zM15 9h1v1h-1zM16 9h1v1h-1zM19 9h1v1h-1zM23 9h1v1h-1zM26 9h1v1h-1zM30 9h1v1h-1zM36 9h1v1h-1zM4 10h1v1h-1zM5 10h1v1h-1zM6 10h1v1h-1zM7 10h1v1h-1zM8 10h1v1h-1zM9 10h1v1h-1zM10 10h1v1h-1zM12 10h1v1h-1zM14 10h1v1h-1zM16 10h1v1h-1zM18 10h1v1h-1zM20 10h1v1h-1zM22 10h1v1h-1zM24 10h1v1h-1zM26 10h1v1h-1zM28 10h1v1h-1zM30 10h1v1h-1zM31 10h1v1h-1zM32 10h1v1h-1zM33 10h1v1h-1zM34 10h1v1h-1zM35 10h1v1h-1zM36 10h1v1h-1zM12 11h1v1h-1zM13 11h1v1h-1zM19 11h1v1h-1zM20 11h1v1h-1zM23 11h1v1h-1zM24 11h1v1h-1zM26 11h1v1h-1zM28 11h1v1h-1zM4 12h1v1h-1zM10 12h1v1h-1zM12 12h1v1h-1zM13 12h1v1h-1zM14 12h1v1h-1zM17 12h1v1h-1zM20 12h1v1h-1zM21 12h1v1h-1zM23 12h1v1h-1zM26 12h1v1h-1zM27 12h1v1h-1zM28 12h1v1h-1zM29 12h1v1h-1zM30 12h1v1h-1zM33 12h1v1h-1zM34 12h1v1h-1zM35 12h1v1h-1zM4 13h1v1h-1zM7 13h1v1h-1zM11 13h1v1h-1zM13 13h1v1h-1zM17 13h1v1h-1zM19 13h1v1h-1zM20 13h1v1h-1zM21 13h1v1h-1zM22 13h1v1h-1zM23 13h1v1h-1zM25 13h1v1h-1zM27 13h1v1h-1zM29 13h1v1h-1zM30 13h1v1h-1zM31 13h1v1h-1zM32 13h1v1h-1zM34 13h1v1h-1zM5 14h1v1h-1zM6 14h1v1h-1zM8 14h1v1h-1zM10 14h1v1h-1zM11 14h1v1h-1zM15 14h1v1h-1zM17 14h1v1h-1zM18 14h1v1h-1zM19 14h1v1h-1zM20 14h1v1h-1zM21 14h1v1h-1zM24 14h1v1h-1zM26 14h1v1h-1zM29 14h1v1h-1zM30 14h1v1h-1zM31 14h1v1h-1zM33 14h1v1h-1zM34 14h1v1h-1zM4 15h1v1h-1zM9 15h1v1h-1zM13 15h1v1h-1zM14 15h1v1h-1zM15 15h1v1h-1zM17 15h1v1h-1zM20 15h1v1h-1zM21 15h1v1h-1zM22 15h1v1h-1zM24 15h1v1h-1zM25 15h1v1h-1zM27 15h1v1h-1zM28 15h1v1h-1zM29 15h1v1h-1zM30 15h1v1h-1zM33 15h1v1h-1zM34 15h1v1h-1zM36 15h1v1h-1zM7 16h1v1h-1zM8 16h1v1h-1zM9 16h1v1h-1zM10 16h1v1h-1zM12 16h1v1h-1zM15 16h1v1h-1zM17 16h1v1h-1zM21 16h1v1h-1zM23 16h1v1h-1zM25 16h1v1h-1zM27 16h1v1h-1zM29 16h1v1h-1zM30 16h1v1h-1zM31 16h1v1h-1zM35 16h1v1h-1zM36 16h1v1h-1zM7 17h1v1h-1zM13 17h1v1h-1zM15 17h1v1h-1zM21 17h1v1h-1zM22 17h1v1h-1zM27 17h1v1h-1zM30 17h1v1h-1zM31 17h1v1h-1zM34 17h1v1h-1zM36 17h1v1h-1zM4 18h1v1h-1zM6 18h1v1h-1zM7 18h1v1h-1zM8 18h1v1h-1zM10 18h1v1h-1zM12 18h1v1h-1zM13 18h1v1h-1zM15 18h1v1h-1zM17 18h1v1h-1zM18 18h1v1h-1zM19 18h1v1h-1zM20 18h1v1h-1zM22 18h1v1h-1zM24 18h1v1h-1zM25 18h1v1h-1zM28 18h1v1h-1zM29 18h1v1h-1zM34 18h1v1h-1zM35 18h1v1h-1zM5 19h1v1h-1zM6 19h1v1h-1zM9 19h1v1h-1zM11 19h1v1h-1zM12 19h1v1h-1zM13 19h1v1h-1zM14 19h1v1h-1zM15 19h1v1h-1zM18 19h1v1h-1zM20 19h1v1h-1zM24 19h1v1h-1zM26 19h1v1h-1zM30 19h1v1h-1zM31 19h1v1h-1zM34 19h1v1h-1zM35 19h1v1h-1zM36 19h1v1h-1zM6 20h1v1h-1zM7 20h1v1h-1zM8 20h1v1h-1zM9 20h1v1h-1zM10 20h1v1h-1zM11 20h1v1h-1zM13 20h1v1h-1zM15 20h1v1h-1zM16 20h1v1h-1zM17 20h1v1h-1zM19 20h1v1h-1zM21 20h1v1h-1zM26 20h1v1h-1zM27 20h1v1h-1zM29 20h1v1h-1zM31 20h1v1h-1zM32 20h1v1h-1zM35 20h1v1h-1zM36 20h1v1h-1zM4 21h1v1h-1zM6 21h1v1h-1zM8 21h1v1h-1zM11 21h1v1h-1zM16 21h1v1h-1zM17 21h1v1h-1zM18 21h1v1h-1zM19 21h1v1h-1zM23 21h1v1h-1zM24 21h1v1h-1zM27 21h1v1h-1zM30 21h1v1h-1zM34 21h1v1h-1zM35 21h1v1h-1zM36 21h1v1h-1zM5 22h1v1h-1zM9 22h1v1h-1zM10 22h1v1h-1zM11 22h1v1h-1zM14 22h1v1h-1zM18 22h1v1h-1zM19 22h1v1h-1zM20 22h1v1h-1zM21 22h1v1h-1zM22 22h1v1h-1zM23 22h1v1h-1zM24 22h1v1h-1zM25 22h1v1h-1zM26 22h1v1h-1zM27 22h1v1h-1zM28 22h1v1h-1zM29 22h1v1h-1zM30 22h1v1h-1zM31 22h1v1h-1zM33 22h1v1h-1zM35 22h1v1h-1zM36 22h1v1h-1zM4 23h1v1h-1zM6 23h1v1h-1zM11 23h1v1h-1zM13 23h1v1h-1zM16 23h1v1h-1zM17 23h1v1h-1zM18 23h1v1h-1zM19 23h1v1h-1zM23 23h1v1h-1zM26 23h1v1h-1zM28 23h1v1h-1zM31 23h1v1h-1zM32 23h1v1h-1zM33 23h1v1h-1zM34 23h1v1h-1zM4 24h1v1h-1zM5 24h1v1h-1zM10 24h1v1h-1zM15 24h1v1h-1zM19 24h1v1h-1zM22 24h1v1h-1zM25 24h1v1h-1zM28 24h1v1h-1zM29 24h1v1h-1zM31 24h1v1h-1zM32 24h1v1h-1zM35 24h1v1h-1zM4 25h1v1h-1zM5 25h1v1h-1zM6 25h1v1h-1zM8 25h1v1h-1zM9 25h1v1h-1zM13 25h1v1h-1zM14 25h1v1h-1zM16 25h1v1h-1zM17 25h1v1h-1zM18 25h1v1h-1zM25 25h1v1h-1zM27 25h1v1h-1zM31 25h1v1h-1zM32 25h1v1h-1zM36 25h1v1h-1zM4 26h1v1h-1zM8 26h1v1h-1zM9 26h1v1h-1zM10 26h1v1h-1zM15 26h1v1h-1zM16 26h1v1h-1zM17 26h1v1h-1zM18 26h1v1h-1zM22 26h1v1h-1zM23 26h1v1h-1zM25 26h1v1h-1zM26 26h1v1h-1zM28 26h1v1h-1zM29 26h1v1h-1zM30 26h1v1h-1zM34 26h1v1h-1zM35 26h1v1h-1zM4 27h1v1h-1zM9 27h1v1h-1zM15 27h1v1h-1zM18 27h1v1h-1zM19 27h1v1h-1zM20 27h1v1h-1zM22 27h1v1h-1zM23 27h1v1h-1zM24 27h1v1h-1zM27 27h1v1h-1zM29 27h1v1h-1zM30 27h1v1h-1zM31 27h1v1h-1zM33 27h1v1h-1zM34 27h1v1h-1zM35 27h1v1h-1zM4 28h1v1h-1zM5 28h1v1h-1zM7 28h1v1h-1zM9 28h1v1h-1zM10 28h1v1h-1zM11 28h1v1h-1zM12 28h1v1h-1zM13 28h1v1h-1zM17 28h1v1h-1zM18 28h1v1h-1zM28 28h1v1h-1zM29 28h1v1h-1zM30 28h1v1h-1zM31 28h1v1h-1zM32 28h1v1h-1zM33 28h1v1h-1zM12 29h1v1h-1zM18 29h1v1h-1zM20 29h1v1h-1zM21 29h1v1h-1zM23 29h1v1h-1zM24 29h1v1h-1zM25 29h1v1h-1zM28 29h1v1h-1zM32 29h1v1h-1zM33 29h1v1h-1zM35 29h1v1h-1zM36 29h1v1h-1zM4 30h1v1h-1zM5 30h1v1h-1zM6 30h1v1h-1zM7 30h1v1h-1zM8 30h1v1h-1zM9 30h1v1h-1zM10 30h1v1h-1zM13 30h1v1h-1zM16 30h1v1h-1zM18 30h1v1h-1zM19 30h1v1h-1zM21 30h1v1h-1zM26 30h1v1h-1zM27 30h1v1h-1zM28 30h1v1h-1zM30 30h1v1h-1zM32 30h1v1h-1zM34 30h1v1h-1zM4 31h1v1h-1zM10 31h1v1h-1zM13 31h1v1h-1zM15 31h1v1h-1zM20 31h1v1h-1zM21 31h1v1h-1zM22 31h1v1h-1zM24 31h1v1h-1zM25 31h1v1h-1zM26 31h1v1h-1zM28 31h1v1h-1zM32 31h1v1h-1zM33 31h1v1h-1zM34 31h1v1h-1zM36 31h1v1h-1zM4 32h1v1h-1zM6 32h1v1h-1zM7 32h1v1h-1zM8 32h1v1h-1zM10 32h1v1h-1zM13 32h1v1h-1zM14 32h1v1h-1zM15 32h1v1h-1zM16 32h1v1h-1zM18 32h1v1h-1zM19 32h1v1h-1zM20 32h1v1h-1zM24 32h1v1h-1zM25 32h1v1h-1zM26 32h1v1h-1zM28 32h1v1h-1zM29 32h1v1h-1zM30 32h1v1h-1zM31 32h1v1h-1zM32 32h1v1h-1zM4 33h1v1h-1zM6 33h1v1h-1zM7 33h1v1h-1zM8 33h1v1h-1zM10 33h1v1h-1zM14 33h1v1h-1zM15 33h1v1h-1zM17 33h1v1h-1zM18 33h1v1h-1zM22 33h1v1h-1zM27 33h1v1h-1zM29 33h1v1h-1zM32 33h1v1h-1zM33 33h1v1h-1zM34 33h1v1h-1zM36 33h1v1h-1zM4 34h1v1h-1zM6 34h1v1h-1zM7 34h1v1h-1zM8 34h1v1h-1zM10 34h1v1h-1zM14 34h1v1h-1zM19 34h1v1h-1zM21 34h1v1h-1zM23 34h1v1h-1zM25 34h1v1h-1zM28 34h1v1h-1zM32 34h1v1h-1zM33 34h1v1h-1zM34 34h1v1h-1zM35 34h1v1h-1zM36 34h1v1h-1zM4 35h1v1h-1zM10 35h1v1h-1zM13 35h1v1h-1zM16 35h1v1h-1zM17 35h1v1h-1zM22 35h1v1h-1zM26 35h1v1h-1zM29 35h1v1h-1zM30 35h1v1h-1zM31 35h1v1h-1zM32 35h1v1h-1zM33 35h1v1h-1zM34 35h1v1h-1zM4 36h1v1h-1zM5 36h1v1h-1zM6 36h1v1h-1zM7 36h1v1h-1zM8 36h1v1h-1zM9 36h1v1h-1zM10 36h1v1h-1zM12 36h1v1h-1zM13 36h1v1h-1zM14 36h1v1h-1zM15 36h1v1h-1zM16 36h1v1h-1zM17 36h1v1h-1zM18 36h1v1h-1zM19 36h1v1h-1zM21 36h1v1h-1zM22 36h1v1h-1zM27 36h1v1h-1zM28 36h1v1h-1zM29 36h1v1h-1zM30 36h1v1h-1zM32 36h1v1h-1zM35 36h1v1h-1z"/></svg>';
  var CAR = '<svg viewBox="0 0 120 60" class="d-car" aria-hidden="true"><path d="M10 42c0-6 4-9 10-10l14-12c3-3 7-4 11-4h28c5 0 9 2 12 5l11 11c8 1 14 4 14 10v6H10z" fill="#cbd5e1"/><path d="M38 22l8-7h26l9 9H38z" fill="#64748b"/><circle cx="32" cy="48" r="9" fill="#0b1220"/><circle cx="32" cy="48" r="4" fill="#94a3b8"/><circle cx="92" cy="48" r="9" fill="#0b1220"/><circle cx="92" cy="48" r="4" fill="#94a3b8"/><rect x="50" y="40" width="22" height="7" rx="1.5" fill="#fff" stroke="#0b1220"/></svg>';
  var SIG = '<svg viewBox="0 0 220 60" class="d-sig" aria-hidden="true"><path pathLength="1" d="M10 42c10-22 18-30 22-24s-8 26-2 26 14-26 22-26-4 22 4 22 10-14 16-14 0 12 6 12 12-18 20-18-6 20 2 20 16-12 26-14 18 4 30 2 20-6 30-8"/></svg>';

  function top(title, back) {
    return '<div class="d-top">' + (back ? '<span class="d-back">&lsaquo;</span>' : '<span class="d-brand"><i>M</i></span>') +
      '<b>' + title + '</b><span class="d-sync">Online</span></div>';
  }
  function row(l, v, cls) { return '<div class="d-l' + (cls ? ' ' + cls : '') + '"><span>' + l + '</span><b>' + v + '</b></div>'; }
  function f(label, value, cls) { return '<div class="d-f' + (cls ? ' ' + cls : '') + '"><span>' + label + '</span><div class="d-in">' + value + '</div></div>'; }
  var BILL = [['Tow', '$125.00'], ['Distance, 12 mi', '$48.00'], ['Winching', '$75.00'], ['Storage, 3 days', '$135.00']];

  // Each beat: which chapter it belongs to, what it says, and the screen.
  var beats = [
    { ch: 0, cap: 'The driver taps New tow.', html: function () {
      return top('Marlon Tow') + '<div class="d-stats"><div><b>4</b><span>Tows today</span></div><div><b>23</b><span>In the yard</span></div><div><b>$1,920</b><span>Taken today</span></div><div><b>$1,265</b><span>Still owed</span></div></div>' +
        '<div class="d-sec">Open jobs</div><div class="d-card d-rows">' + row('J-00127 · 4XRP901', 'In yard') + row('J-00126 · 9KTL553', 'Paid') + '</div>' +
        '<div class="d-plus d-tap">+ New tow</div>';
    } },
    { ch: 0, cap: 'Picks the job type: a police impound.', html: function () {
      return top('New tow', 1) + '<p class="d-soft">What kind of job is this?</p>' +
        '<div class="d-type d-tap"><i>&#128659;</i><div><b>Police impound</b><small>Police stopped the vehicle. It goes to the pound.</small></div></div>' +
        '<div class="d-type"><i>&#128165;</i><div><b>Crash recovery</b><small>Collect a crashed vehicle.</small></div></div>';
    } },
    { ch: 0, cap: 'Takes one photo of the car.', html: function () {
      return top('Car photo', 1) + '<div class="d-cam"><div class="d-frame">' + CAR + '<span class="d-plate-tag">7XKG214</span></div><div class="d-flash"></div></div>' +
        '<div class="d-shutter d-tap"></div><p class="d-soft d-c">Point at the car and the plate</p>';
    } },
    { ch: 0, cap: 'The plate and car details fill in by themselves.', html: function () {
      return top('New tow', 1) + '<div class="d-card"><span class="d-tag">Filled in from the photo</span>' +
        f('Plate', '7XKG214', 'd-pl d-fill') + '<div class="d-two">' + f('Make', 'Toyota', 'd-fill') + f('Model', 'Camry', 'd-fill') + '</div>' + f('Colour', 'Silver', 'd-fill') + '</div>' +
        '<div class="d-card">' + f('Pickup location', 'I-95, exit 12') + '<div class="d-two">' + f('Driver', 'Andre') + f('Truck', 'Truck 2') + '</div></div>' +
        '<div class="d-btn d-tap">Save tow</div>';
    } },
    { ch: 1, cap: 'At the yard, the driver taps Dropped off.', html: function () {
      return top('Job J-00128', 1) + '<div class="d-card"><span class="d-chip amber">Police impound</span><div class="d-plate">7XKG214</div>' +
        row('Vehicle', '2019 Toyota Camry, silver') + row('Driver', 'Truck 2, Andre') + row('Picked up', '9:42 AM') + '</div>' +
        '<div class="d-btn d-tap">Dropped off</div>';
    } },
    { ch: 1, cap: 'Storage counts by itself, day by day.', html: function () {
      return top('Yard and pound', 1) + '<div class="d-card d-rows">' +
        '<div class="d-yard d-new"><div><b>7XKG214</b><small>Toyota Camry · Main yard</small></div><div><b>3 days</b><small>$135.00 storage</small></div></div>' +
        '<div class="d-yard"><div><b>4XRP901</b><small>Honda Civic · Main yard</small></div><div><b>5 days</b><small>$225.00 storage</small></div></div>' +
        '<div class="d-yard"><div><b>2MNC118</b><small>Ford F-150 · City pound</small></div><div><b>1 day</b><small>$45.00 storage</small></div></div></div>';
    } },
    { ch: 2, cap: 'The owner comes for the car. The app works out the whole bill.', html: function () {
      return top('Job J-00128', 1) + '<div class="d-card d-bill"><h4>Bill so far</h4>' +
        BILL.map(function (b, i) { return '<div class="d-l d-in-' + i + '"><span>' + b[0] + '</span><b>' + b[1] + '</b></div>'; }).join('') +
        '<div class="d-l d-tot d-in-4"><span>Total</span><b>$383.00</b></div><div class="d-l d-owe d-in-4"><span>Still owed</span><b>$383.00</b></div>' +
        '<small class="d-soft">Storage adds $45.00 a day while the vehicle is held.</small></div>' +
        '<div class="d-btn green d-tap">Release and pay</div>';
    } },
    { ch: 3, cap: 'Takes the payment: card, cash or bank transfer.', html: function () {
      return top('Release and pay', 1) + '<p class="d-soft">Toyota Camry, 7XKG214. Storage stops now.</p>' +
        f('Amount paid', '$383.00') + '<div class="d-chips"><span>Cash</span><span class="on d-tap">Card</span><span>Bank transfer</span></div>' +
        '<div class="d-two">' + f('Paid by', 'Sam Lee') + f('Released to', 'Sam Lee') + '</div>';
    } },
    { ch: 3, cap: 'The owner signs on the screen. Then one tap: Release and pay.', html: function () {
      return top('Release and pay', 1) + '<div class="d-f"><span>Customer signs here (goes on the receipt)</span><div class="d-pad">' + SIG + '</div></div>' +
        '<div class="d-btn green d-tap d-late">Release and pay $383.00</div>';
    } },
    { ch: 4, cap: 'The receipt comes with a QR code.', html: function () {
      return top('Receipt R-00042', 1) + '<div class="d-rec"><div class="d-qrbox">' + QR + '</div><b class="d-amt">$383.00</b><span class="d-soft">Card · Today 2:15 PM</span>' +
        '<p class="d-soft">The pound scans this code to check the tow is paid.</p></div>' +
        '<div class="d-btn green">Send the receipt to Sam Lee</div><div class="d-two d-btns"><span>Open PDF</span><span>Copy link</span></div>';
    } },
    { ch: 4, cap: 'The pound scans it and sees it is paid. No phone call.', html: function () {
      return '<div class="d-scan"><div class="d-big green"><b>TOW PAID &#10003;</b><span>Paid in full to Quick Hook Towing</span></div>' +
        '<div class="d-card">' + row('Receipt', 'R-00042') + row('Amount', '$383.00 · Card') + row('Job', 'J-00128 · Police impound') + row('Vehicle', '7XKG214 · Silver Toyota Camry') + '</div>' +
        '<p class="d-soft d-c">Checked live just now with Marlon Tow</p></div>';
    } },
  ];
  var BEAT_MS = 2900;
  var i = 0, timer = null, playing = false, startedAt = 0, done = false;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function draw() {
    var b = beats[i];
    screenEl.innerHTML = '<div class="d-scene' + (reduce ? '' : ' d-anim') + '">' + b.html() + '</div>';
    capEl.textContent = (i + 1) + ' of ' + beats.length + '. ' + b.cap;
    chapters.forEach(function (c) { c.classList.toggle('on', Number(c.dataset.ch) === b.ch); c.setAttribute('aria-current', Number(c.dataset.ch) === b.ch ? 'step' : 'false'); });
    bar.style.width = ((i + 1) / beats.length * 100) + '%';
  }
  function tick() {
    timer = null;
    if (!playing) return;
    if (i >= beats.length - 1) { stop(true); return; }
    i++;
    draw();
    timer = setTimeout(tick, BEAT_MS);
  }
  function play() {
    if (done) { i = 0; done = false; draw(); }
    playing = true;
    root.classList.add('playing');
    root.classList.remove('ended', 'idle');
    setPlayBtn();
    clearTimeout(timer);
    timer = setTimeout(tick, BEAT_MS);
  }
  function stop(ended) {
    playing = false;
    clearTimeout(timer);
    timer = null;
    root.classList.remove('playing');
    if (ended) { done = true; root.classList.add('ended'); }
    setPlayBtn();
  }
  function setPlayBtn() {
    playBtn.innerHTML = playing ? '<svg><use href="#i-pause"/></svg><span>Pause</span>' : '<svg><use href="#i-play"/></svg><span>' + (done ? 'Play again' : 'Play') + '</span>';
    playBtn.setAttribute('aria-label', playing ? 'Pause the demo' : 'Play the demo');
  }
  function jump(ch) {
    for (var k = 0; k < beats.length; k++) if (beats[k].ch === ch) { i = k; break; }
    done = false;
    root.classList.remove('ended', 'idle');
    draw();
    if (playing) { clearTimeout(timer); timer = setTimeout(tick, BEAT_MS); } else play();
  }

  playBtn.onclick = function () { if (playing) stop(false); else play(); };
  bigPlay.onclick = function () { play(); };
  againBtn.onclick = function () { i = 0; done = false; draw(); play(); };
  chapters.forEach(function (c) { c.onclick = function () { jump(Number(c.dataset.ch)); }; });
  // Pause when the demo is scrolled out of sight or the tab is hidden, so it never runs on unseen.
  document.addEventListener('visibilitychange', function () { if (document.hidden && playing) stop(false); });
  if ('IntersectionObserver' in window) {
    var seen = new IntersectionObserver(function (es) { es.forEach(function (e) { if (!e.isIntersecting && playing) stop(false); }); }, { threshold: 0.15 });
    seen.observe(root);
  }
  root.classList.add('ready', 'idle');
  draw();
  setPlayBtn();
})();

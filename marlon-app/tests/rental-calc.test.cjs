/**
 * Rental mode sums and rules (public/js/rental-calc.js), in Node: status, late days, the automatic missing / damage /
 * late charges, the deposit taken off (balance or refund), the "out now" board, what may leave the phone, and that a
 * delivery invoice is untouched by all of it (its QR link stays exactly as before).
 * Run: node tests/rental-calc.test.cjs
 */
let failures = 0;
const check = (ok, name, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`); if (!ok) failures++; };

(async () => {
  const R = await import("../public/js/rental-calc.js");
  const U = await import("../public/js/util.js");
  const C = await import("../public/js/codec.js");

  const inv = { store: "Andrea Campbell", signature: "data:image/png;base64,AA", items: [
    { productId: "chair", name: "Folding chair", qty: 50, unit: "each", price: 2 },
    { productId: "tent", name: "Tent 20x20", qty: 1, unit: "each", price: 300 },
  ], rental: { out: "2026-11-27", due: "2026-11-29", deposit: 200 } };

  check(R.rentalStatus({ ...inv, signature: null }, "2026-11-28") === "draft", "not signed at drop-off yet: draft");
  check(R.rentalStatus(inv, "2026-11-29") === "out", "signed, due back today: out (not overdue)");
  check(R.rentalStatus(inv, "2026-11-30") === "overdue", "the day after the due-back date: overdue");
  check(R.rentalStatus({ ...inv, rental: { ...inv.rental, returned: true } }, "2026-12-30") === "returned", "picked up: returned (never overdue again)");
  check(R.rentalStatus({ items: [] }, "2026-11-30") === null, "a delivery invoice has no rental status");
  check(R.rentalDays(inv.rental) === 2 && R.lateDaysFor("2026-11-29", "2026-12-01") === 2 && R.lateDaysFor("2026-11-29", "2026-11-28") === 0, "2-day rental; back 2 days after the due date = 2 days late; early = 0");

  // Pickup: 47 of 50 chairs back (2 of those damaged), the tent back, 2 days late.
  const check1 = [{ productId: "chair", name: "Folding chair", qty: 50, back: 47, damaged: 2 }, { productId: "tent", name: "Tent 20x20", qty: 1, back: 1, damaged: 0 }];
  const ch = R.autoCharges(inv, check1, "2026-12-01", { chair: 25, tent: 1500 }, {});
  check(ch.missing.length === 1 && ch.missing[0].qty === 3 && ch.missing[0].total === 75, "3 chairs missing × $25 cost if lost = $75", JSON.stringify(ch.missing));
  check(ch.damaged.length === 1 && ch.damaged[0].qty === 2 && ch.damaged[0].each === 25 && ch.damaged[0].total === 50, "2 damaged chairs at their $25 cost if lost = $50 (as the terms say)", JSON.stringify(ch.damaged));
  check(ch.late.days === 2 && ch.late.each === 200 && ch.late.total === 400, "2 days late × one day's rent ($400 rent over 2 days = $200 a day) = $400", JSON.stringify(ch.late));
  const fixedFee = R.autoCharges(inv, check1, "2026-12-01", { chair: 25 }, { lateFee: 35, damagePct: 50 });
  check(fixedFee.late.total === 70 && fixedFee.damaged[0].each === 12.5, "a set late fee ($35/day) and damage % (50%) are used when the business sets them");
  const noCost = R.autoCharges(inv, check1, "2026-11-29", {}, {});
  check(noCost.missing[0].needsCost && noCost.late.days === 0 && noCost.late.total === 0, "no cost if lost saved: flagged so the pickup asks for it; back on time: no late charge");

  const lines = R.chargeItems(ch);
  check(lines.map((l) => l.name).join(" | ") === "Missing: Folding chair | Damaged: Folding chair | Late return: 2 days" && lines.every((l) => R.isChargeLine(l)),
    "charges become invoice lines (Missing, Damaged, Late return), marked as charges", lines.map((l) => l.name).join(" | "));
  const fin = U.withTotals({ ...inv, items: [...inv.items, ...lines], rental: { ...inv.rental, returned: true } });
  const m = R.rentalMoney(fin);
  check(fin.total === 925 && m.rent === 400 && m.charges === 525 && m.deposit === 200 && m.balance === 725 && m.refund === 0,
    "final invoice: rent $400 + charges $525 = $925, deposit −$200 → balance due $725", JSON.stringify(m));
  const withExtra = R.autoCharges(inv, [{ ...check1[1], extra: "15", extraWhy: "cleaning" }], "2026-11-29", {}, {});
  check(withExtra.extra[0].total === 15 && R.chargeItems(withExtra)[0].name === "Charge: Tent 20x20 (cleaning)", "staff can add their own charge for an item at the return check");

  // The agreement: what must be filled in before the customer signs (never the ID photo).
  const full = { store: "Andrea Campbell", address: "12 Hope Road", items: inv.items, rental: { out: "2026-11-27", outTime: "09:00", due: "2026-11-29", dueTime: "17:00", deposit: 0, phone: "876 555 0142", email: "a@example.com", agreedAt: "2026-11-27T09:00:00Z" } };
  check(R.agreementMissing(full).length === 0, "a complete agreement (deposit 0, no ID photo) is ready to sign", R.agreementMissing(full).join(", "));
  const gaps = R.agreementMissing({ ...full, address: "", rental: { ...full.rental, email: "nope", agreedAt: null, dueTime: "" } });
  check(gaps.join("|") === "email|address|due date and time|the customer ticking “I agree” to the terms", "missing parts are listed: bad email, address, due time, I agree", gaps.join(", "));
  check(R.agreementMissing({ ...full, rental: { ...full.rental, due: "2026-11-27", dueTime: "08:00" } }).includes("a due time after the out time"), "the due time must be after the out time");
  check(/cost-if-lost amount/.test(R.DEFAULT_TERMS) && /Late fees apply/.test(R.DEFAULT_TERMS) && /deposit can be kept against any charges/.test(R.DEFAULT_TERMS), "the standard terms cover cost-if-lost, late fees and keeping the deposit");
  const easy = R.rentalMoney(U.withTotals({ ...inv, items: [{ productId: "chair", name: "Folding chair", qty: 50, price: 2 }], rental: { ...inv.rental, deposit: 150, returned: true } }));
  check(easy.balance === 0 && easy.refund === 50, "everything back on time with a bigger deposit: $50 to refund, nothing due", JSON.stringify(easy));

  // Board: overdue first (red), then due soonest; returned and drafts are not "out".
  const board = R.rentalBoard([
    { ...inv, id: "a", number: 1, rental: { ...inv.rental, due: "2026-12-05" } },
    { ...inv, id: "b", number: 2, rental: { ...inv.rental, due: "2026-11-25" } },
    { ...inv, id: "c", number: 3, rental: { ...inv.rental, returned: true } },
    { ...inv, id: "d", number: 4, signature: null },
    { id: "e", number: 5, items: [], signature: "x" },
    { id: "f", number: 6, signed: true, items: [], rental: { out: "2026-11-28", due: "2026-11-30" } },
  ], "2026-11-30");
  check(board.out.map((x) => x.inv.id).join(",") === "b,f,a" && board.overdue === 1 && board.dueToday === 1, "out now: overdue one first, then due today, then later; returned, drafts and deliveries left out", board.out.map((x) => `${x.inv.id}:${x.status}`).join(","));
  check(R.dueBackText(board.out[0]) === "Overdue 5 days" && R.dueBackText(board.out[1]) === "Due back today" && R.dueBackText(board.out[2]) === "Due back in 5 days", "due-back wording", board.out.map(R.dueBackText).join(" / "));

  // What may leave the phone (team sync, boss): no signature picture.
  const clean = R.cleanRental({ ...inv.rental, returned: true, pickupSignature: "data:image/png;base64,SECRET", check: check1.map((c) => ({ ...c, missing: c.qty - c.back, note: "x".repeat(500) })) });
  check(!JSON.stringify(clean).includes("SECRET") && clean.pickupSigned === true && clean.check[0].missing === 3 && clean.check[0].note.length === 200, "the boss's copy has what came back and that it was signed, never the signature picture");
  check(R.cleanRental(null) === null && R.cleanRental({ out: "bad", deposit: -5 }).out === null && R.cleanRental({ deposit: -5 }).deposit === null, "bad rental data is dropped, not trusted");

  // Business types: existing companies are Deliveries; the add-on gives both.
  check(R.typesFrom({ businessType: "deliveries" }).rentals === false && R.typesFrom({ businessType: "rentals" }).deliveries === false, "one type each: Deliveries or Rentals");
  const both = R.typesFrom({ businessType: "deliveries", bothTypes: true });
  check(both.rentals && both.deliveries && R.typesFrom({}).primary === null, "with the add-on: both; nothing chosen yet: none");

  // A delivery invoice's QR link is exactly as before (10 fields), a rental adds one field at the end.
  const del = { seller: "Island Fresh", sellerPhone: "876", number: 7, date: "2026-11-29", store: "Hill Top", address: "", items: [{ name: "Eggs", qty: 2, unit: "dozen", price: 480 }], signature: "x" };
  const p0 = C.encodePayload(del);
  check(p0 === "2~Island+Fresh~876~7~20261129~Hill+Top~~Eggs,2d,480~960~s", "delivery QR link unchanged", p0);
  const p1 = C.encodePayload({ ...del, rental: { out: "2026-11-29", due: "2026-12-01", deposit: 100, returned: false } });
  const back = C.parseInvoiceHash(p1);
  check(p1.startsWith(p0 + "~R") && back.rental.due === "2026-12-01" && back.rental.deposit === 100 && back.total === 960, "rental QR link carries out, due back and deposit", p1.slice(p0.length));
  check(C.parseInvoiceHash(p0).rental === undefined, "a delivery link reads back with no rental");

  console.log(failures ? `\n${failures} check(s) failed` : "\nAll rental sum checks passed");
  process.exit(failures ? 1 : 0);
})();

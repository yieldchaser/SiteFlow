# VCPL debut guide: Machines, Purchase and Money (December 2026)

For Prateek. What to show VCPL next, after Payroll and DPR, how to show it, and
what to say. Each module has: why they will care, what to enter first, a
click-by-click demo, and lines to say (English and Hindi).

Order to debut: **1. Machines (rigs) → 2. Purchase and stock → 3. Money (payments)**.
Machines first because their rigs are their biggest asset, the daily log is
as simple as the DPR they already like, and it shows straight away on every
site's profit.

---

## 1. Machines: where every rig is and what it costs each site

### Why they will care
- A rotary rig costs lakhs a month. Today nobody can say in one look which rig
  is at which site, how many hours it worked this month, and what it cost each
  site.
- After this: one screen shows every rig, where it is since when, hours this
  month, last meter reading, breakdowns. Each site's P&L gets its rig hours,
  diesel and repairs automatically.

### What to enter first (10 minutes, with the plant person)
1. **Equipment > Machines.** Their machines are already there: XR-210i-01,
   XR-210i-02, MAIT180, SA250 crane, Hydra (hired).
2. **Edit each owned machine and set the hourly rate.** Without a rate the
   card says "Rate not set" and the site is charged nothing for hours. (Ask
   them: what does one hour of this rig cost you? Fuel is counted separately,
   so the rate is ownership, operator and wear.)
3. **Add a photo** of each rig (Edit > Add photo, works from the phone camera).
4. For every machine that is at a site today: **Send to site**, pick the
   site, the date it arrived and the hour meter reading now.

### Daily routine at site (1 minute per rig)
- **Daily log** on the rig's card: Worked / Idle / Breakdown, then either the
  hours or just the hour meter at the end of the day (the hours work
  themselves out), diesel litres and rate if filled. Breakdown: write what
  broke.
- When the rig moves: **Move to another site**, with the meter reading at
  that moment. The old site's stint closes at that reading.
- When it comes back to the yard: **Back to yard** with the meter reading.
- Service or repair done: **Service / repair**, mark Done with the cost. The
  cost goes to the site the rig was working at on that date. A repair in the
  yard charges no site.

### Demo script (do it on the Demo Company first, then on theirs)
1. Equipment > Machines. Point at the summary strip: on site, in yard, in
   service, hours this month, breakdowns today.
2. Rig card > Send to site > pick a site > meter 1250 > Send. Card now says
   "At <site> since <date>".
3. Daily log > Worked > meter 1258 > diesel 120 L at 92 > Save. Says "8 h worked".
4. Daily log for the next day > Breakdown > "hydraulic hose burst" > Save.
   The card shows a red Breakdown chip.
5. Log book tab: both days, hours, diesel, cost, who entered it. Download as
   spreadsheet.
6. Move to another site > meter 1270. Site history tab: "at Dwarka, 5 Dec to
   10 Dec, 20 hours (meter 1,250 to 1,270)". Note it says 20, not 8: the
   days nobody wrote up still count, because the meter moved.
7. Open the DPR page of that site: each day's report now shows the rig line
   ("XR-210i-02: 8 h, 120 L diesel" or "breakdown"). No extra entry.
8. Finance > P&L of the site: Plant & Machinery = hours x rate + diesel +
   repairs.

### What to say
- "Rig ka hisaab ab ek jagah: kaunsa rig kis site pe hai, kab se, kitne ghante
  chala, kitna diesel, kab kharab hua. Site ka P&L apne aap ban jata hai."
- "Operator ko sirf shaam ko meter reading daalni hai. Ghante apne aap nikal
  aate hain."
- "Rig ek site se dusri jaaye to 'Move' dabao, meter daalo. Purani site ka
  hisaab wahin band."
- English: "One minute per rig per day. In return you see which rig earns,
  which sits idle, and which keeps breaking down."

### Rules the system enforces (so you can answer questions)
- The head office is not a site: a machine cannot be sent there. Not on a site = in the yard.
- Meter readings can only go up. A reading lower than the last one is refused with the last reading shown.
- One log line per machine per day. Same day twice: edit the line.
- More than 24 hours in a day from the meter is refused: fill in the missing days, or type the hours.
- A machine with site history cannot be deleted (it holds site costs). Mark it "Not in use" instead.
- Hired machines: hours are logged, but the cost comes from the hire bill (Equipment Expenses & Invoices), so it is never counted twice.

---

## 2. Purchase and stock: indent to PO to receipt to stock

### Why they will care
- Site asks, office approves, PO goes out, goods arrive in parts, stock is
  right at every site, and nothing is paid for that did not arrive.

### What changed (fixed this round)
- A delivery in parts: the receipt (GRN) form now shows **Ordered / Received /
  Remaining** for each line and fills in the remaining quantity.
- One indent can be split between two suppliers (cement from one, steel from
  another). Ordering more than the indent approved is refused.
- A cancelled receipt really comes out of stock and out of "received" in
  every report; the PO goes back to open so the goods can be received again.
- A receipt whose goods are already used cannot be cancelled (it would make
  stock negative); it tells you how much was used.
- A PO with goods received cannot be cancelled.
- Material sent from one site to another (**Transfer**) now arrives at the
  other site. It shows as "Sent to other sites", not as consumed.
- Issue and Transfer only offer materials that are in stock at that site, in
  their unit. A different unit (kg against bags) is refused, not silently mixed.
- Nothing can be bought or received against the head office.
- Approve/Reject buttons show for POs waiting on an approval rule.
- Blank indent or PO number takes the next number. Double clicks do not create
  two records. A failed save says so, instead of showing a record that does
  not exist.
- The indent "specification override" box was removed: it was never saved.
  Put the grade in the material's name in Library (for example "Cement OPC 53").

### Demo script
1. Procurement > + Material Indent: 200 bags cement for a site > Submit. Approve it.
2. Raise PO from the indent for 100 bags (vendor A). Raise a second PO for the
   other 100 (vendor B). Try a third: refused, nothing left on the indent.
3. Approve PO-1 > Record GRN > receive 40 (partial). Open Record GRN again: it
   shows Ordered 100 / Received 40 / Remaining 60.
4. Site > Material: stock 40. Transfer 10 to another site: the other site now
   has 10, this one 30, shown as "Sent to other sites".

### What to say
- "Site se maang, office se approval, PO, maal aaya utna hi stock mein. Aadha
  maal aaya to baaki kitna bacha hai, form khud batata hai."
- "Ek site se dusri site cement bheja to dusri site ke stock mein dikh jaata hai."

---

## 3. Money: payments and party balances

### Why they will care
- Site asks for money (labour advance, petty cash, supplier advance), the
  office approves, the accountant pays, and the cash and bank balance and the
  party's ledger move by themselves. Nobody keeps a separate register.

### What changed (fixed this round)
- Paying a payment request now really takes the money out of cash (or out of
  the bank account you pick) and shows in the Transaction list. Before, a
  request could be "paid" and the company balance did not move.
- Paid in parts: the second payment form fills in what is still due
  (for example ₹30,000 of ₹50,000). Paying more than that is refused with the
  amount still due.
- A paid request cannot be paid again. A rejected request cannot be paid.
- "Mark as Paid" without a payment is gone: use Record Payment.
- Money paid on a request sits with the party as an advance, so their next
  bill can be set against it.
- Deleting a request also removes its payments and puts the money back in the bank account.
- A cancelled bill no longer counts in what you owe a party.
- Requests raised to a party from the Party Library now save and show the
  party's name (before, the name showed as "Unknown Party" and on the live
  database the save failed).

### Demo script
1. Finance > Payment Requests > + Create Payment Request > Advance for Labour.
   Party: their piling labour contractor, ₹50,000, "advance for P-14 to P-20".
2. Open it > Request Approval (or approve it, if they have an approval rule).
3. Record Payment > ₹20,000 cash. The status says Partially paid.
4. Record Payment again: it fills ₹30,000. Type ₹40,000 to show the refusal,
   then pay ₹30,000. The status says Paid.
5. Transaction tab: both payments are there. Company Balance dropped by ₹50,000.

### What to say
- "Site se paise ki maang, office ki approval, aur payment. Teeno ek jagah.
  Payment karte hi cash ya bank ka balance apne aap kam ho jata hai."
- "Aadha payment kiya to baaki kitna bacha hai, form khud bharta hai. Zyada
  payment galti se ho hi nahi sakta."

### Not built yet (say it honestly if asked)
- Attaching a photo of the receipt to a payment (needs file storage switched on).
- A payment request payment cannot be edited; delete the request and raise it again.

---

## Before the meeting (checklist)
- [ ] Set hourly rates on the 4 owned machines (ask the plant person).
- [ ] Add photos of the rigs.
- [ ] Send each working rig to its site with today's meter reading.
- [ ] Show the plant person and one site engineer the Daily log on a phone.
- [ ] Practice the demo once on Demo Company (Practice).
- [ ] The backend sleeps on the free plan: open the app 2 minutes before the meeting.

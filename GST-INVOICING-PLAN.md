# GST documents for AI credit purchases: assessment and plan (4 Dec 2026)

**Status: plan only.** No code, rate, SAC, number series or tax setting has been added, and no invoice has been issued. Every rate, SAC and treatment below must be confirmed by a tax professional before anything goes live.

## What exists today

- **A credit purchase produces no tax document.** SaaS subscriptions don't produce one for the tenant either.
- **Reusable as is:**
  - money handling and the GST split (CGST+SGST or IGST)
  - state codes
  - amount in words
  - the invoice PDF layout
- **Not reusable without change:**
  - Numbering is per workspace and resets on 1 January UTC. Platform invoices need one series per seller GSTIN, by Indian financial year (April to March, IST).
  - The `invoices` collection treats the workspace as the *seller*.
  - The PDF adapter reads the tenant's profile as the supplier.
- **There are no credit notes anywhere in the code.**

## Requirements found in official sources

| Requirement | Source |
|---|---|
| Tax invoice contents; serial number of at most 16 characters, unique per financial year | CGST Rules, Rule 46 ([CBIC](https://cbic-gst.gov.in/pdf/amended-01012022-CGST-Rules-2017-Part-A.pdf)) |
| A tax invoice for services is due within 30 days of supply | Rule 47 (same) |
| Receipt vouchers for advances; refund vouchers | Rules 50 and 51 (same) |
| Contents of a credit note | Rule 53 (same) |
| Credit notes: when they may be issued and the 30 November deadline | CGST Act s.34 ([Act](https://cbic-gst.gov.in/pdf/CGST-Act-Updated-30092020.pdf)); deadline per [Finance Act 2022](https://gstcouncil.gov.in/sites/default/files/2024-04/finance_act_of_2022.pdf) |
| A credit note reduces output tax only if a registered buyer reverses its input tax credit | [Finance Act 2025](https://egazette.gov.in/WriteReadData/2025/262125.pdf) s.126, effective from a notified date ([GST Council newsletter, Sept 2025](https://gstcouncil.gov.in/sites/default/files/2025-10/september_newsletter.pdf)) |
| Discounts added to the s.34 list | [Finance Act 2026](https://egazette.gov.in/WriteReadData/2026/271439.pdf) s.154. A secondary source says it took effect on 1 Nov 2026; **not checked against the notification** |
| Online services to unregistered buyers: the buyer's State is required on the invoice | [Circular 242/36/2024](https://gstcouncil.gov.in/sites/default/files/2025-01/circular-no-242-2024.pdf) |
| Vouchers are not a supply of goods or services | [Circular 243/37/2024](https://gstcouncil.gov.in/sites/default/files/2025-01/circular-no-243-2024.pdf). Whether a credit pack is a voucher is question 1 below |
| E-invoicing above ₹5 crore aggregate turnover | [Notif. 13/2020-CT](https://gstcouncil.gov.in/sites/default/files/2024-05/notfctn-13-central-tax-english-2020.pdf) as amended; [e-invoice FAQs](https://einvoice.gst.gov.in/faqs) |
| SAC list | [Explanatory notes](https://www.gstcouncil.gov.in/sites/default/files/2024-02/explanatory_notes_01oct19.pdf) |

**Candidate SACs:** 998315, 998439, 997331 and 998319. **None was chosen.**

## Plan (each phase stays off until approved)

1. **Phase 0: configuration.**
   - The seller's legal name, GSTIN, State, address and SAC.
   - A flag `AI_CREDIT_TAX_DOCS_MODE` with three values: `off` (default), `shadow` (compute and store, never show) and `live`.
   - `live` also needs an audited operator switch.
2. **Phase 1: before checkout.**
   - Collect the buyer's GSTIN (optional) and State (required).
   - Snapshot the tax breakdown onto the order.
   - Charge the tax-inclusive total, so Razorpay's amount check still covers the whole amount.
3. **Phase 2: issuing.**
   - New collections `platform_tax_documents` and `platform_document_counters`.
   - Increment the counter and write the document in one transaction, so there are no gaps.
   - Numbers follow a financial-year series in IST, at most 16 characters.
   - Issue only on a verified capture, once per order.
4. **Phase 3: PDFs and exports.**
   - Render the PDF once and store it.
   - Downloads for the workspace and the operator.
   - A GSTR-1 export.
5. **Phase 4: refunds and chargebacks.**
   - A credit note per refund, linked to the invoice.
   - Chargebacks go to a manual queue.
   - Warn when the 30 November deadline is near.
6. **Phase 5: e-invoicing.** Only if the turnover threshold applies.

## Questions for a tax professional

1. Is a credit pack a supply at purchase, an advance (receipt voucher), or a voucher under Circular 243?
2. Which SAC and rate apply? Is the pack a separate supply from the subscription?
3. Should prices be GST-inclusive or exclusive?
4. When capture and issue fall on different days, months or financial years, which date applies?
5. Refunds, including of partly spent packs and after the s.34 deadline: credit note or refund voucher?
6. Chargebacks: does any document follow?
7. Unused or expiring credits: what applies at account closure or on expiry?
8. Free and welcome credits: is a document or a value needed?
9. Negative balances after refunds: is there any tax consequence?
10. Buyers without a GSTIN: which details must be collected beyond the State?
11. Is a computer-generated PDF enough, or is a digital signature needed?
12. Does e-invoicing apply, given the company's turnover history?
13. How should the number series be structured? Prefix? One series or several?
14. What happens to purchases made before go-live?
15. How are SEZ and foreign buyers handled?
16. Should subscriptions be invoiced by the same service?

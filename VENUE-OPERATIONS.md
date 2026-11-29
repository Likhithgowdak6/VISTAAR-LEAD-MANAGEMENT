# Venue bookings and SaaS operations

## Set up a venue

In **Calendar → Venue bookings**, add the halls or other bookable spaces. The calendar uses the business time zone from Workspace settings. Managers with conversation and invoice read access can see bookings. Staff who also have invoice management access can create holds, publish quotes, approve bookings, and release unpaid holds. Adding halls requires Settings access.

1. Use **Place a hold** to choose a lead, hall and event window. The hold ends after the chosen number of hours or when the event begins, whichever comes first.
2. Use **Prepare quote** to create or select a dedicated issued deposit invoice for that lead. Enter the total package price and inclusions separately, then publish and share the private link. Use **Issue immediately** when the deposit invoice is ready to be shared.
3. The customer accepts the quote and can pay using the workspace’s live Razorpay connection. Vistaar verifies online payments through the existing Billing webhook and reconciliation worker. Manual deposits can be recorded on the same invoice.
4. Refresh Calendar and choose **Approve and confirm** after the customer accepts and the full deposit is recorded. An unpaid hold can be released. If checkout has started, use the invoice’s **Payment Links** panel to reconcile or cancel the link. Resolve payments before releasing.

Online checkout is available while the hold is open, with at least 20 minutes left when starting checkout. Razorpay receives the hold’s expiration. A slot with an unresolved checkout or a recorded deposit remains reserved for review after the hold expires. A clearly declined checkout can be resolved by releasing the unpaid hold and publishing a replacement quote with a fresh invoice. [Razorpay Payment Links reference](https://razorpay.com/docs/api/payments/payment-links/create-standard)

## Publish website enquiries

In **Settings → Website enquiry form**, choose the receiving WhatsApp account and publish. Copy the share link or iframe. Add an optional source label for each landing page. Submissions appear on the lead as **Enquiry form** details. The Sales report groups new leads first acquired through the form under **Website enquiry form**. Repeat enquiries are attached to the existing lead. The form itself sends no messages.

## Enable the SaaS owner dashboard

Set [the **SAAS_OPERATOR_USER_IDS** Compose value](docker-compose.yml) in the deployment environment to the comma-separated database user IDs of the platform operators. Keep the list empty until operator access is needed. Recreate **crm-api** for the setting to take effect. Approved users can open the dashboard from Settings. Ordinary workspace owners have no cross-workspace access.

The dashboard shows pending requests, subscriptions due within 30 days, tracked monthly AI usage, and disconnected channels. Record a subscription only after its payment has been independently received. This records the renewal and its audit entry without charging the customer.

The existing Python API proxy and Vite SPA fallback serve the new endpoints and the quote and enquiry pages.

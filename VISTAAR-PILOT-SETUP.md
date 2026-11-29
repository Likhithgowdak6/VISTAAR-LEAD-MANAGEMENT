# Set up a Vistaar workspace for a paid pilot

## Banquet workspace

Open **Settings → Workspace → Banquet sales setup** and select **Apply banquet setup**.
The preset adds Site visit and Date hold, and an editable rule in AI Knowledge that asks
for the date, guest count, location and timing. It keeps existing leads and stage labels
and sets the workspace industry to Banquet venues. Customize services, prices and venue details in
**AI Knowledge** before using the agent with customers.

For eligible leads created after setup, the existing silence follow-up runner uses
1, 3 and 7 days from the start of the silence cycle, with at least 24 hours after the
last outbound message. It still follows the existing automation switches, opt-outs,
quiet hours, service windows, event dates and human takeover controls.

## Workspace subscriptions

From **Settings → Workspace → Vistaar subscription**, a customer can request a
monthly or yearly plan. Review requests in **SaaS owner dashboard → Renewals**.
After receiving payment, record the renewal there so the workspace gets the new term
and the platform has a receipt. The paid-through date is inclusive in the workspace's
time zone. See [platform operations](PLATFORM-ADMIN.md) for access and migration steps.
New workspaces start on Basic. Existing legacy and beta workspaces remain eligible
under their current rules until the operator changes their plan or runs the migration.

The AI allowance counts attempted CRM model requests and resets each UTC month for
both billing cycles. A request can use multiple provider calls internally. The
request count does not represent token usage or an exact provider bill. If the paid
term expires, the workspace can still sign in and work manually. Paid AI requests
and adding users or WhatsApp accounts require renewal.

## Reports

- **Analytics → Sales conversions** gives the share of leads created in the selected
  period with at least one payment on a linked invoice by period end. It separately
  sums payments dated in the period, including payments for older leads. Voided
  payments are excluded. Stalled leads show the current open pipeline with seven
  days without message activity. The report requires access to all conversations and
  invoices in the workspace.
- **Settings → Operations & monthly report** shows accounts needing attention and
  delivery failures for the selected month. Download a monthly CSV for client
  reviews. Financial totals are included for users with invoice access.

Deploy the Node backend, Python API and worker, and frontend together. Existing
tenant data works without a migration or manual index command. The API and worker
create the report indexes at startup.

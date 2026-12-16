# Hostel payment tracker setup

The app is a separate page at `hostel.html` and uses its own Supabase project. It does not share the Triv Interiors database, accounts, or configuration.

## 1. Create a separate Supabase project

Create a new project in Supabase for the hostel app. In the new project's **Project Settings → API** page, copy the **Project URL** and **publishable key** into `assets/hostel-config.js`:

```js
window.HOSTEL_SUPABASE_CONFIG = {
  url: "https://YOUR-PROJECT-REF.supabase.co",
  publishableKey: "YOUR-PUBLISHABLE-KEY"
};
```

The publishable key is intended for browser apps. Never put a Supabase service-role/secret key in this file.

## 2. Create the database tables

In the new project's **SQL Editor**, run `hostel-setup.sql`. This creates the hostel-only tables, staff access rules, payment balance check, and payment deletion audit log. Staff can delete payments through the app; deleted payment details remain in the audit log.

## 3. Add a staff login

In the new project's **Authentication → Users**, create the staff user's email/password account. Copy that user's ID, then run this in the project's SQL Editor, replacing the example values:

```sql
insert into public.hostel_staff (id, email, full_name)
values ('AUTH-USER-UUID', 'staff@example.com', 'Hostel Admin');
```

Only users listed in `hostel_staff` can access the app. Disable public sign-ups in Supabase Auth settings if staff accounts should only be created by an administrator.

## 4. Open and publish

Open `hostel.html` locally through a local web server, or upload `hostel.html`, `assets/hostel-config.js`, `assets/hostel-app.css`, and `assets/hostel-app.js` while preserving their paths. Do not upload the SQL setup file to the public website. When deployed to the same web host, the page URL is `/hostel.html`.

Use **Residents** to add people and rooms, and **Payment records** to log full or partial payments after verifying them in your UPI or bank app. The app does not collect or process money; never enter a UPI PIN or OTP. The overview and **Dues & reports** calculate balances from the saved charges and payment records; receipts and the dues report can be printed.

## Automatic monthly charges

The app creates monthly rent charges for every active resident from their join month up to the current month. The due date is always the 5th of the billing month.

- If a resident joins on or before the 5th, their first charge begins in that same month.
- If a resident joins after the 5th, their first charge is created immediately for the following month.
- The same rule applies to future move-in dates; the first eligible month's charge is created in advance.
- Opening the app or refreshing data fills missing charges without changing existing charges.
- Adding or activating a resident also triggers charge generation in the database.

## Deleting records

Staff can delete a resident only after removing their charges. A charge can be deleted only when it has no payment records; deleting it records an exclusion so automatic generation does not recreate it. Deleted payments are removed from the active ledger and saved to `hostel_payment_deletion_audit`, which authorized staff can read. Re-run `hostel-setup.sql` after updating the database setup to enable these controls.

For server-side generation even when nobody opens the app, enable `pg_cron` in Supabase and run:

```sql
select cron.schedule(
  'hostel-monthly-charges',
  '0 0 1 * *',
  $$ select public.generate_hostel_monthly_charges(date_trunc('month', current_date)::date); $$
);
```

The job runs at midnight on the 1st of every month. Existing charges are not changed, duplicate charges are prevented, and residents remain responsible for their normal monthly rent.

To test generation manually in the Supabase SQL Editor, run:

```sql
select public.generate_hostel_monthly_charges(date_trunc('month', current_date)::date);
select * from public.hostel_charges order by billing_month desc, due_date desc;
```

The first query returns the number of charges inserted. If it returns `0`, confirm that the resident is active and that residents joining after the 5th do not receive a charge for their join month.

## Important notes

- The first version tracks one hostel. It does not process payments or connect to a bank/UPI gateway.
- A UPI QR display can be added later as a separate public page when you have the payment QR or UPI ID ready.
- Make regular backups of your Supabase project. Payment deletions are recorded in an audit table; review that table when correcting payment history.
- The hostel app uses a separate Supabase project, so its data and staff accounts are isolated from Triv Interiors.

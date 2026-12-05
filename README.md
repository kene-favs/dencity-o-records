# Dencity O Nigeria Limited - Records System

Sales, stock, inquiries and staff access in one app that works on phone, tablet and laptop.

## What it does
- Every staff member has their own login. The admin switches each person's permissions on or off (Staff page).
- Staff enter products with quantities. Stock goes down by itself when a sale is saved and up when stock arrives.
- Stock alerts show on the Home page when a product reaches its low level or runs out.
- Sales can be edited or deleted only by staff the admin allows. Stock is corrected automatically.
- Admin sees reports (money, profit, best sellers, by staff) and an Activity page showing who did what.
- Ready for selling on credit later (the database already tracks amount paid).

## Step 1: Free database (Neon)
1. Go to neon.tech and sign up (free).
2. Create a project named `dencity-o`.
3. On the project page click **Connect** and copy the connection string (starts with `postgresql://`).
   Treat it like a password. Never post it in chats.

## Step 2: Try it on your laptop
1. Install Node.js (LTS version) from nodejs.org.
2. Unzip this folder. Open a Command Prompt inside it.
3. Run: `copy .env.example .env` then open `.env` in Notepad and fill in:
   - `DATABASE_URL` = your Neon connection string
   - `JWT_SECRET` = any long random text (40+ characters)
   - `ADMIN_USERNAME` and `ADMIN_PASSWORD` = your admin login
4. Run: `npm install`
5. Run: `npm run setup`  (creates the tables and your admin account)
6. Run: `npm start`, then open http://localhost:3000 and log in.
7. After the first login, delete the `ADMIN_PASSWORD` line from `.env`.

## Step 3: Put it online so staff can use it
Staff need the app on the internet, not only on your laptop.
1. Put this folder in a private GitHub repository (do NOT upload the `.env` file).
2. On render.com create a **Web Service** from that repository (free plan):
   - Build command: `npm install`
   - Start command: `npm start`
   - Environment variables: `DATABASE_URL`, `JWT_SECRET`, `NODE_ENV` = `production`
3. Render gives you a web address. Open it on any phone or laptop and log in.

Note: Render's free plan puts the app to sleep when nobody uses it, so the first page load after a quiet period can take about a minute. A small paid plan removes that.

## Daily use
- Add products first (Products > Add product) with the stock you have now.
- Staff record each sale on the Sell page. Stock updates by itself.
- When new stock arrives: Stock > New stock arrived.
- Count the shelf sometimes: Stock > Correct a stock count.
- Admin: Staff page to add people and set permissions, Reports for money and profit.

## Backups
Neon keeps your data safe and can restore it to an earlier time. For extra safety, copy your records out now and then from the Neon dashboard.

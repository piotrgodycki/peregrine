# Shop frontend

- Next.js app router, deployed with PM2 behind nginx on two web servers.
- Checkout calls the payment provider from a background worker (`checkout-worker`).
  When the worker stops, orders stay in "pending" and customers see no confirmation.
- Logs: `/var/log/shop/app.log` (application) and `/var/log/nginx/error.log`.
- Deploys happen from the `main` branch through GitHub Actions.

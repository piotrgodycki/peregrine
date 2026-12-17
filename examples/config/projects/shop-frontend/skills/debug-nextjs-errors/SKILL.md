---
name: debug-nextjs-errors
description: Diagnose server errors in the shop's Next.js app from application and nginx logs, and propose a fix.
---

# Debugging Next.js server errors in the shop

1. Group errors in `/var/log/shop/app.log` by message and stack trace; report the top three.
2. Check whether the errors started after the latest deploy (compare with the deploy time).
3. For hydration or data-fetching errors, find the route and the component that throws.
4. Propose a minimal fix as a diff and name the test that should cover it.
